-- 65 Painel Geral, versão "Relatório do Dono" (dinheiro, tempo, organização)
--
-- O que faz:
--   1. Tabela ic_painel_config (uma linha só): valor da consulta, minutos por
--      conversa e metas do mês, que a clínica informa na própria tela.
--      Enquanto um campo estiver vazio, o painel usa um valor de exemplo e
--      mostra a etiqueta "exemplo".
--   2. ic_painel_config_salvar(...): grava os ajustes. Só quem tem acesso ao
--      Painel Geral. Grava em audit_log_critico (antes/depois).
--   3. ic_painel_dono(inicio, fim): os indicadores novos do painel, com o
--      período escolhido E o período anterior de mesmo tamanho (para as setas
--      de comparação). Só números agregados (LGPD).
--
-- Só aditiva: não altera tabela nem função existente (ic_painel_geral segue igual).
-- Idempotente: pode rodar de novo.
-- Depende de: 14 (ic_usuario_atual), 17 (ia_handoffs), 58 (ic_sc_agendamentos),
--             60 (ic_painel_tem_acesso), 61 (primeira_resposta_em).
-- ROLLBACK no fim do arquivo.

begin;

-- ---------------------------------------------------------------------------
-- 1. Ajustes da clínica
-- ---------------------------------------------------------------------------
create table if not exists public.ic_painel_config (
    id                 boolean primary key default true check (id),
    valor_consulta     numeric(10,2) check (valor_consulta is null or (valor_consulta > 0 and valor_consulta <= 100000)),
    minutos_conversa   integer check (minutos_conversa is null or minutos_conversa between 1 and 240),
    meta_consultas_mes integer check (meta_consultas_mes is null or meta_consultas_mes between 1 and 100000),
    meta_conversao_pct numeric(5,2) check (meta_conversao_pct is null or (meta_conversao_pct > 0 and meta_conversao_pct <= 100)),
    atualizado_por     text,
    atualizado_em      timestamptz not null default now()
);
comment on table public.ic_painel_config is 'IC: ajustes do Painel Geral (valor da consulta, minutos por conversa, metas). Vazio = usa exemplo. Escrita só por ic_painel_config_salvar.';

alter table public.ic_painel_config enable row level security;
revoke all on public.ic_painel_config from anon, authenticated;
grant all on public.ic_painel_config to service_role;

insert into public.ic_painel_config (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Salvar ajustes
-- ---------------------------------------------------------------------------
create or replace function public.ic_painel_config_salvar(
    p_valor_consulta numeric,
    p_minutos_conversa integer,
    p_meta_consultas_mes integer,
    p_meta_conversao_pct numeric
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_eu public.users;
  v_antes jsonb;
  v_depois jsonb;
begin
  v_eu := public.ic_usuario_atual();
  if v_eu.id is null or not public.ic_painel_tem_acesso() then
    raise exception 'sem acesso ao Painel Geral' using errcode = '42501';
  end if;
  if (p_valor_consulta is not null and (p_valor_consulta <= 0 or p_valor_consulta > 100000))
     or (p_minutos_conversa is not null and (p_minutos_conversa < 1 or p_minutos_conversa > 240))
     or (p_meta_consultas_mes is not null and (p_meta_consultas_mes < 1 or p_meta_consultas_mes > 100000))
     or (p_meta_conversao_pct is not null and (p_meta_conversao_pct <= 0 or p_meta_conversao_pct > 100)) then
    raise exception 'Valores fora do permitido. Confira os campos.' using errcode = '22023';
  end if;

  insert into public.ic_painel_config (id) values (true) on conflict (id) do nothing;
  select to_jsonb(c) - 'id' into v_antes from public.ic_painel_config c where c.id;

  update public.ic_painel_config
     set valor_consulta = round(p_valor_consulta, 2),
         minutos_conversa = p_minutos_conversa,
         meta_consultas_mes = p_meta_consultas_mes,
         meta_conversao_pct = round(p_meta_conversao_pct, 2),
         atualizado_por = v_eu.email,
         atualizado_em = now()
   where id;

  select to_jsonb(c) - 'id' into v_depois from public.ic_painel_config c where c.id;
  insert into public.audit_log_critico (tabela, operacao, registro_id, user_id, dados_antes, dados_depois)
  values ('ic_painel_config', 'UPDATE', 'config', v_eu.id, v_antes, v_depois);
  return v_depois;
end;
$$;
comment on function public.ic_painel_config_salvar(numeric, integer, integer, numeric) is 'IC: grava os ajustes do Painel Geral. Só quem tem acesso ao painel. Vazio = volta ao exemplo.';

-- ---------------------------------------------------------------------------
-- 3. Indicadores do dono
-- ---------------------------------------------------------------------------
-- Horário da clínica: seg a qui 08h-19h, sex 08h-18h. Fora disso = fora do horário.
create or replace function public.ic_painel_fora_horario(p_quando timestamptz)
returns boolean
language sql
stable
set search_path = public
as $$
  select case
    when extract(isodow from (p_quando at time zone 'America/Sao_Paulo')) between 1 and 4
      then (p_quando at time zone 'America/Sao_Paulo')::time not between time '08:00' and time '18:59:59'
    when extract(isodow from (p_quando at time zone 'America/Sao_Paulo')) = 5
      then (p_quando at time zone 'America/Sao_Paulo')::time not between time '08:00' and time '17:59:59'
    else true
  end;
$$;

create or replace function public.ic_painel_dono(p_inicio date default null, p_fim date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_hoje date := (now() at time zone v_tz)::date;
  v_ini_d date := coalesce(p_inicio, date_trunc('month', v_hoje)::date);
  v_fim_d date := coalesce(p_fim, v_hoje);
  v_dias integer;
  v_ant_ini_d date;
  v_ant_fim_d date;
  v_cfg public.ic_painel_config;
  v_res jsonb;
begin
  if not public.ic_painel_tem_acesso() then
    raise exception 'sem acesso ao Painel Geral' using errcode = '42501';
  end if;
  if v_fim_d < v_ini_d then
    raise exception 'período inválido' using errcode = '22023';
  end if;
  if v_fim_d - v_ini_d > 400 then
    v_ini_d := v_fim_d - 400;
  end if;
  v_dias := v_fim_d - v_ini_d + 1;
  v_ant_fim_d := v_ini_d - 1;
  v_ant_ini_d := v_ini_d - v_dias;

  select * into v_cfg from public.ic_painel_config where id;

  with
  cards as (
    select c.*, coalesce(c.lead_chegou_em, c.created_at) as chegou
    from public.clientes_crm c
    where c.deleted_at is null and c.mesclado_para is null
  ),
  -- Um conjunto de números para cada período (atual e anterior).
  per as (
    select 'atual'::text as p, (v_ini_d::timestamp at time zone v_tz) as ini, ((v_fim_d + 1)::timestamp at time zone v_tz) as fim
    union all
    select 'anterior', (v_ant_ini_d::timestamp at time zone v_tz), ((v_ant_fim_d + 1)::timestamp at time zone v_tz)
  ),
  num as (
    select per.p,
      (select count(*) from cards c where c.chegou >= per.ini and c.chegou < per.fim) as leads,
      (select count(*) from cards c where c.chegou >= per.ini and c.chegou < per.fim and c.primeira_resposta_em is not null) as respondidos,
      (select count(*) from cards c where c.chegou >= per.ini and c.chegou < per.fim and public.ic_painel_fora_horario(c.chegou)) as fora_horario,
      (select round(percentile_cont(0.5) within group (order by extract(epoch from (c.primeira_resposta_em - c.chegou)))::numeric)
         from cards c where c.chegou >= per.ini and c.chegou < per.fim and c.primeira_resposta_em >= c.chegou) as primeira_resposta_seg,
      (select count(*) from cards c where c.chegou >= per.ini and c.chegou < per.fim
         and c.etapa in ('visita_confirmada', 'consulta_realizada', 'consulta_agendada', 'em_acompanhamento')) as confirmadas,
      (select count(*) from public.ia_handoffs h where h.motivo = 'agendamento_confirmado' and h.criado_em >= per.ini and h.criado_em < per.fim) as pedidos,
      (select count(distinct m.cliente_crm_id) from public.crm_conversas m
         where m.direcao = 'enviada' and m.autor = 'ia' and m.criada_em >= per.ini and m.criada_em < per.fim) as conversas_jully,
      (select count(*) from public.crm_conversas m
         where m.direcao = 'enviada' and m.autor = 'ia' and m.criada_em >= per.ini and m.criada_em < per.fim) as mensagens_jully,
      (select count(*) from public.ic_sc_agendamentos s where s.inicio >= per.ini and s.inicio < per.fim) as agenda_total,
      (select count(*) from public.ic_sc_agendamentos s where s.inicio >= per.ini and s.inicio < per.fim and s.status ilike 'faltou%') as faltas,
      (select count(*) from public.ic_sc_agendamentos s where s.inicio >= per.ini and s.inicio < per.fim and (s.status ilike 'cancel%' or s.status ilike 'desmarc%')) as cancelamentos,
      (select count(*) from public.ic_alertas_reclamacao a where coalesce(a.recebida_em, a.criado_em) >= per.ini and coalesce(a.recebida_em, a.criado_em) < per.fim) as reclamacoes,
      (select count(*) from public.ia_handoffs h where h.motivo = 'urgencia' and h.criado_em >= per.ini and h.criado_em < per.fim) as urgencias
    from per
  ),
  serie as (
    select g.dia::date as dia,
      (select count(*) from cards c where (c.chegou at time zone v_tz)::date = g.dia::date) as leads,
      (select count(*) from cards c where (c.chegou at time zone v_tz)::date = g.dia::date and public.ic_painel_fora_horario(c.chegou)) as fora_horario,
      (select count(*) from public.ia_handoffs h where h.motivo = 'agendamento_confirmado' and (h.criado_em at time zone v_tz)::date = g.dia::date) as pedidos,
      (select count(*) from public.crm_conversas m where m.direcao = 'enviada' and m.autor = 'ia' and (m.criada_em at time zone v_tz)::date = g.dia::date) as mensagens_jully
    from generate_series(v_ini_d, v_fim_d, interval '1 day') g(dia)
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object('inicio', v_ini_d, 'fim', v_fim_d, 'dias', v_dias),
    'periodo_anterior', jsonb_build_object('inicio', v_ant_ini_d, 'fim', v_ant_fim_d),
    'config', jsonb_build_object(
      'valor_consulta', v_cfg.valor_consulta,
      'minutos_conversa', v_cfg.minutos_conversa,
      'meta_consultas_mes', v_cfg.meta_consultas_mes,
      'meta_conversao_pct', v_cfg.meta_conversao_pct,
      'atualizado_por', case when v_cfg.atualizado_por is null then null else split_part(v_cfg.atualizado_por, '@', 1) end,
      'atualizado_em', case when v_cfg.atualizado_por is null then null else v_cfg.atualizado_em end
    ),
    -- Agora (não depende do período): pacientes que ainda podem virar consulta.
    'abertos_agora', (select count(*) from cards c
                      where c.etapa not in ('visita_confirmada', 'consulta_realizada', 'consulta_agendada', 'em_acompanhamento', 'cliente_antigo', 'fechado')),
    'atual', (select to_jsonb(n) - 'p' from num n where n.p = 'atual'),
    'anterior', (select to_jsonb(n) - 'p' from num n where n.p = 'anterior'),
    'serie', (select coalesce(jsonb_agg(to_jsonb(s) order by s.dia), '[]'::jsonb) from serie s)
  ) into v_res;

  return v_res;
end;
$$;
comment on function public.ic_painel_dono(date, date) is 'IC: indicadores de dinheiro, tempo e organização do Painel Geral, com o período anterior para comparação. Só números agregados.';

revoke all on function public.ic_painel_config_salvar(numeric, integer, integer, numeric) from public, anon;
revoke all on function public.ic_painel_dono(date, date) from public, anon;
revoke all on function public.ic_painel_fora_horario(timestamptz) from public, anon, authenticated;
grant execute on function public.ic_painel_config_salvar(numeric, integer, integer, numeric) to authenticated, service_role;
grant execute on function public.ic_painel_dono(date, date) to authenticated, service_role;
grant execute on function public.ic_painel_fora_horario(timestamptz) to service_role;

commit;

-- ---------------------------------------------------------------------------
-- ROLLBACK (a tela volta a mostrar só o painel antigo, sem erro):
-- begin;
-- drop function if exists public.ic_painel_dono(date, date);
-- drop function if exists public.ic_painel_fora_horario(timestamptz);
-- drop function if exists public.ic_painel_config_salvar(numeric, integer, integer, numeric);
-- drop table if exists public.ic_painel_config;
-- commit;
