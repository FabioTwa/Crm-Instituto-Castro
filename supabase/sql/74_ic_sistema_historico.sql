-- 74_ic_sistema_historico.sql
-- Histórico real para o painel do administrador (ic-sistema), a partir do que o banco já guarda:
--   sc_dias     uma foto por dia da agenda inteira do Support Clinic (robô diário, ic_sc_importacoes):
--               contagem por status (Atendido, Faltou, Cancelado...). A diferença entre um dia e o
--               anterior dá quantos foram atendidos e quantos faltaram em cada dia.
--   sc_leads    consultas no Support Clinic de pacientes que vieram pelo WhatsApp (ic_sc_agendamentos),
--               com a origem do card no CRM: mostra quem agendou e quem compareceu.
--   whatsapp    quedas do WhatsApp da Jully (ic_whatsapp_quedas).
--   jully_ia    uso da Jully em 30 dias (ia_decisoes_log): respostas geradas, tempo médio.
-- Quem pode: quem tem acesso ao sistema (ic_sistema_tem_acesso, SQL 72).
-- LGPD: nada de nome, CPF ou telefone; só contagens. Só leitura.

create or replace function public.ic_sistema_historico()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_res jsonb;
begin
  if not public.ic_sistema_tem_acesso() then
    raise exception 'sem acesso ao sistema' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'gerado_em', now(),
    -- última foto de cada dia (o robô roda uma vez por dia; se rodar mais, fica a última)
    'sc_dias', coalesce((
      select jsonb_agg(jsonb_build_object(
               'dia', d.dia, 'periodo_ini', d.periodo_ini, 'periodo_fim', d.periodo_fim,
               'linhas', d.linhas, 'status', d.por_status, 'em', d.criado_em) order by d.dia)
        from (select distinct on ((i.criado_em at time zone v_tz)::date)
                     (i.criado_em at time zone v_tz)::date as dia, i.periodo_ini, i.periodo_fim, i.linhas, i.por_status, i.criado_em
                from public.ic_sc_importacoes i
               where i.por_status is not null
               order by (i.criado_em at time zone v_tz)::date, i.criado_em desc) d), '[]'::jsonb),
    'sc_leads', coalesce((
      select jsonb_agg(jsonb_build_object('origem', x.origem, 'status', x.status, 'total', x.total))
        from (select coalesce(nullif(btrim(c.fonte_lead), ''), nullif(btrim(c.origem), ''), 'Não informado') as origem,
                     s.status, count(*) as total
                from public.ic_sc_agendamentos s
                left join public.clientes_crm c on c.id = s.cliente_crm_id
               group by 1, 2) x), '[]'::jsonb),
    'sc_leads_desde', (select min(s.inicio)::date from public.ic_sc_agendamentos s),
    'whatsapp', coalesce((
      select jsonb_agg(jsonb_build_object(
               'desde', q.desconectado_em, 'ate', q.reconectado_em,
               'min', case when q.reconectado_em is null then null
                           else round(extract(epoch from (q.reconectado_em - q.desconectado_em)) / 60) end)
               order by q.desconectado_em desc)
        from public.ic_whatsapp_quedas q), '[]'::jsonb),
    'jully_ia', (
      select jsonb_build_object(
               'respostas_30d', count(*) filter (where l.modelo is not null),
               'latencia_media_ms', round(avg(l.latencia_ms) filter (where l.modelo is not null)),
               'enviadas_30d', count(*) filter (where l.resposta_enviada))
        from public.ia_decisoes_log l
       where l.criado_em >= now() - interval '30 days')
  ) into v_res;

  return v_res;
end;
$$;
revoke all on function public.ic_sistema_historico() from public, anon;
grant execute on function public.ic_sistema_historico() to authenticated;
comment on function public.ic_sistema_historico() is 'IC: histórico real do painel do administrador (fotos diárias do Support Clinic, consultas de leads, quedas do WhatsApp, uso da Jully). Só leitura, só contagens.';
