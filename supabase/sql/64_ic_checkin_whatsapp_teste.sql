-- 64 Check-in pelo WhatsApp (TESTE, pedido do Fabio em 04/12/2026)
--
-- Cria DUAS chaves em crm_ia_config. So insere (nao sobrescreve valor ja
-- configurado). Nao muda tabela nem dado de paciente.
--
--  checkin_numeros_teste = numeros que recebem as respostas de check-in da
--    Jully (virgula entre eles). Vazio = check-in desligado para todos.
--  checkin_agenda_teste  = agenda FICTICIA usada no teste (JSON). "dia" aceita
--    hoje, amanha, ontem, +N, -N ou AAAA-MM-DD. Some-se a agenda real do
--    Support Clinic, se o numero tiver card.
--
-- No teste nada vai para card, agenda, grupo ou avisos: so ia_decisoes_log
-- (etapa_pipeline = 'checkin_teste').

insert into public.crm_ia_config (chave, valor, descricao)
values
  ('checkin_numeros_teste', '5511972663460',
   'Check-in pelo WhatsApp (SQL 64): numeros de TESTE que recebem as respostas de check-in. Vazio = desligado.'),
  ('checkin_agenda_teste',
   '{"paciente":"Fabio","consultas":[{"dia":"hoje","hora":"16:00","profissional":"Dr. Leandro Perandin de Castro","especialidade":"Cirurgia do aparelho digestivo","convenio":"Amil","primeira_vez":false},{"dia":"hoje","hora":"17:00","profissional":"Dr. Nelson Vinicius","especialidade":"Endocrinologia","convenio":"Particular","primeira_vez":false}]}',
   'Check-in pelo WhatsApp (SQL 64): agenda FICTICIA do teste (JSON).')
on conflict (chave) do nothing;

-- Conferencia
select chave, valor from public.crm_ia_config where chave like 'checkin_%';

-- DESLIGAR (na hora, sem publicar nada):
--   update public.crm_ia_config set valor = '' where chave = 'checkin_numeros_teste';
-- ROLLBACK:
--   delete from public.crm_ia_config where chave in ('checkin_numeros_teste', 'checkin_agenda_teste');
