-- 60 Painel Geral (visão do presidente)
--
-- O que faz:
--   1. Tabela ic_painel_acesso: lista de quem pode abrir a tela Painel Geral.
--      O acesso é por PESSOA (não por perfil): ser Admin não libera sozinho.
--      Nasce com o login dev@estudiowa.com.br (Fábio).
--   2. ic_painel_tem_acesso(): true se a pessoa logada (ativa) está na lista.
--   3. ic_painel_usuarios(): ids liberados (só para quem já tem acesso).
--   4. ic_painel_definir_acesso(user_id, liberar): libera/retira. Só quem tem
--      o acesso E é Admin. Ninguém retira o próprio acesso (evita ficar sem
--      ninguém). Grava em audit_log_critico.
--   5. ic_painel_geral(inicio, fim): todos os indicadores em um JSON. Só quem
--      tem o acesso. LGPD: nenhum nome completo, telefone, e-mail ou texto de
--      mensagem sai daqui; pessoas aparecem como primeiro nome + 4 últimos
--      dígitos do telefone.
--
-- Só aditiva: não altera tabela nem função existente.
-- Idempotente: pode rodar de novo.
-- Depende de: 14 (ic_usuario_atual, ic_eh_admin), 17, 55, 58.
-- ROLLBACK no fim do arquivo.

begin;

-- ---------------------------------------------------------------------------
-- 1. Lista de acesso
-- ---------------------------------------------------------------------------
create table if not exists public.ic_painel_acesso (
    user_id       text primary key references public.users(id) on delete cascade,
    concedido_por text,
    concedido_em  timestamptz not null default now()
);
comment on table public.ic_painel_acesso is 'IC: quem pode abrir o Painel Geral (visão do presidente). Escrita só pela função ic_painel_definir_acesso.';

alter table public.ic_painel_acesso enable row level security;
revoke all on public.ic_painel_acesso from anon, authenticated;
grant all on public.ic_painel_acesso to service_role;

insert into public.ic_painel_acesso (user_id, concedido_por)
select u.id, 'sql_60'
from public.users u
where lower(u.email) = 'dev@estudiowa.com.br'
on conflict (user_id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Tem acesso?
-- ---------------------------------------------------------------------------
create or replace function public.ic_painel_tem_acesso()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select true
    from public.ic_usuario_atual() u
    join public.ic_painel_acesso a on a.user_id = u.id
    where u.id is not null and coalesce(u.status, 'ativo') <> 'inativo'
  ), false);
$$;
comment on function public.ic_painel_tem_acesso() is 'IC: a pessoa logada pode abrir o Painel Geral.';

-- ---------------------------------------------------------------------------
-- 3. Quem está liberado (para a tela Usuários)
-- ---------------------------------------------------------------------------
create or replace function public.ic_painel_usuarios()
returns setof text
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.ic_painel_tem_acesso() then
    raise exception 'sem acesso ao Painel Geral' using errcode = '42501';
  end if;
  return query select a.user_id from public.ic_painel_acesso a;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Liberar / retirar
-- ---------------------------------------------------------------------------
create or replace function public.ic_painel_definir_acesso(p_user_id text, p_liberar boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_eu public.users;
  v_alvo public.users;
  v_tinha boolean;
begin
  v_eu := public.ic_usuario_atual();
  if v_eu.id is null or not public.ic_painel_tem_acesso() or not public.ic_eh_admin() then
    raise exception 'Só quem tem acesso ao Painel Geral e é Administrador pode liberar esse acesso.' using errcode = '42501';
  end if;
  if p_user_id is null or p_liberar is null then
    raise exception 'parâmetros inválidos' using errcode = '22023';
  end if;
  select * into v_alvo from public.users where id = p_user_id;
  if v_alvo.id is null then
    raise exception 'usuário não encontrado' using errcode = 'P0002';
  end if;
  if v_alvo.id = v_eu.id and not p_liberar then
    raise exception 'Você não pode retirar o seu próprio acesso.' using errcode = '42501';
  end if;

  v_tinha := exists (select 1 from public.ic_painel_acesso where user_id = p_user_id);

  if p_liberar and not v_tinha then
    insert into public.ic_painel_acesso (user_id, concedido_por) values (p_user_id, v_eu.email);
    insert into public.audit_log_critico (tabela, operacao, registro_id, user_id, dados_antes, dados_depois)
    values ('ic_painel_acesso', 'INSERT', p_user_id, v_eu.id, null,
            jsonb_build_object('usuario', v_alvo.email, 'painel_geral', true));
  elsif not p_liberar and v_tinha then
    delete from public.ic_painel_acesso where user_id = p_user_id;
    insert into public.audit_log_critico (tabela, operacao, registro_id, user_id, dados_antes, dados_depois)
    values ('ic_painel_acesso', 'DELETE', p_user_id, v_eu.id,
            jsonb_build_object('usuario', v_alvo.email, 'painel_geral', true), null);
  end if;
  return p_liberar;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Indicadores
-- ---------------------------------------------------------------------------
-- Pessoa no painel: primeiro nome + 4 últimos dígitos do telefone.
create or replace function public.ic_painel_pessoa(p_nome text, p_telefone text)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(nullif(split_part(btrim(coalesce(p_nome, '')), ' ', 1), ''), 'Sem nome')
      || case when length(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g')) >= 4
              then ' (final ' || right(regexp_replace(p_telefone, '\D', '', 'g'), 4) || ')'
              else '' end;
$$;

create or replace function public.ic_painel_geral(p_inicio date default null, p_fim date default null)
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
  v_ini timestamptz;
  v_fim timestamptz;
  v_res jsonb;
begin
  if not public.ic_painel_tem_acesso() then
    raise exception 'sem acesso ao Painel Geral' using errcode = '42501';
  end if;
  if v_fim_d < v_ini_d then
    raise exception 'período inválido' using errcode = '22023';
  end if;
  if v_fim_d - v_ini_d > 400 then
    v_ini_d := v_fim_d - 400;   -- teto de ~13 meses: protege o banco
  end if;
  v_ini := v_ini_d::timestamp at time zone v_tz;
  v_fim := (v_fim_d + 1)::timestamp at time zone v_tz;

  with
  cards as (
    select c.* from public.clientes_crm c
    where c.deleted_at is null and c.mesclado_para is null
  ),
  novos as (
    select * from cards where coalesce(lead_chegou_em, created_at) >= v_ini and coalesce(lead_chegou_em, created_at) < v_fim
  ),
  -- Quando cada card entrou na etapa atual (último registro no histórico).
  entrada_etapa as (
    select c.id, c.etapa,
           coalesce((select max(h.created_at) from public.crm_historico h
                     where h.cliente_id = c.id and h.etapa_nova = c.etapa), c.updated_at, c.created_at) as desde
    from cards c
  ),
  aguardando as (
    select c.id, public.ic_painel_pessoa(c.nome, c.telefone) as pessoa, f.nome as funil, e.desde,
           extract(epoch from (now() - e.desde)) / 3600.0 as horas
    from cards c
    join entrada_etapa e on e.id = c.id
    left join public.crm_funis f on f.id = c.funil_id
    where c.etapa = 'agendamento_pendente'
  ),
  msgs as (
    select m.cliente_crm_id, m.direcao, m.autor, m.tipo, m.criada_em
    from public.crm_conversas m
    where m.criada_em >= v_ini and m.criada_em < v_fim
      and coalesce(m.tipo, '') not in ('reacao')
  ),
  -- Tempo de resposta: cada mensagem do paciente até a próxima resposta enviada (Jully ou equipe).
  respostas as (
    select extract(epoch from (r.criada_em - m.criada_em)) as seg
    from public.crm_conversas m
    join lateral (
      select e.criada_em from public.crm_conversas e
      where e.cliente_crm_id = m.cliente_crm_id and e.direcao = 'enviada' and e.criada_em >= m.criada_em
      order by e.criada_em limit 1
    ) r on true
    where m.direcao = 'recebida' and coalesce(m.tipo, '') <> 'reacao'
      and m.criada_em >= v_ini and m.criada_em < v_fim
      -- só a primeira mensagem de cada "rodada" (a anterior do card não é do paciente)
      and not exists (
        select 1 from public.crm_conversas p
        where p.cliente_crm_id = m.cliente_crm_id and p.criada_em < m.criada_em
          and p.criada_em > m.criada_em - interval '12 hours'
          and p.direcao = 'recebida'
          and not exists (select 1 from public.crm_conversas q
                          where q.cliente_crm_id = m.cliente_crm_id and q.direcao = 'enviada'
                            and q.criada_em > p.criada_em and q.criada_em <= m.criada_em)
      )
  ),
  primeira as (
    select extract(epoch from (
      (select min(e.criada_em) from public.crm_conversas e
        where e.cliente_crm_id = n.id and e.direcao = 'enviada'
          and e.criada_em >= (select min(r.criada_em) from public.crm_conversas r where r.cliente_crm_id = n.id and r.direcao = 'recebida'))
      - (select min(r.criada_em) from public.crm_conversas r where r.cliente_crm_id = n.id and r.direcao = 'recebida')
    )) as seg
    from novos n
  ),
  sc as (
    select s.* from public.ic_sc_agendamentos s where s.inicio >= v_ini and s.inicio < v_fim
  ),
  rec as (
    select a.* from public.ic_alertas_reclamacao a where coalesce(a.recebida_em, a.criado_em) >= v_ini and coalesce(a.recebida_em, a.criado_em) < v_fim
  ),
  hof as (
    select h.* from public.ia_handoffs h where h.criado_em >= v_ini and h.criado_em < v_fim
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object('inicio', v_ini_d, 'fim', v_fim_d),
    'gerado_em', now(),

    'resumo', jsonb_build_object(
      'leads_periodo', (select count(*) from novos),
      'leads_mes_atual', (select count(*) from cards where coalesce(lead_chegou_em, created_at) >= date_trunc('month', v_hoje)::timestamp at time zone v_tz),
      'leads_mes_anterior', (select count(*) from cards
                             where coalesce(lead_chegou_em, created_at) >= (date_trunc('month', v_hoje) - interval '1 month')::timestamp at time zone v_tz
                               and coalesce(lead_chegou_em, created_at) < date_trunc('month', v_hoje)::timestamp at time zone v_tz),
      'em_atendimento', (select count(*) from cards where etapa not in ('fechado', 'cliente_antigo')),
      'aguardando_agendamento', (select count(*) from aguardando),
      'aguardando_mais_24h', (select count(*) from aguardando where horas >= 24),
      'maior_espera_horas', (select round(max(horas)::numeric, 1) from aguardando),
      'consultas_confirmadas', (select count(*) from cards where etapa = 'visita_confirmada'),
      'consultas_realizadas_periodo', (select count(*) from public.crm_historico h
                                       where h.etapa_nova = 'consulta_realizada' and h.created_at >= v_ini and h.created_at < v_fim),
      'reclamacoes_periodo', (select count(*) from rec),
      'handoffs_pendentes', (select count(*) from public.ia_handoffs where atendido_em is null and motivo <> 'agendamento_confirmado')
    ),

    'leads_por_mes', (
      select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(m.mes, 'YYYY-MM'), 'total', m.total) order by m.mes), '[]'::jsonb)
      from (
        select g.mes, (select count(*) from cards c
                       where coalesce(c.lead_chegou_em, c.created_at) >= g.mes::timestamp at time zone v_tz
                         and coalesce(c.lead_chegou_em, c.created_at) < (g.mes + interval '1 month')::timestamp at time zone v_tz) as total
        from generate_series(date_trunc('month', v_hoje) - interval '5 months', date_trunc('month', v_hoje), interval '1 month') g(mes)
      ) m
    ),

    'leads_por_dia', (
      select coalesce(jsonb_agg(jsonb_build_object('dia', d.dia, 'total', d.total) order by d.dia), '[]'::jsonb)
      from (
        select g.dia::date as dia,
               (select count(*) from novos n where (coalesce(n.lead_chegou_em, n.created_at) at time zone v_tz)::date = g.dia::date) as total
        from generate_series(v_ini_d, v_fim_d, interval '1 day') g(dia)
      ) d
    ),

    'funil', (
      select coalesce(jsonb_agg(jsonb_build_object('funil', x.funil, 'etapa', x.etapa, 'rotulo', x.rotulo, 'cor', x.cor, 'ordem', x.ordem, 'total', x.total)
                                order by x.funil_ordem, x.ordem), '[]'::jsonb)
      from (
        select f.nome as funil, f.ordem as funil_ordem, e.nome as etapa, coalesce(e.label, e.nome) as rotulo, e.cor, e.ordem,
               (select count(*) from cards c where c.funil_id = f.id and c.etapa = e.nome) as total
        from public.crm_funis f
        join public.crm_funil_etapas e on e.funil_id = f.id
        where f.excluido_em is null and coalesce(f.ativo, true)
          and exists (select 1 from cards c where c.funil_id = f.id)
      ) x
    ),

    'aguardando', (
      select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'pessoa', a.pessoa, 'funil', a.funil, 'desde', a.desde,
                                                   'horas', round(a.horas::numeric, 1)) order by a.desde), '[]'::jsonb)
      from (select * from aguardando order by desde limit 100) a
    ),

    'atendimento', jsonb_build_object(
      'mensagens_recebidas', (select count(*) from msgs where direcao = 'recebida'),
      'respostas_jully', (select count(*) from msgs where direcao = 'enviada' and autor = 'ia'),
      'respostas_equipe', (select count(*) from msgs where direcao = 'enviada' and coalesce(autor, '') <> 'ia'),
      'audios_recebidos', (select count(*) from msgs where direcao = 'recebida' and tipo = 'audio'),
      'conversas_ativas', (select count(distinct cliente_crm_id) from msgs),
      'resposta_mediana_seg', (select round(percentile_cont(0.5) within group (order by seg)::numeric) from respostas where seg >= 0),
      'resposta_p90_seg', (select round(percentile_cont(0.9) within group (order by seg)::numeric) from respostas where seg >= 0),
      'primeira_resposta_mediana_seg', (select round(percentile_cont(0.5) within group (order by seg)::numeric) from primeira where seg >= 0),
      'sem_resposta', (select count(*) from cards c
                       where c.ultima_mensagem_direcao = 'recebida' and c.ultima_mensagem_em < now() - interval '1 hour'
                         and c.etapa not in ('fechado', 'cliente_antigo'))
    ),

    'handoffs', (
      select coalesce(jsonb_agg(jsonb_build_object('motivo', h.motivo, 'total', h.total, 'pendentes', h.pendentes) order by h.total desc), '[]'::jsonb)
      from (select motivo, count(*) as total, count(*) filter (where atendido_em is null) as pendentes from hof group by motivo) h
    ),

    'reclamacoes', (
      select coalesce(jsonb_agg(jsonb_build_object('pessoa', public.ic_painel_pessoa(r.nome, r.telefone), 'motivo', r.motivo,
                                                   'quando', coalesce(r.recebida_em, r.criado_em)) order by coalesce(r.recebida_em, r.criado_em) desc), '[]'::jsonb)
      from (select * from rec order by coalesce(recebida_em, criado_em) desc limit 20) r
    ),

    'agenda_clinica', jsonb_build_object(
      'por_status', (select coalesce(jsonb_object_agg(coalesce(status, 'Sem status'), total), '{}'::jsonb)
                     from (select status, count(*) as total from sc group by status) s),
      'vieram_do_crm', (select count(*) from sc where cliente_crm_id is not null),
      'total', (select count(*) from sc),
      'ultima_importacao', (select max(criado_em) from public.ic_sc_importacoes)
    ),

    'origem', (
      select coalesce(jsonb_agg(jsonb_build_object('origem', o.origem, 'total', o.total) order by o.total desc), '[]'::jsonb)
      from (
        select case when observacoes ilike '%veio pelo número antigo%' or observacoes ilike '%veio pelo numero antigo%' then 'numero_antigo'
                    else coalesce(nullif(origem, ''), 'nao_informada') end as origem,
               count(*) as total
        from novos group by 1
      ) o
    ),

    'whatsapp', (
      select jsonb_build_object('estado', vw.zapi_estado, 'desde', vw.zapi_estado_desde)
      from public.vendedores_whatsapp vw
      where coalesce(vw.ativo, true)
      order by vw.zapi_estado_desde desc nulls last
      limit 1
    )
  ) into v_res;

  return v_res;
end;
$$;
comment on function public.ic_painel_geral(date, date) is 'IC: indicadores do Painel Geral. Só para quem está em ic_painel_acesso. Sem dados pessoais além de primeiro nome + final do telefone.';

-- Permissões: só usuário logado (as funções conferem o acesso por dentro).
revoke all on function public.ic_painel_tem_acesso() from public, anon;
revoke all on function public.ic_painel_usuarios() from public, anon;
revoke all on function public.ic_painel_definir_acesso(text, boolean) from public, anon;
revoke all on function public.ic_painel_geral(date, date) from public, anon;
revoke all on function public.ic_painel_pessoa(text, text) from public, anon, authenticated;
grant execute on function public.ic_painel_tem_acesso() to authenticated, service_role;
grant execute on function public.ic_painel_usuarios() to authenticated, service_role;
grant execute on function public.ic_painel_definir_acesso(text, boolean) to authenticated, service_role;
grant execute on function public.ic_painel_geral(date, date) to authenticated, service_role;
grant execute on function public.ic_painel_pessoa(text, text) to service_role;

commit;

-- ---------------------------------------------------------------------------
-- ROLLBACK:
-- begin;
-- drop function if exists public.ic_painel_geral(date, date);
-- drop function if exists public.ic_painel_pessoa(text, text);
-- drop function if exists public.ic_painel_definir_acesso(text, boolean);
-- drop function if exists public.ic_painel_usuarios();
-- drop function if exists public.ic_painel_tem_acesso();
-- drop table if exists public.ic_painel_acesso;
-- commit;
