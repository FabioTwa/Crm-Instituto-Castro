-- =============================================================================
-- 67 · Máquina dedicada: credenciais no cofre + login automático do Support Clinic
-- =============================================================================
-- O que faz:
--   1. O usuário e a senha do Support Clinic ficam no cofre (Vault) do Supabase,
--      criptografados. Quem grava é o Fabio, pelo SQL Editor, com
--      public.ic_maquina_definir_credenciais(...) (só o dono do banco executa).
--   2. Cada máquina dedicada tem uma CHAVE própria (guardada aqui só como hash).
--      Com ela, e só com ela, o programa da máquina busca a senha quando a
--      sessão do Support Clinic cai (ic_maquina_credenciais). Toda busca fica
--      registrada em ic_maquina_acessos. Desligar a máquina = ativa = false.
--   3. A máquina manda sinal de vida (ic_maquina_sinal). Sessão que precisa de
--      pessoa (captcha, código, senha recusada) ou máquina sem sinal viram
--      eventos abertos em ic_totem_eventos e aparecem no ic_totem_status
--      (análise de 1 h, e-mails e Duet).
--   Nada de paciente passa por aqui.
--
-- Aditivo e idempotente. Rollback no fim do arquivo.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.ic_maquinas (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null unique,
  chave_hash    text not null,
  ativa         boolean not null default true,
  criada_em     timestamptz not null default now(),
  ultimo_sinal  timestamptz,
  sessoes       jsonb not null default '{}'::jsonb,   -- {"support_clinic": {"estado": "logado", "desde": ...}}
  versao        text
);
alter table public.ic_maquinas enable row level security;
revoke all on public.ic_maquinas from anon, authenticated;

create table if not exists public.ic_maquina_acessos (
  id          bigint generated always as identity primary key,
  maquina_id  uuid references public.ic_maquinas(id) on delete set null,
  sistema     text,
  ok          boolean not null,
  motivo      text,
  criado_em   timestamptz not null default now()
);
create index if not exists ic_maquina_acessos_criado on public.ic_maquina_acessos (criado_em desc);
alter table public.ic_maquina_acessos enable row level security;
revoke all on public.ic_maquina_acessos from anon, authenticated;

alter table public.ic_totem_eventos add column if not exists maquina_id uuid
  references public.ic_maquinas(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 2. Credenciais no cofre (o Fabio executa no SQL Editor; ninguém mais)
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
  v_id uuid;
begin
  if v_sis not in ('support_clinic') then
    raise exception 'sistema desconhecido: use support_clinic';
  end if;
  if coalesce(trim(p_usuario), '') = '' or coalesce(p_senha, '') = '' then
    raise exception 'usuário e senha são obrigatórios';
  end if;

  select id into v_id from vault.secrets where name = 'ic_maquina_' || v_sis || '_usuario';
  if v_id is null then
    perform vault.create_secret(trim(p_usuario), 'ic_maquina_' || v_sis || '_usuario', 'Login da máquina dedicada');
  else
    perform vault.update_secret(v_id, trim(p_usuario));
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
-- 3. Chave da máquina (admin do banco cria; a chave aparece UMA vez)
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_criar(p_nome text)
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_chave text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if coalesce(trim(p_nome), '') = '' then
    raise exception 'nome obrigatório';
  end if;
  insert into public.ic_maquinas (nome, chave_hash)
  values (trim(p_nome), encode(extensions.digest(v_chave, 'sha256'), 'hex'))
  on conflict (nome) do update set chave_hash = excluded.chave_hash, ativa = true;
  return v_chave;
end;
$$;
revoke all on function public.ic_maquina_criar(text) from public, anon, authenticated, service_role;

create or replace function public.ic_maquina_por_chave(p_chave text)
returns public.ic_maquinas
language sql
stable
security definer
set search_path = public
as $$
  select * from public.ic_maquinas
   where ativa and length(coalesce(p_chave, '')) = 64
     and chave_hash = encode(extensions.digest(p_chave, 'sha256'), 'hex')
   limit 1;
$$;
revoke all on function public.ic_maquina_por_chave(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Busca da senha pela máquina (só na hora de logar de novo)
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

  -- no máximo 6 buscas por hora por máquina (relogin em laço = algo errado)
  if (select count(*) from public.ic_maquina_acessos
       where maquina_id = m.id and ok and criado_em > now() - interval '1 hour') >= 6 then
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

-- ---------------------------------------------------------------------------
-- 5. Sinal de vida e estado das sessões
--    p_estado: logado | relogou | precisa_pessoa | erro
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_sinal(
  p_chave text, p_sistema text, p_estado text, p_detalhe text default null, p_versao text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m public.ic_maquinas;
  v_sis text := lower(trim(coalesce(p_sistema, '')));
  v_est text := lower(trim(coalesce(p_estado, '')));
  v_ev bigint;
begin
  m := public.ic_maquina_por_chave(p_chave);
  if m.id is null then
    return jsonb_build_object('ok', false, 'erro', 'nao_autorizado');
  end if;
  if v_est not in ('logado', 'relogou', 'precisa_pessoa', 'erro') then
    return jsonb_build_object('ok', false, 'erro', 'estado_invalido');
  end if;

  update public.ic_maquinas
     set ultimo_sinal = now(),
         versao = coalesce(left(p_versao, 20), versao),
         sessoes = sessoes || jsonb_build_object(v_sis, jsonb_build_object(
           'estado', v_est, 'em', now(), 'detalhe', left(p_detalhe, 200)))
   where id = m.id;

  select id into v_ev from public.ic_totem_eventos
   where aberto and tipo = 'maquina_sessao' and maquina_id = m.id and detalhe->>'sistema' = v_sis
   order by criado_em desc limit 1;

  if v_est = 'precisa_pessoa' then
    if v_ev is null then
      insert into public.ic_totem_eventos (tipo, maquina_id, detalhe, aberto)
      values ('maquina_sessao', m.id, jsonb_build_object(
        'maquina', m.nome, 'sistema', v_sis,
        'motivo_provavel', coalesce(left(p_detalhe, 200), 'O login automático parou e precisa de uma pessoa.')), true);
    end if;
  elsif v_est in ('logado', 'relogou') and v_ev is not null then
    update public.ic_totem_eventos set aberto = false, fechado_em = now() where id = v_ev;
    insert into public.ic_totem_eventos (tipo, maquina_id, detalhe)
    values ('volta', m.id, jsonb_build_object('maquina', m.nome, 'sistema', v_sis, 'o_que', 'sessão voltou'));
  end if;

  if v_est = 'relogou' then
    insert into public.ic_totem_eventos (tipo, maquina_id, detalhe)
    values ('maquina_relogin', m.id, jsonb_build_object('maquina', m.nome, 'sistema', v_sis));
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.ic_maquina_sinal(text, text, text, text, text) from public;
grant execute on function public.ic_maquina_sinal(text, text, text, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Avaliação a cada minuto: máquina sem sinal há 15 min vira evento
-- ---------------------------------------------------------------------------
create or replace function public.ic_maquina_avaliar()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  m record;
  v_ev bigint;
  v_novas int := 0;
begin
  for m in select * from public.ic_maquinas where ativa loop
    select id into v_ev from public.ic_totem_eventos
     where aberto and tipo = 'maquina_sem_sinal' and maquina_id = m.id limit 1;
    if m.ultimo_sinal is null or m.ultimo_sinal < now() - interval '15 minutes' then
      if v_ev is null and m.ultimo_sinal is not null then
        insert into public.ic_totem_eventos (tipo, maquina_id, detalhe, aberto)
        values ('maquina_sem_sinal', m.id, jsonb_build_object(
          'maquina', m.nome, 'sem_sinal_desde', m.ultimo_sinal,
          'motivo_provavel', 'Sem sinal há mais de 15 minutos: máquina desligada, sem internet ou programa fechado.'), true);
        v_novas := v_novas + 1;
      end if;
    elsif v_ev is not null then
      update public.ic_totem_eventos set aberto = false, fechado_em = now() where id = v_ev;
      insert into public.ic_totem_eventos (tipo, maquina_id, detalhe)
      values ('volta', m.id, jsonb_build_object('maquina', m.nome, 'o_que', 'máquina voltou a dar sinal'));
    end if;
  end loop;
  return jsonb_build_object('novas', v_novas);
end;
$$;
revoke all on function public.ic_maquina_avaliar() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'ic_maquina_avaliar') then
    perform cron.unschedule('ic_maquina_avaliar');
  end if;
  perform cron.schedule('ic_maquina_avaliar', '* * * * *', 'select public.ic_maquina_avaliar()');
end $$;

-- ---------------------------------------------------------------------------
-- 7. Status geral (mesmo endereço do Duet): agora inclui as máquinas
-- ---------------------------------------------------------------------------
create or replace function public.ic_totem_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with ap as (
    select a.*, (a.ultimo_sinal is not null and a.ultimo_sinal >= now() - interval '5 minutes') as online
    from public.ic_totem_aparelhos a where a.ativo
  ), prob as (
    select e.tipo, e.criado_em, e.detalhe, coalesce(a.nome, mq.nome) as nome
    from public.ic_totem_eventos e
    left join public.ic_totem_aparelhos a on a.id = e.aparelho_id
    left join public.ic_maquinas mq on mq.id = e.maquina_id
    where e.aberto and e.tipo in ('queda', 'agenda_atrasada', 'maquina_sessao', 'maquina_sem_sinal')
  )
  select jsonb_build_object(
    'situacao', case when exists (select 1 from prob) then 'falha' else 'ok' end,
    'agora', now(),
    'em_horario', public.ic_totem_em_horario(now()),
    'aparelhos', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', nome, 'tipo', tipo, 'online', online, 'ultimo_sinal', ultimo_sinal,
        'versao', versao, 'fila_pendente', fila_pendente, 'agenda_de', agenda_de,
        'ultimo_erro', case when ultimo_erro_em > now() - interval '1 hour' then ultimo_erro end) order by nome)
      from ap), '[]'::jsonb),
    'maquinas', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', nome, 'ultimo_sinal', ultimo_sinal,
        'online', (ultimo_sinal is not null and ultimo_sinal >= now() - interval '15 minutes'),
        'sessoes', sessoes, 'versao', versao) order by nome)
      from public.ic_maquinas where ativa), '[]'::jsonb),
    'problemas', coalesce((select jsonb_agg(jsonb_build_object(
        'o_que', case tipo
                   when 'queda' then 'Aparelho sem sinal'
                   when 'agenda_atrasada' then 'Agenda da noite não chegou'
                   when 'maquina_sessao' then 'Login automático parado (' || coalesce(detalhe->>'sistema', '') || ')'
                   else 'Máquina dedicada sem sinal' end,
        'aparelho', nome, 'desde', criado_em,
        'motivo_provavel', detalhe->>'motivo_provavel') order by criado_em) from prob), '[]'::jsonb),
    'ultima_exportacao', (select jsonb_build_object('quando', criada_em, 'motivo', motivo,
        'pacientes', qtd_pacientes, 'agendamentos', qtd_agendamentos)
      from public.ic_totem_exportacoes where status = 'ok' order by criada_em desc limit 1),
    'checkins_hoje', (select count(*) from public.ic_totem_checkins where dia = public.ic_totem_hoje())
  );
$$;
revoke all on function public.ic_totem_status() from public, anon, authenticated;
grant execute on function public.ic_totem_status() to service_role;

-- =============================================================================
-- ROLLBACK (não roda sozinho; copiar e executar só se for desfazer):
--   select cron.unschedule('ic_maquina_avaliar');
--   drop function if exists public.ic_maquina_avaliar();
--   drop function if exists public.ic_maquina_sinal(text, text, text, text, text);
--   drop function if exists public.ic_maquina_credenciais(text, text, text);
--   drop function if exists public.ic_maquina_por_chave(text);
--   drop function if exists public.ic_maquina_criar(text);
--   drop function if exists public.ic_maquina_definir_credenciais(text, text, text);
--   alter table public.ic_totem_eventos drop column if exists maquina_id;
--   drop table if exists public.ic_maquina_acessos;
--   drop table if exists public.ic_maquinas;
--   delete from vault.secrets where name like 'ic_maquina_%';
--   (e recriar ic_totem_status pela versão do arquivo 65)
-- =============================================================================
