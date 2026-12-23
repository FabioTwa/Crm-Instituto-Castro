-- 72_ic_sistema_usuarios.sql
--
-- Tela "Usuários" do sistema interno (ic-sistema): criar usuários e destinar a
-- cada um os lugares onde pode entrar.
--
--   1. public.ic_sites_acesso: por pessoa, se entra no Sistema (painel) e na
--      Recepção (tablet). Totem continua em public.ic_totem_equipe (SQL 70).
--      Quem existia antes ganha Sistema e Recepção (nada muda para quem já usa).
--      Usuário novo sem linha NÃO entra: o acesso é dado na tela.
--   2. ic_sistema_tem_acesso() e ic_totem_recepcao_usuario() passam a olhar a tabela.
--   3. ic_sistema_pode_gerir(), ic_sistema_usuarios(), ic_sistema_definir_acesso():
--      só Admin com acesso ao Sistema gerencia. Totem só é dado por quem já é
--      da equipe do totem. Ninguém tira o próprio acesso ao Sistema.
--      Cada mudança vai para public.audit_log.
--
-- A conta em si é criada pela função ic-usuarios (Admin, service_role no servidor).
-- Idempotente. Não apaga nada.

create table if not exists public.ic_sites_acesso (
  user_id         text primary key references public.users (id) on delete cascade,
  sistema         boolean not null default false,
  recepcao        boolean not null default false,
  atualizado_em   timestamptz not null default now(),
  atualizado_por  text
);
alter table public.ic_sites_acesso enable row level security;
-- Sem policies: só funções security definer e service_role leem.
revoke all on table public.ic_sites_acesso from public, anon, authenticated;

-- Quem já existe continua entrando onde entrava (antes: qualquer usuário ativo).
insert into public.ic_sites_acesso (user_id, sistema, recepcao, atualizado_por)
select u.id, true, true, 'SQL 72 (acesso anterior)'
  from public.users u
 where coalesce(u.status, 'ativo') <> 'inativo'
on conflict (user_id) do nothing;

create or replace function public.ic_sistema_tem_acesso()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select a.sistema
      from public.ic_usuario_atual() u
      join public.ic_sites_acesso a on a.user_id = u.id
     where u.id is not null and coalesce(u.status, 'ativo') <> 'inativo'
  ), false);
$$;

create or replace function public.ic_totem_recepcao_usuario()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  u public.users := public.ic_usuario_atual();
begin
  if u.id is null or coalesce(u.status, 'ativo') = 'inativo' then
    raise exception 'faça login no CRM' using errcode = '42501';
  end if;
  if not exists (select 1 from public.ic_sites_acesso a where a.user_id = u.id and a.recepcao) then
    raise exception 'sem acesso à recepção' using errcode = '42501';
  end if;
  return coalesce(u.email, u.id);
end;
$$;

create or replace function public.ic_sistema_pode_gerir()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select true
      from public.ic_usuario_atual() u
      join public.ic_sites_acesso a on a.user_id = u.id and a.sistema
     where u.id is not null and coalesce(u.status, 'ativo') <> 'inativo'
       and (lower(coalesce(u.role, '')) = 'admin' or lower(coalesce(u.perfil, '')) like 'admin%')
  ), false);
$$;

create or replace function public.ic_sistema_usuarios()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  eu public.users := public.ic_usuario_atual();
begin
  if not public.ic_sistema_pode_gerir() then
    raise exception 'somente administrador do sistema' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'eu', eu.id,
    'pode_totem', public.ic_totem_eh_equipe(),
    'perfis', coalesce((select jsonb_agg(p.nome order by p.nome) from public.perfis_acesso p), '[]'::jsonb),
    'usuarios', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', u.id, 'nome', u.name, 'email', u.email, 'perfil', u.perfil,
               'ativo', coalesce(u.status, 'ativo') <> 'inativo',
               'sistema', coalesce(a.sistema, false),
               'recepcao', coalesce(a.recepcao, false),
               'totem', exists (select 1 from public.ic_totem_equipe e where e.user_id = u.id),
               'criado_em', u.created_at)
             order by (coalesce(u.status, 'ativo') <> 'inativo') desc, lower(u.name))
        from public.users u
        left join public.ic_sites_acesso a on a.user_id = u.id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.ic_sistema_definir_acesso(p_user text, p_area text, p_valor boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  eu public.users := public.ic_usuario_atual();
  alvo public.users;
  antes jsonb;
begin
  if not public.ic_sistema_pode_gerir() then
    raise exception 'somente administrador do sistema' using errcode = '42501';
  end if;
  if p_area not in ('sistema', 'recepcao', 'totem') or p_valor is null then
    raise exception 'área inválida' using errcode = '22023';
  end if;
  select * into alvo from public.users where id = p_user;
  if alvo.id is null then
    raise exception 'usuário não encontrado' using errcode = 'P0002';
  end if;
  if p_area = 'sistema' and not p_valor and alvo.id = eu.id then
    raise exception 'não é possível tirar o próprio acesso ao sistema' using errcode = '42501';
  end if;

  select jsonb_build_object('sistema', coalesce(a.sistema, false), 'recepcao', coalesce(a.recepcao, false),
                            'totem', exists (select 1 from public.ic_totem_equipe e where e.user_id = alvo.id))
    into antes
    from (select 1) x left join public.ic_sites_acesso a on a.user_id = alvo.id;

  if p_area = 'totem' then
    if not public.ic_totem_eh_equipe() then
      raise exception 'só quem é da equipe do totem pode dar ou tirar esse acesso' using errcode = '42501';
    end if;
    if p_valor then
      insert into public.ic_totem_equipe (user_id) values (alvo.id) on conflict (user_id) do nothing;
    else
      if alvo.id = eu.id then
        raise exception 'não é possível tirar o próprio acesso ao totem' using errcode = '42501';
      end if;
      delete from public.ic_totem_equipe where user_id = alvo.id;
    end if;
  else
    insert into public.ic_sites_acesso (user_id, sistema, recepcao, atualizado_em, atualizado_por)
    values (alvo.id, p_area = 'sistema' and p_valor, p_area = 'recepcao' and p_valor, now(), eu.email)
    on conflict (user_id) do update set
      sistema = case when p_area = 'sistema' then p_valor else public.ic_sites_acesso.sistema end,
      recepcao = case when p_area = 'recepcao' then p_valor else public.ic_sites_acesso.recepcao end,
      atualizado_em = now(),
      atualizado_por = eu.email;
  end if;

  insert into public.audit_log (user_email, acao, tabela, registro_id, dados_antes, dados_depois)
  values (eu.email, 'acesso_' || p_area || case when p_valor then '_dado' else '_retirado' end,
          'ic_sites_acesso', alvo.id, antes, jsonb_build_object(p_area, p_valor));
  return true;
end;
$$;

revoke all on function public.ic_sistema_pode_gerir() from public, anon;
revoke all on function public.ic_sistema_usuarios() from public, anon;
revoke all on function public.ic_sistema_definir_acesso(text, text, boolean) from public, anon;
grant execute on function public.ic_sistema_tem_acesso() to authenticated;
grant execute on function public.ic_sistema_pode_gerir() to authenticated;
grant execute on function public.ic_sistema_usuarios() to authenticated;
grant execute on function public.ic_sistema_definir_acesso(text, text, boolean) to authenticated;
