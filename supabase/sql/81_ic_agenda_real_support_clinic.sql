-- 81: agendamento REAL no Support Clinic pela Jully, só no número de teste (28/12/2026).
--
-- Pedido do Fabio (28/12): "teste real, já direto no Support Clinic, nada fictício".
-- Decisão dele no cartão: grava no médico e horário reais, com a descrição
-- "TESTE CRM - NÃO ATENDER", e desmarca depois que ele conferir.
--
-- O que faz:
--   1. ic_agt_profissionais ganha fonte ('ficticia' | 'support_clinic') e os
--      dados do Support Clinic (id do profissional, sala, leito, procedimento
--      de primeira vez e de retorno). Os profissionais reais entram DESLIGADOS
--      do teste fictício (fonte = 'support_clinic').
--   2. ic_sc_horarios: horários livres reais, lidos pela máquina dedicada na
--      tela "Horários disponíveis" do Support Clinic (só leitura).
--   3. ic_sc_pedidos: pedido de agendamento da Jully para a máquina gravar no
--      Support Clinic, um a um, na hora. CPF só criptografado (mesma chave do
--      totem) e apagado quando o pedido termina.
--   4. Funções da máquina (pela chave da máquina, SQL 67): lista de
--      profissionais, gravar horários, pegar pedido, devolver resultado.
--   5. crm_ia_config.agenda_sc_real_numeros (vazio = desligado) e
--      agenda_sc_nota (texto da descrição no Support Clinic).
--
-- Pré-requisito: SQL 65 (cifra do CPF), 66 (agenda de teste) e 67 (máquina).
-- Idempotente. ROLLBACK no fim.

-- ---------------------------------------------------------------------------
-- 1. Profissionais reais
-- ---------------------------------------------------------------------------
alter table public.ic_agt_profissionais add column if not exists fonte text not null default 'ficticia';
alter table public.ic_agt_profissionais add column if not exists sc_profissional_id integer;
alter table public.ic_agt_profissionais add column if not exists sc_sala_id integer;
alter table public.ic_agt_profissionais add column if not exists sc_leito_id integer;
alter table public.ic_agt_profissionais add column if not exists sc_proc_primeira integer;
alter table public.ic_agt_profissionais add column if not exists sc_proc_retorno integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ic_agt_profissionais_fonte_chk') then
    alter table public.ic_agt_profissionais add constraint ic_agt_profissionais_fonte_chk
      check (fonte in ('ficticia', 'support_clinic'));
  end if;
end $$;

-- Sala/leito = os mais usados por cada profissional na agenda de janeiro/2027.
-- Procedimento = "<Especialidade> (PRIMEIRA VEZ CLÍNICA)" e "(RETORNO)".
-- ⚠️ De-para a validar com a Juliana antes do número oficial.
insert into public.ic_agt_profissionais
  (id, nome, especialidade, minutos, grade, ativo, ordem, fonte, sc_profissional_id, sc_sala_id, sc_leito_id, sc_proc_primeira, sc_proc_retorno)
values
  ('sc-51747', 'Dra. Sonia Soares Watanabe',  'Nutrição',          20, '[]', true,  101, 'support_clinic', 51747, 16745, 34724, 313964, 313990),
  ('sc-58421', 'Dra. Tamiris Santos',         'Nutrição',          20, '[]', true,  102, 'support_clinic', 58421, 16745, 34724, 313964, 313990),
  ('sc-59240', 'Dra. Julia Correa Hoeck',     'Nutrologia',        20, '[]', true,  103, 'support_clinic', 59240, 16751, 34730, 314044, 314050),
  ('sc-51728', 'Dra. Paola Beck Pereira',     'Gastroenterologia', 20, '[]', true,  104, 'support_clinic', 51728, 15642, 32383, 314051, 314058),
  ('sc-51884', 'Dr. Leandro Perandin de Castro', 'Gastroenterologia', 10, '[]', true, 105, 'support_clinic', 51884, 16753, 34732, 314060, 314073),
  ('sc-51742', 'Dra. Sol Trubilhano',         'Gastroenterologia', 20, '[]', true,  106, 'support_clinic', 51742, 15677, 32467, 314060, 314073),
  ('sc-51759', 'Dr. Luiz Carlos de Castro',   'Gastroenterologia', 20, '[]', true,  107, 'support_clinic', 51759, 16743, 34722, 314060, 314073),
  ('sc-51710', 'Dra. Juliana Almeida Lopes',  'Proctologia',       20, '[]', true,  108, 'support_clinic', 51710, 16756, 34735, 314075, 314078),
  ('sc-51762', 'Dra. Priscilla Martins Pereira', 'Psicologia',     20, '[]', true,  109, 'support_clinic', 51762, 16746, 34725, 313993, 314005),
  ('sc-51810', 'Dr. Nelson Vinicius Gonfinetti', 'Endocrinologia', 20, '[]', true,  110, 'support_clinic', 51810, 16754, 34733, 313947, 313960)
on conflict (id) do update set
  nome = excluded.nome, especialidade = excluded.especialidade, fonte = excluded.fonte,
  sc_profissional_id = excluded.sc_profissional_id, sc_sala_id = excluded.sc_sala_id, sc_leito_id = excluded.sc_leito_id,
  sc_proc_primeira = excluded.sc_proc_primeira, sc_proc_retorno = excluded.sc_proc_retorno;

-- Consulta real ligada ao agendamento gravado no Support Clinic.
alter table public.ic_agt_consultas add column if not exists sc_agendamento_id text;
alter table public.ic_agt_consultas add column if not exists sc_pedido_id uuid;

-- ---------------------------------------------------------------------------
-- 2. Horários livres reais (lidos pela máquina; só leitura no Support Clinic)
-- ---------------------------------------------------------------------------
create table if not exists public.ic_sc_horarios (
    profissional_id text not null references public.ic_agt_profissionais(id) on delete cascade,
    dia             date not null,
    inicio          timestamptz not null,
    fim             timestamptz not null check (fim > inicio),
    lido_em         timestamptz not null default now(),
    primary key (profissional_id, inicio)
);
create index if not exists ic_sc_horarios_dia_idx on public.ic_sc_horarios (dia);
comment on table public.ic_sc_horarios is 'IC (SQL 81): horários livres REAIS do Support Clinic (tela Horários disponíveis), lidos pela máquina dedicada.';

-- ---------------------------------------------------------------------------
-- 3. Pedidos de agendamento para a máquina gravar no Support Clinic
-- ---------------------------------------------------------------------------
create table if not exists public.ic_sc_pedidos (
    id                uuid primary key default gen_random_uuid(),
    tipo              text not null default 'agendar' check (tipo in ('agendar')),
    telefone          text not null,
    paciente_nome     text not null,
    cpf_cifrado       bytea,                 -- apagado quando o pedido termina
    cpf_final         text,
    profissional_id   text not null references public.ic_agt_profissionais(id),
    inicio            timestamptz not null,
    fim               timestamptz not null,
    procedimento_id   integer not null,
    sala_id           integer not null,
    leito_id          integer not null,
    nota              text not null,
    status            text not null default 'pendente'
                      check (status in ('pendente','em_andamento','ok','erro','expirado')),
    erro              text,
    sc_paciente_id    text,
    sc_agendamento_id text,
    paciente_novo     boolean,
    criado_em         timestamptz not null default now(),
    pego_em           timestamptz,
    terminado_em      timestamptz
);
create index if not exists ic_sc_pedidos_status_idx on public.ic_sc_pedidos (status, criado_em);
comment on table public.ic_sc_pedidos is 'IC (SQL 81): pedidos da Jully para a máquina gravar no Support Clinic, um a um. CPF só cifrado e apagado ao terminar.';

alter table public.ic_sc_horarios enable row level security;
alter table public.ic_sc_pedidos enable row level security;
revoke all on public.ic_sc_horarios, public.ic_sc_pedidos from anon, authenticated;
grant all on public.ic_sc_horarios, public.ic_sc_pedidos to service_role;

-- Cifra do CPF para o pedido (só o servidor).
create or replace function public.ic_sc_pedido_criar(p jsonb)
returns uuid
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_cpf text := public.ic_totem_cpf_limpo(p->>'cpf');
begin
  if v_cpf is null then raise exception 'cpf_invalido'; end if;
  insert into public.ic_sc_pedidos (telefone, paciente_nome, cpf_cifrado, cpf_final, profissional_id, inicio, fim,
                                    procedimento_id, sala_id, leito_id, nota)
  values (p->>'telefone', left(p->>'paciente_nome', 120), public.ic_totem_cpf_cifrar(v_cpf), right(v_cpf, 4),
          p->>'profissional_id', (p->>'inicio')::timestamptz, (p->>'fim')::timestamptz,
          (p->>'procedimento_id')::int, (p->>'sala_id')::int, (p->>'leito_id')::int, left(p->>'nota', 300))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.ic_sc_pedido_criar(jsonb) from public, anon, authenticated;
grant execute on function public.ic_sc_pedido_criar(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Funções da máquina
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_sc_profissionais(p_chave text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then return jsonb_build_object('ok', false, 'erro', 'nao_autorizado'); end if;
  -- Desligado (nenhum número no teste real) = a máquina não lê horários.
  if coalesce((select btrim(valor) from public.crm_ia_config where chave = 'agenda_sc_real_numeros'), '') = '' then
    return jsonb_build_object('ok', true, 'ligado', false, 'profissionais', '[]'::jsonb);
  end if;
  return jsonb_build_object('ok', true, 'ligado', true, 'profissionais', coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'sc', sc_profissional_id, 'sala', sc_sala_id, 'leito', sc_leito_id) order by ordem)
      from public.ic_agt_profissionais where fonte = 'support_clinic' and ativo
  ), '[]'::jsonb));
end;
$$;

-- p = {"profissional_id": "sc-51747", "dias": {"2027-01-05": [["09:20","09:40"], ...], ...}}
-- Cada dia enviado substitui o que havia para aquele profissional naquele dia.
create or replace function public.ic_maquina_sc_horarios_gravar(p_chave text, p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
  v_prof text := p->>'profissional_id';
  v_dia text;
  v_lista jsonb;
  v_item jsonb;
  n int := 0;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then return jsonb_build_object('ok', false, 'erro', 'nao_autorizado'); end if;
  if not exists (select 1 from public.ic_agt_profissionais where id = v_prof and fonte = 'support_clinic') then
    return jsonb_build_object('ok', false, 'erro', 'profissional_desconhecido');
  end if;
  for v_dia, v_lista in select key, value from jsonb_each(coalesce(p->'dias', '{}'::jsonb)) loop
    if v_dia !~ '^\d{4}-\d{2}-\d{2}$' then continue; end if;
    delete from public.ic_sc_horarios where profissional_id = v_prof and dia = v_dia::date;
    for v_item in select * from jsonb_array_elements(coalesce(v_lista, '[]'::jsonb)) loop
      insert into public.ic_sc_horarios (profissional_id, dia, inicio, fim)
      values (v_prof, v_dia::date,
              ((v_dia || ' ' || (v_item->>0))::timestamp at time zone 'America/Sao_Paulo'),
              ((v_dia || ' ' || (v_item->>1))::timestamp at time zone 'America/Sao_Paulo'))
      on conflict (profissional_id, inicio) do update set fim = excluded.fim, lido_em = now();
      n := n + 1;
    end loop;
  end loop;
  delete from public.ic_sc_horarios where dia < (now() at time zone 'America/Sao_Paulo')::date;
  return jsonb_build_object('ok', true, 'horarios', n);
end;
$$;

-- Pega o pedido mais antigo (no máximo 3 min de vida; os mais velhos expiram,
-- porque a Jully já respondeu ao paciente que não deu para confirmar).
create or replace function public.ic_maquina_sc_pedido_pegar(p_chave text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
  r public.ic_sc_pedidos;
  pr public.ic_agt_profissionais;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then return jsonb_build_object('ok', false, 'erro', 'nao_autorizado'); end if;
  update public.ic_sc_pedidos set status = 'expirado', terminado_em = now(), cpf_cifrado = null, erro = 'expirou_sem_maquina'
   where status = 'pendente' and criado_em < now() - interval '3 minutes';
  select * into r from public.ic_sc_pedidos where status = 'pendente' order by criado_em limit 1 for update skip locked;
  if r.id is null then return jsonb_build_object('ok', true, 'pedido', null); end if;
  update public.ic_sc_pedidos set status = 'em_andamento', pego_em = now() where id = r.id;
  select * into pr from public.ic_agt_profissionais where id = r.profissional_id;
  return jsonb_build_object('ok', true, 'pedido', jsonb_build_object(
    'id', r.id, 'nome', r.paciente_nome, 'cpf', public.ic_totem_cpf_abrir(r.cpf_cifrado), 'telefone', r.telefone,
    'profissional', pr.sc_profissional_id, 'procedimento', r.procedimento_id, 'sala', r.sala_id, 'leito', r.leito_id,
    'data', to_char(r.inicio at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
    'hora', to_char(r.inicio at time zone 'America/Sao_Paulo', 'HH24:MI'),
    'hora_fim', to_char(r.fim at time zone 'America/Sao_Paulo', 'HH24:MI'),
    'nota', r.nota));
end;
$$;

-- p = {"id": uuid, "ok": bool, "erro": text, "sc_paciente_id": text, "sc_agendamento_id": text, "paciente_novo": bool,
--      "livres_do_dia": [["09:20","09:40"], ...] (opcional: atualiza os livres do dia quando o horário já foi ocupado)}
create or replace function public.ic_maquina_sc_pedido_resultado(p_chave text, p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
  r public.ic_sc_pedidos;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then return jsonb_build_object('ok', false, 'erro', 'nao_autorizado'); end if;
  update public.ic_sc_pedidos set
    status = case when coalesce((p->>'ok')::boolean, false) then 'ok' else 'erro' end,
    erro = left(p->>'erro', 300), sc_paciente_id = p->>'sc_paciente_id', sc_agendamento_id = p->>'sc_agendamento_id',
    paciente_novo = (p->>'paciente_novo')::boolean, terminado_em = now(), cpf_cifrado = null
   where id = (p->>'id')::uuid and status = 'em_andamento'
  returning * into r;
  if r.id is null then return jsonb_build_object('ok', false, 'erro', 'pedido_nao_encontrado'); end if;
  -- O horário pedido sai da lista de livres (gravado ou ocupado por outro).
  delete from public.ic_sc_horarios where profissional_id = r.profissional_id and inicio = r.inicio;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.ic_maquina_sc_profissionais(text) from public;
revoke all on function public.ic_maquina_sc_horarios_gravar(text, jsonb) from public;
revoke all on function public.ic_maquina_sc_pedido_pegar(text) from public;
revoke all on function public.ic_maquina_sc_pedido_resultado(text, jsonb) from public;
grant execute on function public.ic_maquina_sc_profissionais(text) to anon, authenticated, service_role;
grant execute on function public.ic_maquina_sc_horarios_gravar(text, jsonb) to anon, authenticated, service_role;
grant execute on function public.ic_maquina_sc_pedido_pegar(text) to anon, authenticated, service_role;
grant execute on function public.ic_maquina_sc_pedido_resultado(text, jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Chaves de configuração (desligado até o Fabio liberar)
-- ---------------------------------------------------------------------------
insert into public.crm_ia_config (chave, valor) values
  ('agenda_sc_real_numeros', ''),
  ('agenda_sc_nota', 'TESTE CRM - NÃO ATENDER. Agendado pela Jully (WhatsApp).')
on conflict (chave) do nothing;

-- Conferência:
-- select id, nome, especialidade, sc_profissional_id, sc_sala_id, sc_leito_id from ic_agt_profissionais where fonte = 'support_clinic';
-- select profissional_id, count(*), min(inicio), max(lido_em) from ic_sc_horarios group by 1;
-- select id, status, erro, sc_agendamento_id, criado_em from ic_sc_pedidos order by criado_em desc limit 10;

-- ROLLBACK:
-- update crm_ia_config set valor = '' where chave = 'agenda_sc_real_numeros';
-- drop function if exists public.ic_maquina_sc_pedido_resultado(text, jsonb), public.ic_maquina_sc_pedido_pegar(text),
--   public.ic_maquina_sc_horarios_gravar(text, jsonb), public.ic_maquina_sc_profissionais(text), public.ic_sc_pedido_criar(jsonb);
-- drop table if exists public.ic_sc_pedidos, public.ic_sc_horarios;
-- delete from public.ic_agt_profissionais where fonte = 'support_clinic';
-- alter table public.ic_agt_consultas drop column if exists sc_agendamento_id, drop column if exists sc_pedido_id;
-- alter table public.ic_agt_profissionais drop constraint if exists ic_agt_profissionais_fonte_chk,
--   drop column if exists fonte, drop column if exists sc_profissional_id, drop column if exists sc_sala_id,
--   drop column if exists sc_leito_id, drop column if exists sc_proc_primeira, drop column if exists sc_proc_retorno;
