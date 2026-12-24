// Elegibilidade REAL da Porto pelo webservice TISS 4.01.00 (SQL 80, 23/12/2026).
//
// O envelope SOAP (com a senha em MD5 e o hash do padrão TISS) é montado no
// banco por ic_porto_ws_pedido (só service role). Aqui só enviamos à Porto e
// interpretamos a resposta. Nunca registramos nome nem a carteirinha inteira.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import type { ResultadoConvenio } from "./agenda-teste.ts";
import { soDigitos } from "./telefone.ts";

type Supa = SupabaseClient<any, "public", any>;

const LOG = "[porto-ws]";
export const URL_PORTO_WS = "https://www.saudeportomed.com.br/tiss3/services/4.01.00/TissVerificaElegibilidade.asmx";
const TIMEOUT_MS = 20000;
const TENTATIVAS = 2;

export type RespostaPorto =
  | { tipo: "sim" }
  | { tipo: "nao"; glosas: { codigo: string; descricao: string }[] }
  | { tipo: "falha"; motivo: string };

function textoDe(xml: string, tag: string): string | null {
  const m = new RegExp(`<(?:\\w+:)?${tag}>([^<]*)</(?:\\w+:)?${tag}>`).exec(xml);
  return m ? m[1].trim() : null;
}

// Lê a resposta SOAP da Porto. Fault, HTTP fora de 200 ou XML sem
// respostaSolicitacao contam como falha técnica (portal indisponível).
export function lerRespostaPorto(status: number, xml: string): RespostaPorto {
  if (/<(?:\w+:)?Fault>/.test(xml)) {
    return { tipo: "falha", motivo: "fault: " + (textoDe(xml, "faultstring") || "").slice(0, 160) };
  }
  if (status !== 200) return { tipo: "falha", motivo: `http ${status}` };
  const resp = textoDe(xml, "respostaSolicitacao");
  if (resp === "S") return { tipo: "sim" };
  const glosas: { codigo: string; descricao: string }[] = [];
  const re = /<(?:\w+:)?codigoGlosa>(\d+)<\/(?:\w+:)?codigoGlosa>\s*(?:<(?:\w+:)?descricaoGlosa>([^<]*)<\/(?:\w+:)?descricaoGlosa>)?/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) glosas.push({ codigo: m[1], descricao: (m[2] || "").trim() });
  if (resp === "N" || glosas.length) return { tipo: "nao", glosas };
  return { tipo: "falha", motivo: "resposta sem respostaSolicitacao" };
}

// Glosas que indicam número de carteirinha errado/não encontrado: a Jully pede
// para conferir o número em vez de dizer que o plano está inativo.
const GLOSAS_CARTEIRA = new Set(["1001", "1002", "1003", "1013"]);

export function resultadoPorto(r: RespostaPorto): ResultadoConvenio {
  if (r.tipo === "sim") {
    return { status: "ativo", operadora: "porto", orientacao: "A Porto confirmou: plano ativo e atendido aqui. Diga 'seu plano está ativo e é atendido aqui' (nunca 'está coberto') e siga para os horários." };
  }
  if (r.tipo === "nao") {
    if (r.glosas.some((g) => GLOSAS_CARTEIRA.has(g.codigo))) {
      return { status: "dados_incompletos", operadora: "porto", orientacao: "A Porto não encontrou essa carteirinha. Peça com gentileza para a pessoa conferir o número (só os números, como aparece na carteirinha ou no app da Porto) e chame conferir_convenio de novo. Não diga que o plano está inativo." };
    }
    return { status: "inativo", operadora: "porto", orientacao: "A Porto mostrou o plano inativo ou sem cobertura para consulta aqui. Explique com cuidado e ofereça a consulta particular. Não diga que o paciente deve dinheiro nem dê detalhes do plano." };
  }
  return { status: "portal_indisponivel", operadora: "porto", orientacao: "A Porto não respondeu agora. Diga que não conseguiu confirmar o plano neste momento, que VOCÊ vai conferir de novo em alguns minutos e volta aqui com os horários. Não ofereça horário pelo convênio antes disso e não diga que a equipe vai conferir ou retornar. Se ela preferir não esperar, pode marcar como particular." };
}

async function registrar(sb: Supa, linha: Record<string, unknown>): Promise<void> {
  const { error } = await sb.from("ic_porto_ws_consultas").insert(linha);
  if (error) console.error(LOG, "registro falhou:", error.message);
}

// Consulta a Porto (até 2 tentativas em falha técnica) e devolve o resultado
// no mesmo formato da conferência simulada.
export async function conferirPortoWS(
  sb: Supa, carteirinha: string, origem: string, fetchFn: typeof fetch = fetch,
): Promise<ResultadoConvenio> {
  const dig = soDigitos(carteirinha || "");
  const final = dig.slice(-4);
  if (dig.length < 6) {
    return { status: "dados_incompletos", operadora: "porto", orientacao: "Peça o número da carteirinha (só os números)." };
  }
  const ini = Date.now();
  let ultima: RespostaPorto = { tipo: "falha", motivo: "nao tentou" };
  for (let t = 1; t <= TENTATIVAS; t++) {
    const { data: env, error } = await sb.rpc("ic_porto_ws_pedido", { p_carteira: dig });
    if (error || typeof env !== "string") {
      ultima = { tipo: "falha", motivo: "pedido: " + (error?.message || "vazio").slice(0, 120) };
      break; // erro do banco (ex.: senha ausente): outra tentativa não muda
    }
    try {
      const r = await fetchFn(URL_PORTO_WS, {
        method: "POST",
        headers: { "Content-Type": "text/xml; charset=utf-8", "SOAPAction": '""' },
        body: env,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      ultima = lerRespostaPorto(r.status, await r.text());
    } catch (e) {
      ultima = { tipo: "falha", motivo: "rede: " + String(e).slice(0, 120) };
    }
    if (ultima.tipo !== "falha") break;
    if (t < TENTATIVAS) await new Promise((res) => setTimeout(res, 3000));
  }
  const res = resultadoPorto(ultima);
  await registrar(sb, {
    origem, carteirinha_final: final, resultado: res.status,
    resposta: ultima.tipo === "sim" ? "S" : ultima.tipo === "nao" ? "N" : null,
    glosa: ultima.tipo === "nao" ? ultima.glosas.map((g) => `${g.codigo} ${g.descricao}`.trim()).join("; ").slice(0, 300) || null : null,
    ms: Date.now() - ini,
    erro: ultima.tipo === "falha" ? ultima.motivo : null,
  });
  console.log(LOG, origem, "final", final, "->", res.status, `${Date.now() - ini} ms`);
  return res;
}
