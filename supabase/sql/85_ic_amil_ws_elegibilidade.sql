-- 85: elegibilidade REAL da Amil pelo webservice TISS 4.03.00 (29/12/2026).
--
-- Mesmo modelo da Porto (SQL 80). Resposta do Suporte XML da Amil (28/12):
--   - login do webservice = usuário e senha do Portal do Credenciado, senha em MD5;
--   - produção: https://api.servicos.grupoamil.com.br/api-tiss-verifica-elegibilidade/v4.03.00
--   - homologação: https://api-dev.servicos.grupoamil.com.br/api-tiss-servico-test
--     (aceita carteirinha válida de produção).
--
-- O que faz:
--   1. ic_amil_ws_pedido(carteira): monta o envelope SOAP do pedido de
--      elegibilidade TISS 4.03.00 (registro ANS Amil 326305, senha em MD5 lida do
--      cofre 'ic_amil_ws_senha', hash MD5 dos textos). Login e código do
--      prestador vêm de crm_ia_config (amil_ws_login, amil_ws_codigo_prestador)
--      para poder ajustar sem nova SQL. Só a service role executa; o envelope
--      nunca é gravado.
--   2. ic_porto_ws_consultas ganha a coluna 'operadora' (padrão 'porto'): o mesmo
--      registro serve para as duas, sem nome e sem carteirinha inteira.
--   3. crm_ia_config.amil_ws_ligado = 'false'. Com 'true', conferir_convenio da
--      Jully (só nos números de agenda_teste_numeros) consulta a Amil de verdade.
--
-- Pré-requisito: segredo 'ic_amil_ws_senha' no cofre (o Fabio grava).
-- Idempotente. ROLLBACK no fim.

insert into public.crm_ia_config (chave, valor, descricao) values
  ('amil_ws_ligado', 'false', 'SQL 85: true = conferir_convenio do teste da Jully consulta a Amil de verdade (webservice TISS 4.03.00)'),
  ('amil_ws_login', '10425705w20', 'SQL 85: login do webservice da Amil (= usuário do Portal do Credenciado)'),
  ('amil_ws_codigo_prestador', '10425705', 'SQL 85: código do prestador na Amil (cabeçalho e pedido TISS)')
on conflict (chave) do nothing;

create or replace function public.ic_amil_ws_pedido(p_carteira text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_senha text;
  v_login text;
  v_prest text;
  v_cart text := regexp_replace(coalesce(p_carteira, ''), '\D', '', 'g');
  v_agora timestamp := now() at time zone 'America/Sao_Paulo';
  v_corpo text;
  v_hash text;
begin
  if length(v_cart) < 6 or length(v_cart) > 20 then
    raise exception 'carteira_invalida';
  end if;
  select decrypted_secret into v_senha from vault.decrypted_secrets where name = 'ic_amil_ws_senha' limit 1;
  if v_senha is null or length(v_senha) < 4 then
    raise exception 'senha_ausente';
  end if;
  select valor into v_login from public.crm_ia_config where chave = 'amil_ws_login';
  select valor into v_prest from public.crm_ia_config where chave = 'amil_ws_codigo_prestador';
  v_login := trim(coalesce(v_login, ''));
  v_prest := regexp_replace(coalesce(v_prest, ''), '[^0-9A-Za-z]', '', 'g');
  if v_login = '' or v_prest = '' or length(v_prest) > 14 then
    raise exception 'config_ausente';
  end if;

  v_corpo :=
    '<ans:cabecalho><ans:identificacaoTransacao>'
    || '<ans:tipoTransacao>VERIFICA_ELEGIBILIDADE</ans:tipoTransacao>'
    || '<ans:sequencialTransacao>' || to_char(v_agora, 'MMDDHH24MISS') || lpad((floor(random() * 100))::int::text, 2, '0') || '</ans:sequencialTransacao>'
    || '<ans:dataRegistroTransacao>' || to_char(v_agora, 'YYYY-MM-DD') || '</ans:dataRegistroTransacao>'
    || '<ans:horaRegistroTransacao>' || to_char(v_agora, 'HH24:MI:SS') || '</ans:horaRegistroTransacao>'
    || '</ans:identificacaoTransacao>'
    || '<ans:origem><ans:identificacaoPrestador><ans:codigoPrestadorNaOperadora>' || v_prest || '</ans:codigoPrestadorNaOperadora></ans:identificacaoPrestador></ans:origem>'
    || '<ans:destino><ans:registroANS>326305</ans:registroANS></ans:destino>'
    || '<ans:Padrao>4.03.00</ans:Padrao>'
    || '<ans:loginSenhaPrestador><ans:loginPrestador>' || replace(replace(replace(v_login, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') || '</ans:loginPrestador><ans:senhaPrestador>' || md5(v_senha) || '</ans:senhaPrestador></ans:loginSenhaPrestador>'
    || '</ans:cabecalho>'
    || '<ans:pedidoElegibilidade><ans:dadosPrestador><ans:codigoPrestadorNaOperadora>' || v_prest || '</ans:codigoPrestadorNaOperadora></ans:dadosPrestador>'
    || '<ans:numeroCarteira>' || v_cart || '</ans:numeroCarteira></ans:pedidoElegibilidade>';

  v_hash := md5(array_to_string(
    xpath('//text()', ('<r xmlns:ans="http://www.ans.gov.br/padroes/tiss/schemas">' || v_corpo || '</r>')::xml)::text[], ''));

  return '<?xml version="1.0" encoding="utf-8"?>'
    || '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ans="http://www.ans.gov.br/padroes/tiss/schemas">'
    || '<soap:Body><ans:pedidoElegibilidadeWS>' || v_corpo || '<ans:hash>' || v_hash || '</ans:hash>'
    || '</ans:pedidoElegibilidadeWS></soap:Body></soap:Envelope>';
end;
$$;

revoke all on function public.ic_amil_ws_pedido(text) from public, anon, authenticated;
grant execute on function public.ic_amil_ws_pedido(text) to service_role;

alter table public.ic_porto_ws_consultas add column if not exists operadora text not null default 'porto';
comment on table public.ic_porto_ws_consultas is 'IC (SQL 80/85): cada consulta de elegibilidade feita no webservice da Porto ou da Amil (coluna operadora). Sem nome e sem carteirinha inteira.';

-- Conferência:
--   select chave, valor from public.crm_ia_config where chave like 'amil_ws_%';
--   select length(public.ic_amil_ws_pedido('00000000000000000')) > 0;  -- como service role, com a senha no cofre
-- Ligar no teste:
--   update public.crm_ia_config set valor = 'true' where chave = 'amil_ws_ligado';

-- ROLLBACK
--   update public.crm_ia_config set valor = 'false' where chave = 'amil_ws_ligado';
--   (ou, para remover tudo:)
--   delete from public.crm_ia_config where chave in ('amil_ws_ligado', 'amil_ws_login', 'amil_ws_codigo_prestador');
--   drop function if exists public.ic_amil_ws_pedido(text);
--   alter table public.ic_porto_ws_consultas drop column if exists operadora;
