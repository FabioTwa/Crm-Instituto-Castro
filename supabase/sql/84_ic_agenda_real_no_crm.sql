-- 84 · Agenda real DENTRO do atendimento normal (decisão do Fabio, 29/12/2026)
-- 'true': quem está na agenda real (agenda_sc_real_numeros) segue o fluxo normal
-- do CRM (card, conversa no CRM, equipe respondeu = Jully calada, urgência,
-- reclamação no grupo, avisos ao time) e a Jully da agenda responde e marca no
-- Support Clinic. 'false' (padrão): fluxo separado de antes, só nos números de
-- teste. Ligar para todos = agenda_sc_real_numeros = '*' (só vale com esta = 'true').
-- Só insere a chave; não liga nada. Rollback: valor = 'false' (ou delete da chave).
insert into public.crm_ia_config (chave, valor)
values ('agenda_real_no_crm', 'false')
on conflict (chave) do nothing;
