# IC CRM: banco de dados

O banco do IC CRM e Postgres no Supabase, montado por 39 arquivos SQL numerados
(`00_` a `38_`) que se aplicam em ordem. Os arquivos `00_` a `12_` sao o esquema
base: extensoes, tabelas, funcoes do nucleo do CRM, views, gatilhos, politicas
iniciais, realtime, o varredor do webhook e parametros de exemplo. Os arquivos
`13_` a `31_` sao as camadas do IC CRM (perfis, dinheiro, RLS, jobs, IA, agenda,
funis, cadastro), cada um com cabecalho e, quando altera algo existente, um bloco
`-- ROLLBACK:` no fim. O `11_agendamentos.sql` agenda o varredor do webhook
(`ic-meta-webhook`); troque `<SEU-PROJETO>` antes de rodar.

## Ordem de execucao

No Supabase, SQL Editor, um arquivo por vez:

| arquivo | o que faz | depende de |
|---|---|---|
| `00` a `10` | esquema base: extensoes, funcoes base, tabelas, encaixe de vendas, chaves estrangeiras, indices, funcoes do nucleo, views, gatilhos, politicas iniciais, realtime | |
| `11_agendamentos.sql` | varredor do webhook (pg_cron + pg_net). Trocar `<SEU-PROJETO>` | |
| `12_parametros_exemplo.sql` | OPCIONAL. Perfis/telas/funil de EXEMPLO. O 13 convive com ele (apaga o 'Funil EXEMPLO', atualiza perfis e telas) | |
| `13_ic_perfis_e_parametros.sql` | `perfis_acesso.rotulo` e `.ve_dinheiro`; 4 perfis; 10 telas; permissoes padrao; 3 funis; metas; IA desligada | 02, 04 |
| `14_ic_permissao_dinheiro.sql` | `ic_feature_flags`; `ic_usuario_atual()`, `ic_eh_admin()`, `ic_perfil_nome()`, `ic_pode_ver_dinheiro()`, `ic_flag()`; RPCs de dinheiro `ic_*` | 13 |
| `15_ic_rls.sql` | fecha a RLS: derruba as politicas `using (true)` do 09 e recria por perfil | 13, 14 |
| `16_ic_jobs.sql` | `crm_reclassificar_antigos()` (regra dos 30 dias como job), `ic_jobs_log`, pg_cron 03:00 BRT, auditoria em users/perfis/permissoes | 13, 15 |
| `17_ic_ia.sql` | IA de pre-atendimento: consentimento, log de decisao, handoffs, exemplos; `ic_ia_contexto()` | 14, 15 |
| `18_ic_agendamentos.sql` | `agendamentos`, `ic_google_credenciais`, gatilho de confirmacao, RPCs, realtime | 13, 14, 15, 17 |
| `19_ic_reserva_vendas.sql` | so comentario: onde a camada de venda vai se encaixar | 03 |
| `20_ic_apoio_front.sql` | `ic_ultimas_mensagens(uuid[])`: previa da ultima mensagem nos cards do Kanban | 15 |
| `21_ic_funis.sql` | exclusao de funil: `ic_funil_resumo`, `ic_funil_excluir` (so Admin, transacional, exclusao logica), colunas `excluido_em`/`excluido_por`, auditoria de `crm_funis` | 14, 15, 16 |
| `22_ic_historico_realtime.sql` | publica `crm_historico` no Realtime (anotacao de outro usuario aparece sem recarregar); idempotente, com rollback no rodape | 02 |
| `23_ic_cadastro_padrao.sql` | CPF (`ic_cpf_valido`), e-mail e origem (lista oficial, chave estavel) validados no banco; cópia em `ic_bkp23_cadastro`, pendencias em `ic_cadastro_pendencias`; rollback no rodape | 02, 08 |
| `24_ic_limites_de_texto.sql` | limites de tamanho (nome 200, profissao 100, observacoes 5000, funil 100) como CHECK NOT VALID; rollback no rodape | 02 |
| `25_ic_usuarios_auth.sql` | `users.pw` so aceita `'supabase_auth'` (senha mora so no Supabase Auth, criada pela function `ic-usuarios`); trigger `ic_users_protege_campos`: quem nao e Admin so altera nome, foto e iniciais da propria linha; rollback no rodape | 14, 15 |
| `26_ic_funcoes_sem_anon.sql` | `crm_cards_irmaos` e `crm_mescla_resumo` (SECURITY DEFINER) so para authenticated/service_role; `ic_agendamento_confirmado` (gatilho) fora da API; rollback no rodape | 06, 18 |
| `27_ic_admin_protegido.sql` | gatilho `ic_users_protege_admin`: ninguem altera o proprio perfil/papel/status pelo app, e nenhuma alteracao ou exclusao deixa o sistema sem Admin ativo (sem JWT, SQL Editor, passa: caminho de recuperacao); rollback no rodape | 14, 25 |
| `29_ic_ia_fase_teste.sql` | `crm_ia_config`: chaves `modo_sombra` (padrao `true`, a IA nao envia) e `numeros_teste` (preenchida = a IA so atende esses telefones); aditivo, rollback no rodape | 17 |
| `30_ic_ia_exemplos_iniciais.sql` | 16 exemplos anonimizados de atendimentos reais em `ia_exemplos_conversa` (tags por funil); nao duplica pelo titulo; rollback no rodape | 17 |
| `31_ic_whatsapp_zapi.sql` | `vendedores_whatsapp.provedor` (`meta`/`zapi`, padrao `meta`; Z-API não oficial); `zapi_instancia` obrigatória e única por número ativo; tokens nos segredos, não no banco; aditivo, rollback no rodapé | 02 |
| `32_ic_ia_encerrar_conversa.sql` | `ic_encerrar_conversa(card)`: botão "Encerrar conversa" do painel do lead; fecha handoffs pendentes e marca o encerramento para a IA voltar a atender na próxima mensagem; aditivo, rollback no rodapé | 17, 15 |
| `33_ic_funil_automatico.sql` | `ic_avancar_etapa(card, evento)`: card anda sozinho no funil conforme a conversa com a IA (em conversa, negociação, agendamento pendente), só para frente; gatilho de agendamento confirmado passa a levar para Visita Confirmada; chave `funil_automatico` em `crm_ia_config` para desligar; aditivo, rollback no rodapé | 18, 17 |
| `34_ic_atendente_ve_todos.sql` | `ic_card_no_escopo`: todo usuário logado vê todos os cards (Atendente deixa de ver só os próprios); o recorte fica no escopo do perfil (tela Permissões); rollback no rodapé | 15 |
| `35_ic_ia_exemplos_padrao_equipe.sql` | Reescreve os exemplos IC01-IC16 no padrão de escrita da equipe comercial (parágrafos, negrito do WhatsApp, "Perfeito.", proposta de dia e horário) e inclui IC17-IC19; idempotente, rollback no rodapé | 30 |
| `36_ic_ia_exemplos_tom_leve.sql` | Deixa os exemplos IC01-IC19 com tom leve de WhatsApp (mensagens curtas, reação + uma pergunta) e inclui IC20-IC22 (com quem estou falando, sobre a clínica, informação que a IA não tem); idempotente, rollback no rodapé | 35 |
| `37_ic_ia_julie_atendimento_completo.sql` | Julie: a IA atende até o agendamento. Chaves de `crm_ia_config` (persona, espera de 30 s, atende a qualquer hora, um envio por vez, contexto de 30 mensagens, aviso do agendamento por WhatsApp, vagas por horário; retomadas desligadas), trava `ia_vez` com `ic_ia_pegar_vez`/`ic_ia_soltar_vez` (só service_role), encerramento por inatividade desligado, `max_respostas_por_conversa` 80 e exemplos IC08/IC16/IC20/IC22 no tom da Julie; idempotente, rollback no rodapé | 36 |
| `38_ic_ia_atendimento_autonomo.sql` | Atendimento 100% autônomo: exemplos IC08/IC15/IC16 sem "a equipe confirma/responde" e IC23-IC25 de cancelamento (acolhe e pergunta o motivo, responde ao medo e convida a manter, respeita quem continua decidido); idempotente, rollback no rodapé | 37 |
| `40_ic_ia_jully_sem_emoji.sql` | Nome da atendente passa a ser **Jully** (`persona_nome`) e os exemplos da IA deixam de usar emoji e de chamar a atendente de Julie. Seguro rodar de novo. |
| `42_ic_ia_sem_valores.sql` | Desativa (sem apagar) os exemplos IC03, IC14 e IC18, que falavam de preço e parcelamento: a Jully não informa valores pelo WhatsApp, os valores são conversados pessoalmente; rollback no rodapé | 40 |
| `43_ic_ia_assessoria_roteiro.sql` | Exemplo IC02 (Assessoria) no roteiro da equipe do Instituto: valoriza a decisão, explica a Assessoria e pergunta sobre tratamento anterior e nutricionista antes de convidar; rollback no rodapé | 40 |
| `44_ic_ia_convite_consulta.sql` | A Jully convida para consulta com especialista (padrão do Instituto): desativa IC15 (forma de pagamento) e troca visita por consulta no IC24; rollback no rodapé | 42 |
| `45_ic_ia_padrao_instituto.sql` | Exemplos da Jully no padrão do Instituto (29/10): abertura institucional, tom cordial e profissional, emoji com moderação e valores confirmados presencialmente; guarda cópia em `ia_exemplos_conversa_bkp_45` (RLS ligado) e reescreve 19 exemplos; rollback no rodapé | 44 |
| `46_ic_ia_valores_confirmados.sql` | Valores confirmados pelo Instituto (30/10): IC17 pergunta o atendimento antes do valor e IC18 volta com a consulta com o cirurgião a R$ 500,00 (retorno em até 30 dias, parcelamento no cartão); guarda cópia em `ia_exemplos_conversa_bkp_46` (RLS ligado); rollback no rodapé | 45 |
| `48_ic_whatsapp_conexao_historico.sql` | Estado e histórico da conexão do WhatsApp (Z-API): colunas `zapi_estado`, `zapi_estado_desde`, `zapi_conferido_em` em `vendedores_whatsapp`, tabela `ic_whatsapp_conexao_eventos` (só service_role), funções `ic_whatsapp_registrar_estado` (abre/fecha a queda da SQL 41, histórico e `audit_log_critico` tabela `whatsapp` só quando o estado muda) e `ic_whatsapp_reservar_conferencia` (cache de 1 min). Só aditiva; rodar antes de publicar `ic-meta-webhook`, `ic-whatsapp-conexao` e `ic-ia-pre-atendimento`; rollback no rodapé | 41 |
| `49_ic_whatsapp_numero_conectado.sql` | Troca de número do WhatsApp: `ic_whatsapp_registrar_estado` ganha `p_numero` (opcional). Quando outro celular lê o QR Code (ex.: chip de teste trocado pelo oficial), o `numero_whatsapp` do cadastro passa a ser o conectado e fica no Histórico (só 4 últimos dígitos). Backup em `bkp_20261105.vendedores_whatsapp_49`; rodar antes de publicar `ic-meta-webhook` e `ic-whatsapp-conexao` novos (sem ela eles gravam sem o número); rollback no rodapé | 48 |
| `60_ic_painel_geral.sql` | Painel Geral (visão do presidente): tabela `ic_painel_acesso` (acesso por pessoa, não por perfil; nasce com dev@estudiowa.com.br), `ic_painel_tem_acesso()`, `ic_painel_usuarios()`, `ic_painel_definir_acesso(user_id, liberar)` (só Admin que já tem o acesso; ninguém retira o próprio; grava em `audit_log_critico`) e `ic_painel_geral(inicio, fim)` (indicadores em JSON; pessoas só como primeiro nome + final do telefone). Só aditiva; rodar ANTES de publicar o front com `ic-painel.js`; rollback no rodapé | 14, 17, 55, 58 |
| `61_ic_primeira_resposta_jully.sql` | Preenche `clientes_crm.primeira_resposta_em` (só onde está vazia) com a 1ª mensagem enviada após a chegada do lead: a Jully não gravava esse campo e a tela Leads > Atendimento mostrava "Nunca respondidos 100%". Ids acertados em `bkp_20261130.ic_primeira_resposta_61`; rodar DEPOIS de publicar `ic-ia-pre-atendimento`; rollback no rodapé | 02 |
| `63_ic_whatsapp_gupshup.sql` | Gupshup de volta como provedor (API oficial em coexistência, 02/12/2026): `vendedores_whatsapp.gupshup_app`/`gupshup_app_id`, `provedor` aceita `gupshup`, `crm_entrada_bruta` aceita origem `gupshup`; nenhum número muda sozinho; aditivo, rollback no rodapé | 31 |
| `65_ic_painel_dono.sql` | Painel Geral no formato Relatório do Dono: tabela `ic_painel_config` (uma linha: valor da consulta, minutos por conversa, metas; vazio = exemplo), `ic_painel_config_salvar(...)` (só quem tem acesso ao painel; grava em `audit_log_critico`), `ic_painel_fora_horario(ts)` (seg-qui 8h-19h, sex 8h-18h) e `ic_painel_dono(inicio, fim)` (indicadores do período e do período anterior, série diária; só agregados). Só aditiva; pode ir antes ou depois do front (sem ela a tela mostra o painel antigo); rollback no rodapé | 14, 17, 58, 60, 61 |
| `77_ic_mesa_diretor.sql` | Mesa do Diretor (antigo Relatório do Dono) e Guardião semanal, tudo em CONSULTAS, sem R$: tabela `ic_mesa_diario` (histórico por dia e unidade), `ic_mesa_fechar_dia` (idempotente, cron 23h50 SP) com preenchimento do passado, `ic_mesa(inicio, fim, unidade)`, tabelas `ic_guardiao_relatorios` e `ic_guardiao_sugestoes_status`, funções `ic_guardiao_*` e jobs de segunda 7h/7h15. Depois de aplicar: secret `IC_GUARDIAO_TOKEN` da função, `ic_guardiao_token` e `ic_guardiao_url` no cofre, e publicar `ic-guardiao --no-verify-jwt` (ver cabeçalho do arquivo). Teste: `teste/testar-mesa-sql.mjs`. |

Depois do 13, inserir o primeiro usuario (criado antes no Supabase Auth, mesmo
e-mail) e o numero de WhatsApp: o bloco comentado no fim do 13 mostra como.
`users.pw` recebe `'supabase_auth'`, nunca senha.

## Manutencao (fora da ordem)

`manutencao/apagar-dados-de-teste.sql`: apaga os leads, conversas, agendamentos e logs gerados nos testes, mantendo usuarios, funis, numeros e a configuracao da IA. So homologacao (para se houver mais de 500 leads). Sem volta. Remover quando o IC entrar em producao.

## Contratos (nomes que o front ja usa)

### Tabelas novas
| tabela | arquivo | para que |
|---|---|---|
| `ic_feature_flags (chave pk, ligada, descricao, atualizada_em, atualizada_por)` | 14 | flags: `envio_whatsapp_cloud_api`, `ia_pre_atendimento`, `agendamento_google`, `ia_transcricao_audio` |
| `ic_jobs_log (id, job, executado_em, afetados, detalhe)` | 16 | um resumo por execucao de job |
| `ia_consentimentos` | 17 | status `pendente/concedido/negado/revogado` por card |
| `ia_decisoes_log` | 17 | toda decisao da IA; `dados_enviados_resumo` so conta, nunca conteudo |
| `ia_handoffs` | 17 | fila IA -> humano; `atendido_em is null` = pendente |
| `ia_exemplos_conversa` | 17 | exemplos anonimizados para o prompt; nasce vazia |
| `agendamentos` | 18 | consultas; `status`, `origem`, `google_*` |
| `ic_google_credenciais` | 18 | refresh token cifrado; sem select para `authenticated` |

### Colunas novas em tabelas existentes
`perfis_acesso.rotulo text`, `perfis_acesso.ve_dinheiro boolean` (13).
`crm_funis.excluido_em timestamptz`, `crm_funis.excluido_por text` (21).
`vendedores_whatsapp.provedor text` (`meta`/`zapi`/`gupshup`) (31, 63). Funil excluido tem `ativo = false` e `excluido_em` preenchido; as telas filtram por `excluido_em is null`.

### Funcoes
| funcao | retorno | quem chama | arquivo |
|---|---|---|---|
| `ic_usuario_atual()` | `users` | authenticated | 14 |
| `ic_eh_admin()` | boolean | authenticated, anon (false) | 14 |
| `ic_perfil_nome()` | text | authenticated | 14 |
| `ic_pode_ver_dinheiro()` | boolean | authenticated; service_role = true; anonimo = false | 14 |
| `ic_flag(p_chave text)` | boolean | authenticated | 14 |
| `ic_atendimento_resumo(p_inicio date, p_fim date, p_vendedores text[])` | jsonb, mesma forma de `crm_atendimento_resumo` sem `correlacao[].ticket_medio` quando nao pode ver; acrescenta `dinheiro_omitido` | authenticated | 14 |
| `ic_anuncios_resumo(p_ini, p_fim, p_vendedores, p_funil, p_agrupar, p_com_dinheiro)` | jsonb de `mkt_anuncios_resumo`, `p_com_dinheiro` forcado a false quando nao pode ver | authenticated | 14 |
| `ic_origem_conversao(p_vendedor, p_data_ini, p_data_fim, p_modo)` | table de `crm_analise_origem_conversao` com `valor_total` nulo quando nao pode ver | authenticated | 14 |
| `ic_card_no_escopo(p_vendedor_id text)` | boolean (regra de escopo do card) | politicas de RLS | 15 |
| `crm_reclassificar_antigos()` | integer (cards movidos) | pg_cron, Admin | 16 |
| `ic_reclassificados_recentes()` | integer (ultimas 24 h) | authenticated | 16 |
| `ic_handoffs_pendentes()` | table (id, cliente_crm_id, nome, telefone, motivo, detalhe, criado_em) | authenticated | 17 |
| `ic_handoff_atender(p_id uuid)` | `ia_handoffs` | authenticated | 17 |
| `ic_ia_contexto(p_cliente uuid, p_limite int = 12)` | jsonb minimo para a IA | SO service_role | 17 |
| `ic_agendamentos_lista(p_de date, p_ate date, p_responsavel text, p_status text)` | table com nome/telefone/etapa/funil do card | authenticated | 18 |
| `ic_agendamento_criar(p_cliente, p_inicio, p_fim, p_responsavel, p_titulo, p_tipo, p_obs)` | `agendamentos` | authenticated | 18 |
| `ic_agendamento_status(p_id uuid, p_status text)` | `agendamentos` | authenticated | 18 |
| `ic_minha_agenda_google()` | table (google_email, ativo, calendar_id, atualizado_em) | authenticated | 18 |
| `ic_funil_resumo(p_funil uuid)` | jsonb (nome, cards, numeros_whatsapp, ultimo_ativo, destinos[]). So Admin (erro 42501 para os demais) | authenticated | 21 |
| `ic_funil_excluir(p_funil uuid, p_destino uuid = null)` | jsonb (ok, funil, cards_movidos, destino, numeros_whatsapp_repontados). So Admin. Com cards ou numeros vinculados exige `p_destino`; move tudo e exclui logicamente numa transacao; bloqueia o ultimo funil ativo e conflito de telefone no destino | authenticated | 21 |
| `ic_mesa(p_inicio date = null, p_fim date = null, p_unidade text = 'IC')` | jsonb (norte, funil, alavancas, resumo_ganho, convenio, capacidade, escaparam_semana, alertas; só agregados, sem R$). Quem tem Painel Geral ou Sistema (42501 para os demais) | authenticated | 77 |
| `ic_guardiao_relatorio(p_id uuid = null)`, `ic_guardiao_lista(p_limite)`, `ic_guardiao_marcar(p_relatorio, p_indice, p_status)` | relatório da semana com marcações, histórico, marcação "vamos_fazer"/"ja_fazemos"/"agora_nao". Mesmo acesso | authenticated | 77 |

### Dados
Funis (13): `Atendimento Geral`, `Cirurgia Bariátrica`, `Assessoria em
Emagrecimento`. Em todos, `cliente_novo` e a primeira etapa, `cliente_antigo`
a penultima e `fechado` a ultima (as tres chaves que o sistema reconhece). O
gatilho de agendamento (18) move o card para `agendamento_pendente` ou
`consulta_agendada` quando o funil tem uma dessas etapas.

Perfis (13): `Admin` (Administrador), `Vendedor` (Atendente), `SDR`
(Recepção), `Financeiro`. Nome tecnico e o que o front compara; `rotulo` e o
que a clinica ve.

## Regras de acesso (15)

- `anon` nao le nada. Excecao: `insert` em `audit_log` (login falho grava antes
  de autenticar).
- `authenticated` le o que a tela precisa. `clientes_crm`: Admin, Financeiro e
  SDR veem tudo; Vendedor ve `vendedor_id` igual ao seu, nulo, ou em
  `vendedores_responsaveis_ids`. Conversas, historico, jornada, acoes,
  agendamentos, consentimentos e handoffs herdam pelo card.
- Escrita administrativa (perfis, permissoes, telas, funis, etapas, numeros de
  WhatsApp, metas, config da IA, flags, usuarios) so `ic_eh_admin()`.
  `users`: cada um atualiza a propria linha (o front, no Meu Perfil, so envia
  `name` e `photo_base64`; RLS nao restringe colunas).
- `delete` negado em cards, historico, conversas, jornada, agendamentos. O
  front apagava `crm_historico` ao excluir o card; agora o delete
  afeta 0 linhas sem erro e o historico fica.
- `vendedores_whatsapp` (tem `zapi_token`), `audit_log`, logs de entrada e de
  mescla, `ia_decisoes_log`: select so Admin (`audit_log_critico` tambem
  Financeiro). `ic_google_credenciais`: ninguem alem de `service_role`.
- As 4 views do 07 passaram a `security_invoker = on`: a RLS da tabela vale
  por elas tambem.
- `service_role` (webhook, Edge Functions, jobs) tem BYPASSRLS no Supabase.

**Por que as funcoes do nucleo continuam funcionando:** elas nao sao `security
definer`, rodam como quem chama. Toda tabela que elas leem continua legivel
para `authenticated` (com escopo onde ha escopo). Dois desvios conscientes do
plano original, pelo mesmo motivo: `crm_numeros_internos` e
`crm_conversa_analise` ficaram legiveis para logados (o nucleo as le dentro de
`crm_acoes_dia` via `crm_numero_da_casa`; sem leitura, numeros da casa
apareceriam como leads para quem nao e Admin).

## Limitacoes documentadas

1. **`clientes_crm.valor` e `valor_pago` continuam legiveis por `select *`.**
   A RLS do Postgres e por linha, nao por coluna. O front esconde esses campos
   lendo `ic_pode_ver_dinheiro()` do banco (a mesma flag que as RPCs usam),
   mas um usuario logado que chame a API REST direto ve as colunas. Para
   fechar isso de verdade: view com `security_invoker` sem essas colunas, ou
   `column privileges` (`revoke select (valor, valor_pago) ... from
   authenticated`), o que exige trocar o `select *` do front. Decidir na
   homologacao.
2. **Feche a RLS em homologacao antes de producao.** O 15 muda quem ve o que.
   Teste cada perfil (Admin, Atendente, Recepcao, Financeiro) em cada tela
   antes de rodar em producao. O rollback do 15 e rodar o 09 de novo depois de
   derrubar as politicas `ic_*`.
3. **PGlite nao prova pg_cron, pg_net nem realtime.** O job do 16 so agenda se
   `pg_cron` existir; confira em `cron.job` depois de rodar no Supabase.
4. **`ic_pode_ver_dinheiro()` depende do e-mail do JWT** casar com
   `users.email` (case-insensitive). Usuario sem linha em `users` nao ve
   dinheiro nem card nenhum.
5. **`insert` com `returning` exige SELECT.** Quem so tem politica de
   insert (anon em `audit_log`, logados em `leads_distribuicao_log`,
   `audit_log_critico`) grava, mas nao pode encadear `.select()` no
   `.insert()` do supabase-js (`return=representation` falha com "violates
   row-level security"). O `logAudit` do front usa `.insert()` puro
   (`return=minimal`) e passa. Vale para qualquer insert novo nessas tabelas.

## Rollback

Cada arquivo tem o bloco `-- ROLLBACK:` com os comandos. Ordem inversa de
dependencia: 27 -> 26 -> 25 -> 24 -> 23 -> 22 -> 21 -> 18 -> 17 -> 16 -> 15 -> 14 -> 13. O 19 so tem um
`comment on table`. Tabelas de dado (agendamentos, ia_*, ic_jobs_log) sao apagadas pelo
rollback: exporte antes se tiver dado real.

## Teste

`teste/testar-na-base-vazia.mjs` roda 00-24 (pulando o 11) num Postgres 17
local (PGlite), simula `auth.jwt()`, e faz tres rodadas: Admin (nucleo inteiro +
funcoes ic_*), Vendedor sem `ve_dinheiro` (dinheiro omitido) e `set role
authenticated`/`anon` (RLS de verdade: escopo do card, tabelas so-admin,
update da propria linha, anon sem leitura). Veja o cabecalho do arquivo para
rodar.
