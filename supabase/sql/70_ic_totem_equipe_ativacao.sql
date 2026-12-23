-- 70_ic_totem_equipe_ativacao.sql
-- Totem publicado separado (site próprio): só a NOSSA equipe ativa um totem.
--
-- Antes (SQL 65): qualquer Administrador do CRM gerava a senha do aparelho
-- (ic_totem_aparelho_definir) e alguém colava a senha no totem.
-- Agora:
--   1. public.ic_totem_equipe guarda quem pode ativar/trocar aparelhos (por pessoa).
--      Ser Admin do CRM NÃO libera sozinho (mesma ideia do Painel Geral, SQL 60).
--   2. O totem mostra uma tela "Ativar este totem": a pessoa da equipe entra com o
--      usuário do CRM, o totem chama public.ic_totem_ativar(nome), recebe a senha do
--      aparelho, guarda só ela e sai do login na hora. O login da pessoa não fica no totem.
--   3. A senha do aparelho fica no totem até ser trocada/desativada. Se o servidor
--      recusar (401), o totem volta para a tela de ativação.
--
-- Quem está na equipe é cadastrado à parte, pelo SQL Editor (service_role), por ex.:
--   insert into public.ic_totem_equipe (user_id) select id from public.users where lower(email) = lower('<email>');
-- Para tirar alguém: delete from public.ic_totem_equipe where user_id = '<id>';
-- Para desligar um totem: update public.ic_totem_aparelhos set ativo = false where nome = '<nome>';
--
-- Idempotente. Não apaga nada.

create table if not exists public.ic_totem_equipe (
  user_id     text primary key references public.users (id) on delete cascade,
  criado_em   timestamptz not null default now()
);
alter table public.ic_totem_equipe enable row level security;
-- Sem policies: só funções security definer e service_role leem.
revoke all on table public.ic_totem_equipe from public, anon, authenticated;

create or replace function public.ic_totem_eh_equipe()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select true
      from public.ic_usuario_atual() u
      join public.ic_totem_equipe e on e.user_id = u.id
     where u.id is not null and coalesce(u.status, 'ativo') <> 'inativo'
  ), false);
$$;
revoke all on function public.ic_totem_eh_equipe() from public, anon;
grant execute on function public.ic_totem_eh_equipe() to authenticated, service_role;

-- Senha de aparelho: agora só a equipe (antes: qualquer Admin).
create or replace function public.ic_totem_aparelho_definir(p_nome text, p_tipo text)
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_senha text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    if not public.ic_totem_eh_equipe() then
      raise exception 'só a equipe de implantação' using errcode = '42501';
    end if;
  end if;
  if coalesce(btrim(p_nome), '') = '' or length(btrim(p_nome)) > 60 or p_tipo not in ('totem', 'tablet') then
    raise exception 'nome (até 60 letras) e tipo (totem/tablet) obrigatórios' using errcode = '22023';
  end if;
  insert into public.ic_totem_aparelhos (nome, tipo, senha_hash)
  values (btrim(p_nome), p_tipo, encode(extensions.digest(v_senha, 'sha256'), 'hex'))
  on conflict (nome) do update set senha_hash = excluded.senha_hash, tipo = excluded.tipo, ativo = true;
  return v_senha;
end;
$$;
revoke all on function public.ic_totem_aparelho_definir(text, text) from public, anon;
grant execute on function public.ic_totem_aparelho_definir(text, text) to authenticated, service_role;

-- Ativação pela tela do totem. Reativar com o mesmo nome troca a senha:
-- o aparelho antigo com esse nome para de funcionar (volta para a tela de ativação).
create or replace function public.ic_totem_ativar(p_nome text)
returns text
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  v_senha text;
  v_id uuid;
  v_quem text;
begin
  if not public.ic_totem_eh_equipe() then
    raise exception 'só a equipe de implantação' using errcode = '42501';
  end if;
  v_senha := public.ic_totem_aparelho_definir(p_nome, 'totem');
  select id into v_id from public.ic_totem_aparelhos where nome = btrim(p_nome);
  select coalesce(u.email, u.id) into v_quem from public.ic_usuario_atual() u;
  insert into public.ic_totem_eventos (tipo, aparelho_id, detalhe)
  values ('ativacao', v_id, jsonb_build_object('por', v_quem));
  return v_senha;
end;
$$;
revoke all on function public.ic_totem_ativar(text) from public, anon;
grant execute on function public.ic_totem_ativar(text) to authenticated;

-- Sistema interno publicado separado (IC_SITE=sistema): entra qualquer usuário ATIVO
-- do CRM. O login fica salvo no aparelho e só é pedido de novo se a sessão cair.
create or replace function public.ic_sistema_tem_acesso()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select true from public.ic_usuario_atual() u
     where u.id is not null and coalesce(u.status, 'ativo') <> 'inativo'
  ), false);
$$;
revoke all on function public.ic_sistema_tem_acesso() from public, anon;
grant execute on function public.ic_sistema_tem_acesso() to authenticated;
