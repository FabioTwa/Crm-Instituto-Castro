-- 77 Mesa do Diretor + Guardião semanal
--
-- A tela "Relatório do Dono" passa a se chamar "Mesa do Diretor" e deixa de usar dinheiro:
-- 90% dos atendimentos são por convênio e a clínica não divulga o repasse por consulta. A moeda
-- da tela é a CONSULTA (realizadas, ao alcance, que escaparam). O Guardião é o conselheiro que
-- lê os números agregados toda segunda-feira e sugere o que fazer.
--
-- O que faz:
--   1. ic_mesa_tem_acesso(): quem abre a Mesa (acesso ao Painel Geral OU ao Sistema).
--   2. ic_mesa_diario: uma linha por dia e por unidade ('IC' e 'MF') com os números agregados do
--      dia. O Support Clinic só guarda a foto do dia (status da agenda inteira) e o totem só a
--      agenda de hoje; sem este histórico a tela não teria "dia após dia" nem "mês a mês".
--   3. ic_mesa_sc_dias(): o que a agenda inteira do Support Clinic fez em cada dia (atendidos,
--      faltas, cancelados), pela diferença entre duas fotos seguidas (mesma regra da tela Faltas).
--   4. ic_mesa_calc_dia(dia) calcula o dia; ic_mesa_fechar_dia(dia) grava (idempotente);
--      ic_mesa_fechar_recentes() regrava hoje e os 2 dias anteriores (a foto do dia seguinte
--      completa o dia). Agendado 23h50 de São Paulo. Este arquivo também preenche para trás o
--      que dá para calcular com os dados que já existem.
--   5. ic_mesa(inicio, fim, unidade): tudo que a tela mostra, em JSON, só agregado.
--      Funil, alavancas ("espaço para crescer", em consultas), convênio x particular,
--      escaparam na semana, alertas. Onde não há dado: null ou lista "faltam" (a tela diz
--      "contando desde" ou "aguardando dado"; nunca mostra zero como se fosse dado).
--   6. Guardião: ic_guardiao_relatorios (histórico), ic_guardiao_sugestoes_status ("Vamos fazer",
--      "Já fazemos", "Agora não"), ic_guardiao_semana_alvo(), ic_guardiao_entrada() (só a Edge
--      Function lê), ic_guardiao_lista/relatorio/marcar (a tela) e ic_guardiao_disparar() (o cron
--      chama a função ic-guardiao com o segredo guardado no cofre).
--   7. Jobs (pg_cron, UTC; São Paulo = UTC-3, sem horário de verão):
--        ic-mesa-fechar-dia           23h50 SP  = 02:50 UTC
--        ic-guardiao-semanal          seg 07h SP = 10:00 UTC
--        ic-guardiao-nova-tentativa   seg 07h15 SP = 10:15 UTC (só age se a das 7h falhou)
--
-- LGPD: só números agregados. Nenhum nome, telefone, CPF ou texto de conversa sai daqui nem vai
-- para a API do Guardião.
-- Só aditiva: não altera tabela nem função existente (ic_painel_dono, SQL 65, segue igual).
-- Idempotente: pode rodar de novo. NÃO mexe em nada que já existe.
-- Depende de: 14 (ic_usuario_atual), 17 (ia_handoffs), 55 (ic_alertas_reclamacao),
--             58 (ic_sc_agendamentos, ic_sc_importacoes), 60 (ic_painel_tem_acesso),
--             65_ic_painel_dono (ic_painel_config, ic_painel_fora_horario),
--             65_ic_totem_base (ic_totem_agendamentos, ic_totem_exportacoes), 72 (ic_sistema_tem_acesso).
-- ROLLBACK no fim do arquivo.
--
-- (Desde o SQL 78 basta o passo b: o token fica só no cofre; o passo a é opcional.)
-- Depois de aplicar, para o Guardião rodar sozinho (uma vez):
--   a) segredo da função:  supabase secrets set IC_GUARDIAO_TOKEN=<valor longo e aleatório>
--   b) o MESMO valor no cofre do banco:
--        select vault.create_secret('<valor>', 'ic_guardiao_token');
--        select vault.create_secret('https://<projeto>.supabase.co/functions/v1/ic-guardiao', 'ic_guardiao_url');
--   c) publicar a função: supabase functions deploy ic-guardiao --no-verify-jwt
--   (ANTHROPIC_API_KEY já existe: é a mesma da Jully.)
-- Sem (b) o cron não faz nada (só avisa no log); o botão "Gerar agora" funciona mesmo assim.

begin;

-- ---------------------------------------------------------------------------
-- 1. Acesso
-- ---------------------------------------------------------------------------
create or replace function public.ic_mesa_tem_acesso()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.ic_painel_tem_acesso(), false) or coalesce(public.ic_sistema_tem_acesso(), false);
$$;
comment on function public.ic_mesa_tem_acesso() is 'IC: a pessoa logada pode abrir a Mesa do Diretor e o Guardião (Painel Geral ou Sistema).';

-- ---------------------------------------------------------------------------
-- 2. Histórico diário
-- ---------------------------------------------------------------------------
create table if not exists public.ic_mesa_diario (
  dia              date    not null,
  unidade          text    not null check (unidade in ('IC', 'MF')),
  -- WhatsApp (todos por evento do dia, não mudam depois)
  contatos         integer not null default 0,
  respondidos      integer not null default 0,
  respondidos_60s  integer not null default 0,
  fora_horario     integer not null default 0,
  pedidos          integer not null default 0,
  -- agendamentos criados no dia (pacientes que passaram pelo CRM)
  agendados        integer not null default 0,
  -- agenda inteira do Support Clinic, pela diferença entre fotos (null = sem leitura naquele dia)
  realizadas       integer,
  faltas           integer,
  cancelamentos    integer,
  -- só pacientes do CRM (ic_sc_agendamentos)
  realizadas_crm   integer not null default 0,
  faltas_crm       integer not null default 0,
  retornos         integer not null default 0,
  -- [{convenio, particular, agendados, atendidos, faltas}] da agenda exportada pelo totem; null = sem exportação do dia
  por_convenio     jsonb,
  reclamacoes      integer not null default 0,
  urgencias        integer not null default 0,
  fechado_em       timestamptz not null default now(),
  primary key (dia, unidade)
);
comment on table public.ic_mesa_diario is 'IC: números agregados por dia e unidade para a Mesa do Diretor e o Guardião. Escrita só por ic_mesa_fechar_dia. Sem dado pessoal.';
alter table public.ic_mesa_diario enable row level security;
revoke all on public.ic_mesa_diario from public, anon, authenticated;
grant all on public.ic_mesa_diario to service_role;

-- ---------------------------------------------------------------------------
-- 3. Agenda inteira do Support Clinic, dia a dia (pela diferença entre fotos)
-- ---------------------------------------------------------------------------
-- Mesma regra da tela Faltas (ic-sistema-real.js, scDias): a diferença entre duas fotos seguidas do
-- mesmo período é o que aconteceu no dia anterior à foto; o IC não atende no fim de semana, então o
-- que mudar entre sexta e segunda (baixas atrasadas) vai para a sexta.
create or replace function public.ic_mesa_sc_dias()
returns table (dia date, atendidos integer, faltas integer, cancelamentos integer)
language sql
stable
security definer
set search_path = public
as $$
  with snap as (
    select distinct on ((i.criado_em at time zone 'America/Sao_Paulo')::date)
           (i.criado_em at time zone 'America/Sao_Paulo')::date as dia_foto,
           i.periodo_ini,
           coalesce((i.por_status ->> 'Atendido')::int, 0) as a,
           coalesce((i.por_status ->> 'Faltou')::int, 0) as f,
           coalesce((i.por_status ->> 'Cancelado')::int, 0) + coalesce((i.por_status ->> 'Desmarcado')::int, 0) as c
      from public.ic_sc_importacoes i
     where i.por_status is not null
     order by (i.criado_em at time zone 'America/Sao_Paulo')::date, i.criado_em desc
  ),
  dif as (
    select s.dia_foto, s.periodo_ini,
           lag(s.periodo_ini) over w as periodo_ant,
           greatest(0, s.a - lag(s.a) over w) as da,
           greatest(0, s.f - lag(s.f) over w) as df,
           greatest(0, s.c - lag(s.c) over w) as dc
      from snap s
    window w as (order by s.dia_foto)
  ),
  dias as (
    select (d.dia_foto - 1) as d, d.da, d.df, d.dc
      from dif d
     where d.periodo_ant = d.periodo_ini
  ),
  ajustado as (
    select case extract(isodow from d.d) when 6 then d.d - 1 when 7 then d.d - 2 else d.d end as dia, d.da, d.df, d.dc
      from dias d
  )
  select a.dia, sum(a.da)::int, sum(a.df)::int, sum(a.dc)::int
    from ajustado a
   group by a.dia;
$$;
comment on function public.ic_mesa_sc_dias() is 'IC: atendidos, faltas e cancelados da agenda inteira do Support Clinic por dia, pela diferença entre as fotos diárias do robô.';

-- ---------------------------------------------------------------------------
-- 4. Calcular e fechar o dia
-- ---------------------------------------------------------------------------
create or replace function public.ic_mesa_calc_dia(p_dia date)
returns public.ic_mesa_diario
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_ini timestamptz := p_dia::timestamp at time zone v_tz;
  v_fim timestamptz := (p_dia + 1)::timestamp at time zone v_tz;
  r public.ic_mesa_diario;
  v_foto_ini date;
  v_foto_2 date;
  v_foto_fim date;
  v_sc record;
  v_conv jsonb;
begin
  r.dia := p_dia;
  r.unidade := 'IC';

  select count(*),
         count(*) filter (where c.primeira_resposta_em is not null),
         count(*) filter (where c.primeira_resposta_em >= c.chegou and c.primeira_resposta_em <= c.chegou + interval '60 seconds'),
         count(*) filter (where public.ic_painel_fora_horario(c.chegou))
    into r.contatos, r.respondidos, r.respondidos_60s, r.fora_horario
    from (select coalesce(k.lead_chegou_em, k.created_at) as chegou, k.primeira_resposta_em
            from public.clientes_crm k
           where k.deleted_at is null and k.mesclado_para is null) c
   where c.chegou >= v_ini and c.chegou < v_fim;

  select count(*) into r.pedidos
    from public.ia_handoffs h
   where h.motivo = 'agendamento_confirmado' and h.criado_em >= v_ini and h.criado_em < v_fim;

  select count(*) into r.agendados
    from public.ic_sc_agendamentos s
   where s.criado_sc >= v_ini and s.criado_sc < v_fim;

  select count(*) filter (where s.status ilike 'atendid%'),
         count(*) filter (where s.status ilike 'faltou%')
    into r.realizadas_crm, r.faltas_crm
    from public.ic_sc_agendamentos s
   where s.inicio >= v_ini and s.inicio < v_fim;

  select count(*) into r.retornos
    from public.ic_sc_agendamentos s
   where s.inicio >= v_ini and s.inicio < v_fim and s.status ilike 'atendid%'
     and exists (select 1 from public.ic_sc_agendamentos o
                  where o.cliente_crm_id = s.cliente_crm_id and o.codigo <> s.codigo
                    and o.status ilike 'atendid%' and o.inicio <= s.inicio - interval '32 days');

  select count(*) into r.reclamacoes
    from public.ic_alertas_reclamacao a
   where coalesce(a.recebida_em, a.criado_em) >= v_ini and coalesce(a.recebida_em, a.criado_em) < v_fim;

  select count(*) into r.urgencias
    from public.ia_handoffs h
   where h.motivo = 'urgencia' and h.criado_em >= v_ini and h.criado_em < v_fim;

  -- Agenda inteira: só há número para o dia se existem fotos dos dois lados.
  select min(x.d), (array_agg(x.d order by x.d))[2], max(x.d)
    into v_foto_ini, v_foto_2, v_foto_fim
    from (select distinct (i.criado_em at time zone v_tz)::date as d
            from public.ic_sc_importacoes i where i.por_status is not null) x;
  if v_foto_2 is not null and p_dia >= v_foto_2 - 1 and p_dia <= v_foto_fim - 1 then
    select * into v_sc from public.ic_mesa_sc_dias() d where d.dia = p_dia;
    r.realizadas := coalesce(v_sc.atendidos, 0);
    r.faltas := coalesce(v_sc.faltas, 0);
    r.cancelamentos := coalesce(v_sc.cancelamentos, 0);
  end if;

  -- Convênio x particular: agenda exportada pelo totem (a mais recente de cada agendamento).
  select jsonb_agg(jsonb_build_object(
           'convenio', coalesce(g.convenio, 'Não informado'),
           'particular', coalesce(g.convenio ilike 'particular%', false),
           'agendados', g.n, 'atendidos', g.qtd_atendidos, 'faltas', g.qtd_faltas)
         order by g.n desc)
    into v_conv
    from (select u.convenio, count(*) as n,
                 count(*) filter (where u.status ilike 'atendid%') as qtd_atendidos,
                 count(*) filter (where u.status ilike 'faltou%') as qtd_faltas
            from (select distinct on (a.codigo) a.codigo, nullif(btrim(a.convenio), '') as convenio, a.status
                    from public.ic_totem_agendamentos a
                    join public.ic_totem_exportacoes e on e.id = a.exportacao_id and e.status = 'ok'
                   where a.inicio >= v_ini and a.inicio < v_fim
                   order by a.codigo, e.criada_em desc) u
           group by u.convenio) g;
  r.por_convenio := v_conv;

  r.fechado_em := now();
  return r;
end;
$$;
comment on function public.ic_mesa_calc_dia(date) is 'IC: números agregados de um dia (não grava). Uso interno.';

create or replace function public.ic_mesa_fechar_dia(p_dia date default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_dia date := coalesce(p_dia, v_hoje);
  r public.ic_mesa_diario;
begin
  if v_dia > v_hoje then
    raise exception 'dia no futuro' using errcode = '22023';
  end if;
  r := public.ic_mesa_calc_dia(v_dia);
  insert into public.ic_mesa_diario (dia, unidade, contatos, respondidos, respondidos_60s, fora_horario, pedidos, agendados,
                                     realizadas, faltas, cancelamentos, realizadas_crm, faltas_crm, retornos, por_convenio,
                                     reclamacoes, urgencias, fechado_em)
  values (r.dia, r.unidade, r.contatos, r.respondidos, r.respondidos_60s, r.fora_horario, r.pedidos, r.agendados,
          r.realizadas, r.faltas, r.cancelamentos, r.realizadas_crm, r.faltas_crm, r.retornos, r.por_convenio,
          r.reclamacoes, r.urgencias, now())
  on conflict (dia, unidade) do update set
    contatos = excluded.contatos, respondidos = excluded.respondidos, respondidos_60s = excluded.respondidos_60s,
    fora_horario = excluded.fora_horario, pedidos = excluded.pedidos, agendados = excluded.agendados,
    realizadas = excluded.realizadas, faltas = excluded.faltas, cancelamentos = excluded.cancelamentos,
    realizadas_crm = excluded.realizadas_crm, faltas_crm = excluded.faltas_crm, retornos = excluded.retornos,
    por_convenio = excluded.por_convenio, reclamacoes = excluded.reclamacoes, urgencias = excluded.urgencias,
    fechado_em = now();
  return jsonb_build_object('dia', r.dia, 'unidade', r.unidade, 'contatos', r.contatos, 'realizadas', r.realizadas);
end;
$$;
comment on function public.ic_mesa_fechar_dia(date) is 'IC: grava (ou regrava) os números do dia em ic_mesa_diario. Idempotente. Só service_role/cron.';

-- A foto do Support Clinic do dia seguinte completa os números de "ontem": o fechamento das 23h50
-- regrava hoje e os 2 dias anteriores.
create or replace function public.ic_mesa_fechar_recentes()
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  i integer;
begin
  for i in 0..2 loop
    perform public.ic_mesa_fechar_dia(v_hoje - i);
  end loop;
  return 3;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. A Mesa do Diretor
-- ---------------------------------------------------------------------------
-- Os dias do período: o fechamento gravado (dias já passados) ou o cálculo ao vivo (hoje e dias
-- que ainda não foram gravados).
create or replace function public.ic_mesa_dias(p_ini date, p_fim date)
returns setof public.ic_mesa_diario
language sql
stable
security definer
set search_path = public
as $$
  select d.*
    from public.ic_mesa_diario d
   where d.unidade = 'IC' and d.dia between p_ini and p_fim
     and d.dia < (now() at time zone 'America/Sao_Paulo')::date
  union all
  select r.*
    from (select (p_ini + g.i) as dia
            from generate_series(0, greatest(p_fim - p_ini, 0)) as g(i)
           where (p_ini + g.i) <= p_fim
             and ((p_ini + g.i) >= (now() at time zone 'America/Sao_Paulo')::date
                  or not exists (select 1 from public.ic_mesa_diario x
                                  where x.unidade = 'IC' and x.dia = (p_ini + g.i)))) q
   cross join lateral public.ic_mesa_calc_dia(q.dia) r;
$$;

-- Somas de um período (e as medianas de resposta, que não se somam).
create or replace function public.ic_mesa_somas(p_ini date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_ini timestamptz := p_ini::timestamp at time zone v_tz;
  v_fim timestamptz := (p_fim + 1)::timestamp at time zone v_tz;
  v jsonb;
  v_m jsonb;
begin
  select jsonb_build_object(
           'contatos', coalesce(sum(d.contatos), 0),
           'respondidos', coalesce(sum(d.respondidos), 0),
           'respondidos_60s', coalesce(sum(d.respondidos_60s), 0),
           'fora_horario', coalesce(sum(d.fora_horario), 0),
           'pedidos', coalesce(sum(d.pedidos), 0),
           'agendados', coalesce(sum(d.agendados), 0),
           'realizadas', sum(d.realizadas),
           'faltas', sum(d.faltas),
           'cancelamentos', sum(d.cancelamentos),
           'dias_com_leitura', count(d.realizadas),
           'realizadas_crm', coalesce(sum(d.realizadas_crm), 0),
           'faltas_crm', coalesce(sum(d.faltas_crm), 0),
           'retornos', coalesce(sum(d.retornos), 0),
           'reclamacoes', coalesce(sum(d.reclamacoes), 0),
           'urgencias', coalesce(sum(d.urgencias), 0))
    into v
    from public.ic_mesa_dias(p_ini, p_fim) d;

  select jsonb_build_object(
           'mediana_seg', round((percentile_cont(0.5) within group (order by x.seg))::numeric),
           'mediana_comercial_seg', round((percentile_cont(0.5) within group (order by x.seg) filter (where not x.fora))::numeric),
           'mediana_fora_seg', round((percentile_cont(0.5) within group (order by x.seg) filter (where x.fora))::numeric),
           'n_comercial', count(*) filter (where not x.fora),
           'n_fora', count(*) filter (where x.fora),
           'ate_60s_comercial', count(*) filter (where not x.fora and x.seg <= 60),
           'ate_60s_fora', count(*) filter (where x.fora and x.seg <= 60))
    into v_m
    from (select case when c.primeira_resposta_em >= c.chegou
                      then extract(epoch from (c.primeira_resposta_em - c.chegou))::double precision end as seg,
                 public.ic_painel_fora_horario(c.chegou) as fora
            from (select coalesce(k.lead_chegou_em, k.created_at) as chegou, k.primeira_resposta_em
                    from public.clientes_crm k
                   where k.deleted_at is null and k.mesclado_para is null) c
           where c.chegou >= v_ini and c.chegou < v_fim) x;

  return v || v_m;
end;
$$;

-- Uma alavanca: taxa atual, meta e quantas consultas por mês a clínica ganha se chegar nela.
--   consultas_extras = consultas_realizadas_mes x (taxa_meta / taxa_atual - 1)
-- p_base:  consultas por mês que passam por esta etapa (o volume em que a taxa age).
--          Resposta e conversão: só as que vieram do WhatsApp. Comparecimento: a agenda inteira.
-- p_total: consultas realizadas nos últimos 30 dias na clínica inteira (base do percentual de crescimento).
-- Ganho: p_base x (meta / taxa atual - 1). Crescimento: ganho / p_total.
create or replace function public.ic_mesa_alavanca(
  p_id text, p_nome text, p_atual numeric, p_anterior numeric, p_meta numeric, p_meta_ref boolean,
  p_base numeric, p_total numeric, p_base_desc text, p_acao text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_id,
    'nome', p_nome,
    'taxa_atual', round(p_atual, 1),
    'taxa_anterior', round(p_anterior, 1),
    'meta', p_meta,
    'meta_referencia', p_meta_ref,
    'distancia_pp', case when p_atual is null or p_meta is null then null else round(greatest(p_meta - p_atual, 0), 1) end,
    'base_mes', round(p_base, 1),
    'base_descricao', p_base_desc,
    'extras_mes', case when p_atual > 0 and p_meta > p_atual and p_base > 0
                       then round(p_base * (p_meta / p_atual - 1), 1) end,
    'crescimento_pct', case when p_atual > 0 and p_meta > p_atual and p_base > 0 and p_total > 0
                            then round(100 * p_base * (p_meta / p_atual - 1) / p_total, 1) end,
    'acao', p_acao);
$$;

create or replace function public.ic_mesa_calcular(
  p_inicio date default null,
  p_fim date default null,
  p_unidade text default 'IC',
  p_series boolean default true)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_hoje date := (now() at time zone v_tz)::date;
  v_fim_d date := least(coalesce(p_fim, v_hoje), v_hoje);
  v_ini_d date := coalesce(p_inicio, date_trunc('month', v_hoje)::date);
  v_dias integer;
  v_ant_ini date;
  v_ant_fim date;
  v_cfg public.ic_painel_config;
  v_a jsonb;
  v_b jsonb;
  v_w0 numeric; v_w1 numeric; v_media4 numeric; v_base numeric;
  v_s30 jsonb; v_comp30 numeric; v_base_wa numeric; v_base_ret numeric;
  v_ini_dados date;
  v_desde_real date;
  v_conv_desde date;
  v_contatos numeric; v_resp_a numeric; v_resp_b numeric;
  v_conv_a numeric; v_conv_b numeric;
  v_comp_a numeric; v_comp_b numeric;
  v_ret_a numeric; v_ret_b numeric;
  v_meta_conv numeric; v_meta_conv_ref boolean;
  v_alav jsonb;
  v_top_extras numeric; v_top_pct numeric;
  v_serie_dia jsonb; v_serie_mes jsonb; v_serie_sem jsonb;
  v_conv_grupos jsonb; v_conv_top jsonb; v_conv_total numeric;
  v_semana jsonb;
  v_ini_ts timestamptz;
  v_parados integer; v_vencidos integer; v_passagens integer;
begin
  if p_unidade = 'MF' then
    return jsonb_build_object('unidade', 'MF', 'sem_dados', true, 'desde', '2027-01-04');
  end if;
  if p_unidade is distinct from 'IC' then
    raise exception 'unidade inválida' using errcode = '22023';
  end if;
  if v_fim_d < v_ini_d then
    raise exception 'período inválido' using errcode = '22023';
  end if;
  if v_fim_d - v_ini_d > 400 then
    v_ini_d := v_fim_d - 400;
  end if;
  v_dias := v_fim_d - v_ini_d + 1;
  v_ant_fim := v_ini_d - 1;
  v_ant_ini := v_ini_d - v_dias;

  select * into v_cfg from public.ic_painel_config where id;
  v_a := public.ic_mesa_somas(v_ini_d, v_fim_d);
  v_b := public.ic_mesa_somas(v_ant_ini, v_ant_fim);

  v_ini_dados := coalesce((select min(d.dia) from public.ic_mesa_diario d where d.unidade = 'IC'), v_ini_d);

  -- Métrica norte: consultas realizadas por semana (agenda inteira do Support Clinic).
  v_w0 := (public.ic_mesa_somas(v_fim_d - 6, v_fim_d) ->> 'realizadas')::numeric;
  v_w1 := (public.ic_mesa_somas(v_fim_d - 13, v_fim_d - 7) ->> 'realizadas')::numeric;
  select avg(x.v) into v_media4
    from (select (public.ic_mesa_somas(v_fim_d - 6 - 7 * k, v_fim_d - 7 * k) ->> 'realizadas')::numeric as v
            from generate_series(1, 4) k) x
   where x.v is not null;
  v_s30 := public.ic_mesa_somas(v_fim_d - 29, v_fim_d);
  v_base := (v_s30 ->> 'realizadas')::numeric;
  -- Consultas por mês que nascem no WhatsApp: agendados dos últimos 30 dias x comparecimento da agenda
  -- (sem comparecimento conhecido, conta 100%: é o teto). É a base de "responder" e de "converter".
  v_comp30 := case when coalesce((v_s30 ->> 'realizadas')::numeric, 0) + coalesce((v_s30 ->> 'faltas')::numeric, 0) > 0
                   then (v_s30 ->> 'realizadas')::numeric / ((v_s30 ->> 'realizadas')::numeric + (v_s30 ->> 'faltas')::numeric) end;
  v_base_wa := coalesce((v_s30 ->> 'agendados')::numeric, 0) * coalesce(v_comp30, 1);
  v_base_ret := (v_s30 ->> 'realizadas_crm')::numeric;

  select min(d.dia) into v_desde_real
    from public.ic_mesa_dias(v_ini_dados, v_fim_d) d where d.realizadas is not null;
  select min(d.dia) into v_conv_desde
    from public.ic_mesa_dias(v_ini_dados, v_fim_d) d where d.por_convenio is not null;

  -- Taxas da árvore (período atual e anterior).
  v_contatos := (v_a ->> 'contatos')::numeric;
  v_resp_a := case when v_contatos > 0 then (v_a ->> 'respondidos')::numeric / v_contatos * 100 end;
  v_resp_b := case when (v_b ->> 'contatos')::numeric > 0 then (v_b ->> 'respondidos')::numeric / (v_b ->> 'contatos')::numeric * 100 end;
  v_conv_a := case when v_contatos > 0 then (v_a ->> 'agendados')::numeric / v_contatos * 100 end;
  v_conv_b := case when (v_b ->> 'contatos')::numeric > 0 then (v_b ->> 'agendados')::numeric / (v_b ->> 'contatos')::numeric * 100 end;
  v_comp_a := case when coalesce((v_a ->> 'realizadas')::numeric, 0) + coalesce((v_a ->> 'faltas')::numeric, 0) > 0
                   then (v_a ->> 'realizadas')::numeric / ((v_a ->> 'realizadas')::numeric + (v_a ->> 'faltas')::numeric) * 100 end;
  v_comp_b := case when coalesce((v_b ->> 'realizadas')::numeric, 0) + coalesce((v_b ->> 'faltas')::numeric, 0) > 0
                   then (v_b ->> 'realizadas')::numeric / ((v_b ->> 'realizadas')::numeric + (v_b ->> 'faltas')::numeric) * 100 end;
  v_ret_a := case when (v_a ->> 'realizadas_crm')::numeric > 0 then (v_a ->> 'retornos')::numeric / (v_a ->> 'realizadas_crm')::numeric * 100 end;
  v_ret_b := case when (v_b ->> 'realizadas_crm')::numeric > 0 then (v_b ->> 'retornos')::numeric / (v_b ->> 'realizadas_crm')::numeric * 100 end;

  -- Metas: as que a clínica salvou (SQL 65); onde não há, referência inicial (a tela marca "referência").
  v_meta_conv := coalesce(v_cfg.meta_conversao_pct, 30);
  v_meta_conv_ref := v_cfg.meta_conversao_pct is null;

  select coalesce(jsonb_agg(x.j order by (x.j ->> 'extras_mes')::numeric desc nulls last,
                                          (x.j ->> 'crescimento_pct')::numeric desc nulls last), '[]'::jsonb)
    into v_alav
    from (values
      (public.ic_mesa_alavanca('resposta', 'Responder todo mundo', v_resp_a, v_resp_b, 100, true, v_base_wa, v_base, 'consultas por mês que vêm do WhatsApp',
         'Todo contato recebe resposta, inclusive à noite e no fim de semana: a Jully já atende 24 h; confira os que ficaram sem resposta.')),
      (public.ic_mesa_alavanca('conversao', 'Contato que vira agendamento', v_conv_a, v_conv_b, v_meta_conv, v_meta_conv_ref, v_base_wa, v_base, 'consultas por mês que vêm do WhatsApp',
         'Olhar os contatos que pediram horário e não foram agendados e chamar o time de agendamento no mesmo dia.')),
      (public.ic_mesa_alavanca('comparecimento', 'Quem agenda comparece', v_comp_a, v_comp_b, 90, true, v_base, v_base, 'consultas realizadas por mês na agenda inteira',
         'Lembrete 48 h, 24 h e 3 h antes e confirmação na véspera, começando pelas faixas de horário com mais falta.')),
      (public.ic_mesa_alavanca('retorno', 'Quem consultou volta', v_ret_a, v_ret_b, null, false, v_base_ret, v_base, 'consultas por mês de pacientes do CRM',
         'Chamar quem passou de 32 dias da última consulta e ainda não marcou o retorno. Defina a meta de retorno para calcular o ganho.'))
    ) x(j);

  select coalesce(sum((a ->> 'extras_mes')::numeric), 0)
    into v_top_extras
    from (select a from jsonb_array_elements(v_alav) a
           where a ->> 'extras_mes' is not null order by (a ->> 'extras_mes')::numeric desc limit 3) t;
  v_top_pct := case when v_base > 0 then round(v_top_extras / v_base * 100, 1) end;

  -- Séries (para os gráficos)
  if p_series then
    select coalesce(jsonb_agg(jsonb_build_object(
             'dia', d.dia, 'contatos', d.contatos, 'fora_horario', d.fora_horario, 'pedidos', d.pedidos,
             'agendados', d.agendados, 'realizadas', d.realizadas, 'faltas', d.faltas) order by d.dia), '[]'::jsonb)
      into v_serie_dia
      from public.ic_mesa_dias(v_fim_d - 29, v_fim_d) d;

    select coalesce(jsonb_agg(jsonb_build_object(
             'mes', m.mes, 'realizadas', m.realizadas, 'faltas', m.faltas, 'contatos', m.contatos,
             'dias_com_leitura', m.dias_com_leitura) order by m.mes), '[]'::jsonb)
      into v_serie_mes
      from (select to_char(d.dia, 'YYYY-MM') as mes, sum(d.realizadas) as realizadas, sum(d.faltas) as faltas,
                   sum(d.contatos) as contatos, count(d.realizadas) as dias_com_leitura
              from public.ic_mesa_dias(v_ini_dados, v_fim_d) d
             group by 1) m;

    select coalesce(jsonb_agg(jsonb_build_object('fim', s.fim, 'realizadas', s.realizadas) order by s.fim), '[]'::jsonb)
      into v_serie_sem
      from (select (v_fim_d - 7 * k) as fim,
                   (public.ic_mesa_somas(v_fim_d - 6 - 7 * k, v_fim_d - 7 * k) ->> 'realizadas')::numeric as realizadas
              from generate_series(0, 7) k) s;
  end if;

  -- Convênio x particular (agenda exportada pelo totem)
  with itens as (
    select r.convenio, r.particular, r.agendados, r.atendidos, r.faltas
      from public.ic_mesa_dias(v_ini_d, v_fim_d) d
     cross join lateral jsonb_to_recordset(d.por_convenio) as r(convenio text, particular boolean, agendados int, atendidos int, faltas int)
     where d.por_convenio is not null
  ),
  por_conv as (
    select i.convenio, bool_or(i.particular) as particular, sum(i.agendados)::int as agendados,
           sum(i.atendidos)::int as atendidos, sum(i.faltas)::int as faltas
      from itens i group by i.convenio
  ),
  tot as (select coalesce(sum(agendados), 0) as t from por_conv)
  select coalesce((select jsonb_agg(jsonb_build_object(
                     'grupo', g.grupo, 'agendados', g.agendados, 'atendidos', g.atendidos, 'faltas', g.faltas,
                     'pct_volume', case when (select t from tot) > 0 then round(g.agendados::numeric / (select t from tot) * 100, 1) end,
                     'pct_falta', case when g.atendidos + g.faltas > 0 then round(g.faltas::numeric / (g.atendidos + g.faltas) * 100, 1) end)
                   order by g.agendados desc)
                     from (select case when c.particular then 'Particular' when c.convenio = 'Não informado' then 'Não informado' else 'Convênios' end as grupo,
                                  sum(c.agendados)::int as agendados, sum(c.atendidos)::int as atendidos, sum(c.faltas)::int as faltas
                             from por_conv c group by 1) g), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'convenio', t5.convenio, 'agendados', t5.agendados, 'atendidos', t5.atendidos, 'faltas', t5.faltas,
                     'pct_volume', case when (select t from tot) > 0 then round(t5.agendados::numeric / (select t from tot) * 100, 1) end,
                     'pct_falta', case when t5.atendidos + t5.faltas > 0 then round(t5.faltas::numeric / (t5.atendidos + t5.faltas) * 100, 1) end)
                   order by t5.agendados desc)
                     from (select * from por_conv c where not c.particular and c.convenio <> 'Não informado'
                            order by c.agendados desc, c.convenio limit 5) t5), '[]'::jsonb),
         (select t from tot)
    into v_conv_grupos, v_conv_top, v_conv_total;

  -- O que escapou na semana (7 dias até o fim do período) e o que está parado agora.
  v_semana := public.ic_mesa_somas(v_fim_d - 6, v_fim_d);
  select count(*) into v_parados
    from public.ia_handoffs h
   where h.motivo = 'agendamento_confirmado' and h.atendido_em is null and h.criado_em < now() - interval '24 hours';
  select count(*) into v_vencidos
    from (select s.cliente_crm_id
            from public.ic_sc_agendamentos s
           group by s.cliente_crm_id
          having max(s.inicio) filter (where s.status ilike 'atendid%') <= now() - interval '32 days'
             and not exists (select 1 from public.ic_sc_agendamentos f
                              where f.cliente_crm_id = s.cliente_crm_id and f.inicio > now()
                                and f.status not ilike 'cancel%' and f.status not ilike 'desmarc%' and f.status not ilike 'faltou%')) q;
  select count(*) into v_passagens
    from public.ia_handoffs h where h.atendido_em is null and h.motivo <> 'agendamento_confirmado';

  return jsonb_build_object(
    'gerado_em', now(),
    'unidade', 'IC',
    'periodo', jsonb_build_object('inicio', v_ini_d, 'fim', v_fim_d, 'dias', v_dias),
    'periodo_anterior', jsonb_build_object('inicio', v_ant_ini, 'fim', v_ant_fim),
    'historico', jsonb_build_object('inicio_dados', v_ini_dados, 'realizadas_desde', v_desde_real, 'convenio_desde', v_conv_desde),
    'config', jsonb_build_object(
      'meta_consultas_mes', v_cfg.meta_consultas_mes,
      'meta_conversao_pct', v_cfg.meta_conversao_pct,
      'referencias', jsonb_build_object('resposta_seg', 60, 'respondidos_pct', 100, 'falta_max_pct', 10, 'conversao_pct', 30),
      'atualizado_por', case when v_cfg.atualizado_por is null then null else split_part(v_cfg.atualizado_por, '@', 1) end,
      'atualizado_em', case when v_cfg.atualizado_por is null then null else v_cfg.atualizado_em end),
    'norte', jsonb_build_object(
      'realizadas_semana', v_w0,
      'semana_anterior', v_w1,
      'media_4_semanas', case when v_media4 is null then null else round(v_media4, 1) end,
      'var_semana_pct', case when v_w0 is not null and coalesce(v_w1, 0) > 0 then round((v_w0 - v_w1) / v_w1 * 100, 1) end,
      'var_media_pct', case when v_w0 is not null and coalesce(v_media4, 0) > 0 then round((v_w0 - v_media4) / v_media4 * 100, 1) end,
      'realizadas_30d', v_base,
      'desde', v_desde_real,
      'serie_dia', coalesce(v_serie_dia, '[]'::jsonb),
      'serie_mes', coalesce(v_serie_mes, '[]'::jsonb),
      'serie_semana', coalesce(v_serie_sem, '[]'::jsonb)),
    'atual', v_a,
    'anterior', v_b,
    'funil', jsonb_build_array(
      jsonb_build_object('id', 'contatos', 'nome', 'Contatos que chegaram', 'valor', (v_a ->> 'contatos')::numeric,
        'anterior', (v_b ->> 'contatos')::numeric),
      jsonb_build_object('id', 'respondidos', 'nome', 'Respondidos', 'valor', (v_a ->> 'respondidos')::numeric,
        'anterior', (v_b ->> 'respondidos')::numeric, 'taxa', round(v_resp_a, 1), 'taxa_anterior', round(v_resp_b, 1), 'meta', 100, 'meta_referencia', true),
      jsonb_build_object('id', 'pedidos', 'nome', 'Pediram ou receberam horário', 'valor', (v_a ->> 'pedidos')::numeric,
        'anterior', (v_b ->> 'pedidos')::numeric),
      jsonb_build_object('id', 'agendados', 'nome', 'Agendados', 'valor', (v_a ->> 'agendados')::numeric,
        'anterior', (v_b ->> 'agendados')::numeric, 'taxa', round(v_conv_a, 1), 'taxa_anterior', round(v_conv_b, 1),
        'meta', v_meta_conv, 'meta_referencia', v_meta_conv_ref),
      jsonb_build_object('id', 'compareceram', 'nome', 'Compareceram', 'valor', v_a -> 'realizadas',
        'anterior', v_b -> 'realizadas', 'taxa', round(v_comp_a, 1), 'taxa_anterior', round(v_comp_b, 1), 'meta', 90, 'meta_referencia', true),
      jsonb_build_object('id', 'voltaram', 'nome', 'Voltaram (a partir do 32º dia)', 'valor', (v_a ->> 'retornos')::numeric,
        'anterior', (v_b ->> 'retornos')::numeric, 'taxa', round(v_ret_a, 1), 'taxa_anterior', round(v_ret_b, 1))),
    'resposta', jsonb_build_object(
      'mediana_seg', v_a -> 'mediana_seg', 'mediana_anterior_seg', v_b -> 'mediana_seg',
      'mediana_comercial_seg', v_a -> 'mediana_comercial_seg', 'mediana_fora_seg', v_a -> 'mediana_fora_seg',
      'n_comercial', v_a -> 'n_comercial', 'n_fora', v_a -> 'n_fora',
      'pct_60s_comercial', case when (v_a ->> 'n_comercial')::numeric > 0 then round((v_a ->> 'ate_60s_comercial')::numeric / (v_a ->> 'n_comercial')::numeric * 100, 1) end,
      'pct_60s_fora', case when (v_a ->> 'n_fora')::numeric > 0 then round((v_a ->> 'ate_60s_fora')::numeric / (v_a ->> 'n_fora')::numeric * 100, 1) end,
      'meta_seg', 60, 'meta_referencia', true),
    'alavancas', v_alav,
    'resumo_ganho', jsonb_build_object('extras_mes', case when v_top_extras > 0 then round(v_top_extras, 1) end, 'crescimento_pct', case when v_top_extras > 0 then v_top_pct end,
                                       'alavancas', (select count(*) from jsonb_array_elements(v_alav) a where a ->> 'extras_mes' is not null), 'base_mes', v_base),
    'convenio', jsonb_build_object(
      'desde', v_conv_desde, 'total_agendados', v_conv_total, 'grupos', v_conv_grupos, 'top', v_conv_top,
      'faltam', jsonb_build_array(
        'Conversão do contato em agendamento por convênio: o convênio ainda não é guardado no cartão do contato.',
        'Tempo do primeiro contato até a consulta por convênio: mesmo motivo.',
        'Casos barrados por elegibilidade: o resultado do robô do convênio ainda não é gravado.')),
    'capacidade', jsonb_build_object('ocupacao_pct', null, 'aguardando', 'horarios_livres'),
    'escaparam_semana', jsonb_build_object(
      'faltas', v_semana -> 'faltas',
      'cancelamentos', v_semana -> 'cancelamentos',
      'sem_resposta', (v_semana ->> 'contatos')::int - (v_semana ->> 'respondidos')::int,
      'pedidos_parados_24h', v_parados,
      'retornos_vencidos', v_vencidos),
    'alertas', jsonb_build_object(
      'reclamacoes', (v_a ->> 'reclamacoes')::int,
      'urgencias', (v_a ->> 'urgencias')::int,
      'passagens_abertas', v_passagens));
end;
$$;
comment on function public.ic_mesa_calcular(date, date, text, boolean) is 'IC: tudo o que a Mesa do Diretor mostra, em JSON agregado, sem checar acesso. Uso interno (ic_mesa e o Guardião).';

create or replace function public.ic_mesa(p_inicio date default null, p_fim date default null, p_unidade text default 'IC')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.ic_mesa_tem_acesso() then
    raise exception 'sem acesso à Mesa do Diretor' using errcode = '42501';
  end if;
  return public.ic_mesa_calcular(p_inicio, p_fim, p_unidade, true);
end;
$$;
comment on function public.ic_mesa(date, date, text) is 'IC: Mesa do Diretor (consultas, funil, alavancas, convênio x particular). Só agregados. Quem tem acesso ao Painel Geral ou ao Sistema.';

-- ---------------------------------------------------------------------------
-- 6. Guardião
-- ---------------------------------------------------------------------------
create table if not exists public.ic_guardiao_relatorios (
  id               uuid primary key default gen_random_uuid(),
  semana_inicio    date not null,
  semana_fim       date not null,
  unidade          text not null default 'IC' check (unidade in ('IC', 'MF')),
  gerado_em        timestamptz not null default now(),
  status           text not null default 'gerando' check (status in ('gerando', 'ok', 'erro')),
  entrada_agregada jsonb,
  relatorio        jsonb,
  modelo           text,
  tokens_entrada   integer,
  tokens_saida     integer,
  erro             text,
  origem           text not null default 'cron' check (origem in ('cron', 'nova_tentativa', 'manual')),
  gerado_por       text
);
create index if not exists ic_guardiao_relatorios_semana_idx on public.ic_guardiao_relatorios (unidade, semana_inicio desc, gerado_em desc);
comment on table public.ic_guardiao_relatorios is 'IC: relatórios semanais do Guardião (histórico). A entrada é só agregado; sem dado pessoal. Escrita só pela função ic-guardiao.';

create table if not exists public.ic_guardiao_sugestoes_status (
  relatorio_id  uuid not null references public.ic_guardiao_relatorios (id) on delete cascade,
  indice        integer not null check (indice between 0 and 9),
  status        text not null check (status in ('vamos_fazer', 'ja_fazemos', 'agora_nao')),
  titulo        text,
  marcado_por   text,
  marcado_em    timestamptz not null default now(),
  primary key (relatorio_id, indice)
);
comment on table public.ic_guardiao_sugestoes_status is 'IC: o que a clínica decidiu de cada sugestão do Guardião (quem marcou e quando). O próximo relatório recebe isto.';

alter table public.ic_guardiao_relatorios enable row level security;
alter table public.ic_guardiao_sugestoes_status enable row level security;
revoke all on public.ic_guardiao_relatorios, public.ic_guardiao_sugestoes_status from public, anon, authenticated;
grant all on public.ic_guardiao_relatorios, public.ic_guardiao_sugestoes_status to service_role;

-- A semana (segunda a domingo) que o relatório cobre: a última semana completa.
create or replace function public.ic_guardiao_semana_alvo(p_ref date default null)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object('inicio', x.ini, 'fim', x.ini + 6)
    from (select (date_trunc('week', coalesce(p_ref, (now() at time zone 'America/Sao_Paulo')::date)::timestamp)::date - 7) as ini) x;
$$;

-- Tudo o que o Guardião lê: só números agregados.
create or replace function public.ic_guardiao_entrada(p_semana_inicio date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ini date := coalesce(p_semana_inicio, (public.ic_guardiao_semana_alvo() ->> 'inicio')::date);
  v_fim date := v_ini + 6;
  v_ant uuid;
  v_sug jsonb;
  v_dados jsonb;
begin
  v_dados := public.ic_mesa_calcular(v_ini, v_fim, 'IC', true);

  -- sugestões da semana anterior, com o que a clínica marcou
  select r.id into v_ant
    from public.ic_guardiao_relatorios r
   where r.unidade = 'IC' and r.status = 'ok' and r.semana_inicio < v_ini
   order by r.semana_inicio desc, r.gerado_em desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object(
           'titulo', s.e ->> 'titulo', 'acao', s.e ->> 'acao', 'como_medir', s.e ->> 'como_medir',
           'impacto_consultas_mes', s.e -> 'impacto_consultas_mes',
           'marcacao', coalesce(m.status, 'sem_marcacao')) order by s.n), '[]'::jsonb)
    into v_sug
    from public.ic_guardiao_relatorios r
   cross join lateral jsonb_array_elements(coalesce(r.relatorio -> 'sugestoes', '[]'::jsonb)) with ordinality as s(e, n)
    left join public.ic_guardiao_sugestoes_status m on m.relatorio_id = r.id and m.indice = s.n - 1
   where r.id = v_ant;

  return jsonb_build_object(
    'semana', jsonb_build_object('inicio', v_ini, 'fim', v_fim),
    'semana_dados', v_dados,
    'semanas_anteriores', (select jsonb_agg(jsonb_build_object(
        'inicio', v_ini - 7 * k, 'fim', v_fim - 7 * k,
        'dados', public.ic_mesa_calcular(v_ini - 7 * k, v_fim - 7 * k, 'IC', false)) order by k)
        from generate_series(1, 4) k),
    'mes_anterior', jsonb_build_object(
        'inicio', (v_ini - interval '1 month')::date, 'fim', (v_fim - interval '1 month')::date,
        'dados', public.ic_mesa_calcular((v_ini - interval '1 month')::date, (v_fim - interval '1 month')::date, 'IC', false)),
    'base_consultas_mes', v_dados -> 'norte' -> 'realizadas_30d',
    'sugestoes_anteriores', v_sug);
end;
$$;
comment on function public.ic_guardiao_entrada(date) is 'IC: números agregados que a função ic-guardiao envia à API. Só service_role.';

create or replace function public.ic_guardiao_lista(p_limite integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.ic_mesa_tem_acesso() then
    raise exception 'sem acesso ao Guardião' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', x.id, 'semana_inicio', x.semana_inicio, 'semana_fim', x.semana_fim, 'gerado_em', x.gerado_em,
             'resumo', x.relatorio ->> 'resumo') order by x.semana_inicio desc)
      from (select distinct on (r.semana_inicio) r.id, r.semana_inicio, r.semana_fim, r.gerado_em, r.relatorio
              from public.ic_guardiao_relatorios r
             where r.unidade = 'IC' and r.status = 'ok'
             order by r.semana_inicio desc, r.gerado_em desc
             limit greatest(1, least(coalesce(p_limite, 20), 100))) x), '[]'::jsonb);
end;
$$;

create or replace function public.ic_guardiao_relatorio(p_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.ic_guardiao_relatorios;
  v_alvo jsonb := public.ic_guardiao_semana_alvo();
  v_gerado boolean;
  v_ultimo record;
begin
  if not public.ic_mesa_tem_acesso() then
    raise exception 'sem acesso ao Guardião' using errcode = '42501';
  end if;
  if p_id is null then
    select * into r from public.ic_guardiao_relatorios x
     where x.unidade = 'IC' and x.status = 'ok' order by x.semana_inicio desc, x.gerado_em desc limit 1;
  else
    select * into r from public.ic_guardiao_relatorios x where x.id = p_id and x.status = 'ok';
  end if;
  v_gerado := exists (select 1 from public.ic_guardiao_relatorios x
                       where x.unidade = 'IC' and x.status = 'ok' and x.semana_inicio = (v_alvo ->> 'inicio')::date);
  select x.status, x.gerado_em into v_ultimo
    from public.ic_guardiao_relatorios x
   where x.unidade = 'IC' and x.semana_inicio = (v_alvo ->> 'inicio')::date
   order by x.gerado_em desc limit 1;
  return jsonb_build_object(
    'relatorio', case when r.id is null then null else jsonb_build_object(
        'id', r.id, 'semana_inicio', r.semana_inicio, 'semana_fim', r.semana_fim, 'gerado_em', r.gerado_em,
        'modelo', r.modelo, 'conteudo', r.relatorio,
        'marcacoes', coalesce((select jsonb_object_agg(m.indice::text, jsonb_build_object('status', m.status, 'por', split_part(coalesce(m.marcado_por, ''), '@', 1), 'em', m.marcado_em))
                                 from public.ic_guardiao_sugestoes_status m where m.relatorio_id = r.id), '{}'::jsonb)) end,
    'semana_esperada', v_alvo,
    'semana_gerada', v_gerado,
    -- "não foi gerado" só depois da hora em que o cron e a nova tentativa já deveriam ter rodado (segunda 7h30)
    'falhou', (not v_gerado) and now() >= (((v_alvo ->> 'fim')::date + 1)::timestamp + interval '7 hours 30 minutes') at time zone 'America/Sao_Paulo',
    'ultima_tentativa', case when v_ultimo.status is null then null else jsonb_build_object('status', v_ultimo.status, 'em', v_ultimo.gerado_em) end);
end;
$$;

create or replace function public.ic_guardiao_marcar(p_relatorio uuid, p_indice integer, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_eu public.users;
  v_titulo text;
begin
  v_eu := public.ic_usuario_atual();
  if v_eu.id is null or not public.ic_mesa_tem_acesso() then
    raise exception 'sem acesso ao Guardião' using errcode = '42501';
  end if;
  if p_status not in ('vamos_fazer', 'ja_fazemos', 'agora_nao') or p_indice is null or p_indice < 0 or p_indice > 9 then
    raise exception 'marcação inválida' using errcode = '22023';
  end if;
  select (r.relatorio -> 'sugestoes' -> p_indice) ->> 'titulo' into v_titulo
    from public.ic_guardiao_relatorios r where r.id = p_relatorio and r.status = 'ok';
  if not found or v_titulo is null then
    raise exception 'sugestão não encontrada' using errcode = '22023';
  end if;
  insert into public.ic_guardiao_sugestoes_status (relatorio_id, indice, status, titulo, marcado_por, marcado_em)
  values (p_relatorio, p_indice, p_status, v_titulo, v_eu.email, now())
  on conflict (relatorio_id, indice) do update
    set status = excluded.status, marcado_por = excluded.marcado_por, marcado_em = now();
  return jsonb_build_object('indice', p_indice, 'status', p_status, 'por', split_part(coalesce(v_eu.email, ''), '@', 1));
end;
$$;

-- O cron chama a função ic-guardiao com o segredo do cofre. Sem segredo ou endereço no cofre, só avisa no log.
create or replace function public.ic_guardiao_disparar(p_so_se_falhou boolean default false)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_token text;
  v_url text;
begin
  begin
    select decrypted_secret into v_token from vault.decrypted_secrets where name = 'ic_guardiao_token' limit 1;
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'ic_guardiao_url' limit 1;
  exception when others then
    raise notice 'ic_guardiao_disparar: cofre indisponível (%)', sqlerrm;
    return 'sem_cofre';
  end;
  if coalesce(v_token, '') = '' or coalesce(v_url, '') = '' then
    raise notice 'ic_guardiao_disparar: crie os segredos ic_guardiao_token e ic_guardiao_url no cofre (ver cabeçalho do SQL 77)';
    return 'sem_segredo';
  end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ic-guardiao', v_token),
    body := jsonb_build_object('acao', 'gerar', 'so_se_falhou', p_so_se_falhou, 'origem', case when p_so_se_falhou then 'nova_tentativa' else 'cron' end),
    timeout_milliseconds := 60000);
  return 'enviado';
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Permissões
-- ---------------------------------------------------------------------------
revoke all on function public.ic_mesa_tem_acesso() from public, anon;
revoke all on function public.ic_mesa_sc_dias() from public, anon, authenticated;
revoke all on function public.ic_mesa_calc_dia(date) from public, anon, authenticated;
revoke all on function public.ic_mesa_fechar_dia(date) from public, anon, authenticated;
revoke all on function public.ic_mesa_fechar_recentes() from public, anon, authenticated;
revoke all on function public.ic_mesa_dias(date, date) from public, anon, authenticated;
revoke all on function public.ic_mesa_somas(date, date) from public, anon, authenticated;
revoke all on function public.ic_mesa_alavanca(text, text, numeric, numeric, numeric, boolean, numeric, numeric, text, text) from public, anon, authenticated;
revoke all on function public.ic_mesa_calcular(date, date, text, boolean) from public, anon, authenticated;
revoke all on function public.ic_mesa(date, date, text) from public, anon;
revoke all on function public.ic_guardiao_semana_alvo(date) from public, anon;
revoke all on function public.ic_guardiao_entrada(date) from public, anon, authenticated;
revoke all on function public.ic_guardiao_lista(integer) from public, anon;
revoke all on function public.ic_guardiao_relatorio(uuid) from public, anon;
revoke all on function public.ic_guardiao_marcar(uuid, integer, text) from public, anon;
revoke all on function public.ic_guardiao_disparar(boolean) from public, anon, authenticated;

grant execute on function public.ic_mesa_tem_acesso() to authenticated, service_role;
grant execute on function public.ic_mesa_sc_dias() to service_role;
grant execute on function public.ic_mesa_calc_dia(date) to service_role;
grant execute on function public.ic_mesa_fechar_dia(date) to service_role;
grant execute on function public.ic_mesa_fechar_recentes() to service_role;
grant execute on function public.ic_mesa_dias(date, date) to service_role;
grant execute on function public.ic_mesa_somas(date, date) to service_role;
grant execute on function public.ic_mesa_alavanca(text, text, numeric, numeric, numeric, boolean, numeric, numeric, text, text) to service_role;
grant execute on function public.ic_mesa_calcular(date, date, text, boolean) to service_role;
grant execute on function public.ic_mesa(date, date, text) to authenticated, service_role;
grant execute on function public.ic_guardiao_semana_alvo(date) to authenticated, service_role;
grant execute on function public.ic_guardiao_entrada(date) to service_role;
grant execute on function public.ic_guardiao_lista(integer) to authenticated, service_role;
grant execute on function public.ic_guardiao_relatorio(uuid) to authenticated, service_role;
grant execute on function public.ic_guardiao_marcar(uuid, integer, text) to authenticated, service_role;
grant execute on function public.ic_guardiao_disparar(boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 8. Preencher para trás o que dá para calcular (CRM desde a primeira chegada; agenda desde a 1ª foto)
-- ---------------------------------------------------------------------------
do $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ini date := least(
    coalesce((select min(coalesce(k.lead_chegou_em, k.created_at) at time zone 'America/Sao_Paulo')::date
                from public.clientes_crm k where k.deleted_at is null and k.mesclado_para is null), v_hoje),
    coalesce((select min(s.inicio at time zone 'America/Sao_Paulo')::date from public.ic_sc_agendamentos s), v_hoje));
  v_dia date;
begin
  for v_dia in select (v_ini + g.i) from generate_series(0, greatest(v_hoje - v_ini - 1, 0)) g(i) where (v_ini + g.i) < v_hoje loop
    perform public.ic_mesa_fechar_dia(v_dia);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Jobs (pg_cron roda em UTC; São Paulo = UTC-3 o ano todo)
-- ---------------------------------------------------------------------------
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'ic-mesa-fechar-dia') then perform cron.unschedule('ic-mesa-fechar-dia'); end if;
    perform cron.schedule('ic-mesa-fechar-dia', '50 2 * * *', $job$ select public.ic_mesa_fechar_recentes() $job$);
    if exists (select 1 from cron.job where jobname = 'ic-guardiao-semanal') then perform cron.unschedule('ic-guardiao-semanal'); end if;
    perform cron.schedule('ic-guardiao-semanal', '0 10 * * 1', $job$ select public.ic_guardiao_disparar(false) $job$);
    if exists (select 1 from cron.job where jobname = 'ic-guardiao-nova-tentativa') then perform cron.unschedule('ic-guardiao-nova-tentativa'); end if;
    perform cron.schedule('ic-guardiao-nova-tentativa', '15 10 * * 1', $job$ select public.ic_guardiao_disparar(true) $job$);
  else
    raise notice 'pg_cron não instalado: jobs da Mesa e do Guardião não agendados (normal fora do Supabase)';
  end if;
end
$cron$;

commit;

-- ---------------------------------------------------------------------------
-- Conferência:
--   select public.ic_mesa_calc_dia((now() at time zone 'America/Sao_Paulo')::date - 1);
--   select dia, contatos, realizadas, faltas from public.ic_mesa_diario order by dia desc limit 10;
--   select jobname, schedule from cron.job where jobname like 'ic-mesa%' or jobname like 'ic-guardiao%';
--
-- ROLLBACK (a Mesa e o Guardião somem; o Relatório do Dono, SQL 65, segue funcionando):
-- begin;
-- select cron.unschedule('ic-mesa-fechar-dia'); select cron.unschedule('ic-guardiao-semanal'); select cron.unschedule('ic-guardiao-nova-tentativa');
-- drop function if exists public.ic_guardiao_disparar(boolean), public.ic_guardiao_marcar(uuid, integer, text),
--   public.ic_guardiao_relatorio(uuid), public.ic_guardiao_lista(integer), public.ic_guardiao_entrada(date),
--   public.ic_guardiao_semana_alvo(date), public.ic_mesa(date, date, text), public.ic_mesa_calcular(date, date, text, boolean),
--   public.ic_mesa_alavanca(text, text, numeric, numeric, numeric, boolean, numeric, numeric, text, text), public.ic_mesa_somas(date, date),
--   public.ic_mesa_dias(date, date), public.ic_mesa_fechar_recentes(), public.ic_mesa_fechar_dia(date),
--   public.ic_mesa_calc_dia(date), public.ic_mesa_sc_dias(), public.ic_mesa_tem_acesso();
-- drop table if exists public.ic_guardiao_sugestoes_status, public.ic_guardiao_relatorios, public.ic_mesa_diario;
-- commit;
