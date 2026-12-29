// Agenda real DENTRO do atendimento normal (SQL 84, decisao do Fabio 29/12/2026).
//
// Quando a Jully da agenda real (agenda-teste-fluxo.ts) atende pelo CRM, o que
// ela faz tambem precisa chegar a equipe e ao card, como no atendimento de
// sempre:
//   - reservou no Support Clinic  -> card vai para "confirmado" + aviso ao time;
//   - desmarcou ou remarcou       -> aviso ao time para DESMARCAR no Support
//                                    Clinic (o robo so grava; nao desmarca) +
//                                    pendencia no CRM (ia_handoffs);
//   - passou para a equipe        -> pendencia no CRM (ia_handoffs) + aviso.
// Os avisos vao para os numeros do aviso de agendamento e para o call center
// (regra do Fabio, 24/11/2026: o que vai ao time vai tambem ao 2020-8098).
// Nunca lanca erro: falha em aviso nao derruba a conversa com o paciente.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { dataHoraLocal, destinosPedidoAgendamento, numeroCallCenterDoLead, numerosAviso, telefoneLegivel } from "./aviso-agendamento.ts";
import { canalDaCasa, enviarAvisoInterno } from "./aviso-interno.ts";
import type { CanalEnvio } from "./whatsapp-envio.ts";
import type { Consulta } from "./agenda-teste.ts";

type Supa = SupabaseClient<any, "public", any>;

const LOG = "[agenda-crm]";

export type ConsultaAviso = {
  inicio: string;
  profissional: string;
  especialidade: string;
  pagamento: string;
  codigoSc: string | null;
};

export type MotivoHandoff = "duvida_clinica" | "urgencia" | "reclamacao" | "pedido_humano" | "manual";

// Motivo da ferramenta passar_para_equipe -> motivo do ia_handoffs.
export function motivoHandoffDaAgenda(motivo: string): MotivoHandoff {
  if (motivo === "urgencia" || motivo === "duvida_clinica" || motivo === "reclamacao") return motivo;
  return "pedido_humano";
}

const ROTULO_MOTIVO: Record<string, string> = {
  urgencia: "Urgência",
  duvida_clinica: "Dúvida clínica",
  reclamacao: "Reclamação",
  pedido_humano: "Pediu para falar com uma pessoa",
  convenio: "Convênio para a equipe conferir",
  cirurgia: "Cirurgia (precisa de avaliação)",
  outro: "Outro assunto",
};

function linhaConsulta(c: ConsultaAviso): string {
  const pag = c.pagamento && c.pagamento !== "particular" ? `convênio ${c.pagamento}` : "particular";
  return `• ${dataHoraLocal(c.inicio)} · ${c.profissional} (${c.especialidade}) · ${pag}${c.codigoSc ? ` · SC ${c.codigoSc}` : ""}`;
}

export function textoAvisoReservaSc(a: {
  nome: string;
  telefone: string;
  consultas: readonly ConsultaAviso[];
  remarcadaDe?: ConsultaAviso | null;
  linkCrm?: string | null;
}): string {
  const linhas = [
    a.remarcadaDe ? "🔁 *Consulta remarcada pela Jully*" : "📅 *Consulta marcada pela Jully no Support Clinic*",
    "",
    `*Nome:* ${a.nome || "-"}`,
    `*WhatsApp:* ${telefoneLegivel(a.telefone)}`,
    ...a.consultas.map(linhaConsulta),
  ];
  if (a.remarcadaDe) {
    linhas.push("", "⚠️ *Desmarcar no Support Clinic o horário antigo:*", linhaConsulta(a.remarcadaDe));
  }
  linhas.push("", "Já está gravado no Support Clinic. Não precisa ligar para confirmar.");
  if (a.linkCrm) linhas.push(a.linkCrm);
  return linhas.join("\n");
}

export function textoAvisoDesmarcouSc(a: {
  nome: string;
  telefone: string;
  consulta: ConsultaAviso;
  motivo?: string | null;
  linkCrm?: string | null;
}): string {
  const linhas = [
    "❌ *Paciente desmarcou com a Jully*",
    "",
    `*Nome:* ${a.nome || "-"}`,
    `*WhatsApp:* ${telefoneLegivel(a.telefone)}`,
    linhaConsulta(a.consulta),
  ];
  if (a.motivo) linhas.push(`*Motivo:* ${a.motivo}`);
  linhas.push("", "⚠️ *Desmarcar no Support Clinic* (a Jully não desmarca lá).");
  if (a.linkCrm) linhas.push(a.linkCrm);
  return linhas.join("\n");
}

export function textoAvisoPassagemAgenda(a: {
  nome: string;
  telefone: string;
  motivo: string;
  resumo?: string | null;
  linkCrm?: string | null;
}): string {
  const linhas = [
    a.motivo === "urgencia" ? "🚨 *Jully passou para a equipe: URGÊNCIA*" : "🙋 *Jully passou para a equipe*",
    "",
    `*Nome:* ${a.nome || "-"}`,
    `*WhatsApp:* ${telefoneLegivel(a.telefone)}`,
    `*Motivo:* ${ROTULO_MOTIVO[a.motivo] || ROTULO_MOTIVO.outro}`,
  ];
  if (a.resumo) linhas.push(`*Resumo:* ${a.resumo}`);
  linhas.push("", "A Jully disse que a equipe vai dar sequência. Retorne para o paciente.");
  if (a.linkCrm) linhas.push(a.linkCrm);
  return linhas.join("\n");
}

// ---------------------------------------------------------------------------
// Efeitos no banco e no WhatsApp
// ---------------------------------------------------------------------------

export type CardAgenda = { id: string; nome: string | null };

export async function cardDoTelefone(sb: Supa, tel: string): Promise<CardAgenda | null> {
  const { data, error } = await sb.from("clientes_crm").select("id, nome")
    .eq("numero_whatsapp", tel).is("deleted_at", null)
    .order("ultima_mensagem_em", { ascending: false, nullsFirst: false }).limit(1);
  if (error) {
    console.error(LOG, "card ilegivel:", error.message);
    return null;
  }
  const c = (data as any[])?.[0];
  return c ? { id: String(c.id), nome: c.nome ? String(c.nome) : null } : null;
}

// Mesmo criterio do Pipeline.handoff: um pendente por motivo e card.
export async function abrirHandoff(sb: Supa, clienteId: string, motivo: MotivoHandoff, detalhe: string): Promise<boolean> {
  try {
    const { data: pend } = await sb.from("ia_handoffs").select("id")
      .eq("cliente_crm_id", clienteId).eq("motivo", motivo).is("atendido_em", null).limit(1);
    if (pend && (pend as any[]).length) return false;
    const { error } = await sb.from("ia_handoffs").insert({ cliente_crm_id: clienteId, motivo, detalhe: String(detalhe || "").slice(0, 500) });
    if (error) console.error(LOG, "ia_handoffs recusou:", error.message);
    return !error;
  } catch (e) {
    console.error(LOG, "excecao em ia_handoffs:", e instanceof Error ? e.message : e);
    return false;
  }
}

export async function avancarCard(sb: Supa, clienteId: string, evento: string, motivo: string): Promise<void> {
  const { error } = await sb.rpc("ic_avancar_etapa", { p_cliente: clienteId, p_evento: evento, p_autor: "Assistente virtual", p_motivo: motivo });
  if (error) console.error(LOG, "card nao movido:", error.message);
}

export type EnvioAvisos = {
  // Quem envia (o Pipeline passa o dele, com a fila de um por vez). Sem ele,
  // envia pelo numero da clinica.
  enviar?: (para: string, texto: string) => Promise<boolean>;
  // false = modo sombra / envio desligado: nada sai, so registra no log.
  envioLigado?: boolean;
};

// Manda o aviso aos numeros do time + call center. Devolve quantos receberam.
export async function avisarTime(sb: Supa, cfg: Record<string, string>, clienteId: string, texto: string, op: EnvioAvisos = {}): Promise<number> {
  const avisos = numerosAviso(cfg.aviso_agendamento_whatsapp);
  const callCenter = numeroCallCenterDoLead(numerosAviso(cfg.callcenter_whatsapp), clienteId);
  const destinos = destinosPedidoAgendamento(avisos, callCenter);
  if (!destinos.length) {
    console.warn(LOG, "aviso sem numero de destino");
    return 0;
  }
  if (op.envioLigado === false) {
    console.log(LOG, "aviso simulado (envio desligado):", destinos.length);
    return 0;
  }
  let canal: CanalEnvio | null = null;
  const enviar = op.enviar ?? (async (para: string, t: string) => {
    canal = canal ?? await canalDaCasa(sb, LOG);
    if (!canal) return false;
    return (await enviarAvisoInterno(sb, canal, para, t, LOG)).ok;
  });
  let ok = 0;
  for (const para of destinos) {
    try {
      if (await enviar(para, texto)) ok++;
    } catch (e) {
      console.error(LOG, "aviso falhou:", e instanceof Error ? e.message : e);
    }
  }
  return ok;
}

// Codigo do agendamento no Support Clinic (gravado pela maquina) de cada consulta.
export async function codigosSc(sb: Supa, ids: readonly string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const { data, error } = await sb.from("ic_agt_consultas").select("id, sc_agendamento_id").in("id", [...ids]);
  if (error) {
    console.error(LOG, "codigos do Support Clinic ilegiveis:", error.message);
    return {};
  }
  const out: Record<string, string> = {};
  for (const l of (data as any[]) || []) if (l.sc_agendamento_id) out[String(l.id)] = String(l.sc_agendamento_id);
  return out;
}

export function linkCrm(): string | null {
  const url = (Deno.env.get("IC_APP_URL") || "").replace(/\/+$/, "");
  return url || null;
}

// ---------------------------------------------------------------------------
// Ganchos que a Jully da agenda chama (agenda-teste-fluxo.ts)
// ---------------------------------------------------------------------------

export type Envio = { enviados: number; ids: Record<string, string> };

// enviar/chegouNova: so na rodada que responde a mensagem do paciente pelo CRM
// (fila de um paciente por vez). Nas rodadas sozinhas (lembrete, nova
// tentativa, repescagem) ficam de fora: a agenda envia direto e copia no card.
export type GanchosCrm = {
  enviar?: (baloes: string[]) => Promise<Envio>;
  chegouNova?: () => Promise<boolean>;
  passarParaEquipe: (motivo: string, resumo: string) => Promise<boolean>;
  aoReservar: (novas: Consulta[], substituida: Consulta | null) => Promise<void>;
  aoDesmarcar: (c: Consulta, motivo: string) => Promise<void>;
};

function paraAviso(c: Consulta, codigos: Record<string, string>): ConsultaAviso {
  return { inicio: c.inicio, profissional: c.profissional_nome, especialidade: c.especialidade, pagamento: c.pagamento, codigoSc: codigos[c.id] || null };
}

export function ganchosDeAvisos(
  sb: Supa, cfg: Record<string, string>, tel: string, card: CardAgenda,
  op: EnvioAvisos & { funilAutomatico?: boolean } = {},
): Omit<GanchosCrm, "enviar" | "chegouNova"> {
  const nome = () => String(card.nome || "").trim();
  return {
    async passarParaEquipe(motivo, resumo) {
      await abrirHandoff(sb, card.id, motivoHandoffDaAgenda(motivo), `Jully (agenda): ${ROTULO_MOTIVO[motivo] || motivo}${resumo ? ` | ${resumo}` : ""}`);
      const n = await avisarTime(sb, cfg, card.id, textoAvisoPassagemAgenda({ nome: nome(), telefone: tel, motivo, resumo, linkCrm: linkCrm() }), op);
      return n > 0;
    },
    async aoReservar(novas, substituida) {
      const codigos = await codigosSc(sb, [...novas.map((c) => c.id), ...(substituida ? [substituida.id] : [])]);
      if (op.funilAutomatico !== false) await avancarCard(sb, card.id, "confirmado", "a Jully marcou a consulta no Support Clinic");
      if (substituida) {
        await abrirHandoff(sb, card.id, "manual",
          `Desmarcar no Support Clinic o horário antigo (${dataHoraLocal(substituida.inicio)}${codigos[substituida.id] ? `, SC ${codigos[substituida.id]}` : ""}): paciente remarcou com a Jully`);
      }
      await avisarTime(sb, cfg, card.id, textoAvisoReservaSc({
        nome: nome(), telefone: tel, consultas: novas.map((c) => paraAviso(c, codigos)),
        remarcadaDe: substituida ? paraAviso(substituida, codigos) : null, linkCrm: linkCrm(),
      }), op);
    },
    async aoDesmarcar(c, motivo) {
      const codigos = await codigosSc(sb, [c.id]);
      await abrirHandoff(sb, card.id, "manual",
        `Desmarcar no Support Clinic (${dataHoraLocal(c.inicio)}${codigos[c.id] ? `, SC ${codigos[c.id]}` : ""}): paciente desmarcou com a Jully${motivo ? ` (${motivo})` : ""}`);
      await avisarTime(sb, cfg, card.id, textoAvisoDesmarcouSc({ nome: nome(), telefone: tel, consulta: paraAviso(c, codigos), motivo, linkCrm: linkCrm() }), op);
    },
  };
}
