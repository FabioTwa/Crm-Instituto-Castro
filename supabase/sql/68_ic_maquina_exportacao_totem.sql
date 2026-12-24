-- =============================================================================
-- 68 · Exportação do totem feita pela máquina dedicada
-- =============================================================================
-- A máquina (sessao_sc.py) lê a agenda do dia no Support Clinic e manda para cá.
--   1. ic_totem_importar passa a REAPROVEITAR o CPF já guardado (criptografado)
--      de um paciente que veio numa das exportações guardadas: assim a máquina
--      só busca no Support Clinic o CPF de quem é novo (menos acesso a eles).
--   2. ic_maquina_totem_cpf_faltando: diz quais códigos de paciente ainda não
--      têm CPF guardado (só códigos; não devolve CPF nenhum).
--   3. ic_maquina_totem_importar / ic_maquina_totem_falha: entrada da máquina,
--      autenticada pela chave dela (SQL 67).
-- Aditivo e idempotente. Rollback no fim.
-- =============================================================================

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
  v_ant_cif public.ic_totem_pacientes.cpf_cifrado%type;
  v_ant_cod public.ic_totem_pacientes.cpf_codigo%type;
  v_np int := 0;
  v_na int := 0;
  v_sem_cpf int := 0;
  v_reaprov int := 0;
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
    v_cor := null;
    select * into v_cor from public.ic_totem_correcoes where chave = v_chave;
    v_cpf := public.ic_totem_cpf_limpo(v_pac->>'cpf');

    v_ant_cif := null;
    v_ant_cod := null;
    if v_cpf is null and v_cor.cpf_codigo is null then
      select tp.cpf_cifrado, tp.cpf_codigo into v_ant_cif, v_ant_cod
        from public.ic_totem_pacientes tp
        join public.ic_totem_exportacoes te on te.id = tp.exportacao_id and te.status = 'ok'
       where tp.chave = v_chave and tp.cpf_codigo is not null and tp.exportacao_id <> v_exp
       order by te.criada_em desc limit 1;
      if v_ant_cod is not null then v_reaprov := v_reaprov + 1; end if;
    end if;

    insert into public.ic_totem_pacientes (exportacao_id, chave, nome, telefone, convenio, cpf_cifrado, cpf_codigo)
    values (v_exp, v_chave, left(btrim(v_pac->>'nome'), 200),
            coalesce(v_cor.telefone, nullif(regexp_replace(coalesce(v_pac->>'telefone', ''), '\D', '', 'g'), '')),
            nullif(btrim(v_pac->>'convenio'), ''),
            coalesce(v_cor.cpf_cifrado, public.ic_totem_cpf_cifrar(v_cpf), v_ant_cif),
            coalesce(v_cor.cpf_codigo, public.ic_totem_cpf_codigo(v_cpf), v_ant_cod))
    on conflict (exportacao_id, chave) do nothing;
    v_np := v_np + 1;
    if v_cor.cpf_codigo is null and v_cpf is null and v_ant_cod is null then
      v_sem_cpf := v_sem_cpf + 1;
    end if;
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

  update public.ic_totem_eventos set aberto = false, fechado_em = now()
   where tipo = 'agenda_atrasada' and aberto;

  return jsonb_build_object('exportacao_id', v_exp, 'pacientes', v_np, 'agendamentos', v_na,
                            'sem_cpf', v_sem_cpf, 'cpf_reaproveitado', v_reaprov,
                            'ignorados', v_ignorados, 'exportacoes_apagadas', v_apagadas);
end;
$$;
revoke all on function public.ic_totem_importar(jsonb) from public, anon, authenticated;
grant execute on function public.ic_totem_importar(jsonb) to service_role;

-- Quais destes códigos ainda NÃO têm CPF guardado? (só códigos, nada de CPF)
create or replace function public.ic_maquina_totem_cpf_faltando(p_chave text, p_codigos text[])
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
  if m.id is null then
    return jsonb_build_object('ok', false, 'erro', 'nao_autorizado');
  end if;
  if coalesce(array_length(p_codigos, 1), 0) > 2000 then
    return jsonb_build_object('ok', false, 'erro', 'lista_grande_demais');
  end if;
  return jsonb_build_object('ok', true, 'faltando', coalesce((
    select jsonb_agg(c) from unnest(p_codigos) c
     where not exists (
       select 1 from public.ic_totem_pacientes tp
       join public.ic_totem_exportacoes te on te.id = tp.exportacao_id and te.status = 'ok'
        where tp.chave = 'support_clinic:' || btrim(c) and tp.cpf_codigo is not null)
       and not exists (
       select 1 from public.ic_totem_correcoes co
        where co.chave = 'support_clinic:' || btrim(c) and co.cpf_codigo is not null)
  ), '[]'::jsonb));
end;
$$;
revoke all on function public.ic_maquina_totem_cpf_faltando(text, text[]) from public;
grant execute on function public.ic_maquina_totem_cpf_faltando(text, text[]) to anon, authenticated, service_role;

create or replace function public.ic_maquina_totem_importar(p_chave text, p jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then
    return jsonb_build_object('ok', false, 'erro', 'nao_autorizado');
  end if;
  if coalesce(p->>'origem', '') <> 'support_clinic' then
    return jsonb_build_object('ok', false, 'erro', 'origem_invalida');
  end if;
  if jsonb_array_length(coalesce(p->'pacientes', '[]'::jsonb)) > 3000
     or jsonb_array_length(coalesce(p->'agendamentos', '[]'::jsonb)) > 5000 then
    return jsonb_build_object('ok', false, 'erro', 'exportacao_grande_demais');
  end if;
  return jsonb_build_object('ok', true) || public.ic_totem_importar(p);
end;
$$;
revoke all on function public.ic_maquina_totem_importar(text, jsonb) from public;
grant execute on function public.ic_maquina_totem_importar(text, jsonb) to anon, authenticated, service_role;

create or replace function public.ic_maquina_totem_falha(p_chave text, p_motivo text, p_erro text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then
    return jsonb_build_object('ok', false, 'erro', 'nao_autorizado');
  end if;
  perform public.ic_totem_registrar_falha_exportacao('support_clinic', left(p_motivo, 40), left(p_erro, 500));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.ic_maquina_totem_falha(text, text, text) from public;
grant execute on function public.ic_maquina_totem_falha(text, text, text) to anon, authenticated, service_role;

-- =============================================================================
-- ROLLBACK:
--   drop function if exists public.ic_maquina_totem_falha(text, text, text);
--   drop function if exists public.ic_maquina_totem_importar(text, jsonb);
--   drop function if exists public.ic_maquina_totem_cpf_faltando(text, text[]);
--   (e recriar ic_totem_importar pela versão do arquivo 65)
-- =============================================================================
