// ic-agenda-simulador: bateria de conversas simuladas do agendamento de teste
// da Jully (16/12/2026). O paciente e simulado por IA; a Jully roda o MESMO
// fluxo do teste (agenda-teste-fluxo.ts) com simular=true: nada e enviado pelo
// WhatsApp. Usa so telefones ficticios 5500000000NNN nas tabelas de teste
// (ic_agt_*), nunca card, grupo ou avisos.
//
// Liga/desliga: crm_ia_config.simulador_token. Vazio ou ausente = desligado
// (toda chamada devolve 401). Chamada (pg_net ou curl), com a anon key:
//   POST /functions/v1/ic-agenda-simulador
//   { token, tel: "5500000000001", perfil, roteiro?: string[], max_turnos? }
//   { token, acao: "limpar" }  apaga as conversas e consultas dos ficticios.
// Responde 202 na hora e roda em segundo plano; o resultado fica em
// ic_agt_mensagens / ic_agt_consultas do telefone ficticio.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { atenderNoTeste, lerConfig } from "../_shared/agenda-teste-fluxo.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const LOG = "[agenda-simulador]";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MODELO_PACIENTE = "claude-haiku-5-5";
const TEL_FICTICIO = /^5500000000\d{3}$/;
const LIMITE_MS = 330000;

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });

async function falaPaciente(perfil: string, transcricao: string[]): Promise<string> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!apiKey) return "";
  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODELO_PACIENTE,
        max_tokens: 300,
        system: "Você faz o papel de um PACIENTE conversando pelo WhatsApp com a atendente de uma clínica em São Paulo (teste de qualidade do atendimento). Siga o perfil e o objetivo abaixo. Escreva SÓ a próxima mensagem do paciente: curta, informal, como gente de verdade no WhatsApp, sem aspas e sem narrar. Responda o que a atendente perguntou usando os dados do perfil. Quando o objetivo estiver concluído ou a atendente encerrar, responda apenas [FIM].\n\nPERFIL E OBJETIVO:\n" + perfil,
        messages: [{ role: "user", content: "CONVERSA ATÉ AGORA:\n" + (transcricao.join("\n") || "(ainda não começou)") + "\n\nEscreva a próxima mensagem do paciente (ou [FIM])." }],
      }),
    });
    const d: any = await r.json().catch(() => ({}));
    if (!r.ok) console.error(LOG, "paciente: Anthropic devolveu", r.status);
    return String((d?.content || []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("").trim());
  } catch (e) {
    console.error(LOG, "paciente sem resposta:", e instanceof Error ? e.message : e);
    return "";
  }
}

async function rodar(sb: any, cfg: Record<string, string>, tel: string, perfil: string, roteiro: string[], maxTurnos: number): Promise<void> {
  await sb.from("ic_agt_consultas").delete().eq("telefone", tel);
  await sb.from("ic_agt_mensagens").delete().eq("telefone", tel);
  const transcricao: string[] = [];
  const t0 = Date.now();
  for (let i = 0; i < maxTurnos; i++) {
    if (Date.now() - t0 > LIMITE_MS) break;
    const msg = i < roteiro.length ? roteiro[i] : await falaPaciente(perfil, transcricao);
    if (!msg || msg.includes("[FIM]")) break;
    transcricao.push(`Paciente: ${msg}`);
    const { data: antes } = await sb.from("ic_agt_mensagens").select("id").eq("telefone", tel).order("id", { ascending: false }).limit(1);
    const ultimoId = (antes as any[])?.[0]?.id ?? 0;
    try {
      await atenderNoTeste(sb, cfg, tel, `sim-${tel}-${Date.now()}-${i}`, msg, true);
    } catch (e) {
      console.error(LOG, "turno falhou:", e instanceof Error ? e.message : e);
      break;
    }
    const { data: novas } = await sb.from("ic_agt_mensagens").select("de, texto").eq("telefone", tel).gt("id", ultimoId).order("id");
    for (const n of (novas as any[]) || []) if (n.de === "jully" || n.de === "sistema") transcricao.push(`Atendente: ${n.texto}`);
  }
  await sb.from("ic_agt_mensagens").insert({ telefone: tel, de: "sistema", texto: "[simulacao concluida]", dados: { fim: true, ms: Date.now() - t0 } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ erro: "metodo" }, 405);
  const body: any = await req.json().catch(() => ({}));
  const sb = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", { auth: { persistSession: false } });
  const { data: tk } = await sb.from("crm_ia_config").select("valor").eq("chave", "simulador_token").maybeSingle();
  const esperado = String((tk as any)?.valor || "").trim();
  if (!esperado || esperado.length < 20 || String(body.token || "") !== esperado) return json({ erro: "nao_autorizado" }, 401);

  if (body.acao === "limpar") {
    const a = await sb.from("ic_agt_consultas").delete().like("telefone", "5500000000%");
    const b = await sb.from("ic_agt_mensagens").delete().like("telefone", "5500000000%");
    return json({ ok: !a.error && !b.error });
  }

  const tel = String(body.tel || "");
  if (!TEL_FICTICIO.test(tel)) return json({ erro: "tel_invalido" }, 400);
  const cfg = await lerConfig(sb);
  if (!cfg) return json({ erro: "sem_config" }, 500);
  const roteiro: string[] = Array.isArray(body.roteiro) ? body.roteiro.map(String).slice(0, 10) : [];
  const maxTurnos = Math.max(1, Math.min(Number(body.max_turnos) || 7, 10));
  const tarefa = rodar(sb, cfg, tel, String(body.perfil || "").slice(0, 3000), roteiro, maxTurnos)
    .catch((e) => console.error(LOG, "simulacao falhou:", e instanceof Error ? e.message : e));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(tarefa);
  else await tarefa;
  return json({ ok: true, tel }, 202);
});
