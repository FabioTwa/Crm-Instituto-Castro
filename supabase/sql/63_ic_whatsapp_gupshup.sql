-- 63 WhatsApp pelo Gupshup (API oficial da Meta via BSP, modo coexistencia).
--
-- Volta o Gupshup como TERCEIRO provedor, ao lado da Z-API e da Cloud API
-- direta. Motivo (02/12/2026): sair da Z-API (nao oficial) para nao correr
-- risco de queda ou banimento do numero. Nada muda para os numeros atuais:
-- quem esta com provedor 'zapi' continua igual ate alguem trocar a linha.
--
--   provedor = 'gupshup'  envia e recebe pelo app do Gupshup cujo nome esta em
--                         gupshup_app. A chave fica no segredo GUPSHUP_API_KEY
--                         das funcoes, nunca no banco.
-- gupshup_app    nome do app no painel do Gupshup ("src.name" no envio e
--                campo "app" do webhook formato Gupshup).
-- gupshup_app_id id do app no Gupshup ("gs_app_id" do webhook formato Meta).
--                Opcional: sem ele o webhook acha o numero pelo nome do app,
--                por meta_phone_id ou pelo proprio numero.
-- crm_entrada_bruta passa a aceitar origem 'gupshup'.
--
-- Aditivo: duas colunas novas (nulas), constraints trocadas por outras mais
-- largas e dois indices. Nenhum dado existente muda.
-- Idempotente. Pode rodar de novo.
-- ROLLBACK (no fim do arquivo).

alter table public.vendedores_whatsapp
  add column if not exists gupshup_app text,
  add column if not exists gupshup_app_id text;

comment on column public.vendedores_whatsapp.provedor is 'IC: provedor do WhatsApp deste numero: meta (Cloud API direta), gupshup (BSP, coexistencia) ou zapi (nao oficial).';
comment on column public.vendedores_whatsapp.gupshup_app is 'IC: nome do app no painel do Gupshup (src.name no envio, "app" no webhook formato Gupshup).';
comment on column public.vendedores_whatsapp.gupshup_app_id is 'IC: id do app no Gupshup ("gs_app_id" no webhook formato Meta). Opcional.';

alter table public.vendedores_whatsapp drop constraint if exists vendedores_whatsapp_provedor_check;
alter table public.vendedores_whatsapp
  add constraint vendedores_whatsapp_provedor_check
  check (provedor in ('meta', 'zapi', 'gupshup'));

-- Numero do Gupshup sem nome de app nao consegue enviar nem ser achado pelo webhook.
alter table public.vendedores_whatsapp drop constraint if exists vendedores_whatsapp_gupshup_app_check;
alter table public.vendedores_whatsapp
  add constraint vendedores_whatsapp_gupshup_app_check
  check (provedor <> 'gupshup' or nullif(btrim(gupshup_app), '') is not null);

-- Um app do Gupshup pertence a um numero ativo so: senao o webhook nao sabe
-- de quem e a mensagem.
create unique index if not exists vendedores_whatsapp_gupshup_app_unico
  on public.vendedores_whatsapp (lower(btrim(gupshup_app)))
  where ativo and gupshup_app is not null;
create unique index if not exists vendedores_whatsapp_gupshup_app_id_unico
  on public.vendedores_whatsapp (btrim(gupshup_app_id))
  where ativo and gupshup_app_id is not null;

alter table public.crm_entrada_bruta drop constraint if exists crm_entrada_bruta_origem_check;
alter table public.crm_entrada_bruta
  add constraint crm_entrada_bruta_origem_check
  check (origem = any (array['meta'::text, 'zapi'::text, 'gupshup'::text]));

-- ---------------------------------------------------------------------------
-- COMO LIGAR O NUMERO NO GUPSHUP (so na hora da virada, trocando os < >):
-- Antes: segredos GUPSHUP_API_KEY e GUPSHUP_WEBHOOK_TOKEN cadastrados e
-- funcoes publicadas. Depois de ligar, tirar o webhook "Ao receber" da Z-API
-- desse numero (um numero, um provedor ativo).
--
-- update public.vendedores_whatsapp
-- set provedor = 'gupshup',
--     gupshup_app = '<NOME_DO_APP_NO_GUPSHUP>',
--     numero_whatsapp = '<5511900000000>'   -- o numero conectado no Gupshup, so digitos
-- where id = '<ID_DA_LINHA>';
--
-- Voltar para a Z-API (rollback da virada): set provedor = 'zapi' (zapi_instancia
-- continua na linha; gupshup_app pode ficar).

-- ---------------------------------------------------------------------------
-- ROLLBACK:
-- (antes, voltar os numeros: update public.vendedores_whatsapp set provedor = 'zapi' where provedor = 'gupshup';
--  e conferir que nao ha crm_entrada_bruta com origem 'gupshup', ou apaga-las depois de processadas)
-- alter table public.crm_entrada_bruta drop constraint if exists crm_entrada_bruta_origem_check;
-- alter table public.crm_entrada_bruta add constraint crm_entrada_bruta_origem_check
--   check (origem = any (array['meta'::text, 'zapi'::text]));
-- drop index if exists public.vendedores_whatsapp_gupshup_app_id_unico;
-- drop index if exists public.vendedores_whatsapp_gupshup_app_unico;
-- alter table public.vendedores_whatsapp drop constraint if exists vendedores_whatsapp_gupshup_app_check;
-- alter table public.vendedores_whatsapp drop constraint if exists vendedores_whatsapp_provedor_check;
-- alter table public.vendedores_whatsapp add constraint vendedores_whatsapp_provedor_check
--   check (provedor in ('meta', 'zapi'));
-- alter table public.vendedores_whatsapp drop column if exists gupshup_app_id;
-- alter table public.vendedores_whatsapp drop column if exists gupshup_app;
