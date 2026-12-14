// Totem de check-in (SQL 65): lógica pura usada pela função ic-totem e
// repetida, com o mesmo algoritmo, no aplicativo do totem.
//
// CPF no aparelho: o totem NUNCA recebe o CPF. Recebe, para cada paciente do
// dia, um "código do dia" = PBKDF2-SHA256(cpf, sal do dia, ITERACOES) em hex.
// Quando o paciente digita o CPF, o totem calcula o mesmo código e procura na
// agenda guardada. O sal muda todo dia (HMAC do segredo IC_TOTEM_SAL com a data),
// então um código de ontem não serve hoje.

export const ITERACOES_CPF = 30000;

const enc = new TextEncoder();

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function cpfLimpo(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
  for (const n of [9, 10]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    let r = (s * 10) % 11;
    if (r === 10) r = 0;
    if (r !== Number(d[n])) return null;
  }
  return d;
}

// Sal do dia: HMAC-SHA256(segredo, "AAAA-MM-DD") em hex.
export async function salDoDia(segredo: string, dia: string): Promise<string> {
  if (!segredo || segredo.length < 24) throw new Error("IC_TOTEM_SAL ausente ou curto");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) throw new Error("dia inválido");
  const k = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode("ic-totem|" + dia)));
}

export async function codigoDoDia(cpf: string, sal: string, iteracoes = ITERACOES_CPF): Promise<string | null> {
  const d = cpfLimpo(cpf);
  if (!d) return null;
  const k = await crypto.subtle.importKey("raw", enc.encode(d), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(sal), iterations: iteracoes },
    k,
    256,
  );
  return hex(bits);
}

type PacienteBanco = {
  chave: string;
  cpf: string | null;
  nome_mascarado: string;
  primeiro_nome: string;
  convenio: string | null;
  consultas: unknown[];
  checkin: string | null;
};

// Troca o CPF de cada paciente pelo código do dia. Quem não tem CPF vai sem
// código (o totem manda à recepção).
export async function agendaParaAparelho(
  agenda: { dia: string; agenda_de: string | null; pacientes: PacienteBanco[] },
  segredoSal: string,
  conveniosToken: string[],
): Promise<Record<string, unknown>> {
  const sal = await salDoDia(segredoSal, agenda.dia);
  const tok = new Set(conveniosToken.map((c) => c.trim().toLowerCase()).filter(Boolean));
  const pacientes = [];
  for (const p of agenda.pacientes || []) {
    pacientes.push({
      chave: p.chave,
      codigo: p.cpf ? await codigoDoDia(p.cpf, sal) : null,
      nome_mascarado: p.nome_mascarado,
      primeiro_nome: p.primeiro_nome,
      convenio: p.convenio,
      token: !!p.convenio && tok.has(p.convenio.trim().toLowerCase()),
      consultas: p.consultas,
      checkin: p.checkin,
    });
  }
  return { dia: agenda.dia, agenda_de: agenda.agenda_de, sal, iteracoes: ITERACOES_CPF, pacientes };
}

type Status = {
  situacao: "ok" | "falha";
  agora: string;
  em_horario: boolean;
  aparelhos: { nome: string; online: boolean; ultimo_sinal: string | null; fila_pendente: number }[];
  problemas: { o_que: string; aparelho: string | null; desde: string; motivo_provavel: string | null }[];
  ultima_exportacao: { quando: string } | null;
  checkins_hoje: number;
};

function hora(iso: string | null | undefined): string {
  if (!iso) return "nunca";
  return new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
}

function dataHora(iso: string | null | undefined): string {
  if (!iso) return "nunca";
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

// Texto curto para quem vigia (Claude Duet). Sem dado de paciente.
export function resumoStatus(s: Status): string {
  const linhas: string[] = [];
  linhas.push(`SITUACAO: ${s.situacao === "ok" ? "OK" : "FALHA"} (${dataHora(s.agora)})`);
  for (const p of s.problemas || []) {
    linhas.push(`- ${p.o_que}${p.aparelho ? ` (${p.aparelho})` : ""} desde ${hora(p.desde)}.` +
      (p.motivo_provavel ? ` ${p.motivo_provavel}` : ""));
  }
  for (const a of s.aparelhos || []) {
    linhas.push(`${a.nome}: ${a.online ? "online" : "SEM SINAL"}, último sinal ${hora(a.ultimo_sinal)}` +
      (a.fila_pendente ? `, ${a.fila_pendente} check-in(s) na fila` : ""));
  }
  linhas.push(`Agenda exportada: ${dataHora(s.ultima_exportacao?.quando)}. Check-ins hoje: ${s.checkins_hoje}.`);
  if (s.situacao === "falha") linhas.push("Recepção: fazer check-in pelo tablet enquanto isso.");
  return linhas.join("\n");
}

// Valida o lote de check-ins vindo da fila do aparelho.
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validarLote(v: unknown): { ok: true; lote: Record<string, unknown>[] } | { ok: false; erro: string } {
  if (!Array.isArray(v) || v.length === 0 || v.length > 500) return { ok: false, erro: "lote_invalido" };
  const lote = [];
  for (const c of v) {
    if (!c || typeof c !== "object") return { ok: false, erro: "item_invalido" };
    const o = c as Record<string, unknown>;
    if (!RE_UUID.test(String(o.id || ""))) return { ok: false, erro: "id_invalido" };
    if (!/^[a-z_]+:.{1,80}$/.test(String(o.chave || ""))) return { ok: false, erro: "chave_invalida" };
    const feito = new Date(String(o.feito_em || ""));
    lote.push({
      id: String(o.id),
      chave: String(o.chave),
      nome_curto: String(o.nome_curto || "").slice(0, 60),
      feito_em: isNaN(feito.getTime()) ? new Date().toISOString() : feito.toISOString(),
      offline: o.offline === true,
      token: o.token === true,
    });
  }
  return { ok: true, lote };
}
