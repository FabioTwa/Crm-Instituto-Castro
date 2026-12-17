-- =============================================================================
-- 69 · Máquina dedicada: portais de convênio (Porto e Amil) no mesmo modelo
--      do Support Clinic (SQL 67)
-- =============================================================================
-- O que faz:
--   1. ic_maquina_definir_credenciais passa a aceitar 'porto' e 'amil', além
--      de 'support_clinic'. Usuário e senha de cada portal ficam no cofre
--      (Vault), criptografados. Quem grava é o Fabio, pelo SQL Editor.
--      Porto: o usuário é o CPF do login OPERACIONAL (só números). Nunca o
--      login Master do IC.
--   2. O limite de 6 buscas de senha por hora passa a ser por máquina E por
--      sistema (antes era por máquina): com três portais na mesma máquina,
--      um relogin da Porto não pode travar o do Support Clinic.
--   Sinal de vida, alerta de "login parado" e ic_totem_status já são genéricos
--   (SQL 67) e passam a mostrar porto/amil sem mudança.
--   Nada de paciente passa por aqui.
--
-- Depende do SQL 67. Aditivo e idempotente. Rollback no fim do arquivo.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Credenciais no cofre (o Fabio executa no SQL Editor; ninguém mais)
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_definir_credenciais(
  p_sistema text, p_usuario text, p_senha text)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_sis text := lower(trim(coalesce(p_sistema, '')));
  v_usuario text := trim(coalesce(p_usuario, ''));
  v_id uuid;
begin
  if v_sis not in ('support_clinic', 'porto', 'amil') then
    raise exception 'sistema desconhecido: use support_clinic, porto ou amil';
  end if;
  if v_usuario = '' or coalesce(p_senha, '') = '' then
    raise exception 'usuário e senha são obrigatórios';
  end if;
  -- Porto entra com CPF: guarda só os números e confere o tamanho
  if v_sis = 'porto' then
    v_usuario := regexp_replace(v_usuario, '\D', '', 'g');
    if length(v_usuario) <> 11 then
      raise exception 'na Porto o usuário é o CPF (11 números) do login Operacional';
    end if;
  end if;

  select id into v_id from vault.secrets where name = 'ic_maquina_' || v_sis || '_usuario';
  if v_id is null then
    perform vault.create_secret(v_usuario, 'ic_maquina_' || v_sis || '_usuario', 'Login da máquina dedicada');
  else
    perform vault.update_secret(v_id, v_usuario);
  end if;

  v_id := null;
  select id into v_id from vault.secrets where name = 'ic_maquina_' || v_sis || '_senha';
  if v_id is null then
    perform vault.create_secret(p_senha, 'ic_maquina_' || v_sis || '_senha', 'Senha da máquina dedicada');
  else
    perform vault.update_secret(v_id, p_senha);
  end if;

  -- senha nova: libera de novo uma sessão que estava parada por senha recusada
  update public.ic_totem_eventos set aberto = false, fechado_em = now()
   where aberto and tipo = 'maquina_sessao' and detalhe->>'sistema' = v_sis;

  return 'ok: credenciais do ' || v_sis || ' guardadas no cofre';
end;
$$;
revoke all on function public.ic_maquina_definir_credenciais(text, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Busca da senha pela máquina: limite por máquina E por sistema
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_credenciais(p_chave text, p_sistema text, p_motivo text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
  v_sis text := lower(trim(coalesce(p_sistema, '')));
  v_usuario text;
  v_senha text;
  v_falhas int;
begin
  -- trava contra tentativa de adivinhar chave: 20 falhas em 10 min bloqueia tudo
  select count(*) into v_falhas from public.ic_maquina_acessos
   where not ok and criado_em > now() - interval '10 minutes';
  if v_falhas >= 20 then
    return jsonb_build_object('ok', false, 'erro', 'bloqueado_temporariamente');
  end if;

  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then
    insert into public.ic_maquina_acessos (sistema, ok, motivo) values (v_sis, false, 'chave_invalida');
    return jsonb_build_object('ok', false, 'erro', 'nao_autorizado');
  end if;

  if v_sis not in ('support_clinic', 'porto', 'amil') then
    insert into public.ic_maquina_acessos (maquina_id, sistema, ok, motivo) values (m.id, left(v_sis, 40), false, 'sistema_desconhecido');
    return jsonb_build_object('ok', false, 'erro', 'sistema_desconhecido');
  end if;

  -- no máximo 6 buscas por hora por máquina e por sistema (relogin em laço = algo errado)
  if (select count(*) from public.ic_maquina_acessos
       where maquina_id = m.id and sistema = v_sis and ok
         and criado_em > now() - interval '1 hour') >= 6 then
    insert into public.ic_maquina_acessos (maquina_id, sistema, ok, motivo) values (m.id, v_sis, false, 'limite_hora');
    return jsonb_build_object('ok', false, 'erro', 'limite_por_hora');
  end if;

  select decrypted_secret into v_usuario from vault.decrypted_secrets where name = 'ic_maquina_' || v_sis || '_usuario';
  select decrypted_secret into v_senha   from vault.decrypted_secrets where name = 'ic_maquina_' || v_sis || '_senha';
  if v_usuario is null or v_senha is null then
    insert into public.ic_maquina_acessos (maquina_id, sistema, ok, motivo) values (m.id, v_sis, false, 'sem_credenciais');
    return jsonb_build_object('ok', false, 'erro', 'sem_credenciais');
  end if;

  insert into public.ic_maquina_acessos (maquina_id, sistema, ok, motivo)
  values (m.id, v_sis, true, left(coalesce(p_motivo, 'relogin'), 80));
  return jsonb_build_object('ok', true, 'usuario', v_usuario, 'senha', v_senha);
end;
$$;
revoke all on function public.ic_maquina_credenciais(text, text, text) from public;
grant execute on function public.ic_maquina_credenciais(text, text, text) to anon, authenticated, service_role;

-- =============================================================================
-- ROLLBACK (não roda sozinho; copiar e executar só se for desfazer):
--   1. Recriar ic_maquina_definir_credenciais e ic_maquina_credenciais pela
--      versão do arquivo 67 (só support_clinic, limite de 6/h por máquina).
--   2. Apagar do cofre as senhas dos portais:
--      delete from vault.secrets where name in (
--        'ic_maquina_porto_usuario', 'ic_maquina_porto_senha',
--        'ic_maquina_amil_usuario', 'ic_maquina_amil_senha');
-- =============================================================================
