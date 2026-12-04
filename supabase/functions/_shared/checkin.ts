// Check-in pelo WhatsApp (TESTE, pedido do Fabio em 04/12/2026).
//
// O paciente chega ao Instituto e avisa pelo WhatsApp ("cheguei", "estou na
// recepcao"). A Jully confere a consulta do dia e orienta o proximo passo:
//   - convenio: passar na recepcao com o token do convenio (o token chega ao
//     paciente pela operadora; a Jully NUNCA pede o token pelo WhatsApp);
//   - depois (ou direto, quando nao ha token a entregar): subir ao 2o andar,
//     onde a equipe chama pelo nome.
// O totem continua igual; o WhatsApp e uma opcao a mais.
//
// FASE DE TESTE: so vale para os numeros de crm_ia_config.checkin_numeros_teste.
// Lista vazia (ou chave ausente) = desligado e a Jully segue como sempre.
// No teste nada e gravado em card nem na agenda: so o log (ia_decisoes_log,
// etapa "checkin_teste"). A agenda do teste vem de crm_ia_config.checkin_agenda_teste
// (ficticia) somada a agenda real do Support Clinic, se o numero tiver card.
//
// Regras puras (sem rede e sem banco), para poder testar.
import { numerosTeste } from "./ia-teste.ts";
import { canonicoTelefone } from "./telefone.ts";
import { partesNoFuso } from "./horario.ts";
import { CLINICA } from "./ia-prompt.ts";

export const ETAPA_CHECKIN = "checkin_teste";
export const CHAVES_CHECKIN = ["checkin_numeros_teste", "checkin_agenda_teste", "modelo"];
// Conversa de check-in considerada "em andamento" (historico enviado a IA).
export const HORAS_HISTORICO_CHECKIN = 3;
// Mensagens seguidas: espera este tempo e responde so a ultima (com todas no historico).
export const MS_AGRUPAR_CHECKIN = 8000;

export function checkinLigadoPara(cfg: Record<string, string>, telefone: string): boolean {
  const lista = numerosTeste(cfg.checkin_numeros_teste);
  return lista.length > 0 && lista.includes(canonicoTelefone(telefone));
}

export type ConsultaCheckin = {
  data: string; // YYYY-MM-DD (local)
  hora: string; // HH:MM
  profissional: string;
  especialidade: string | null;
  convenio: string | null; // nome do convenio, "Particular" ou null (nao informado)
  primeiraVez: boolean | null;
};

function ymd(a: number, m: number, d: number): string {
  return `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// "hoje", "amanha", "ontem", "+3", "-2" ou "2026-12-10" -> YYYY-MM-DD local.
export function resolverDia(dia: unknown, agora: Date): string | null {
  const s = String(dia ?? "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let delta: number | null = null;
  if (s === "hoje" || s === "") delta = 0;
  else if (s === "amanha") delta = 1;
  else if (s === "ontem") delta = -1;
  else if (/^[+-]\d{1,3}$/.test(s)) delta = Number(s);
  if (delta === null) return null;
  const p = partesNoFuso(agora);
  const base = new Date(Date.UTC(p.ano, p.mes - 1, p.dia + delta, 12, 0, 0));
  return ymd(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate());
}

function txt(v: unknown, max: number): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

// Agenda ficticia do teste (JSON em crm_ia_config.checkin_agenda_teste):
// {"paciente":"Fabio","consultas":[{"dia":"hoje","hora":"16:00","profissional":"...",
//   "especialidade":"...","convenio":"Amil","primeira_vez":false}]}
export function lerAgendaTeste(valor: string | null | undefined, agora: Date): { paciente: string | null; consultas: ConsultaCheckin[] } {
  let j: any = null;
  try {
    j = JSON.parse(String(valor || ""));
  } catch (_e) {
    return { paciente: null, consultas: [] };
  }
  if (!j || typeof j !== "object") return { paciente: null, consultas: [] };
  const paciente = txt(j.paciente, 60) || null;
  const consultas: ConsultaCheckin[] = [];
  for (const c of Array.isArray(j.consultas) ? j.consultas.slice(0, 20) : []) {
    if (!c || typeof c !== "object") continue;
    const data = resolverDia(c.dia, agora);
    const hora = txt(c.hora, 5);
    const profissional = txt(c.profissional, 80);
    if (!data || !/^\d{1,2}:\d{2}$/.test(hora) || !profissional) continue;
    consultas.push({
      data,
      hora: hora.padStart(5, "0"),
      profissional,
      especialidade: txt(c.especialidade, 80) || null,
      convenio: txt(c.convenio, 60) || null,
      primeiraVez: typeof c.primeira_vez === "boolean" ? c.primeira_vez : null,
    });
  }
  return { paciente, consultas };
}

// Linha da agenda real (ic_sc_agendamentos) -> consulta. O Support Clinic nao
// manda especialidade nem convenio separados: "tipo" vai como especialidade.
export function consultaDoSupportClinic(l: { inicio: string | null; tipo: string | null; profissional: string | null; status: string | null }): ConsultaCheckin | null {
  if (!l || !l.inicio) return null;
  const st = String(l.status || "").toLowerCase();
  if (/cancel|falt/.test(st)) return null;
  const d = new Date(l.inicio);
  if (Number.isNaN(d.getTime())) return null;
  const p = partesNoFuso(d);
  return {
    data: ymd(p.ano, p.mes, p.dia),
    hora: `${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")}`,
    profissional: txt(l.profissional, 80) || "profissional não informado",
    especialidade: txt(l.tipo, 80) || null,
    convenio: null,
    primeiraVez: null,
  };
}

const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

function dataLegivel(iso: string): string {
  const [a, m, d] = iso.split("-").map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d, 12)).getUTCDay();
  return `${DIAS[dia]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

// Bloco da agenda que vai para a IA: hoje primeiro, depois os outros dias
// (ate 7 dias antes e 30 depois), em ordem.
export function agendaParaPrompt(consultas: ConsultaCheckin[], agora: Date): string {
  const hoje = resolverDia("hoje", agora)!;
  const min = resolverDia("-7", agora)!;
  const max = resolverDia("+30", agora)!;
  const lista = consultas.filter((c) => c.data >= min && c.data <= max)
    .sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
  if (!lista.length) return "NENHUMA consulta encontrada para este telefone (nem hoje, nem nos dias próximos).";
  const linha = (c: ConsultaCheckin) => {
    const partes = [`${c.hora} com ${c.profissional}`];
    if (c.especialidade) partes.push(c.especialidade);
    partes.push(c.convenio ? (/particular/i.test(c.convenio) ? "particular" : `convênio ${c.convenio}`) : "convênio/particular: não informado");
    if (c.primeiraVez === true) partes.push("primeira consulta no Instituto");
    if (c.primeiraVez === false) partes.push("já é paciente");
    return "- " + partes.join(" · ");
  };
  const deHoje = lista.filter((c) => c.data === hoje);
  const outras = lista.filter((c) => c.data !== hoje);
  const out: string[] = [];
  out.push(deHoje.length ? `HOJE (${dataLegivel(hoje)}):\n${deHoje.map(linha).join("\n")}` : `HOJE (${dataLegivel(hoje)}): nenhuma consulta.`);
  if (outras.length) {
    out.push("OUTROS DIAS:\n" + outras.map((c) => `- ${dataLegivel(c.data)}: ${linha(c).slice(2)}`).join("\n"));
  }
  return out.join("\n\n");
}

export const SITUACOES_CHECKIN = [
  "chegada_confirmada", // consulta hoje, orientacao dada
  "varias_consultas", // mais de uma consulta hoje
  "consulta_nao_encontrada", // nada hoje na agenda: recepcao confere, sem negar
  "dia_errado", // consulta em outro dia
  "atraso", // chegou bem depois do horario
  "adiantado", // chegou muito antes
  "pergunta_logistica", // andar, token, estacionamento, acompanhante, onde fica
  "duvida_clinica", // pergunta de saude: humano
  "urgencia", // passando mal: recepcao na hora
  "reclamacao", // reclamacao: humano
  "outro", // continua a conversa de check-in (obrigado, ok)
] as const;
export type SituacaoCheckin = typeof SITUACOES_CHECKIN[number];

export const FERRAMENTA_CHECKIN = {
  name: "responder_checkin",
  description: "Registra a resposta da Jully ao paciente no check-in. Chame SEMPRE, uma vez.",
  input_schema: {
    type: "object",
    properties: {
      e_checkin: {
        type: "boolean",
        description: "true se a mensagem e sobre a chegada/check-in ou continua uma conversa de check-in em andamento (inclui 'obrigado', 'ok', duvida de onde ir, atraso, reclamacao na clinica). false se e outro assunto sem relacao com estar chegando/estar na clinica (ex.: quero marcar consulta, quanto custa, informacoes de cirurgia).",
      },
      situacao: { type: "string", enum: [...SITUACOES_CHECKIN] },
      baloes: {
        type: "array",
        items: { type: "string" },
        description: "Mensagens de WhatsApp, na ordem, 1 a 4 baloes curtos (2 a 3 linhas cada). Vazio se e_checkin = false.",
      },
      avisar_equipe: {
        type: ["string", "null"],
        description: "Resumo curto para a recepcao quando a equipe precisa agir (consulta nao encontrada, varias consultas, atraso, duvida clinica, urgencia, reclamacao). null se nao precisa.",
      },
    },
    required: ["e_checkin", "situacao", "baloes", "avisar_equipe"],
  },
};

export type RespostaCheckin = { eCheckin: boolean; situacao: SituacaoCheckin; baloes: string[]; avisarEquipe: string | null };

export function lerRespostaCheckin(input: any): RespostaCheckin | null {
  if (!input || typeof input !== "object" || typeof input.e_checkin !== "boolean") return null;
  const situacao = (SITUACOES_CHECKIN as readonly string[]).includes(input.situacao) ? input.situacao as SituacaoCheckin : "outro";
  const baloes = (Array.isArray(input.baloes) ? input.baloes : [])
    .map((b: unknown) => String(b ?? "").trim()).filter(Boolean).slice(0, 4);
  if (input.e_checkin && !baloes.length) return null;
  const aviso = input.avisar_equipe ? txt(input.avisar_equipe, 300) || null : null;
  return { eCheckin: input.e_checkin, situacao, baloes, avisarEquipe: aviso };
}

// Trava final: o que a Jully NUNCA manda no check-in. Devolve o motivo ou null.
export function motivoBloqueioCheckin(baloes: string[]): string | null {
  const t = baloes.join("\n").toLowerCase();
  // Pedir o token pelo WhatsApp (o token e entregue na recepcao).
  if (/token/.test(t) && /(\bme\s+(envi|mand|pass|inform|diz|diga|fal)|\b(pra|para)\s+mim\b|\baqui\b|pelo\s+whats|nesta\s+conversa|por\s+(mensagem|aqui)|qual\s+(e|é)\s+o\s+(seu\s+)?token|\bdigit)/.test(t)) {
    return "pediu_token";
  }
  if (/r\$\s*\d|\d+\s*reais/.test(t)) return "valor";
  if (/\bn[aã]o\s+sei\b|n[aã]o\s+tenho\s+(essa\s+)?informa/.test(t)) return "nao_sei";
  if (/\b(cpf|rg)\b.*\b(envi|mand|digit|inform)|\b(envi|mand|digit|inform)\w*\b.*\b(cpf|rg)\b/.test(t)) return "dado_pessoal";
  return null;
}

// Resposta segura quando a trava barra o texto da IA ou a IA falha.
export const TEXTO_CHECKIN_SEGURO = [
  "Que bom que você chegou! 😊",
  "Por favor, procure nossa recepção, que a equipe já confere o seu atendimento e te orienta.",
];

export function saudacaoDaHora(agora: Date): string {
  const h = partesNoFuso(agora).hora;
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

export type MensagemCheckin = { de: "paciente" | "jully"; texto: string; em: string };

export function montarPromptCheckin(args: {
  agora: Date;
  paciente: string | null;
  agenda: string;
  historico: MensagemCheckin[];
}): string {
  const p = partesNoFuso(args.agora);
  const agoraLocal = `${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")}`;
  const hist = args.historico.length
    ? args.historico.map((m) => `${m.de === "paciente" ? "Paciente" : "Jully"} (${m.em}): ${m.texto}`).join("\n")
    : "(primeira mensagem de check-in)";
  return `Você é a Jully, do atendimento do ${CLINICA.nome} (${CLINICA.endereco}). Agora você está cuidando do CHECK-IN pelo WhatsApp: o paciente chegou (ou está chegando) à clínica e avisa por aqui.

AGORA: ${dataLegivel(resolverDia("hoje", args.agora)!)}, ${agoraLocal} (horário de Brasília). Cumprimento do horário: "${saudacaoDaHora(args.agora)}".
PACIENTE: ${args.paciente ? args.paciente + " (use só o primeiro nome, sem título)" : "nome não informado (não invente; trate sem nome)"}

AGENDA DESTE TELEFONE:
${args.agenda}

COMO FUNCIONA A CHEGADA NO INSTITUTO (use só isto, não invente outros detalhes):
1. Totem e WhatsApp são duas opções de check-in. Quem fez por aqui não precisa passar no totem.
2. Consulta por CONVÊNIO: o convênio manda um TOKEN (código de autorização) para o celular do paciente (WhatsApp, SMS ou e-mail). O paciente passa na RECEPÇÃO e informa o token para a recepcionista. Depois sobe para o 2º andar.
3. Consulta PARTICULAR (sem token): depois do check-in, o paciente sobe direto para o 2º andar.
4. Convênio não informado na agenda: pergunte de forma simples se a consulta é pelo convênio ou particular, e oriente conforme a resposta.
5. PRIMEIRA CONSULTA no Instituto: antes de subir, passar na recepção com um documento com foto (e a carteirinha, se for convênio) para o cadastro.
6. No 2º andar, a equipe chama o paciente PELO NOME. É só aguardar sentado.
7. Mais de uma consulta no mesmo dia: o check-in vale para todas. Diga a ordem pelos horários e oriente a avisar a equipe do 2º andar ao terminar cada uma, para liberarem a próxima.
8. Estacionamento: a clínica tem estacionamento com manobrista.

RESPOSTAS POR SITUAÇÃO:
- Consulta hoje: confirme o check-in com o horário e o profissional (e a especialidade, se houver), e diga o próximo passo (regras 2 a 6). Ex.: "Check-in feito! ✅ Sua consulta é às 16h com o Dr. Leandro."
- Várias consultas hoje: confirme todas em ordem de horário.
- Nenhuma consulta hoje na agenda: NUNCA diga que não tem consulta nem negue o atendimento. Diga que a recepção vai conferir na hora (às vezes a consulta foi marcada há pouco e ainda não apareceu aqui) e peça para passar na recepção. Marque avisar_equipe.
- Consulta em OUTRO dia: diga com gentileza a data e o horário que aparecem no sistema e peça para passar na recepção, que a equipe vê o que é possível fazer hoje. Não prometa encaixe. Marque avisar_equipe.
- Chegou atrasado (mais de 15 minutos depois do horário): acolha sem julgar, faça o check-in e diga que a recepção vai confirmar com a equipe do profissional como fica o atendimento. Não prometa que será atendido. Marque avisar_equipe.
- Chegou muito cedo (mais de 1 hora antes): faça o check-in e diga que a equipe chama pelo nome perto do horário.
- Pergunta de saúde, sintoma, remédio, dose, exame ou resultado: não responda o conteúdo; diga que o médico vai conversar sobre isso na consulta e, se for algo que não pode esperar, que avise a recepção agora. Nunca diagnostique, indique remédio ou dose, nem prometa resultado.
- Passando mal ou urgência: peça para procurar a recepção IMEDIATAMENTE (ou ligar 192 se não estiver na clínica). Marque avisar_equipe.
- Reclamação: acolha, peça desculpas pelo transtorno sem discutir, diga que vai avisar a equipe agora para resolver. Marque avisar_equipe com o motivo.
- "Obrigado", "ok": responda curto e simpático (ex.: "Imagina! Qualquer coisa, estou por aqui 😊").
- Mensagem que não tem relação com chegar/estar na clínica (ex.: quero marcar consulta, quanto custa, informação sobre cirurgia): e_checkin = false e baloes vazio. Outra parte do atendimento responde.

NUNCA:
- Peça o token, CPF, RG, carteirinha ou qualquer documento pelo WhatsApp. O token é informado na recepção.
- Diga "não sei" ou "não tenho essa informação". Quando faltar algo, diga que a recepção confere na hora.
- Invente andar, sala, consultório, nome de profissional, horário, tempo de espera ou regra que não esteja acima.
- Informe valores ou formas de pagamento.
- Fale de sistema, robô, agenda eletrônica, teste ou qualquer coisa técnica.

ESTILO:
- Tom acolhedor, humanizado e seguro, como a recepção de uma clínica de confiança.
- Na primeira mensagem do dia, cumprimente com "${saudacaoDaHora(args.agora)}" e o primeiro nome (se souber). Nas seguintes, não cumprimente de novo nem se reapresente.
- 1 a 3 balões curtos (no máximo 4), 2 a 3 linhas cada. Emoji com moderação (ex.: ✅ 😊).
- Horário escrito como "16h" ou "16h30".

CONVERSA DE CHECK-IN ATÉ AGORA (últimas ${HORAS_HISTORICO_CHECKIN} horas):
${hist}

Responda à ÚLTIMA mensagem do paciente chamando a ferramenta responder_checkin.`;
}
