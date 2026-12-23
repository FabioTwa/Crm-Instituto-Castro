-- 71_ic_gestao_dados_reais.sql
-- Dados reais para a Gestão do sistema interno (/gestao em ic-sistema e no CRM).
--
-- public.ic_gestao_dados() devolve, num só JSON, tudo o que já existe de real no banco:
--   agenda      agenda do dia vinda do Support Clinic (última exportação ok que cobre hoje),
--               com o status do Support Clinic e o check-in do totem/recepção;
--   crm         leads, etapas, origem, tempo de primeira resposta, aguardando agendamento;
--   jully       mensagens da semana (paciente, Jully, equipe), passagens para humano, reclamações;
--   operacao    máquina dedicada, totens, WhatsApp e última exportação.
-- Quem pode: qualquer usuário ATIVO do sistema (ic_sistema_tem_acesso, SQL 70), a mesma
-- regra da recepção, que já mostra os nomes do dia.
-- LGPD: nunca devolve CPF (só se há CPF cadastrado) nem telefone inteiro (só o final).
-- Só leitura. Não altera nada.

create or replace function public.ic_gestao_dados()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Sao_Paulo';
  v_hoje date := (now() at time zone v_tz)::date;
  v_ini_hoje timestamptz := v_hoje::timestamp at time zone v_tz;
  v_ini_mes timestamptz := date_trunc('month', v_hoje)::timestamp at time zone v_tz;
  v_ini_7d timestamptz := (v_hoje - 6)::timestamp at time zone v_tz;
  v_ini_30d timestamptz := (v_hoje - 29)::timestamp at time zone v_tz;
  v_exp public.ic_totem_exportacoes;
  v_res jsonb;
begin
  if not public.ic_sistema_tem_acesso() then
    raise exception 'sem acesso ao sistema' using errcode = '42501';
  end if;

  select * into v_exp
    from public.ic_totem_exportacoes e
   where e.status = 'ok' and v_hoje between e.periodo_inicio and e.periodo_fim
   order by e.criada_em desc
   limit 1;

  with
  ag as (
    select a.id, a.codigo, a.inicio, a.fim, a.profissional, a.especialidade, a.marca,
           coalesce(nullif(btrim(a.convenio), ''), p.convenio) as convenio, a.status,
           p.chave, p.nome, right(regexp_replace(coalesce(p.telefone, ''), '\D', '', 'g'), 4) as tel_final,
           (p.cpf_cifrado is not null) as tem_cpf
      from public.ic_totem_agendamentos a
      join public.ic_totem_pacientes p on p.id = a.paciente_id
     where v_exp.id is not null and a.exportacao_id = v_exp.id
       and (a.inicio at time zone v_tz)::date = v_hoje
  ),
  ck as (
    select c.chave, c.status, c.feito_em, c.via from public.ic_totem_checkins c where c.dia = v_hoje
  ),
  cards as (
    select c.* from public.clientes_crm c where c.deleted_at is null and c.mesclado_para is null
  ),
  msgs as (
    select m.direcao, m.autor, m.tipo, m.cliente_crm_id from public.crm_conversas m
     where m.criada_em >= v_ini_7d and coalesce(m.tipo, '') <> 'reacao'
  )
  select jsonb_build_object(
    'gerado_em', now(),
    'hoje', v_hoje,
    'agenda', jsonb_build_object(
      'exportacao', case when v_exp.id is null then null else jsonb_build_object(
        'criada_em', v_exp.criada_em, 'motivo', v_exp.motivo,
        'pacientes', v_exp.qtd_pacientes, 'agendamentos', v_exp.qtd_agendamentos) end,
      'itens', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'codigo', ag.codigo,
                 'hora', to_char(ag.inicio at time zone v_tz, 'HH24:MI'),
                 'fim', to_char(ag.fim at time zone v_tz, 'HH24:MI'),
                 'profissional', ag.profissional, 'especialidade', ag.especialidade, 'marca', ag.marca,
                 'convenio', ag.convenio, 'status', ag.status,
                 'chave', ag.chave, 'nome', ag.nome, 'tel_final', nullif(ag.tel_final, ''), 'tem_cpf', ag.tem_cpf,
                 'checkin', (select jsonb_build_object('status', ck.status, 'em', to_char(ck.feito_em at time zone v_tz, 'HH24:MI'), 'via', ck.via)
                               from ck where ck.chave = ag.chave limit 1))
               order by ag.inicio, ag.profissional)
          from ag), '[]'::jsonb)
    ),
    'crm', jsonb_build_object(
      'leads_hoje', (select count(*) from cards where coalesce(lead_chegou_em, created_at) >= v_ini_hoje),
      'leads_7d', (select count(*) from cards where coalesce(lead_chegou_em, created_at) >= v_ini_7d),
      'leads_mes', (select count(*) from cards where coalesce(lead_chegou_em, created_at) >= v_ini_mes),
      'leads_total', (select count(*) from cards),
      'aguardando_agendamento', (select count(*) from cards where etapa = 'agendamento_pendente'),
      'consultas_confirmadas', (select count(*) from cards where etapa = 'visita_confirmada'),
      'primeira_resposta_mediana_seg', (
        select round(percentile_cont(0.5) within group (order by extract(epoch from (primeira_resposta_em - coalesce(lead_chegou_em, created_at))))::numeric)
          from cards where primeira_resposta_em is not null and coalesce(lead_chegou_em, created_at) >= v_ini_30d
           and primeira_resposta_em >= coalesce(lead_chegou_em, created_at)),
      'leads_por_dia', (
        select coalesce(jsonb_agg(jsonb_build_object('dia', g.d, 'total',
                 (select count(*) from cards c where (coalesce(c.lead_chegou_em, c.created_at) at time zone v_tz)::date = g.d)) order by g.d), '[]'::jsonb)
          from (select (v_hoje - i) as d from generate_series(0, 13) i) g),
      'etapas', (
        select coalesce(jsonb_agg(jsonb_build_object('etapa', x.rotulo, 'total', x.total) order by x.ordem), '[]'::jsonb)
          from (select coalesce(e.label, e.nome) as rotulo, min(e.ordem) as ordem, count(c.id) as total
                  from public.crm_funil_etapas e
                  join public.crm_funis f on f.id = e.funil_id and f.excluido_em is null and coalesce(f.ativo, true)
                  left join cards c on c.funil_id = e.funil_id and c.etapa = e.nome
                 group by 1 having count(c.id) > 0) x),
      'origens', (
        select coalesce(jsonb_agg(jsonb_build_object('origem', o.origem, 'total', o.total) order by o.total desc), '[]'::jsonb)
          from (select coalesce(nullif(btrim(fonte_lead), ''), nullif(btrim(origem), ''), 'Não informado') as origem, count(*) as total
                  from cards where coalesce(lead_chegou_em, created_at) >= v_ini_30d
                 group by 1 order by 2 desc limit 8) o)
    ),
    'jully', jsonb_build_object(
      'recebidas_7d', (select count(*) from msgs where direcao = 'recebida'),
      'jully_7d', (select count(*) from msgs where direcao = 'enviada' and autor = 'ia'),
      'equipe_7d', (select count(*) from msgs where direcao = 'enviada' and coalesce(autor, '') <> 'ia'),
      'audios_7d', (select count(*) from msgs where direcao = 'recebida' and tipo = 'audio'),
      'conversas_7d', (select count(distinct cliente_crm_id) from msgs),
      'passagens_abertas', (select count(*) from public.ia_handoffs where atendido_em is null and motivo <> 'agendamento_confirmado'),
      'passagens_30d', (
        select coalesce(jsonb_agg(jsonb_build_object('motivo', h.motivo, 'total', h.total, 'abertas', h.abertas) order by h.total desc), '[]'::jsonb)
          from (select motivo, count(*) as total, count(*) filter (where atendido_em is null) as abertas
                  from public.ia_handoffs where criado_em >= v_ini_30d group by motivo) h),
      'reclamacoes_30d', (select count(*) from public.ic_alertas_reclamacao where coalesce(recebida_em, criado_em) >= v_ini_30d)
    ),
    'operacao', jsonb_build_object(
      'maquinas', (select coalesce(jsonb_agg(jsonb_build_object('nome', m.nome, 'ultimo_sinal', m.ultimo_sinal, 'versao', m.versao) order by m.nome), '[]'::jsonb)
                     from public.ic_maquinas m where m.ativa),
      'totens', (select coalesce(jsonb_agg(jsonb_build_object('nome', t.nome, 'tipo', t.tipo, 'ultimo_sinal', t.ultimo_sinal, 'fila', t.fila_pendente) order by t.nome), '[]'::jsonb)
                   from public.ic_totem_aparelhos t where t.ativo),
      'whatsapp', (select coalesce(jsonb_agg(jsonb_build_object('estado', w.zapi_estado, 'desde', w.zapi_estado_desde, 'provedor', w.provedor)), '[]'::jsonb)
                     from public.vendedores_whatsapp w where w.ativo),
      'eventos_abertos', (select count(*) from public.ic_totem_eventos where aberto)
    )
  ) into v_res;

  return v_res;
end;
$$;
revoke all on function public.ic_gestao_dados() from public, anon;
grant execute on function public.ic_gestao_dados() to authenticated;
