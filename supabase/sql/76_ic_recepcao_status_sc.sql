-- 76_ic_recepcao_status_sc.sql
-- Recepção (verificação de 18/12/2026): a tela mostrava "0 de 64 chegaram" e todos
-- "Não chegou" enquanto o Support Clinic já marcava 75 atendidos, porque só contava o
-- check-in do totem. ic_totem_recepcao_dia() passa a devolver também o status do
-- Support Clinic de cada consulta ('status_sc': Sala de espera, Em atendimento, Atendido,
-- Atrasado...). A tela usa esse status quando não houve check-in pelo totem/recepção.
-- Recria a função do SQL 65 com o campo novo; o resto é idêntico. Só leitura. Aditiva.
-- ROLLBACK: rodar de novo o bloco de ic_totem_recepcao_dia do 65_ic_totem_base.sql.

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
             'especialidade', ag.especialidade, 'marca', ag.marca, 'profissional', ag.profissional,
             'status_sc', ag.status) order by ag.inicio),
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
