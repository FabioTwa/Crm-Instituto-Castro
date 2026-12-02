// Mensagens internas do CRM (avisos ao time, pendencias, alertas de
// reclamacao, aviso de falha ao Fabio) por QUALQUER provedor do numero da
// clinica. Criado em 02/12/2026 para a troca da Z-API pelo Gupshup.
//
// Z-API: texto livre, com "digitando..." (como antes).
// Gupshup / Meta (API oficial): texto livre so dentro da janela de 24 h desde
// a ultima mensagem RECEBIDA daquele numero (tabela ic_whatsapp_janela, SQL 63,
// gravada pelo ic-meta-webhook). Fora da janela, vai o modelo aprovado
// configurado em crm_ia_config.modelo_aviso_interno (Gupshup: ID do modelo no
// painel; Meta: nome do modelo, idioma pt_BR), com o texto inteiro na
// variavel {{1}}. Sem modelo configurado: nao envia e devolve
// motivo 'fora_da_janela_sem_modelo' (fica no log de quem chamou).
//
// Grupos: so a Z-API manda e le grupo. Na API oficial nao existe grupo; quem
// chama decide o que fazer (ver suportaGrupo).
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import type { ResultadoEnvio } from "./whatsapp-cloud.ts";
import { type CanalEnvio, canalDaLinha, enviarModeloCanal, enviarTextoCanal, type ModeloEnvio } from "./whatsapp-envio.ts";
import { canonicoTelefone } from "./telefone.ts";

type Supa = SupabaseClient<any, "public", any>;

export const JANELA_MS = 24 * 3600 * 1000;
// Folga: a Meta conta 24 h a partir da mensagem do cliente; 15 min a menos
// evita mandar texto livre no limite e ele ser recusado depois (envio do
// Gupshup e assincrono).
export const FOLGA_JANELA_MS = 15 * 60 * 1000;

export function suportaGrupo(canal: CanalEnvio | null): boolean {
  return !!canal && canal.provedor === "zapi";
}

// Numero da clinica: primeira linha ativa de vendedores_whatsapp que tem canal
// valido (qualquer provedor). Hoje ha um numero so.
export async function canalDaCasa(sb: Supa, log = "[aviso-interno]"): Promise<CanalEnvio | null> {
  const { data, error } = await sb.from("vendedores_whatsapp").select("*")
    .eq("ativo", true).order("created_at", { ascending: true });
  if (error) {
    console.error(log, "numero da clinica ilegivel:", error.message);
    return null;
  }
  for (const linha of (data as any[]) || []) {
    const r = canalDaLinha(linha, (n) => Deno.env.get(n));
    if (r.ok) return r.canal;
  }
  console.error(log, "nenhum numero ativo com canal configurado");
  return null;
}

// Funcao pura: a ultima recebida ainda esta dentro da janela (com folga)?
export function dentroDaJanela(ultimaRecebida: string | null | undefined, agora: Date): boolean {
  if (!ultimaRecebida) return false;
  const t = Date.parse(String(ultimaRecebida));
  if (!Number.isFinite(t)) return false;
  return agora.getTime() - t < JANELA_MS - FOLGA_JANELA_MS;
}

// Variavel de modelo da Meta nao aceita quebra de linha, tab nem mais de 4
// espacos seguidos (erro 132018) e tem limite de tamanho. Junta as linhas
// com " | " e corta em 1000 caracteres.
export function textoParaVariavel(texto: string): string {
  const linhas = String(texto || "").split(/\r?\n/).map((l) => l.replace(/\t/g, " ").replace(/ {2,}/g, " ").trim()).filter(Boolean);
  const junto = linhas.join(" | ");
  return junto.length > 1000 ? junto.slice(0, 997) + "..." : junto;
}

export function modeloDoAviso(canal: CanalEnvio, modelo: string, texto: string): ModeloEnvio | null {
  const m = String(modelo || "").trim();
  if (!m) return null;
  const variavel = textoParaVariavel(texto);
  if (canal.provedor === "gupshup") return { id: m, params: [variavel] };
  if (canal.provedor === "meta") {
    return { name: m, language: "pt_BR", components: [{ type: "body", parameters: [{ type: "text", text: variavel }] }] };
  }
  return null;
}

export async function registrarRecebida(sb: Supa, numero: string, quando: Date = new Date()): Promise<void> {
  const n = canonicoTelefone(numero);
  if (!n) return;
  const { error } = await sb.from("ic_whatsapp_janela")
    .upsert({ numero: n, ultima_recebida_em: quando.toISOString() }, { onConflict: "numero" });
  if (error) console.error("[aviso-interno] janela nao gravada:", error.message);
}

async function ultimaRecebida(sb: Supa, numero: string): Promise<string | null> {
  const { data, error } = await sb.from("ic_whatsapp_janela").select("ultima_recebida_em")
    .eq("numero", canonicoTelefone(numero)).maybeSingle();
  if (error) {
    console.error("[aviso-interno] janela ilegivel:", error.message);
    return null;
  }
  return data ? String((data as any).ultima_recebida_em) : null;
}

async function modeloConfigurado(sb: Supa): Promise<string> {
  const { data } = await sb.from("crm_ia_config").select("valor").eq("chave", "modelo_aviso_interno").maybeSingle();
  return String((data as any)?.valor ?? "").trim();
}

export type ResultadoAviso = ResultadoEnvio & { via?: "texto" | "modelo" };

// Envia uma mensagem interna a um numero (nunca a um grupo).
export async function enviarAvisoInterno(
  sb: Supa,
  canal: CanalEnvio,
  para: string,
  texto: string,
  log: string,
): Promise<ResultadoAviso> {
  if (canal.provedor === "zapi") {
    const r = await enviarTextoCanal(canal, para, texto, log, { simularDigitacao: true });
    return { ...r, via: "texto" };
  }
  if (dentroDaJanela(await ultimaRecebida(sb, para), new Date())) {
    const r = await enviarTextoCanal(canal, para, texto, log);
    return { ...r, via: "texto" };
  }
  const modelo = modeloDoAviso(canal, await modeloConfigurado(sb), texto);
  if (!modelo) {
    console.error(log, "fora da janela de 24 h e sem modelo_aviso_interno: nao enviado para", para.slice(-4));
    return {
      ok: false, status: 0, codigoMeta: null, mensagemMeta: "fora_da_janela_sem_modelo", foraDaJanela24h: true, resposta: null, via: "modelo",
    };
  }
  const r = await enviarModeloCanal(canal, para, modelo, log);
  return { ...r, via: "modelo" };
}
