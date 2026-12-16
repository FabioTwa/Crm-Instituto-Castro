-- 66 Agendamento completo pela Jully: TESTE só no número do Fabio (16/12/2026)
--
-- Valida as exigências da reunião de 14/12/2026 (itens 1 e 2: agendamento e
-- faltas) SÓ no número de teste 5511972663460, com agenda FICTÍCIA e
-- conferência de convênio SIMULADA. Nada vai para card, Support Clinic, grupo
-- ou avisos do time. Guia: docs/guia-agenda-teste-jully.md.
--
-- O que faz:
--   1. ic_agt_profissionais: agenda fictícia (6 profissionais, grade semanal,
--      consultas de 15 min = 4 por hora, a meta do Instituto).
--   2. ic_agt_consultas: consultas do teste (status, motivo da falta, motivo da
--      desmarcação, nota interna para o médico, lembretes enviados). Índice
--      único impede dois pacientes no mesmo horário do mesmo profissional.
--   3. ic_agt_mensagens: TODA a conversa do teste (paciente, Jully, comandos e
--      o que cada ferramenta fez).
--   4. ic_agt_marcar_lembrete(ids, chave): trava do lembrete (um só por janela).
--   5. ic_faltas_por_faixa(inicio, fim): faltas por faixa de horário com os
--      dados REAIS do Support Clinic (ic_sc_agendamentos), para o Painel Geral.
--      Só números agregados; só quem tem acesso ao Painel Geral.
--   6. crm_ia_config.agenda_teste_numeros = '5511972663460' (liga o teste).
--
-- Só aditiva: não altera tabela nem função existente. Idempotente.
-- Depende de: 58 (ic_sc_agendamentos), 60 (ic_painel_tem_acesso).
-- DESLIGAR na hora (sem publicar nada):
--   update public.crm_ia_config set valor = '' where chave = 'agenda_teste_numeros';
-- ROLLBACK no fim do arquivo.

begin;

-- ---------------------------------------------------------------------------
-- 1. Agenda fictícia
-- ---------------------------------------------------------------------------
create table if not exists public.ic_agt_profissionais (
    id            text primary key,
    nome          text not null,
    especialidade text not null,
    minutos       integer not null default 15 check (minutos between 10 and 120),
    grade         jsonb not null default '[]'::jsonb,  -- [{"dia_semana":1,"inicio":"08:00","fim":"12:00"}]
    ativo         boolean not null default true,
    ordem         integer not null default 0
);
comment on table public.ic_agt_profissionais is 'IC TESTE (SQL 66): agenda FICTÍCIA do agendamento completo pela Jully. Não são médicos reais.';

insert into public.ic_agt_profissionais (id, nome, especialidade, minutos, grade, ordem) values
  ('endo-helena', 'Dra. Helena Prado', 'Endocrinologia', 15,
   '[{"dia_semana":1,"inicio":"08:00","fim":"12:00"},{"dia_semana":3,"inicio":"08:00","fim":"12:00"},{"dia_semana":4,"inicio":"14:00","fim":"18:00"}]', 1),
  ('gastro-ricardo', 'Dr. Ricardo Alves', 'Gastroenterologia', 15,
   '[{"dia_semana":1,"inicio":"08:00","fim":"12:00"},{"dia_semana":2,"inicio":"14:00","fim":"18:00"},{"dia_semana":3,"inicio":"08:00","fim":"12:00"},{"dia_semana":4,"inicio":"08:00","fim":"12:00"}]', 2),
  ('nutri-beatriz', 'Dra. Beatriz Lima', 'Nutrição', 15,
   '[{"dia_semana":1,"inicio":"09:00","fim":"12:00"},{"dia_semana":2,"inicio":"09:00","fim":"12:00"},{"dia_semana":3,"inicio":"09:00","fim":"12:00"},{"dia_semana":4,"inicio":"14:00","fim":"18:00"}]', 3),
  ('psico-camila', 'Dra. Camila Souza', 'Psicologia', 15,
   '[{"dia_semana":2,"inicio":"08:00","fim":"12:00"},{"dia_semana":3,"inicio":"08:00","fim":"12:00"},{"dia_semana":4,"inicio":"14:00","fim":"17:00"}]', 4),
  ('gineco-paulo', 'Dr. Paulo Mendes', 'Ginecologia', 15,
   '[{"dia_semana":2,"inicio":"08:00","fim":"12:00"},{"dia_semana":4,"inicio":"14:00","fim":"18:00"},{"dia_semana":5,"inicio":"08:00","fim":"12:00"}]', 5),
  ('cirurgia-marcos', 'Dr. Marcos Ribeiro', 'Cirurgia do aparelho digestivo', 15,
   '[{"dia_semana":3,"inicio":"14:00","fim":"18:00"},{"dia_semana":5,"inicio":"08:00","fim":"12:00"}]', 6)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Consultas do teste
-- ---------------------------------------------------------------------------
create table if not exists public.ic_agt_consultas (
    id                    uuid primary key default gen_random_uuid(),
    telefone              text not null,
    paciente_nome         text,
    cpf_final             text check (cpf_final is null or cpf_final ~ '^\d{4}$'),   -- só os 4 últimos (LGPD: o mínimo)
    profissional_id       text not null references public.ic_agt_profissionais(id),
    profissional_nome     text not null,
    especialidade         text not null,
    inicio                timestamptz not null,
    fim                   timestamptz not null check (fim > inicio),
    tipo                  text not null default 'primeira' check (tipo in ('primeira','retorno')),
    pagamento             text not null default 'particular',
    carteirinha_final     text check (carteirinha_final is null or carteirinha_final ~ '^\d{1,4}$'),
    status                text not null default 'agendada'
                          check (status in ('agendada','confirmada','realizada','faltou','desmarcada','cancelada')),
    motivo_falta          text,
    motivo_desmarcou      text,
    pedido_medico_retorno boolean not null default false,
    nota_interna          text,          -- o que o médico vê (ex.: faltou na última consulta)
    lembretes_enviados    text[] not null default '{}',
    origem                text not null default 'jully' check (origem in ('jully','historico_inicial','comando')),
    criado_em             timestamptz not null default now(),
    atualizado_em         timestamptz not null default now()
);
comment on table public.ic_agt_consultas is 'IC TESTE (SQL 66): consultas do agendamento completo pela Jully (agenda fictícia). Nada daqui vai ao Support Clinic.';

create index if not exists ic_agt_consultas_tel_idx on public.ic_agt_consultas (telefone, inicio);
create index if not exists ic_agt_consultas_prof_idx on public.ic_agt_consultas (profissional_id, inicio);
create unique index if not exists ic_agt_consultas_horario
    on public.ic_agt_consultas (profissional_id, inicio)
    where status in ('agendada','confirmada');

-- ---------------------------------------------------------------------------
-- 3. Conversa do teste (tudo gravado)
-- ---------------------------------------------------------------------------
create table if not exists public.ic_agt_mensagens (
    id          bigserial primary key,
    telefone    text not null,
    de          text not null check (de in ('paciente','jully','sistema','ferramenta')),
    texto       text not null,
    dados       jsonb,
    message_id  text,
    criado_em   timestamptz not null default now()
);
comment on table public.ic_agt_mensagens is 'IC TESTE (SQL 66): toda a conversa do agendamento completo pela Jully, inclusive o que as ferramentas fizeram.';
create index if not exists ic_agt_mensagens_tel_idx on public.ic_agt_mensagens (telefone, id);
create index if not exists ic_agt_mensagens_msg_idx on public.ic_agt_mensagens (message_id) where message_id is not null;

-- Só o servidor (funções) lê e grava as tabelas do teste.
alter table public.ic_agt_profissionais enable row level security;
alter table public.ic_agt_consultas enable row level security;
alter table public.ic_agt_mensagens enable row level security;
revoke all on public.ic_agt_profissionais, public.ic_agt_consultas, public.ic_agt_mensagens from anon, authenticated;
grant all on public.ic_agt_profissionais, public.ic_agt_consultas, public.ic_agt_mensagens to service_role;
grant usage, select on sequence public.ic_agt_mensagens_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- 4. Trava do lembrete: marca e devolve só as consultas ainda sem este lembrete
-- ---------------------------------------------------------------------------
create or replace function public.ic_agt_marcar_lembrete(p_ids uuid[], p_chave text)
returns setof uuid
language sql
volatile
security definer
set search_path = public
as $$
  update public.ic_agt_consultas
     set lembretes_enviados = array_append(lembretes_enviados, p_chave),
         atualizado_em = now()
   where id = any(p_ids)
     and p_chave in ('48h','24h','3h')
     and status in ('agendada','confirmada')
     and not (p_chave = any(lembretes_enviados))
  returning id;
$$;
revoke all on function public.ic_agt_marcar_lembrete(uuid[], text) from public, anon, authenticated;
grant execute on function public.ic_agt_marcar_lembrete(uuid[], text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Faltas por faixa de horário (dados reais do Support Clinic)
--    Faixas de 1 h que começam na meia hora (8h30 às 9h30, 10h30 às 11h30...),
--    como o Instituto fala. Antes das 8h30 entra na faixa 7h30 às 8h30.
-- ---------------------------------------------------------------------------
create or replace function public.ic_faltas_por_faixa(p_inicio date, p_fim date)
returns table (faixa text, ordem integer, consultas bigint, faltas bigint, pct_falta numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.ic_painel_tem_acesso() then
    raise exception 'sem acesso ao Painel Geral' using errcode = '42501';
  end if;
  if p_inicio is null or p_fim is null or p_fim < p_inicio or p_fim - p_inicio > 400 then
    raise exception 'período inválido' using errcode = '22023';
  end if;
  return query
  with base as (
    select (extract(hour from (a.inicio at time zone 'America/Sao_Paulo'))::int * 60
            + extract(minute from (a.inicio at time zone 'America/Sao_Paulo'))::int) as minuto,
           lower(coalesce(a.status, '')) as st
      from public.ic_sc_agendamentos a
     where a.inicio >= (p_inicio::timestamp at time zone 'America/Sao_Paulo')
       and a.inicio <  ((p_fim + 1)::timestamp at time zone 'America/Sao_Paulo')
       and a.inicio <  now()
  ), faixas as (
    select (30 + 60 * floor((minuto - 30) / 60.0))::int as ini, st from base
  )
  select format('%sh%s às %sh%s',
                f.ini / 60, case when f.ini % 60 = 0 then '' else lpad((f.ini % 60)::text, 2, '0') end,
                (f.ini + 60) / 60, case when (f.ini + 60) % 60 = 0 then '' else lpad(((f.ini + 60) % 60)::text, 2, '0') end) as faixa,
         f.ini as ordem,
         count(*) filter (where f.st like 'atend%' or f.st like 'falt%') as consultas,
         count(*) filter (where f.st like 'falt%') as faltas,
         case when count(*) filter (where f.st like 'atend%' or f.st like 'falt%') = 0 then null
              else round(100.0 * count(*) filter (where f.st like 'falt%')
                         / count(*) filter (where f.st like 'atend%' or f.st like 'falt%'), 1) end as pct_falta
    from faixas f
   group by f.ini
   order by f.ini;
end;
$$;
revoke all on function public.ic_faltas_por_faixa(date, date) from public, anon;
grant execute on function public.ic_faltas_por_faixa(date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Liga o teste só no número do Fabio
-- ---------------------------------------------------------------------------
insert into public.crm_ia_config (chave, valor, descricao)
values ('agenda_teste_numeros', '5511972663460',
        'Agendamento completo pela Jully (SQL 66): números de TESTE que conversam com a agenda fictícia. Vazio = desligado.')
on conflict (chave) do nothing;

commit;

-- Conferência
select chave, valor from public.crm_ia_config where chave = 'agenda_teste_numeros';
select id, nome, especialidade from public.ic_agt_profissionais order by ordem;

-- ROLLBACK (apaga só o que este arquivo criou):
-- begin;
--   delete from public.crm_ia_config where chave = 'agenda_teste_numeros';
--   drop function if exists public.ic_faltas_por_faixa(date, date);
--   drop function if exists public.ic_agt_marcar_lembrete(uuid[], text);
--   drop table if exists public.ic_agt_mensagens;
--   drop table if exists public.ic_agt_consultas;
--   drop table if exists public.ic_agt_profissionais;
-- commit;
