-- 65 Totem de check-in: base no banco (pedido do Fabio, 14/12/2026)
--
-- O que faz (tudo novo, prefixo ic_totem_; não altera tabela nem função existente):
--   1. Chaves no cofre (Vault): uma para CRIPTOGRAFAR o CPF e outra para gerar o
--      CÓDIGO de busca do CPF. Nascem sozinhas, nunca aparecem em texto.
--   2. Exportações da agenda (Support Clinic e, depois, Clínica nas Nuvens):
--      ic_totem_exportacoes / ic_totem_pacientes / ic_totem_agendamentos.
--      Fica a exportação atual + as 2 anteriores de cada origem; as mais velhas
--      são apagadas sozinhas (check-ins e históricos NÃO são apagados).
--   3. CPF: guardado CRIPTOGRAFADO (pgp_sym_encrypt) + código HMAC para busca.
--      Nunca fica em texto aberto em tabela.
--   4. Aparelhos (totens e tablets) com senha própria (só o hash fica no banco),
--      sinal de vida, versão, fila pendente e último erro.
--   5. Check-ins: idempotentes pelo id gerado no aparelho (fila offline não
--      duplica) e um por paciente por dia (totem + recepção não duplicam).
--   6. Eventos (queda, volta, erro, duplicado, agenda atrasada, alerta) e
--      avaliação automática a cada minuto (pg_cron): 5 min sem sinal no horário
--      da clínica = queda.
--   7. Status público SEM dado de paciente (para o Claude Duet vigiar).
--   8. Recepção (usuário logado no CRM): lista do dia, check-in manual, mudar
--      status, ver CPF (cada vez fica registrado) e ajustar cadastro (com
--      histórico antes/depois e correção que vale nas próximas exportações).
--
-- Quem chama o quê:
--   service_role (funções Edge ic-totem e ic-supportclinic): importar, agenda do
--     aparelho, check-in do aparelho, sinal, status.
--   authenticated (CRM logado, usuário ativo): funções ic_totem_recepcao_*.
--   anon: nada.
--
-- ⚠️ LGPD: a importação do totem guarda TODOS os pacientes com consulta (não só
-- os que são card do CRM, como no SQL 58), porque o totem precisa achar
-- qualquer paciente do dia. Só nome, telefone, convênio e CPF criptografado.
--
-- Idempotente. Só aditivo. Depende de: 14 (ic_usuario_atual), pgcrypto,
-- supabase_vault, pg_cron. ROLLBACK no fim do arquivo.

begin;

-- ---------------------------------------------------------------------------
-- 1. Chaves no cofre
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'ic_totem_cpf_cifra') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ic_totem_cpf_cifra',
      'IC totem: chave para criptografar CPF (SQL 65). Não apagar: sem ela os CPFs não abrem.');
  end if;
  if not exists (select 1 from vault.secrets where name = 'ic_totem_cpf_busca') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ic_totem_cpf_busca',
      'IC totem: chave do código de busca do CPF (HMAC) (SQL 65).');
  end if;
end $$;

create or replace function public.ic_totem_segredo(p_nome text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = p_nome limit 1;
$$;
revoke all on function public.ic_totem_segredo(text) from public, anon, authenticated;

-- CPF só dígitos e válido (reaproveita a regra do SQL 23 quando existir).
create or replace function public.ic_totem_cpf_limpo(p text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
  s int; r int; i int; n int;
begin
  if length(d) <> 11 or d ~ '^(\d)\1{10}$' then
    return null;
  end if;
  foreach n in array array[9, 10] loop
    s := 0;
    for i in 1..n loop
      s := s + substr(d, i, 1)::int * (n + 2 - i);
    end loop;
    r := (s * 10) % 11;
    if r = 10 then r := 0; end if;
    if r <> substr(d, n + 1, 1)::int then
      return null;
    end if;
  end loop;
  return d;
end;
$$;

create or replace function public.ic_totem_cpf_cifrar(p_cpf text)
returns bytea
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  d text := public.ic_totem_cpf_limpo(p_cpf);
  k text;
begin
  if d is null then return null; end if;
  k := public.ic_totem_segredo('ic_totem_cpf_cifra');
  if k is null then raise exception 'chave ic_totem_cpf_cifra ausente no cofre'; end if;
  return extensions.pgp_sym_encrypt(d, k, 'cipher-algo=aes256');
end;
$$;

create or replace function public.ic_totem_cpf_codigo(p_cpf text)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  d text := public.ic_totem_cpf_limpo(p_cpf);
  k text;
begin
  if d is null then return null; end if;
  k := public.ic_totem_segredo('ic_totem_cpf_busca');
  if k is null then raise exception 'chave ic_totem_cpf_busca ausente no cofre'; end if;
  return encode(extensions.hmac(d, k, 'sha256'), 'hex');
end;
$$;

create or replace function public.ic_totem_cpf_abrir(p bytea)
returns text
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if p is null then return null; end if;
  return extensions.pgp_sym_decrypt(p, public.ic_totem_segredo('ic_totem_cpf_cifra'));
end;
$$;

revoke all on function public.ic_totem_cpf_cifrar(text) from public, anon, authenticated;
revoke all on function public.ic_totem_cpf_codigo(text) from public, anon, authenticated;
revoke all on function public.ic_totem_cpf_abrir(bytea) from public, anon, authenticated;

-- Nome mascarado igual ao protótipo: duas primeiras letras de cada parte.
create or replace function public.ic_totem_mascara(p text)
returns text
language sql
immutable
as $$
  select string_agg(case when length(w) <= 2 then w else left(w, 2) || repeat('*', length(w) - 2) end, ' ' order by i)
  from unnest(regexp_split_to_array(btrim(coalesce(p, '')), '\s+')) with ordinality as t(w, i)
  where w <> '';
$$;

-- Horário de funcionamento (Brasília): seg-qui 7h30-19h, sex 7h30-18h.
create or replace function public.ic_totem_em_horario(p timestamptz default now())
returns boolean
language sql
stable
as $$
  with l as (select (p at time zone 'America/Sao_Paulo') as t)
  select case extract(isodow from t)::int
           when 1 then t::time between '07:30' and '19:00'
           when 2 then t::time between '07:30' and '19:00'
           when 3 then t::time between '07:30' and '19:00'
           when 4 then t::time between '07:30' and '19:00'
           when 5 then t::time between '07:30' and '18:00'
           else false end
  from l;
$$;

create or replace function public.ic_totem_hoje()
returns date
language sql
stable
as $$ select (now() at time zone 'America/Sao_Paulo')::date; $$;

-- ---------------------------------------------------------------------------
-- 2. Exportações da agenda
-- ---------------------------------------------------------------------------
create table if not exists public.ic_totem_exportacoes (
  id                 uuid primary key default gen_random_uuid(),
  origem             text not null check (origem in ('support_clinic', 'clinica_nas_nuvens')),
  motivo             text not null check (motivo in ('noite', 'encaixe', 'manual', 'teste')),
  status             text not null default 'ok' check (status in ('ok', 'falha')),
  qtd_pacientes      int not null default 0,
  qtd_agendamentos   int not null default 0,
  periodo_inicio     date,
  periodo_fim        date,
  erro               text,
  criada_em          timestamptz not null default now()
);
create index if not exists ic_totem_exportacoes_origem_idx on public.ic_totem_exportacoes (origem, criada_em desc);

create table if not exists public.ic_totem_pacientes (
  id               uuid primary key default gen_random_uuid(),
  exportacao_id    uuid not null references public.ic_totem_exportacoes (id) on delete cascade,
  chave            text not null,          -- origem:codigo do paciente na origem (estável entre exportações)
  nome             text not null,
  telefone         text,
  convenio         text,
  cpf_cifrado      bytea,
  cpf_codigo       text,
  unique (exportacao_id, chave)
);
create index if not exists ic_totem_pacientes_cpf_idx on public.ic_totem_pacientes (cpf_codigo);
create index if not exists ic_totem_pacientes_chave_idx on public.ic_totem_pacientes (chave);

create table if not exists public.ic_totem_agendamentos (
  id               uuid primary key default gen_random_uuid(),
  exportacao_id    uuid not null references public.ic_totem_exportacoes (id) on delete cascade,
  paciente_id      uuid not null references public.ic_totem_pacientes (id) on delete cascade,
  codigo           text,
  inicio           timestamptz not null,
  fim              timestamptz,
  profissional     text,
  especialidade    text,
  marca            text,
  convenio         text,
  status           text
);
create index if not exists ic_totem_agendamentos_dia_idx on public.ic_totem_agendamentos (exportacao_id, inicio);

-- Correções feitas pela recepção: valem nas próximas exportações até a origem
-- ser corrigida.
create table if not exists public.ic_totem_correcoes (
  chave            text primary key,
  cpf_cifrado      bytea,
  cpf_codigo       text,
  telefone         text,
  corrigido_por    text,
  corrigido_em     timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 3. Aparelhos, check-ins, eventos, históricos
-- ---------------------------------------------------------------------------
create table if not exists public.ic_totem_aparelhos (
  id               uuid primary key default gen_random_uuid(),
  nome             text not null unique,
  tipo             text not null check (tipo in ('totem', 'tablet')),
  senha_hash       text not null,
  ativo            boolean not null default true,
  ultimo_sinal     timestamptz,
  versao           text,
  fila_pendente    int not null default 0,
  agenda_de        timestamptz,             -- de quando é a agenda que o aparelho tem
  ultimo_erro      text,
  ultimo_erro_em   timestamptz,
  criado_em        timestamptz not null default now()
);

create table if not exists public.ic_totem_checkins (
  id               uuid primary key,        -- gerado no aparelho: reenvio da fila não duplica
  dia              date not null,
  chave            text not null,
  nome_curto       text,
  via              text not null check (via in ('totem', 'recepcao')),
  aparelho_id      uuid references public.ic_totem_aparelhos (id) on delete set null,
  usuario          text,
  feito_em         timestamptz not null,
  recebido_em      timestamptz not null default now(),
  offline          boolean not null default false,
  status           text not null default 'checkin' check (status in ('checkin', 'token_pendente', 'liberado', 'em_consulta')),
  status_em        timestamptz not null default now(),
  unique (dia, chave)
);

create table if not exists public.ic_totem_eventos (
  id               bigserial primary key,
  tipo             text not null,           -- queda, volta, erro, duplicado, agenda_atrasada, agenda_ok, aviso_totem
  aparelho_id      uuid references public.ic_totem_aparelhos (id) on delete set null,
  detalhe          jsonb not null default '{}'::jsonb,
  aberto           boolean not null default false,  -- queda/agenda_atrasada ainda sem solução
  criado_em        timestamptz not null default now(),
  fechado_em       timestamptz
);
create index if not exists ic_totem_eventos_idx on public.ic_totem_eventos (criado_em desc);
create index if not exists ic_totem_eventos_abertos_idx on public.ic_totem_eventos (tipo, aparelho_id) where aberto;

create table if not exists public.ic_totem_cpf_acessos (
  id               bigserial primary key,
  chave            text not null,
  usuario          text not null,
  motivo           text,
  em               timestamptz not null default now()
);

create table if not exists public.ic_totem_cadastro_hist (
  id               bigserial primary key,
  chave            text not null,
  usuario          text not null,
  antes            jsonb,                   -- CPF só mascarado
  depois           jsonb,
  em               timestamptz not null default now()
);

-- RLS fechada: tudo passa pelas funções.
do $$
declare t text;
begin
  foreach t in array array['ic_totem_exportacoes','ic_totem_pacientes','ic_totem_agendamentos',
    'ic_totem_correcoes','ic_totem_aparelhos','ic_totem_checkins','ic_totem_eventos',
    'ic_totem_cpf_acessos','ic_totem_cadastro_hist'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on sequence public.ic_totem_eventos_id_seq, public.ic_totem_cpf_acessos_id_seq,
  public.ic_totem_cadastro_hist_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- 4. Importar exportação (service_role)
--    p = {origem, motivo, periodo_inicio, periodo_fim,
--         pacientes:[{codigo,nome,telefone,convenio,cpf}],
--         agendamentos:[{codigo,paciente_codigo,inicio,fim,profissional,especialidade,marca,convenio,status}]}
--    inicio/fim em ISO com fuso (ex.: 2026-12-15T09:00:00-03:00).
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_importar(p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_origem text := p->>'origem';
  v_exp uuid;
  v_pac jsonb;
  v_ag jsonb;
  v_pid uuid;
  v_chave text;
  v_cpf text;
  v_cor public.ic_totem_correcoes;
  v_np int := 0;
  v_na int := 0;
  v_sem_cpf int := 0;
  v_ignorados int := 0;
  v_apagadas int := 0;
begin
  if v_origem not in ('support_clinic', 'clinica_nas_nuvens') then
    raise exception 'origem inválida' using errcode = '22023';
  end if;
  if jsonb_typeof(p->'pacientes') <> 'array' or jsonb_typeof(p->'agendamentos') <> 'array' then
    raise exception 'pacientes e agendamentos precisam ser listas' using errcode = '22023';
  end if;

  insert into public.ic_totem_exportacoes (origem, motivo, periodo_inicio, periodo_fim, status)
  values (v_origem, coalesce(p->>'motivo', 'manual'), (p->>'periodo_inicio')::date, (p->>'periodo_fim')::date, 'ok')
  returning id into v_exp;

  for v_pac in select * from jsonb_array_elements(p->'pacientes') loop
    if coalesce(btrim(v_pac->>'codigo'), '') = '' or coalesce(btrim(v_pac->>'nome'), '') = '' then
      v_ignorados := v_ignorados + 1;
      continue;
    end if;
    v_chave := v_origem || ':' || btrim(v_pac->>'codigo');
    select * into v_cor from public.ic_totem_correcoes where chave = v_chave;
    v_cpf := public.ic_totem_cpf_limpo(v_pac->>'cpf');
    insert into public.ic_totem_pacientes (exportacao_id, chave, nome, telefone, convenio, cpf_cifrado, cpf_codigo)
    values (v_exp, v_chave, left(btrim(v_pac->>'nome'), 200),
            coalesce(v_cor.telefone, nullif(regexp_replace(coalesce(v_pac->>'telefone', ''), '\D', '', 'g'), '')),
            nullif(btrim(v_pac->>'convenio'), ''),
            coalesce(v_cor.cpf_cifrado, public.ic_totem_cpf_cifrar(v_cpf)),
            coalesce(v_cor.cpf_codigo, public.ic_totem_cpf_codigo(v_cpf)))
    on conflict (exportacao_id, chave) do nothing;
    v_np := v_np + 1;
    if v_cor.cpf_codigo is null and v_cpf is null then v_sem_cpf := v_sem_cpf + 1; end if;
  end loop;

  for v_ag in select * from jsonb_array_elements(p->'agendamentos') loop
    select id into v_pid from public.ic_totem_pacientes
     where exportacao_id = v_exp and chave = v_origem || ':' || btrim(coalesce(v_ag->>'paciente_codigo', ''));
    if v_pid is null or nullif(v_ag->>'inicio', '') is null then
      v_ignorados := v_ignorados + 1;
      continue;
    end if;
    insert into public.ic_totem_agendamentos (exportacao_id, paciente_id, codigo, inicio, fim, profissional, especialidade, marca, convenio, status)
    values (v_exp, v_pid, v_ag->>'codigo', (v_ag->>'inicio')::timestamptz, nullif(v_ag->>'fim', '')::timestamptz,
            v_ag->>'profissional', v_ag->>'especialidade', v_ag->>'marca', v_ag->>'convenio', v_ag->>'status');
    v_na := v_na + 1;
  end loop;

  update public.ic_totem_exportacoes set qtd_pacientes = v_np, qtd_agendamentos = v_na where id = v_exp;

  -- Fica a atual + as 2 anteriores (só as que deram certo contam).
  with velhas as (
    select id from public.ic_totem_exportacoes
     where origem = v_origem and status = 'ok'
     order by criada_em desc offset 3
  )
  delete from public.ic_totem_exportacoes e using velhas v where e.id = v.id;
  get diagnostics v_apagadas = row_count;
  delete from public.ic_totem_exportacoes where status = 'falha' and criada_em < now() - interval '7 days';

  -- Agenda chegou: fecha o alerta de agenda atrasada, se houver.
  update public.ic_totem_eventos set aberto = false, fechado_em = now()
   where tipo = 'agenda_atrasada' and aberto;

  return jsonb_build_object('exportacao_id', v_exp, 'pacientes', v_np, 'agendamentos', v_na,
                            'sem_cpf', v_sem_cpf, 'ignorados', v_ignorados, 'exportacoes_apagadas', v_apagadas);
end;
$$;
revoke all on function public.ic_totem_importar(jsonb) from public, anon, authenticated;

create or replace function public.ic_totem_registrar_falha_exportacao(p_origem text, p_motivo text, p_erro text)
returns void
language sql
volatile
security definer
set search_path = public
as $$
  insert into public.ic_totem_exportacoes (origem, motivo, status, erro)
  values (p_origem, coalesce(p_motivo, 'manual'), 'falha', left(coalesce(p_erro, ''), 2000));
$$;
revoke all on function public.ic_totem_registrar_falha_exportacao(text, text, text) from public, anon, authenticated;

-- Exportação mais recente que deu certo, por origem.
create or replace view public.ic_totem_exportacao_atual
with (security_invoker = true) as
select distinct on (origem) id, origem, criada_em
from public.ic_totem_exportacoes
where status = 'ok'
order by origem, criada_em desc;
revoke all on public.ic_totem_exportacao_atual from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Aparelhos
-- ---------------------------------------------------------------------------
-- Cria/renova um aparelho e devolve a senha UMA vez (só o hash fica). Admin.
create or replace function public.ic_totem_aparelho_definir(p_nome text, p_tipo text)
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_senha text := encode(extensions.gen_random_bytes(24), 'hex');
  v_eu public.users;
begin
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    v_eu := public.ic_usuario_atual();
    if v_eu.id is null or not public.ic_eh_admin() then
      raise exception 'só Administrador' using errcode = '42501';
    end if;
  end if;
  if coalesce(btrim(p_nome), '') = '' or p_tipo not in ('totem', 'tablet') then
    raise exception 'nome e tipo (totem/tablet) obrigatórios' using errcode = '22023';
  end if;
  insert into public.ic_totem_aparelhos (nome, tipo, senha_hash)
  values (btrim(p_nome), p_tipo, encode(extensions.digest(v_senha, 'sha256'), 'hex'))
  on conflict (nome) do update set senha_hash = excluded.senha_hash, tipo = excluded.tipo, ativo = true;
  return v_senha;
end;
$$;
revoke all on function public.ic_totem_aparelho_definir(text, text) from public, anon;
grant execute on function public.ic_totem_aparelho_definir(text, text) to authenticated, service_role;

create or replace function public.ic_totem_aparelho_por_senha(p_senha text)
returns public.ic_totem_aparelhos
language sql
stable
security definer
set search_path = public, extensions
as $$
  select * from public.ic_totem_aparelhos
   where ativo and senha_hash = encode(extensions.digest(coalesce(p_senha, ''), 'sha256'), 'hex')
   limit 1;
$$;
revoke all on function public.ic_totem_aparelho_por_senha(text) from public, anon, authenticated;

-- Sinal de vida (service_role, chamado pela função Edge com a senha do aparelho).
create or replace function public.ic_totem_sinal(p_senha text, p_info jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  a public.ic_totem_aparelhos := public.ic_totem_aparelho_por_senha(p_senha);
begin
  if a.id is null then
    raise exception 'aparelho não autorizado' using errcode = '42501';
  end if;
  update public.ic_totem_aparelhos
     set ultimo_sinal = now(),
         versao = coalesce(left(p_info->>'versao', 40), versao),
         fila_pendente = greatest(coalesce((p_info->>'fila')::int, 0), 0),
         agenda_de = coalesce((p_info->>'agenda_de')::timestamptz, agenda_de),
         ultimo_erro = coalesce(left(p_info->>'erro', 500), ultimo_erro),
         ultimo_erro_em = case when p_info ? 'erro' then now() else ultimo_erro_em end
   where id = a.id;
  if p_info ? 'erro' then
    insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe)
    values ('erro', a.id, jsonb_build_object('erro', left(p_info->>'erro', 500)));
  end if;
  return jsonb_build_object('ok', true, 'agora', now());
end;
$$;
revoke all on function public.ic_totem_sinal(text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Agenda do dia para o aparelho (service_role).
--    Devolve CPF ABERTO só para a função Edge, que transforma em código do dia
--    (PBKDF2 com sal do dia) antes de mandar ao aparelho. O aparelho nunca
--    recebe o CPF.
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_agenda_dia(p_senha text, p_dia date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  a public.ic_totem_aparelhos := public.ic_totem_aparelho_por_senha(p_senha);
  d date := coalesce(p_dia, public.ic_totem_hoje());
  v jsonb;
begin
  if a.id is null then
    raise exception 'aparelho não autorizado' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x order by x->>'primeira'), '[]'::jsonb) into v
  from (
    select jsonb_build_object(
      'chave', pa.chave,
      'cpf', public.ic_totem_cpf_abrir(pa.cpf_cifrado),
      'nome_mascarado', public.ic_totem_mascara(pa.nome),
      'primeiro_nome', initcap(split_part(btrim(pa.nome), ' ', 1)),
      'convenio', pa.convenio,
      'primeira', min(ag.inicio),
      'consultas', jsonb_agg(jsonb_build_object(
         'hora', to_char(ag.inicio at time zone 'America/Sao_Paulo', 'HH24:MI'),
         'especialidade', ag.especialidade, 'marca', ag.marca, 'profissional', ag.profissional)
         order by ag.inicio),
      'checkin', (select c.status from public.ic_totem_checkins c where c.dia = d and c.chave = pa.chave)
    ) as x
    from public.ic_totem_exportacao_atual e
    join public.ic_totem_pacientes pa on pa.exportacao_id = e.id
    join public.ic_totem_agendamentos ag on ag.paciente_id = pa.id
    where (ag.inicio at time zone 'America/Sao_Paulo')::date = d
      and coalesce(lower(ag.status), '') not in ('cancelado', 'desmarcado', 'reagendado')
    group by pa.id, pa.chave, pa.cpf_cifrado, pa.nome, pa.convenio
  ) s;
  return jsonb_build_object(
    'dia', d,
    'agenda_de', (select max(criada_em) from public.ic_totem_exportacao_atual),
    'pacientes', v);
end;
$$;
revoke all on function public.ic_totem_agenda_dia(text, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Check-in vindo do aparelho (lote da fila; service_role)
--    p_lote = [{id, chave, nome_curto, feito_em, offline}]
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_checkin_lote(p_senha text, p_lote jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  a public.ic_totem_aparelhos := public.ic_totem_aparelho_por_senha(p_senha);
  c jsonb;
  v_id uuid;
  v_feito timestamptz;
  v_dia date;
  v_res jsonb := '[]'::jsonb;
  v_existe public.ic_totem_checkins;
begin
  if a.id is null then
    raise exception 'aparelho não autorizado' using errcode = '42501';
  end if;
  if jsonb_typeof(p_lote) <> 'array' or jsonb_array_length(p_lote) > 500 then
    raise exception 'lote inválido' using errcode = '22023';
  end if;
  for c in select * from jsonb_array_elements(p_lote) loop
    v_id := (c->>'id')::uuid;
    -- hora do aparelho, mas nunca no futuro nem mais de 2 dias atrás
    v_feito := least(greatest(coalesce((c->>'feito_em')::timestamptz, now()), now() - interval '2 days'), now());
    v_dia := (v_feito at time zone 'America/Sao_Paulo')::date;
    if exists (select 1 from public.ic_totem_checkins where id = v_id) then
      v_res := v_res || jsonb_build_object('id', v_id, 'resultado', 'ja_recebido');
      continue;
    end if;
    select * into v_existe from public.ic_totem_checkins where dia = v_dia and chave = c->>'chave';
    if v_existe.id is not null then
      insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe)
      values ('duplicado', a.id, jsonb_build_object('id', v_id, 'chave', c->>'chave', 'ja_feito_via', v_existe.via));
      v_res := v_res || jsonb_build_object('id', v_id, 'resultado', 'ja_feito', 'status', v_existe.status);
      continue;
    end if;
    insert into public.ic_totem_checkins (id, dia, chave, nome_curto, via, aparelho_id, feito_em, offline, status)
    values (v_id, v_dia, c->>'chave', left(c->>'nome_curto', 60), 'totem', a.id, v_feito,
            coalesce((c->>'offline')::boolean, false),
            case when coalesce((c->>'token')::boolean, false) then 'token_pendente' else 'liberado' end);
    v_res := v_res || jsonb_build_object('id', v_id, 'resultado', 'gravado');
  end loop;
  return jsonb_build_object('ok', true, 'itens', v_res);
end;
$$;
revoke all on function public.ic_totem_checkin_lote(text, jsonb) from public, anon, authenticated;

-- Avisos do totem para a recepção (CPF não achado, "não sou eu", sem horário).
create or replace function public.ic_totem_aviso(p_senha text, p_tipo text, p_texto text, p_chave text default null)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  a public.ic_totem_aparelhos := public.ic_totem_aparelho_por_senha(p_senha);
begin
  if a.id is null then
    raise exception 'aparelho não autorizado' using errcode = '42501';
  end if;
  if p_tipo not in ('cpf', 'naosou', 'sem') then
    raise exception 'tipo inválido' using errcode = '22023';
  end if;
  insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe, aberto)
  values ('aviso_totem', a.id, jsonb_build_object('aviso', p_tipo, 'texto', left(p_texto, 200), 'chave', p_chave), true);
end;
$$;
revoke all on function public.ic_totem_aviso(text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 8. Avaliação a cada minuto: queda / volta / agenda atrasada
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_avaliar()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  a record;
  q public.ic_totem_eventos;
  v_novas int := 0;
  v_voltas int := 0;
  v_local timestamp := now() at time zone 'America/Sao_Paulo';
begin
  for a in select * from public.ic_totem_aparelhos where ativo loop
    select * into q from public.ic_totem_eventos
     where tipo = 'queda' and aparelho_id = a.id and aberto order by criado_em desc limit 1;
    if (a.ultimo_sinal is null or a.ultimo_sinal < now() - interval '5 minutes') then
      if q.id is null and public.ic_totem_em_horario(now()) then
        insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe, aberto)
        values ('queda', a.id, jsonb_build_object(
          'aparelho', a.nome, 'sem_sinal_desde', a.ultimo_sinal,
          'motivo_provavel', 'Sem sinal há mais de 5 minutos: provável queda de internet ou energia na clínica, aparelho desligado ou aplicativo fechado.'), true);
        v_novas := v_novas + 1;
      end if;
    elsif q.id is not null then
      update public.ic_totem_eventos set aberto = false, fechado_em = now() where id = q.id;
      insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe)
      values ('volta', a.id, jsonb_build_object('aparelho', a.nome,
        'parado_min', round(extract(epoch from (now() - coalesce((q.detalhe->>'sem_sinal_desde')::timestamptz, q.criado_em))) / 60),
        'fila_pendente', a.fila_pendente));
      v_voltas := v_voltas + 1;
    end if;
  end loop;

  -- 6h em diante (dias úteis): a exportação da noite precisa ter chegado
  -- (alguma exportação ok do Support Clinic desde as 20h da véspera).
  -- Só vale quando já há totem ativo (antes disso a exportação do totem não roda).
  if exists (select 1 from public.ic_totem_aparelhos where ativo and tipo = 'totem')
     and extract(isodow from v_local) between 1 and 5 and v_local::time >= '06:00'
     and not exists (select 1 from public.ic_totem_exportacoes
                      where origem = 'support_clinic' and status = 'ok'
                        and criada_em >= ((v_local::date - 1) + time '20:00') at time zone 'America/Sao_Paulo')
     and not exists (select 1 from public.ic_totem_eventos where tipo = 'agenda_atrasada' and aberto) then
    insert into public.ic_totem_eventos (tipo, detalhe, aberto)
    values ('agenda_atrasada', jsonb_build_object(
      'ultima_ok', (select max(criada_em) from public.ic_totem_exportacoes where origem = 'support_clinic' and status = 'ok'),
      'ultima_falha', (select max(criada_em) from public.ic_totem_exportacoes where origem = 'support_clinic' and status = 'falha')), true);
  end if;

  return jsonb_build_object('quedas_novas', v_novas, 'voltas', v_voltas);
end;
$$;
revoke all on function public.ic_totem_avaliar() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 9. Status SEM dado de paciente (para a página que o Claude Duet vigia)
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with ap as (
    select a.*, (a.ultimo_sinal is not null and a.ultimo_sinal >= now() - interval '5 minutes') as online
    from public.ic_totem_aparelhos a where a.ativo
  ), prob as (
    select e.tipo, e.criado_em, e.detalhe, a.nome
    from public.ic_totem_eventos e left join public.ic_totem_aparelhos a on a.id = e.aparelho_id
    where e.aberto and e.tipo in ('queda', 'agenda_atrasada')
  )
  select jsonb_build_object(
    'situacao', case when exists (select 1 from prob) then 'falha' else 'ok' end,
    'agora', now(),
    'em_horario', public.ic_totem_em_horario(now()),
    'aparelhos', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', nome, 'tipo', tipo, 'online', online, 'ultimo_sinal', ultimo_sinal,
        'versao', versao, 'fila_pendente', fila_pendente, 'agenda_de', agenda_de,
        'ultimo_erro', case when ultimo_erro_em > now() - interval '1 hour' then ultimo_erro end) order by nome)
      from ap), '[]'::jsonb),
    'problemas', coalesce((select jsonb_agg(jsonb_build_object(
        'o_que', case tipo when 'queda' then 'Aparelho sem sinal' else 'Agenda da noite não chegou' end,
        'aparelho', nome, 'desde', criado_em,
        'motivo_provavel', detalhe->>'motivo_provavel') order by criado_em) from prob), '[]'::jsonb),
    'ultima_exportacao', (select jsonb_build_object('quando', criada_em, 'motivo', motivo,
        'pacientes', qtd_pacientes, 'agendamentos', qtd_agendamentos)
      from public.ic_totem_exportacoes where status = 'ok' order by criada_em desc limit 1),
    'checkins_hoje', (select count(*) from public.ic_totem_checkins where dia = public.ic_totem_hoje())
  );
$$;
revoke all on function public.ic_totem_status() from public, anon, authenticated;

-- Eventos de um período (para a análise de 1 h e o relatório de 2 h). Sem dado de paciente.
create or replace function public.ic_totem_eventos_periodo(p_desde timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'tipo', e.tipo, 'aparelho', a.nome, 'em', e.criado_em, 'aberto', e.aberto,
    'detalhe', e.detalhe - 'chave' - 'texto') order by e.criado_em), '[]'::jsonb)
  from public.ic_totem_eventos e left join public.ic_totem_aparelhos a on a.id = e.aparelho_id
  where e.criado_em >= p_desde and e.tipo <> 'aviso_totem';
$$;
revoke all on function public.ic_totem_eventos_periodo(timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 10. Recepção (usuário logado no CRM, ativo)
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_recepcao_usuario()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  u public.users := public.ic_usuario_atual();
begin
  if u.id is null or coalesce(u.status, 'ativo') = 'inativo' then
    raise exception 'faça login no CRM' using errcode = '42501';
  end if;
  return coalesce(u.email, u.id);
end;
$$;
revoke all on function public.ic_totem_recepcao_usuario() from public, anon, authenticated;

-- Lista do dia (sem CPF; só se tem ou não).
create or replace function public.ic_totem_recepcao_dia(p_dia date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  d date := coalesce(p_dia, public.ic_totem_hoje());
  v_user text := public.ic_totem_recepcao_usuario();
begin
  return jsonb_build_object(
    'dia', d,
    'agenda_de', (select max(criada_em) from public.ic_totem_exportacao_atual),
    'pacientes', coalesce((
      select jsonb_agg(x order by x->>'primeira') from (
        select jsonb_build_object(
          'chave', pa.chave, 'nome', pa.nome, 'telefone', pa.telefone, 'convenio', pa.convenio,
          'tem_cpf', pa.cpf_codigo is not null,
          'primeira', min(ag.inicio),
          'consultas', jsonb_agg(jsonb_build_object(
             'hora', to_char(ag.inicio at time zone 'America/Sao_Paulo', 'HH24:MI'),
             'especialidade', ag.especialidade, 'marca', ag.marca, 'profissional', ag.profissional) order by ag.inicio),
          'checkin', (select jsonb_build_object('status', c.status, 'via', c.via, 'feito_em', c.feito_em, 'offline', c.offline)
                        from public.ic_totem_checkins c where c.dia = d and c.chave = pa.chave)) as x
        from public.ic_totem_exportacao_atual e
        join public.ic_totem_pacientes pa on pa.exportacao_id = e.id
        join public.ic_totem_agendamentos ag on ag.paciente_id = pa.id
        where (ag.inicio at time zone 'America/Sao_Paulo')::date = d
          and coalesce(lower(ag.status), '') not in ('cancelado', 'desmarcado', 'reagendado')
        group by pa.id) s), '[]'::jsonb),
    'avisos', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'em', e.criado_em,
        'aviso', e.detalhe->>'aviso', 'texto', e.detalhe->>'texto', 'chave', e.detalhe->>'chave') order by e.criado_em desc)
      from public.ic_totem_eventos e where e.tipo = 'aviso_totem' and e.aberto
        and (e.criado_em at time zone 'America/Sao_Paulo')::date = d), '[]'::jsonb),
    'aparelhos', (select public.ic_totem_status()->'aparelhos'));
end;
$$;
revoke all on function public.ic_totem_recepcao_dia(date) from public, anon;
grant execute on function public.ic_totem_recepcao_dia(date) to authenticated;

-- Check-in pela recepção ou mudança de status.
create or replace function public.ic_totem_recepcao_status(p_chave text, p_status text, p_id uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user text := public.ic_totem_recepcao_usuario();
  d date := public.ic_totem_hoje();
  c public.ic_totem_checkins;
begin
  if p_status not in ('checkin', 'token_pendente', 'liberado', 'em_consulta') then
    raise exception 'status inválido' using errcode = '22023';
  end if;
  select * into c from public.ic_totem_checkins where dia = d and chave = p_chave;
  if c.id is null then
    insert into public.ic_totem_checkins (id, dia, chave, via, usuario, feito_em, status)
    values (coalesce(p_id, gen_random_uuid()), d, p_chave, 'recepcao', v_user, now(), p_status)
    returning * into c;
  else
    update public.ic_totem_checkins set status = p_status, status_em = now() where id = c.id returning * into c;
  end if;
  return to_jsonb(c) - 'aparelho_id';
end;
$$;
revoke all on function public.ic_totem_recepcao_status(text, text, uuid) from public, anon;
grant execute on function public.ic_totem_recepcao_status(text, text, uuid) to authenticated;

create or replace function public.ic_totem_recepcao_aviso_resolver(p_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare v_user text := public.ic_totem_recepcao_usuario();
begin
  update public.ic_totem_eventos
     set aberto = false, fechado_em = now(), detalhe = detalhe || jsonb_build_object('resolvido_por', v_user)
   where id = p_id and tipo = 'aviso_totem';
end;
$$;
revoke all on function public.ic_totem_recepcao_aviso_resolver(bigint) from public, anon;
grant execute on function public.ic_totem_recepcao_aviso_resolver(bigint) to authenticated;

-- Ver o CPF (cada consulta fica registrada).
create or replace function public.ic_totem_recepcao_ver_cpf(p_chave text, p_motivo text default null)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user text := public.ic_totem_recepcao_usuario();
  v bytea;
begin
  select coalesce(co.cpf_cifrado, pa.cpf_cifrado) into v
    from public.ic_totem_exportacao_atual e
    join public.ic_totem_pacientes pa on pa.exportacao_id = e.id and pa.chave = p_chave
    left join public.ic_totem_correcoes co on co.chave = p_chave
   limit 1;
  insert into public.ic_totem_cpf_acessos (chave, usuario, motivo) values (p_chave, v_user, left(p_motivo, 200));
  return public.ic_totem_cpf_abrir(v);
end;
$$;
revoke all on function public.ic_totem_recepcao_ver_cpf(text, text) from public, anon;
grant execute on function public.ic_totem_recepcao_ver_cpf(text, text) to authenticated;

-- Ajustar cadastro (CPF e/ou telefone). Vale agora e nas próximas exportações.
create or replace function public.ic_totem_recepcao_ajustar(p_chave text, p_cpf text, p_telefone text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_user text := public.ic_totem_recepcao_usuario();
  v_cpf text := public.ic_totem_cpf_limpo(p_cpf);
  v_tel text := nullif(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'), '');
  v_cod text;
  v_cif bytea;
  pa public.ic_totem_pacientes;
  v_dono text;
begin
  if p_cpf is not null and btrim(p_cpf) <> '' and v_cpf is null then
    raise exception 'CPF inválido. Confira os números.' using errcode = '22023';
  end if;
  if v_tel is not null and length(v_tel) < 10 then
    raise exception 'Telefone incompleto.' using errcode = '22023';
  end if;
  select p.* into pa from public.ic_totem_exportacao_atual e
    join public.ic_totem_pacientes p on p.exportacao_id = e.id and p.chave = p_chave limit 1;
  if pa.id is null then
    raise exception 'paciente não encontrado na agenda atual' using errcode = 'P0002';
  end if;
  if v_cpf is not null then
    v_cod := public.ic_totem_cpf_codigo(v_cpf);
    select p.chave into v_dono from public.ic_totem_exportacao_atual e
      join public.ic_totem_pacientes p on p.exportacao_id = e.id
     where p.cpf_codigo = v_cod and p.chave <> p_chave limit 1;
    if v_dono is not null then
      raise exception 'Esse CPF já está no cadastro de outro paciente.' using errcode = '23505';
    end if;
    v_cif := public.ic_totem_cpf_cifrar(v_cpf);
  end if;

  insert into public.ic_totem_correcoes (chave, cpf_cifrado, cpf_codigo, telefone, corrigido_por)
  values (p_chave, v_cif, v_cod, v_tel, v_user)
  on conflict (chave) do update set
    cpf_cifrado = coalesce(excluded.cpf_cifrado, ic_totem_correcoes.cpf_cifrado),
    cpf_codigo  = coalesce(excluded.cpf_codigo, ic_totem_correcoes.cpf_codigo),
    telefone    = coalesce(excluded.telefone, ic_totem_correcoes.telefone),
    corrigido_por = excluded.corrigido_por, corrigido_em = now();

  update public.ic_totem_pacientes p set
    cpf_cifrado = coalesce(v_cif, p.cpf_cifrado),
    cpf_codigo  = coalesce(v_cod, p.cpf_codigo),
    telefone    = coalesce(v_tel, p.telefone)
   where p.chave = p_chave
     and p.exportacao_id in (select id from public.ic_totem_exportacao_atual);

  insert into public.ic_totem_cadastro_hist (chave, usuario, antes, depois)
  values (p_chave, v_user,
    jsonb_build_object('tinha_cpf', pa.cpf_codigo is not null, 'telefone_final', right(pa.telefone, 4)),
    jsonb_build_object('cpf_final', case when v_cpf is not null then right(v_cpf, 2) end,
                       'telefone_final', right(coalesce(v_tel, pa.telefone), 4)));

  update public.ic_totem_eventos set aberto = false, fechado_em = now()
   where tipo = 'aviso_totem' and aberto and detalhe->>'chave' = p_chave;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.ic_totem_recepcao_ajustar(text, text, text) from public, anon;
grant execute on function public.ic_totem_recepcao_ajustar(text, text, text) to authenticated;

-- Buscar pelo CPF digitado na recepção (sem mostrar o CPF de ninguém).
create or replace function public.ic_totem_recepcao_buscar_cpf(p_cpf text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user text := public.ic_totem_recepcao_usuario();
  v_cod text := public.ic_totem_cpf_codigo(p_cpf);
begin
  if v_cod is null then return null; end if;
  return (select p.chave from public.ic_totem_exportacao_atual e
            join public.ic_totem_pacientes p on p.exportacao_id = e.id
           where p.cpf_codigo = v_cod limit 1);
end;
$$;
revoke all on function public.ic_totem_recepcao_buscar_cpf(text) from public, anon;
grant execute on function public.ic_totem_recepcao_buscar_cpf(text) to authenticated;

-- Convênios que exigem token na recepção (lista separada por vírgula; o IC preenche).
insert into public.crm_ia_config (chave, valor, descricao)
values ('totem_convenios_token', '',
        'Totem (SQL 65): convênios que exigem token do portal na recepção, separados por vírgula (ex.: Amil,Porto Seguro).')
on conflict (chave) do nothing;

-- ---------------------------------------------------------------------------
-- 11. Agendamento: avaliação a cada minuto
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from cron.job where jobname = 'ic_totem_avaliar') then
    perform cron.unschedule('ic_totem_avaliar');
  end if;
  perform cron.schedule('ic_totem_avaliar', '* * * * *', 'select public.ic_totem_avaliar();');
end $$;

commit;

-- Conferência
-- select public.ic_totem_status();
-- select name from vault.secrets where name like 'ic_totem_%';

-- ROLLBACK (⚠️ apaga agenda exportada, check-ins e históricos do totem; as
-- chaves do cofre ficam, para não perder a leitura de backups):
-- begin;
-- select cron.unschedule('ic_totem_avaliar');
-- drop function if exists public.ic_totem_recepcao_buscar_cpf(text), public.ic_totem_recepcao_ajustar(text, text, text),
--   public.ic_totem_recepcao_ver_cpf(text, text), public.ic_totem_recepcao_aviso_resolver(bigint),
--   public.ic_totem_recepcao_status(text, text, uuid), public.ic_totem_recepcao_dia(date),
--   public.ic_totem_recepcao_usuario(), public.ic_totem_eventos_periodo(timestamptz), public.ic_totem_status(),
--   public.ic_totem_avaliar(), public.ic_totem_aviso(text, text, text, text), public.ic_totem_checkin_lote(text, jsonb),
--   public.ic_totem_agenda_dia(text, date), public.ic_totem_sinal(text, jsonb), public.ic_totem_aparelho_por_senha(text),
--   public.ic_totem_aparelho_definir(text, text), public.ic_totem_registrar_falha_exportacao(text, text, text),
--   public.ic_totem_importar(jsonb), public.ic_totem_hoje(), public.ic_totem_em_horario(timestamptz),
--   public.ic_totem_mascara(text), public.ic_totem_cpf_abrir(bytea), public.ic_totem_cpf_codigo(text),
--   public.ic_totem_cpf_cifrar(text), public.ic_totem_cpf_limpo(text), public.ic_totem_segredo(text);
-- drop view if exists public.ic_totem_exportacao_atual;
-- drop table if exists public.ic_totem_cadastro_hist, public.ic_totem_cpf_acessos, public.ic_totem_eventos,
--   public.ic_totem_checkins, public.ic_totem_aparelhos, public.ic_totem_correcoes, public.ic_totem_agendamentos,
--   public.ic_totem_pacientes, public.ic_totem_exportacoes;
-- delete from public.crm_ia_config where chave = 'totem_convenios_token';
-- commit;
