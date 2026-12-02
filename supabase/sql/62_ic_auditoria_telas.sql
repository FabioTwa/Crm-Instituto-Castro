-- 62 Auditoria das telas (30/11/2026)
--
-- O que faz:
--   1. fn_lead_prospectado: card criado pelo print do grupo ("Veio pelo número
--      antigo") NAO e prospeccao da equipe. E paciente que escreveu para o
--      numero antigo. Antes ele saia da tela Leads inteira (contado como
--      "prospectado"), enquanto o Painel Geral o contava como lead.
--   2. Pedido de agendamento (ia_handoffs, motivo agendamento_confirmado) fecha
--      sozinho quando o card chega em uma etapa de consulta confirmada ou
--      realizada (gatilho). Antes ficava "pendente" para sempre em Ações do Dia
--      e no Painel Geral, mesmo com a consulta feita. Fecha os que ja estao
--      nessa situacao (so marca atendido_em; nada e apagado).
--   3. ic_agendamentos_lista: a tela Agendamentos passa a mostrar tambem os
--      agendamentos importados do Support Clinic (ic_sc_agendamentos, SQL 58),
--      so leitura. Antes mostrava so os agendamentos antigos feitos pela Jully.
--      A RLS do SQL 58 continua valendo: so Admin ve as linhas do Support Clinic.
--   4. ic_funil_resumo: o numero de cards do funil (janela de excluir funil)
--      contava cards ja excluidos e mesclados.
--
-- Nao altera tabela. Nao apaga dado. Idempotente: pode rodar de novo.
-- Depende de: 06, 17, 21, 58.
-- ROLLBACK no fim do arquivo.

begin;

-- ---------------------------------------------------------------------------
-- 1. Lead do print do grupo nao e prospeccao
-- ---------------------------------------------------------------------------
create or replace function public.fn_lead_prospectado(p_cliente_id uuid)
 returns boolean
 language sql
 stable
as $function$
  select coalesce(
    (select lower(coalesce(cv.direcao, '')) = 'enviada'
       from public.crm_conversas cv
      where cv.cliente_crm_id = p_cliente_id
      order by cv.criada_em
      limit 1), false)
   and (select nullif(btrim(coalesce(c.anuncio_id, '')), '') is null
             and nullif(btrim(coalesce(c.ctwa_token, '')), '') is null
             -- Mesmo criterio do Painel Geral (SQL 60, origem 'numero_antigo').
             and coalesce(c.observacoes, '') not ilike '%veio pelo número antigo%'
             and coalesce(c.observacoes, '') not ilike '%veio pelo numero antigo%'
          from public.clientes_crm c where c.id = p_cliente_id);
$function$;

-- ---------------------------------------------------------------------------
-- 2. Pedido de agendamento fecha quando a consulta ja foi confirmada/realizada
-- ---------------------------------------------------------------------------
create or replace function public.ic_fechar_pedido_agendamento()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.etapa is distinct from old.etapa
     and new.etapa in ('visita_confirmada', 'consulta_realizada', 'consulta_agendada', 'em_acompanhamento', 'fechado') then
    update public.ia_handoffs
       set atendido_em = now(),
           atendido_por = 'sistema (card em ' || new.etapa || ')'
     where cliente_crm_id = new.id
       and motivo = 'agendamento_confirmado'
       and atendido_em is null;
  end if;
  return new;
end;
$function$;

revoke all on function public.ic_fechar_pedido_agendamento() from public, anon, authenticated;

drop trigger if exists trg_ic_fechar_pedido_agendamento on public.clientes_crm;
create trigger trg_ic_fechar_pedido_agendamento
  after update of etapa on public.clientes_crm
  for each row execute function public.ic_fechar_pedido_agendamento();

-- Os que ja estao nessa situacao (30/11/2026: 5 cards).
update public.ia_handoffs h
   set atendido_em = now(),
       atendido_por = 'sistema (card em ' || c.etapa || ')'
  from public.clientes_crm c
 where c.id = h.cliente_crm_id
   and h.motivo = 'agendamento_confirmado'
   and h.atendido_em is null
   and c.etapa in ('visita_confirmada', 'consulta_realizada', 'consulta_agendada', 'em_acompanhamento', 'fechado');

-- ---------------------------------------------------------------------------
-- 3. Agendamentos: CRM + Support Clinic (so leitura)
-- ---------------------------------------------------------------------------
-- Status do Support Clinic traduzido para os da tela. O texto original vai em
-- observacoes. id: uuid estavel derivado do codigo (a tela usa o id como chave).
create or replace function public.ic_sc_status_tela(p_status text)
 returns text
 language sql
 immutable
as $function$
  select case lower(coalesce(p_status, ''))
    when 'agendado' then 'pendente'
    when 'atrasado' then 'pendente'
    when 'confirmado' then 'confirmado'
    when 'sala de espera' then 'confirmado'
    when 'em atendimento' then 'confirmado'
    when 'atendido' then 'realizado'
    when 'faltou' then 'faltou'
    when 'cancelado' then 'cancelado'
    when 'desmarcado' then 'cancelado'
    when 'reagendado' then 'cancelado'
    else 'pendente' end;
$function$;

revoke all on function public.ic_sc_status_tela(text) from public, anon;
grant execute on function public.ic_sc_status_tela(text) to authenticated, service_role;

create or replace function public.ic_agendamentos_lista(p_de date, p_ate date, p_responsavel text default null::text, p_status text default null::text)
 returns table(id uuid, cliente_crm_id uuid, nome text, telefone text, etapa text, etapa_label text, funil_id uuid, funil_nome text, responsavel_id text, responsavel_nome text, titulo text, inicio timestamp with time zone, fim timestamp with time zone, status text, tipo text, observacoes text, origem text, google_sync_status text, criado_em timestamp with time zone)
 language sql
 stable
 set search_path to 'public'
as $function$
  select * from (
    select a.id, a.cliente_crm_id, c.nome, coalesce(a.telefone_lead, c.telefone), c.etapa,
           coalesce(e.label, e.nome, c.etapa), c.funil_id, f.nome,
           a.responsavel_id, a.responsavel_nome, a.titulo, a.inicio, a.fim, a.status, a.tipo,
           a.observacoes, a.origem, a.google_sync_status, a.criado_em
    from public.agendamentos a
    join public.clientes_crm c on c.id = a.cliente_crm_id
    left join public.crm_funis f on f.id = c.funil_id
    left join public.crm_funil_etapas e on e.funil_id = c.funil_id and e.nome = c.etapa
    where a.inicio >= p_de::timestamptz
      and a.inicio < (p_ate + 1)::timestamptz
      and (p_responsavel is null or a.responsavel_id = p_responsavel)
      and (p_status is null or a.status = p_status)

    union all

    select md5('sc:' || s.codigo || ':' || s.cliente_crm_id::text)::uuid, s.cliente_crm_id, c.nome, c.telefone, c.etapa,
           coalesce(e.label, e.nome, c.etapa), c.funil_id, f.nome,
           null::text, s.profissional, s.tipo, s.inicio, s.fim,
           public.ic_sc_status_tela(s.status), 'consulta'::text,
           'Support Clinic: ' || s.status, 'support_clinic'::text, 'support_clinic'::text,
           coalesce(s.criado_sc, s.importado_em)
    from public.ic_sc_agendamentos s
    join public.clientes_crm c on c.id = s.cliente_crm_id and c.deleted_at is null
    left join public.crm_funis f on f.id = c.funil_id
    left join public.crm_funil_etapas e on e.funil_id = c.funil_id and e.nome = c.etapa
    where s.inicio >= p_de::timestamptz
      and s.inicio < (p_ate + 1)::timestamptz
      and p_responsavel is null
      and (p_status is null or public.ic_sc_status_tela(s.status) = p_status)
  ) x
  order by x.inicio;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Excluir funil: conta so cards vivos
-- ---------------------------------------------------------------------------
create or replace function public.ic_funil_resumo(p_funil uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
declare
  v_f public.crm_funis;
  v_ativos int;
begin
  if not public.ic_eh_admin() then
    raise exception 'Somente administradores podem excluir funis.' using errcode = '42501';
  end if;
  select * into v_f from public.crm_funis where id = p_funil and excluido_em is null;
  if not found then raise exception 'Funil não encontrado.' using errcode = 'P0002'; end if;
  select count(*) into v_ativos from public.crm_funis where ativo is true and excluido_em is null;
  return jsonb_build_object(
    'id', v_f.id,
    'nome', v_f.nome,
    'ativo', coalesce(v_f.ativo, false),
    'cards', (select count(*) from public.clientes_crm
               where funil_id = p_funil and deleted_at is null and mesclado_para is null),
    'numeros_whatsapp', (select count(*) from public.vendedores_whatsapp where funil_id = p_funil),
    'ultimo_ativo', coalesce(v_f.ativo, false) and v_ativos <= 1,
    'destinos', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'nome', d.nome) order by d.ordem, d.nome)
                            from public.crm_funis d
                           where d.id <> p_funil and d.ativo is true and d.excluido_em is null), '[]'::jsonb)
  );
end;
$function$;

commit;

-- ROLLBACK (rodar só se precisar desfazer):
-- begin;
-- drop trigger if exists trg_ic_fechar_pedido_agendamento on public.clientes_crm;
-- drop function if exists public.ic_fechar_pedido_agendamento();
-- -- fn_lead_prospectado, ic_agendamentos_lista e ic_funil_resumo: rodar de novo
-- -- as versões anteriores (06_funcoes.sql, 18_ic_agendamentos.sql, 21_ic_funis.sql).
-- -- Pedidos fechados pelo item 2 (se quiser reabrir):
-- -- update public.ia_handoffs set atendido_em = null, atendido_por = null
-- --  where atendido_por like 'sistema (card em %';
-- drop function if exists public.ic_sc_status_tela(text);
-- commit;
