# Máquina dedicada do IC

Programa que mantém o Support Clinic logado o tempo todo (`sessao_sc.py`).
Só faz login quando a sessão cai; a senha vem do cofre do Supabase (SQL 67).

## Instalar (Windows)
1. Python 3.11+, `pip install -r requirements.txt` (playwright + tzdata, que o Windows precisa para o fuso) e `python -m playwright install chromium`.
2. `%LOCALAPPDATA%\IC-Maquina\config.json`:
   `{"supabase_url": "https://<ref>.supabase.co", "apikey": "<chave pública anon>", "chave": "<chave da máquina>"}`
   A chave da máquina sai de `select public.ic_maquina_criar('Nome da máquina');` (aparece uma vez).
3. Senha no cofre (SQL Editor, só o dono do banco):
   `select public.ic_maquina_definir_credenciais('support_clinic', 'usuario', 'senha');`
4. Iniciar com o Windows: tarefa agendada "Ao fazer logon" rodando `pythonw sessao_sc.py`.

Exportação do totem: `totem_exportar.py` (madrugada 05:00-05:40 + encaixes a cada 20 min, 06:30-19:00, seg-sáb; CPF só de paciente novo). Teste: `python sessao_sc.py --exportar-agora`.

Log: `%LOCALAPPDATA%\IC-Maquina\sessao_sc.log` (sem senha, sem paciente).
Desligar a máquina: `update public.ic_maquinas set ativa = false where nome = '...';`

## Portais de convênio (Porto e Amil) — `sessao_convenios.py` (SQL 69)
Mesmo modelo do Support Clinic: perfil de navegador próprio por portal, conferência a cada 8-12 min sem digitar nada, login só quando a sessão cai, senha só do cofre. Captcha visível, código, senha recusada ou tela diferente = para e avisa ("Login automático parado (porto)" no `ic_totem_status`). Não consulta paciente: só mantém o login.
1. Aplicar `supabase/sql/69_ic_maquina_convenios.sql` (depois do 67).
2. Senha no cofre (SQL Editor, só o dono do banco). Porto = CPF do login **Operacional** (nunca o Master):
   `select public.ic_maquina_definir_credenciais('porto', 'CPF', 'senha');`
   `select public.ic_maquina_definir_credenciais('amil', 'usuario', 'senha');` (quando o acesso da Amil funcionar)
3. No `config.json`, ligar os portais: `"portais": ["porto"]` (padrão) ou `["porto", "amil"]`. Usa a mesma chave da máquina.
4. Teste: `python sessao_convenios.py --uma-vez --portal porto`.
5. Iniciar com o Windows: segunda tarefa agendada "Ao fazer logon" rodando `pythonw sessao_convenios.py`.

Log: `%LOCALAPPDATA%\IC-Maquina\sessao_convenios.log` (sem senha, sem paciente).

## Agenda real da Jully no Support Clinic — `sc_agenda.py` (SQL 81, versão 1.3.0)
Roda dentro do `sessao_sc.py` (mesma sessão, nada novo para instalar além dos arquivos). Só faz algo quando `crm_ia_config.agenda_sc_real_numeros` tem número (vazio = desligado).
- Horários livres: a cada ~30 min (seg-sáb, 06h30-20h) lê "Horários disponíveis" dos profissionais com `fonte = 'support_clinic'` em `ic_agt_profissionais`, nos próximos 10 dias úteis, e grava em `ic_sc_horarios`.
- Pedidos: a cada ~10 s pergunta ao banco (`ic_maquina_sc_pedido_pegar`). Para cada pedido: acha o paciente pelo CPF (ou cadastro rápido, sem envio ao paciente), confere no `validar`, envia o formulário de agendar (tipo Simples, descrição de `agenda_sc_nota`) e confere na agenda do dia. A Jully só confirma ao paciente depois do "ok".
- Atualizar: copiar `sessao_sc.py` e `sc_agenda.py` para a pasta do programa e reiniciar a tarefa "IC Maquina - Support Clinic".
Log: mesmo `sessao_sc.log`, linhas "agenda real:" (sem paciente).
