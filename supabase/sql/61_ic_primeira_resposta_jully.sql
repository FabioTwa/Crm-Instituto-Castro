-- 61 Hora da primeira resposta também quando quem responde é a Jully
--
-- Problema (30/11/2026): a tela Leads > Atendimento mostrava "Nunca respondidos 100%" e
-- "Mediana até responder —". Esses números usam clientes_crm.primeira_resposta_em, que só era
-- gravada quando a resposta saía pelo celular ou pelo CRM; a Jully (ic-ia-pre-atendimento)
-- não gravava. A função passa a gravar (mesmo PR). Este arquivo acerta os cards que já existem.
--
-- O que faz: preenche primeira_resposta_em, SÓ onde está vazia, com a hora da primeira mensagem
-- enviada ao lead a partir da chegada dele (crm_conversas). Não apaga nem altera nenhum valor
-- preenchido. Guarda os ids acertados em bkp_20261130.ic_primeira_resposta_61 para o rollback.
--
-- Idempotente: rodar de novo não muda nada (só pega campos vazios).
-- ROLLBACK no fim do arquivo.

begin;

create schema if not exists bkp_20261130;
create table if not exists bkp_20261130.ic_primeira_resposta_61 (
    id uuid primary key,
    preenchido_com timestamptz not null,
    em timestamptz not null default now()
);
alter table bkp_20261130.ic_primeira_resposta_61 enable row level security;
revoke all on schema bkp_20261130 from anon, authenticated;
revoke all on bkp_20261130.ic_primeira_resposta_61 from anon, authenticated;

with alvo as (
    select c.id,
           (select min(k.criada_em) from public.crm_conversas k
             where k.cliente_crm_id = c.id and k.direcao = 'enviada'
               and k.criada_em >= coalesce(c.lead_chegou_em, c.created_at)) as primeira
    from public.clientes_crm c
    where c.primeira_resposta_em is null
),
gravados as (
    update public.clientes_crm c
       set primeira_resposta_em = a.primeira
      from alvo a
     where c.id = a.id and a.primeira is not null and c.primeira_resposta_em is null
    returning c.id, c.primeira_resposta_em
)
insert into bkp_20261130.ic_primeira_resposta_61 (id, preenchido_com)
select id, primeira_resposta_em from gravados
on conflict (id) do nothing;

commit;

-- ---------------------------------------------------------------------------
-- ROLLBACK (volta a deixar vazio só o que este arquivo preencheu):
-- update public.clientes_crm c set primeira_resposta_em = null
--   from bkp_20261130.ic_primeira_resposta_61 b
--  where c.id = b.id and c.primeira_resposta_em = b.preenchido_com;
