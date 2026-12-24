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
