-- 75_ic_sistema_painel_sessoes.sql
-- Corrige o painel "Robôs e conexões" do ic-sistema (verificação de 18/12/2026):
-- o login da Porto aparecia "OK" porque o painel lia ic_maquina_acessos, que só registra
-- a entrega da senha pelo cofre. Agora ic_sistema_painel() também devolve 'sessoes':
-- o estado que a máquina informa para cada portal (logado, precisa_pessoa, ...).
-- Recria a função do SQL 73 com a chave nova; o resto é idêntico. Só leitura. Aditiva.
-- ROLLBACK: rodar de novo o 73_ic_sistema_painel.sql.

create or replace function public.ic_sistema_painel()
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

  with
  pend as (
    select h.motivo as tipo, h.criado_em as em,
           split_part(btrim(coalesce(c.nome, '')), ' ', 1) as nome,
           nullif(right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 4), '') as tel_final
      from public.ia_handoffs h
      left join public.clientes_crm c on c.id = h.cliente_crm_id
     where h.atendido_em is null and h.motivo <> 'agendamento_confirmado'
    union all
    select 'reclamacao', coalesce(r.recebida_em, r.criado_em),
           split_part(btrim(coalesce(r.nome, '')), ' ', 1),
           nullif(right(regexp_replace(coalesce(r.telefone, ''), '\D', '', 'g'), 4), '')
      from public.ic_alertas_reclamacao r
     where coalesce(r.recebida_em, r.criado_em) >= now() - interval '7 days'
  ),
  feed as (
    (select e.criada_em as em, 'agenda' as tipo,
            case when e.status = 'ok'
                 then 'Agenda do Support Clinic atualizada (' || e.motivo || '): ' || coalesce(e.qtd_agendamentos, 0) || ' agendamentos'
                 else 'Falha ao exportar a agenda do Support Clinic (' || e.motivo || ')' end as texto,
            case when e.status = 'ok' then 'ok' else 'bad' end as cor
       from public.ic_totem_exportacoes e order by e.criada_em desc limit 6)
    union all
    (select v.criado_em, v.tipo,
            case v.tipo
              when 'queda' then 'Sem sinal: ' || coalesce(v.detalhe->>'aparelho', ap.nome, v.detalhe->>'maquina', 'aparelho')
              when 'volta' then 'Voltou: ' || coalesce(v.detalhe->>'aparelho', ap.nome, v.detalhe->>'maquina', 'aparelho')
              when 'ativacao' then 'Totem ativado: ' || coalesce(v.detalhe->>'aparelho', ap.nome, 'aparelho')
              when 'maquina_relogin' then 'Máquina entrou de novo no sistema'
              when 'maquina_sem_sinal' then 'Máquina dedicada sem sinal'
              else 'Máquina dedicada: sessão conferida' end,
            case when v.tipo in ('queda', 'maquina_sem_sinal') then 'bad' when v.tipo = 'volta' then 'ok' else 'ac' end
       from public.ic_totem_eventos v
       left join public.ic_totem_aparelhos ap on ap.id = v.aparelho_id
      order by v.criado_em desc limit 8)
    union all
    (select h.criado_em, 'passagem',
            'Jully passou para a equipe: ' || case h.motivo when 'urgencia' then 'urgência' when 'manual' then 'pedido de atendente'
                                                            when 'erro_ia' then 'resposta a conferir' when 'agendamento_confirmado' then 'agendamento confirmado'
                                                            else replace(h.motivo, '_', ' ') end,
            case when h.motivo = 'urgencia' then 'bad' else 'wa' end
       from public.ia_handoffs h order by h.criado_em desc limit 6)
  )
  select jsonb_build_object(
    'gerado_em', now(),
    'pendencias', coalesce((select jsonb_agg(jsonb_build_object(
        'tipo', p.tipo, 'nome', nullif(p.nome, ''), 'tel_final', p.tel_final,
        'min', greatest(0, floor(extract(epoch from (now() - p.em)) / 60))::int,
        'quando', to_char(p.em at time zone v_tz, 'DD/MM HH24:MI')) order by p.em desc) from pend p), '[]'::jsonb),
    'feed', coalesce((select jsonb_agg(jsonb_build_object(
        'hora', to_char(f.em at time zone v_tz, case when (f.em at time zone v_tz)::date = (now() at time zone v_tz)::date then 'HH24"h"MI' else 'DD/MM HH24"h"MI' end),
        'tipo', f.tipo, 'texto', f.texto, 'cor', f.cor) order by f.em desc)
        from (select * from feed order by em desc limit 12) f), '[]'::jsonb),
    'acessos', coalesce((select jsonb_agg(jsonb_build_object(
        'sistema', a.sistema, 'ok', a.ok, 'motivo', a.motivo,
        'quando', to_char(a.criado_em at time zone v_tz, 'DD/MM HH24:MI')) order by a.sistema)
        from (select distinct on (sistema) sistema, ok, motivo, criado_em
                from public.ic_maquina_acessos order by sistema, criado_em desc) a), '[]'::jsonb),
    -- SQL 75: resultado real do login em cada portal, como a máquina informou (ic_maquinas.sessoes).
    -- O 'acessos' acima só diz se o cofre entregou a senha; quem diz se o portal aceitou é a sessão.
    'sessoes', coalesce((select jsonb_agg(jsonb_build_object(
        'maquina', m.nome, 'sistema', s.key,
        'estado', s.value->>'estado', 'detalhe', s.value->>'detalhe',
        'em', s.value->>'em',
        'quando', to_char(((s.value->>'em')::timestamptz) at time zone v_tz, 'DD/MM HH24:MI')) order by m.nome, s.key)
        from public.ic_maquinas m
        cross join lateral jsonb_each(coalesce(m.sessoes, '{}'::jsonb)) s
       where m.ativa and jsonb_typeof(s.value) = 'object'), '[]'::jsonb)
  ) into v_res;

  return v_res;
end;
$$;
revoke all on function public.ic_sistema_painel() from public, anon;
grant execute on function public.ic_sistema_painel() to authenticated;
comment on function public.ic_sistema_painel() is 'IC: dados reais extras do painel do administrador (pendências, feed, acessos da máquina). Só leitura.';
