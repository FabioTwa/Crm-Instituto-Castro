-- 65b Segredos da função ic-totem no cofre (16/12/2026)
--
-- O sal diário do código do CPF e o token da página de status nascem no Vault
-- (ninguém precisa digitar nada no painel). A função Edge ic-totem lê os dois
-- por ic_totem_config_funcao(), só service_role.
-- Também dá ao service_role o EXECUTE das funções do SQL 65 que a função Edge
-- e o robô chamam (o "revoke ... from public" do 65 tinha tirado).
-- Idempotente. ROLLBACK no fim.

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'ic_totem_sal') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ic_totem_sal',
      'IC totem: segredo do sal diário do código do CPF enviado aos aparelhos (SQL 65b).');
  end if;
  if not exists (select 1 from vault.secrets where name = 'ic_totem_status_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'ic_totem_status_token',
      'IC totem: token da página de status (Claude Duet / análise de 1 h) (SQL 65b).');
  end if;
end $$;

create or replace function public.ic_totem_config_funcao()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'sal', public.ic_totem_segredo('ic_totem_sal'),
    'status_token', public.ic_totem_segredo('ic_totem_status_token'));
$$;
revoke all on function public.ic_totem_config_funcao() from public, anon, authenticated;
grant execute on function public.ic_totem_config_funcao() to service_role;

grant execute on function public.ic_totem_agenda_dia(text, date), public.ic_totem_checkin_lote(text, jsonb),
  public.ic_totem_sinal(text, jsonb), public.ic_totem_aviso(text, text, text, text), public.ic_totem_status(),
  public.ic_totem_eventos_periodo(timestamptz), public.ic_totem_importar(jsonb),
  public.ic_totem_registrar_falha_exportacao(text, text, text) to service_role;

-- ROLLBACK:
-- drop function if exists public.ic_totem_config_funcao();
-- (os segredos ic_totem_sal e ic_totem_status_token ficam no cofre; apagar só pelo painel do Vault)
