# Agendamento completo pela Jully: teste no número do Fabio (16/12/2026)

Este teste cobre as partes 1 (WhatsApp e agendamento) e 2 (faltas) das pendências da reunião de 14/12/2026 com o Instituto. Ele vale **só para o número de teste (11) 97266-3460**. Para todos os outros números, a Jully segue igual a hoje, coletando os dados e passando para o time de agendamento.

## Como ligar e desligar
- Ligado por `crm_ia_config.agenda_teste_numeros = '5511972663460'` (SQL 66).
- Para desligar na hora, sem publicar nada, rode `update public.crm_ia_config set valor = '' where chave = 'agenda_teste_numeros';`.
- Se o teste de check-in (`checkin_numeros_teste`) estiver ligado para o mesmo número, o check-in tem prioridade.

## O que é de verdade e o que é simulado
| Parte | No teste |
|---|---|
| Conversa, tom e regras da Jully (CFM, LGPD, valores) | As mesmas da Jully de hoje |
| Áudio | É transcrito antes, como hoje |
| Conversa gravada | Tudo fica em `ic_agt_mensagens` (paciente, Jully, comandos e o que cada ferramenta fez) |
| Agenda | É **fictícia**, com 6 profissionais (`ic_agt_profissionais`), consultas de 15 min (4 por hora) e parte dos horários já ocupada |
| Convênio | A conferência é **simulada** (ainda não temos o robô nos portais). As regras estão abaixo |
| Support Clinic | Não recebe nada |
| Grupo, time e avisos | Não recebem nada. A passagem para a equipe só fica registrada |
| Lembretes | São enviados de verdade para o 3460, como texto comum (ainda estamos na Z-API) |

## O que testar
1. **Mais de um médico no mesmo dia.** Exemplo: "quero endócrino e nutricionista no mesmo dia". A Jully cruza as agendas e só oferece os dias em que os dois encaixam, um depois do outro, com no máximo 1 h de intervalo.
2. **Outra especialidade no mesmo dia.** Exemplo: "quero ginecologista". Depois de você escolher o horário, ela oferece uma vez a gastro ou a endócrino, logo antes ou logo depois.
3. **Médico de antes.** O histórico inicial tem gastro com o Dr. Ricardo e endócrino com a Dra. Helena. Peça gastro e veja se ela sugere o Dr. Ricardo.
4. **Convênio antes do horário.** Diga que é pela Porto ou pela Amil e informe a carteirinha. A resposta depende do último número da carteirinha:
   - termina em 1 a 8: plano ativo, e ela segue para os horários;
   - termina em 0: plano inativo, e ela oferece a consulta particular;
   - termina em 9: o portal não respondeu. Ela diz que vai conferir de novo e, uns 5 minutos depois, volta sozinha à conversa com o resultado (na simulação, a nova conferência dá ativo);
   - Bradesco, SulAmérica, Allianz, Mediservice e NotreDame: ela pede o nome do plano e confere pela lista do Instituto (na simulação, qualquer plano informado é aceito). Decisão do Fabio em 16/12: a equipe não retorna; agendamento e elegibilidade são todos da Jully;
   - Unimed/CNU para consulta, ou convênio fora da lista: ela oferece a consulta particular.
5. **Retorno só a partir do 32º dia.** O endócrino do histórico foi há 20 dias. Peça "retorno com a endócrino" e ela só oferece a partir do 32º dia. Diga "o médico pediu para voltar antes" e ela libera.
6. **Faltas.**
   - Mande `#teste faltei` com uma consulta marcada. A Jully pergunta o motivo com leveza ("Sentimos sua falta... aconteceu alguma coisa?"). Responda o motivo e ela registra.
   - O histórico já tem uma falta na nutrição às 10h45 (faixa 10h30 às 11h30), com o motivo "precisou levar o filho na escola". Peça nutrição de manhã: se o horário cair nessa faixa, ela lembra o motivo antes de confirmar.
   - O histórico tem uma psicologia desmarcada. Ao confirmar a nova consulta, ela comenta de leve que, se precisar mudar, é só avisar com antecedência.
   - Nota para o médico: a consulta marcada depois de uma falta grava "Paciente faltou na última consulta (...)". Mande `#teste agenda` para ver.
7. **Lembretes de 48 h, 24 h e 3 h.** Eles saem sozinhos, entre 7h e 21h. Consulta marcada já dentro da janela não recebe aquele lembrete, para não chegar logo depois de confirmar. Para ver na hora, mande `#teste lembrete`. Responda "confirmo" ou peça para trocar, e ela confirma ou remarca.
8. **Desmarcar e remarcar.** Peça para desmarcar. Ela pergunta o motivo, tenta manter ou remarcar no máximo 2 vezes e só então desmarca.

## Comandos do número de teste
Os comandos não passam pela Jully.
- `#teste agenda` mostra suas consultas de teste, o status e a nota ao médico.
- `#teste faltei` leva a próxima consulta para ontem, no mesmo horário, marca a falta, e a Jully pergunta o motivo.
- `#teste lembrete` manda agora o lembrete da próxima consulta.
- `#teste reiniciar` apaga a conversa e as consultas do teste e volta ao histórico inicial.

## Painel: faltas por faixa de horário
No **Painel Geral** entrou o bloco "Faltas por faixa de horário", com os dados **reais** do Support Clinic do período. Ele mostra o percentual de faltas em cada faixa de 1 h (8h30 às 9h30, 10h30 às 11h30...) e as 2 piores faixas. O objetivo é orientar quantos pacientes marcar a mais (a meta é 4 por hora). Por enquanto há poucas consultas importadas, então os números ainda são pequenos.

## Modelos de mensagem para a Meta (rascunho, para aprovar antes de ir ao ar)
Na API oficial, mensagem enviada fora da janela de 24 h só sai como modelo aprovado. A aprovação pode levar até 24 h. Categoria: **Utilidade**. Idioma: pt_BR.

**lembrete_consulta_48h**
> Olá, {{1}}! Aqui é a Jully, do Instituto Castro 😊
> Passando para lembrar da sua consulta de {{2}} com {{3}} na {{4}}, às {{5}}.
> Podemos confirmar sua presença? Se precisar, também consigo trocar o dia ou o horário por aqui.
> Botões de resposta rápida: "Confirmo" · "Quero remarcar"

**lembrete_consulta_24h**
> Olá, {{1}}! Sua consulta de {{2}} com {{3}} é amanhã ({{4}}), às {{5}}.
> 📍 Av. Paes de Barros, 1378 — Mooca. Temos estacionamento com manobrista.
> Você confirma sua presença?
> Botões: "Confirmo" · "Quero remarcar"

**lembrete_consulta_3h**
> {{1}}, sua consulta de {{2}} com {{3}} é hoje, às {{4}}. Chegue com uns 15 minutos de antecedência e faça o check-in no totem com o seu CPF. Até já! 😊

**lembrete_consultas_dia** (mais de uma consulta no mesmo dia)
> Olá, {{1}}! Passando para lembrar das suas consultas na {{2}}: {{3}}. Podemos confirmar sua presença?
> Botões: "Confirmo" · "Quero remarcar"

**pos_falta**
> Oi, {{1}}, tudo bem? Sentimos sua falta na consulta de {{2}} de {{3}} 😊 Aconteceu alguma coisa? Se puder, me conte, que eu já te ajudo a remarcar no horário que ficar melhor para você.

## O que ainda falta para ir para todos (fora deste teste)
- **API oficial da Meta** com o número principal verificado. A estrutura do Gupshup já está pronta, e faltam a virada e a aprovação dos modelos acima.
- **Número da Endocrinologia**: falta decidir se será um número separado ou o mesmo do Instituto.
- **Agenda real**: o Support Clinic não tem API. Os horários livres e a gravação vêm pelo robô (decisão de 14/12: um por um, na hora).
- **Convênio real**: robô na máquina dedicada, logada nos portais da Porto e da Amil.
- **Nota ao médico no prontuário**: o robô escreve na descrição do agendamento no Support Clinic.

## Agenda real dentro do atendimento normal (SQL 84, 29/12/2026)

Decisão do Fabio: antes de ligar a agenda real para todos, ela entra no fluxo normal do CRM.

- Liga: `crm_ia_config.agenda_real_no_crm = 'true'`. Vale para os números de `agenda_sc_real_numeros` (`'*'` = todos, só com a chave acima ligada).
- Com a chave ligada, a mensagem do paciente cria/atualiza o card e aparece na conversa do CRM. A `ic-ia-pre-atendimento` roda as regras de sempre: equipe respondeu nas últimas 24 h (Jully calada), urgência (texto fixo), reclamação (alerta no grupo e ao time), limites e paciente já com o time de agendamento. Depois disso quem responde é a Jully da agenda (`atenderAgendaNoCrm`), pela fila de um paciente por vez.
- Reservou no Support Clinic: o card vai para "confirmado" e o time recebe o aviso com dia, médico e código SC.
- Desmarcou ou remarcou: o time recebe o aviso para **desmarcar no Support Clinic** (o robô só grava; não desmarca), e fica uma pendência no CRM.
- Passou para a equipe: pendência no CRM (`ia_handoffs`) + aviso ao time.
- Avisos vão para `aviso_agendamento_whatsapp` e para o call center (`callcenter_whatsapp`).
- Lembretes, nova tentativa automática e repescagem do convênio saem direto e são copiados para a conversa do card.
- Desligar: `agenda_real_no_crm = 'false'` volta o fluxo separado de antes (só números de teste).
- Antes de ligar para todos: trocar `agenda_sc_nota` (hoje "TESTE CRM - NÃO ATENDER") pela descrição definitiva.
