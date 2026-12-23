-- 80: elegibilidade REAL da Porto pelo webservice TISS 4.01.00 (23/12/2026).
--
-- O que faz:
--   1. ic_porto_ws_pedido(carteira): monta o envelope SOAP do pedido de
--      elegibilidade (login 00019172_WS, senha em MD5 lida do cofre, hash MD5
--      dos textos do pedido, como manda o padrão TISS). Só a service role
--      executa; o envelope nunca é gravado.
--   2. ic_porto_ws_consultas: registro de cada consulta (final da carteirinha,
--      resultado, motivo, tempo). Sem nome, sem carteirinha inteira.
--   3. crm_ia_config.porto_ws_ligado = 'false' (chave de liga/desliga). Com
--      'true', a ferramenta conferir_convenio do teste da Jully (só nos números
--      de agenda_teste_numeros) passa a consultar a Porto de verdade. As demais
--      operadoras seguem simuladas.
--
-- Pré-requisito: segredo 'ic_porto_ws_senha' no cofre (gravado em 23/12).
-- Testado em 23/12 na produção da Porto: carteirinha fictícia -> N/1013,
-- paciente real -> S (elegível), ~5 s.
-- Idempotente. ROLLBACK no fim.

create or replace function public.ic_porto_ws_pedido(p_carteira text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_senha text;
  v_cart text := regexp_replace(coalesce(p_carteira, ''), '\D', '', 'g');
  v_agora timestamp := now() at time zone 'America/Sao_Paulo';
  v_corpo text;
  v_hash text;
begin
  if length(v_cart) < 6 or length(v_cart) > 20 then
    raise exception 'carteira_invalida';
  end if;
  select decrypted_secret into v_senha from vault.decrypted_secrets where name = 'ic_porto_ws_senha' limit 1;
  if v_senha is null or length(v_senha) < 4 then
    raise exception 'senha_ausente';
  end if;

  v_corpo :=
    '<ans:cabecalho><ans:identificacaoTransacao>'
    || '<ans:tipoTransacao>VERIFICA_ELEGIBILIDADE</ans:tipoTransacao>'
    -- sequencial: no máximo 12 dígitos (a Porto recusa mais que isso)
    || '<ans:sequencialTransacao>' || to_char(v_agora, 'MMDDHH24MISS') || lpad((floor(random() * 100))::int::text, 2, '0') || '</ans:sequencialTransacao>'
    || '<ans:dataRegistroTransacao>' || to_char(v_agora, 'YYYY-MM-DD') || '</ans:dataRegistroTransacao>'
    || '<ans:horaRegistroTransacao>' || to_char(v_agora, 'HH24:MI:SS') || '</ans:horaRegistroTransacao>'
    || '</ans:identificacaoTransacao>'
    || '<ans:origem><ans:identificacaoPrestador><ans:codigoPrestadorNaOperadora>00019172</ans:codigoPrestadorNaOperadora></ans:identificacaoPrestador></ans:origem>'
    || '<ans:destino><ans:registroANS>000582</ans:registroANS></ans:destino>'
    || '<ans:Padrao>4.01.00</ans:Padrao>'
    || '<ans:loginSenhaPrestador><ans:loginPrestador>00019172_WS</ans:loginPrestador><ans:senhaPrestador>' || md5(v_senha) || '</ans:senhaPrestador></ans:loginSenhaPrestador>'
    || '</ans:cabecalho>'
    || '<ans:pedidoElegibilidade><ans:dadosPrestador><ans:codigoPrestadorNaOperadora>00019172</ans:codigoPrestadorNaOperadora></ans:dadosPrestador>'
    || '<ans:numeroCarteira>' || v_cart || '</ans:numeroCarteira></ans:pedidoElegibilidade>';

  v_hash := md5(array_to_string(
    xpath('//text()', ('<r xmlns:ans="http://www.ans.gov.br/padroes/tiss/schemas">' || v_corpo || '</r>')::xml)::text[], ''));

  return '<?xml version="1.0" encoding="utf-8"?>'
    || '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ans="http://www.ans.gov.br/padroes/tiss/schemas">'
    || '<soap:Body><ans:pedidoElegibilidadeWS>' || v_corpo || '<ans:hash>' || v_hash || '</ans:hash>'
    || '</ans:pedidoElegibilidadeWS></soap:Body></soap:Envelope>';
end;
$$;

revoke all on function public.ic_porto_ws_pedido(text) from public, anon, authenticated;
grant execute on function public.ic_porto_ws_pedido(text) to service_role;

create table if not exists public.ic_porto_ws_consultas (
  id bigint generated always as identity primary key,
  em timestamptz not null default now(),
  origem text not null,                 -- ex.: 'agenda_teste:5511972663460'
  carteirinha_final text not null default '',
  resultado text not null,              -- ativo | inativo | dados_incompletos | portal_indisponivel
  resposta text,                        -- S | N | null (falha técnica)
  glosa text,                           -- código e descrição do motivo da negativa
  ms integer,
  erro text
);
comment on table public.ic_porto_ws_consultas is 'IC (SQL 80): cada consulta de elegibilidade feita no webservice da Porto. Sem nome e sem carteirinha inteira.';
alter table public.ic_porto_ws_consultas enable row level security;
revoke all on public.ic_porto_ws_consultas from anon, authenticated;
grant select, insert on public.ic_porto_ws_consultas to service_role;
grant usage on sequence public.ic_porto_ws_consultas_id_seq to service_role;

insert into public.crm_ia_config (chave, valor, descricao)
values ('porto_ws_ligado', 'false', 'SQL 80: true = conferir_convenio do teste da Jully consulta a Porto de verdade (webservice TISS)')
on conflict (chave) do nothing;

-- Conferência:
--   select chave, valor from public.crm_ia_config where chave = 'porto_ws_ligado';
--   select length(public.ic_porto_ws_pedido('00000000000000000')) > 0;  -- como service role
-- Ligar no teste:
--   update public.crm_ia_config set valor = 'true' where chave = 'porto_ws_ligado';

-- ROLLBACK
--   update public.crm_ia_config set valor = 'false' where chave = 'porto_ws_ligado';
--   (ou, para remover tudo:)
--   delete from public.crm_ia_config where chave = 'porto_ws_ligado';
--   drop table if exists public.ic_porto_ws_consultas;
--   drop function if exists public.ic_porto_ws_pedido(text);
