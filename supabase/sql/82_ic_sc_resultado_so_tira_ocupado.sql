-- 82: o horário só sai da lista de livres quando foi gravado (ok) ou o Support
-- Clinic disse que está ocupado. Falha técnica (rede, cadastro, sessão) mantém o
-- horário livre, para a Jully não dizer "acabou de ser preenchido" sem ser verdade.
-- ROLLBACK: reaplicar a função da SQL 81 (delete sem condição).
create or replace function public.ic_maquina_sc_pedido_resultado(p_chave text, p jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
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
  if r.status = 'ok' or coalesce(r.erro, '') like 'horario_ocupado%' then
    delete from public.ic_sc_horarios where profissional_id = r.profissional_id and inicio = r.inicio;
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
