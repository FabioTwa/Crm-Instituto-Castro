-- 78: o token do cron do Guardião passa a morar SÓ no cofre do banco (vault).
-- Antes (SQL 77) o mesmo valor precisava estar em dois lugares: no cofre (ic_guardiao_token)
-- e no segredo da função (IC_GUARDIAO_TOKEN). Agora a função ic-guardiao confere o header
-- x-ic-guardiao contra o cofre por esta função; o segredo IC_GUARDIAO_TOKEN da função continua
-- aceito se existir (prioridade), mas deixa de ser obrigatório.
-- Só a service role executa (a função usa a service role). Não devolve o token, só true/false.
-- Idempotente. ROLLBACK no fim.

create or replace function public.ic_guardiao_token_confere(p_token text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_token text;
begin
  if p_token is null or length(p_token) < 24 then
    return false;
  end if;
  select decrypted_secret into v_token
    from vault.decrypted_secrets
   where name = 'ic_guardiao_token'
   limit 1;
  if v_token is null or length(v_token) < 24 then
    return false;
  end if;
  -- comparação por hash (tamanho fixo), sem atalho por prefixo
  return extensions.digest(p_token, 'sha256') = extensions.digest(v_token, 'sha256');
end;
$$;

revoke all on function public.ic_guardiao_token_confere(text) from public, anon, authenticated;
grant execute on function public.ic_guardiao_token_confere(text) to service_role;

-- Criar o token (uma vez), sem o valor passar por ninguém:
--   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ic_guardiao_token');
--   select vault.create_secret('https://<projeto>.supabase.co/functions/v1/ic-guardiao', 'ic_guardiao_url');

-- ROLLBACK
-- drop function if exists public.ic_guardiao_token_confere(text);
