// Rajada: no WhatsApp a pessoa manda UMA fala em varias mensagens seguidas
// ("Oi" / "tudo bem?" / "queria marcar"). Responder cada uma soa como robo.
// Cada mensagem recebida dispara a IA; a invocacao espera a pessoa parar de
// digitar e so a da ULTIMA mensagem responde, lendo a rajada inteira junto
// (mensagensParaClaude ja junta as mensagens seguidas do lead).
// Logica pura (sem banco) para ser testavel.

export const RAJADA_SILENCIO_MS = 30000; // sem mensagem nova por 30 s = terminou
export const RAJADA_TETO_MS = 60000; // nunca segura a resposta mais que isso
export const RAJADA_PASSO_MS = 700;

// crm_ia_config.rajada_silencio_segundos (padrao 30, 1..60) e
// rajada_teto_segundos (padrao 60, >= silencio, ate 90). O teto fica abaixo do
// limite de tempo da Edge Function (150 s), que ainda chama a IA e envia.
export function rajadaDoConfig(cfg: Record<string, string>): { silencioMs: number; tetoMs: number } {
  const num = (v: unknown, padrao: number) => {
    const n = Number(String(v ?? "").trim());
    return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : padrao;
  };
  const silencio = Math.min(60, Math.max(1, num(cfg.rajada_silencio_segundos, RAJADA_SILENCIO_MS / 1000)));
  const teto = Math.min(90, Math.max(silencio, num(cfg.rajada_teto_segundos, RAJADA_TETO_MS / 1000)));
  return { silencioMs: Math.round(silencio * 1000), tetoMs: Math.round(teto * 1000) };
}

export type DecisaoRajada =
  | { acao: "responder" }
  | { acao: "absorvida" } // chegou mensagem depois: quem responde e a invocacao dela
  | { acao: "esperar"; ms: number };

export function decidirRajada(args: {
  gatilhoId: string;
  ultimaDoLead: { id: string; criada_em: string } | null;
  agoraMs: number;
  inicioEsperaMs: number;
  silencioMs?: number;
  tetoMs?: number;
}): DecisaoRajada {
  const silencio = args.silencioMs ?? RAJADA_SILENCIO_MS;
  const teto = args.tetoMs ?? RAJADA_TETO_MS;
  const ult = args.ultimaDoLead;
  if (!ult) return { acao: "responder" };
  if (ult.id !== args.gatilhoId) return { acao: "absorvida" };
  const quando = Date.parse(ult.criada_em);
  if (!Number.isFinite(quando)) return { acao: "responder" };
  const parado = args.agoraMs - quando;
  if (parado >= silencio) return { acao: "responder" };
  const restanteTeto = args.inicioEsperaMs + teto - args.agoraMs;
  if (restanteTeto <= 0) return { acao: "responder" };
  return { acao: "esperar", ms: Math.max(RAJADA_PASSO_MS, Math.min(silencio - parado, restanteTeto)) };
}

// Rodada anterior ainda respondendo (caso Angela, 09/12/2026): a paciente
// escreveu enquanto a Jully mandava os baloes da resposta anterior (cada uma
// leva ~10 s de "digitando"). A rajada so olhava o silencio da paciente, entao
// uma segunda rodada lia a conversa pela metade e respondia por cima, repetindo
// a abertura ("Imagino, Angela..." duas vezes). Agora a rodada nova espera a
// anterior terminar e responde tudo junto, numa resposta so.
//
// Le os registros mais recentes do card (ia_decisoes_log, mais novo primeiro).
// O mais recente que importa diz se ainda ha resposta saindo. Registro velho
// (mais que janelaMs) nunca segura: rodada que morreu no meio nao trava a Jully.
export const RODADA_JANELA_MS = 120000;
export const RODADA_ESPERA_MAX_MS = 120000;

export type LogRodada = { etapa_pipeline: string; decisao: string; criado_em: string; detalhe?: unknown };

const ETAPAS_RODADA = new Set(["claude", "pos_validacao", "fila", "envio", "rajada"]);

export function rodadaAnteriorEnviando(logs: LogRodada[], agoraMs: number, janelaMs = RODADA_JANELA_MS): boolean {
  for (const l of logs) {
    const etapa = String(l.etapa_pipeline || "");
    if (!ETAPAS_RODADA.has(etapa)) continue;
    const quando = Date.parse(String(l.criado_em || ""));
    if (!Number.isFinite(quando) || agoraMs - quando > janelaMs) return false;
    const decisao = String(l.decisao || "");
    if (etapa === "claude") return decisao === "respondeu";
    if (etapa === "pos_validacao") return decisao !== "sem_texto";
    if (etapa === "fila") return decisao !== "sem_vez" && decisao !== "sem_trava";
    if (etapa === "rajada") return false;
    // envio: so a parte do meio de uma resposta em baloes segura.
    const d = (l.detalhe && typeof l.detalhe === "object" ? l.detalhe : {}) as Record<string, unknown>;
    const de = Number(d.de);
    const parte = Number(d.parte);
    return decisao === "enviada" && Number.isFinite(de) && Number.isFinite(parte) && parte < de;
  }
  return false;
}
