-- 83 · Fila da nova tentativa automática da reserva no Support Clinic (28/12/2026)
-- Falha técnica ao gravar (robô fora, ocupado ou reiniciando): a Jully tenta de
-- novo sozinha até 3 vezes em 20 min, só com a máquina viva, e o paciente recebe
-- uma mensagem só, com o resultado. Fila: JSON [{"tel": "...", "depois": "ISO"}].
-- JÁ APLICADO na homologação em 28/12. Rollback: delete desta chave (a função
-- ignora a fila se a chave não existir).
insert into public.crm_ia_config (chave, valor)
values ('agenda_sc_retomar_auto', '[]')
on conflict (chave) do nothing;
