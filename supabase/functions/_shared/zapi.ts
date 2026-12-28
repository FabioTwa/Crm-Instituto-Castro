// Z-API como provedor de WhatsApp do IC CRM (desde 15/10/2026; provedor
// principal desde 21/10/2026).
//
// ATENCAO: a Z-API NAO e API oficial da Meta. Ela conecta o numero como um
// "aparelho conectado" (WhatsApp Web). Existe risco de banimento do numero.
// Decisao do Fabio (21/10/2026), riscos aceitos.
//
// Usado por ic-meta-webhook (entrada, rota ?provedor=zapi) e por
// _shared/whatsapp-envio.ts (saida: ic-whatsapp-send e ic-ia-pre-atendimento).
//
// O que foi conferido na documentacao da Z-API (developer.z-api.io, 15/10/2026):
// - Envio de texto: POST https://api.z-api.io/instances/{instanceId}/token/{token}/send-text
//   com JSON {phone, message} e header Client-Token (token de seguranca da
//   conta, aba Seguranca do painel). Sucesso: 200 com {zaapId, messageId, id}.
//   O messageId e o MESMO que volta no webhook; por isso vai em zapi_message_id.
// - Webhook "Ao receber": JSON plano com type "ReceivedCallback", instanceId,
//   messageId, phone (o lead), connectedPhone (o numero da casa), fromMe,
//   fromApi, isGroup, isNewsletter, broadcast, senderName, momment (ms) e um
//   objeto por tipo: text.message, audio.audioUrl, image.imageUrl/caption...
// - A midia vem com link direto (sem chave).
// - Assinatura de webhook: a documentacao nao descreve nenhuma. A autenticidade
//   e um segredo nosso na URL (?token=ZAPI_WEBHOOK_TOKEN).
// - Nao existe mensagem-modelo (template): fora da janela, a Z-API manda texto
//   livre mesmo. O CRM recusa modelo nesse provedor.
//
// Nunca logar tokens nem o corpo inteiro das respostas.

import { iguaisTempoConstante } from "./crypto.ts";
import { soDigitos } from "./telefone.ts";
import type { ResultadoEnvio } from "./whatsapp-cloud.ts";

export const ZAPI_API = "https://api.z-api.io";

// ---------------------------------------------------------------------------
// ENTRADA
// ---------------------------------------------------------------------------

export function tokenWebhookZapiValido(tokenRecebido: string, segredo: string): boolean {
  if (!segredo || !tokenRecebido) return false;
  return iguaisTempoConstante(tokenRecebido, segredo);
}

// Telefone do lead como a Z-API manda: digitos, ou um identificador "...@lid"
// quando o WhatsApp esconde o numero. O @lid passa como esta (o webhook trata).
function telefoneZapi(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  if (s.includes("@lid")) return s;
  return soDigitos(s);
}

// Converte UM evento ReceivedCallback para o objeto messages[] da Meta, que e o
// que o ic-meta-webhook ja sabe interpretar. Midia ganha `url` e `mime_type`
// (id vazio: o arquivo e baixado pelo link).
export function mensagemZapiParaMeta(e: any): any | null {
  const id = String(e?.messageId || "").trim();
  const lead = telefoneZapi(e?.phone);
  const casa = soDigitos(String(e?.connectedPhone || ""));
  if (!id || !lead) return null;

  const ms = Number(e.momment);
  const m: any = {
    id,
    timestamp: String(Math.floor((Number.isFinite(ms) && ms > 0 ? ms : Date.now()) / 1000)),
  };
  // Igual a Meta: na recebida o lead esta em "from"; no eco (fromMe) a casa
  // esta em "from" e o lead em "to".
  // Resposta citando outra mensagem (o paciente "responde" um balao): igual a
  // Meta, o id da mensagem citada vai em context.id.
  const citada = String(e?.referenceMessageId || "").trim();
  if (citada) m.context = { id: citada };
  if (e.fromMe === true) {
    m.from = casa;
    m.to = lead;
  } else {
    m.from = lead;
  }

  const midia = (url: unknown, mime: unknown) => ({ id: "", url: String(url || ""), mime_type: String(mime || "") });

  if (e.text && typeof e.text === "object") {
    m.type = "text";
    m.text = { body: String(e.text.message ?? "") };
  } else if (e.audio && typeof e.audio === "object") {
    m.type = "audio";
    m.audio = midia(e.audio.audioUrl, e.audio.mimeType);
  } else if (e.image && typeof e.image === "object") {
    m.type = "image";
    m.image = { ...midia(e.image.imageUrl, e.image.mimeType), caption: String(e.image.caption ?? "") };
  } else if (e.video && typeof e.video === "object") {
    m.type = "video";
    m.video = { ...midia(e.video.videoUrl, e.video.mimeType), caption: String(e.video.caption ?? "") };
  } else if (e.document && typeof e.document === "object") {
    m.type = "document";
    m.document = {
      ...midia(e.document.documentUrl, e.document.mimeType),
      filename: String(e.document.fileName ?? e.document.title ?? ""),
      caption: String(e.document.caption ?? ""),
    };
  } else if (e.sticker && typeof e.sticker === "object") {
    m.type = "sticker";
    m.sticker = midia(e.sticker.stickerUrl, e.sticker.mimeType);
  } else if (e.location && typeof e.location === "object") {
    m.type = "location";
    m.location = { latitude: e.location.latitude, longitude: e.location.longitude };
  } else if (e.contact && typeof e.contact === "object") {
    m.type = "contacts";
    m.contacts = [{ name: { formatted_name: String(e.contact.displayName ?? "") } }];
  } else if (e.reaction && typeof e.reaction === "object") {
    m.type = "reaction";
    m.reaction = { emoji: String(e.reaction.value ?? "") };
  } else if (e.buttonsResponseMessage && typeof e.buttonsResponseMessage === "object") {
    m.type = "button";
    m.button = { text: String(e.buttonsResponseMessage.message ?? ""), payload: String(e.buttonsResponseMessage.buttonId ?? "") };
  } else if (e.listResponseMessage && typeof e.listResponseMessage === "object") {
    m.type = "interactive";
    m.interactive = {
      list_reply: {
        id: String(e.listResponseMessage.selectedRowId ?? ""),
        title: String(e.listResponseMessage.message ?? e.listResponseMessage.title ?? ""),
      },
    };
  } else {
    // Tipo que ainda nao conhecemos: o webhook grava "[mensagem não suportada]".
    m.type = "unknown";
  }
  return m;
}

// Por que um evento NAO vira mensagem no CRM (null = vira).
export function motivoIgnorarZapi(e: any): string | null {
  if (!e || typeof e !== "object") return "payload invalido";
  if (e.type !== "ReceivedCallback") return "evento " + String(e.type || "sem tipo");
  if (e.isGroup === true) return "grupo";
  if (e.isNewsletter === true) return "canal";
  if (e.broadcast === true) return "lista de transmissao";
  if (e.isStatusReply === true) return "resposta a status";
  if (String(e.phone || "").includes("@g.us") || String(e.phone || "").includes("@newsletter")) return "grupo";
  // Mensagem ainda nao decifrada pelo aparelho: vem sem conteudo.
  if (e.waitingMessage === true) return "aguardando mensagem";
  // Modelo (template) recebido: so empresa envia (banco, loja, a propria
  // Z-API). Nao e lead; virar card faria a IA responder um robo.
  if (e.fromMe !== true && e.hydratedTemplate && typeof e.hydratedTemplate === "object") return "modelo de empresa";
  // Enviada pela API (CRM ou IA). Quem enviou ja gravou a conversa; tratar o
  // eco como "vendedor respondeu pelo celular" faria a IA achar que um humano
  // assumiu e parar de responder.
  if (e.fromMe === true && e.fromApi === true) return "enviada pela api";
  return null;
}

// Monta o envelope no formato da Meta. `_ic_provedor`, `zapi_instance_id` e
// `_ic_original` ficam no envelope gravado em crm_entrada_bruta: o varredor
// reprocessa sabendo de onde veio, e o evento cru nunca se perde.
export function envelopeZapi(e: any): { envelope: any; tipo: string } {
  const instancia = String((e && e.instanceId) || "");
  const casa = soDigitos(String((e && e.connectedPhone) || ""));
  const base = { _ic_provedor: "zapi", _ic_original: e, zapi_instance_id: instancia };
  const motivo = motivoIgnorarZapi(e);
  if (motivo) return { envelope: { ...base, _ic_ignorado: motivo, entry: [] }, tipo: motivo };
  const m = mensagemZapiParaMeta(e);
  if (!m) return { envelope: { ...base, _ic_ignorado: "sem id ou telefone", entry: [] }, tipo: "invalido" };
  const eco = e.fromMe === true;
  const nome = eco ? "" : String(e.senderName || e.chatName || "").trim();
  const value: any = {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: casa, zapi_instance_id: instancia },
  };
  if (eco) {
    value.message_echoes = [m];
  } else {
    value.contacts = [{ wa_id: m.from, profile: { name: nome } }];
    value.messages = [m];
  }
  return {
    envelope: { ...base, entry: [{ changes: [{ field: eco ? "smb_message_echoes" : "messages", value }] }] },
    tipo: eco ? "eco" : "mensagem",
  };
}

// ---------------------------------------------------------------------------
// MIDIA
// ---------------------------------------------------------------------------

const MAX_MIDIA_BYTES = 25 * 1024 * 1024; // limite de arquivo da transcricao (Groq)

// So https. Nenhuma credencial e mandada no download, e a rota so chega aqui
// depois do token do webhook conferido.
export function urlMidiaZapiPermitida(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch (_e) {
    return false;
  }
}

export async function baixarMidiaZapi(args: {
  url: string;
  mimeType?: string;
  prefixoLog?: string;
}): Promise<{ bytes: ArrayBuffer; mimeType: string } | null> {
  const LOG = args.prefixoLog || "[zapi]";
  if (!args.url || !urlMidiaZapiPermitida(args.url)) {
    console.warn(LOG, "link de midia ausente ou nao-https; ignorado");
    return null;
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(args.url, { signal: ctl.signal });
    if (!r.ok) {
      console.error(LOG, "download de midia falhou:", r.status, new URL(args.url).hostname);
      await r.body?.cancel();
      return null;
    }
    const tam = Number(r.headers.get("content-length") || "0");
    if (tam > MAX_MIDIA_BYTES) {
      console.warn(LOG, "midia grande demais, ignorada:", tam);
      await r.body?.cancel();
      return null;
    }
    const bytes = await r.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_MIDIA_BYTES) return null;
    const ct = r.headers.get("content-type") || "";
    // "audio/ogg; codecs=opus" -> "audio/ogg" (o Groq decide pelo tipo base).
    const mime = (args.mimeType || (ct && !ct.includes("octet-stream") ? ct : "") || "audio/ogg").split(";")[0].trim();
    return { bytes, mimeType: mime };
  } catch (e) {
    console.error(LOG, "excecao no download de midia:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------
// SAIDA: envio
// ---------------------------------------------------------------------------

export type CanalZapi = {
  instancia: string; // ID da instancia (painel Z-API -> Instancias)
  token: string; // token da instancia (segredo ZAPI_INSTANCE_TOKEN)
  clientToken: string; // token de seguranca da conta (segredo ZAPI_CLIENT_TOKEN)
};

export function urlEnvioTextoZapi(canal: CanalZapi): string {
  return `${ZAPI_API}/instances/${encodeURIComponent(canal.instancia)}/token/${encodeURIComponent(canal.token)}/send-text`;
}

// Destino do envio: telefone vira so digitos; id de grupo ("1203...-group")
// segue como veio, porque a Z-API precisa do sufixo para achar o grupo.
export function destinoZapi(para: string): string {
  const t = String(para || "").trim();
  if (/^\d+-group$/.test(t)) return t;
  return soDigitos(t);
}

export function corpoTextoZapi(
  para: string,
  texto: string,
  delayTyping?: number,
  mencionados?: string[],
): { phone: string; message: string; delayTyping?: number; mentioned?: string[] } {
  const corpo: { phone: string; message: string; delayTyping?: number; mentioned?: string[] } = { phone: destinoZapi(para), message: texto };
  if (delayTyping && delayTyping > 0) corpo.delayTyping = delayTyping;
  // Mencao em grupo: o texto leva "@5511..." e a lista vai em "mentioned".
  const m = (mencionados || []).map((n) => soDigitos(n)).filter(Boolean);
  if (m.length) corpo.mentioned = m;
  return corpo;
}

// Segundos de "digitando..." antes de a Z-API entregar a mensagem: cresce com o
// tamanho do texto, como alguem digitando de verdade, entre 4 e 8 segundos.
// Somado a pausa entre blocos da IA, da 5 a 10 s entre uma mensagem e outra
// (padrao do Instituto, 29/10/2026).
export function segundosDigitando(texto: string): number {
  const s = 2.5 + String(texto || "").length / 20;
  return Math.min(8, Math.max(4, Math.round(s)));
}

// Tempo de "leitura" antes de comecar a digitar, como uma pessoa que abre a
// conversa e le o que chegou: 2 s + ~25 caracteres por segundo, ate 8 s.
export function msLeitura(caracteres: number): number {
  const n = Math.max(0, Math.floor(Number(caracteres) || 0));
  return Math.min(8000, 2000 + n * 40);
}

// Sucesso so com 2xx + messageId.
export function interpretarRespostaZapi(status: number, data: any): ResultadoEnvio {
  const messageId = data && (data.messageId || data.id) ? String(data.messageId || data.id) : "";
  if (status >= 200 && status < 300 && messageId) {
    return { ok: true, wamid: messageId, resposta: { zaapId: data.zaapId ?? null, messageId } };
  }
  const msg = String((data && (data.error || data.message)) || `Z-API devolveu ${status}`);
  return {
    ok: false,
    status,
    codigoMeta: null,
    mensagemMeta: msg,
    foraDaJanela24h: false,
    resposta: { message: msg.slice(0, 300) },
  };
}

export async function enviarTextoZapi(args: {
  canal: CanalZapi;
  para: string;
  texto: string;
  prefixoLog?: string;
  delayTyping?: number; // segundos de "digitando..." (Z-API segura a entrega)
  mencionados?: string[]; // so em grupo: numeros marcados (o texto leva "@numero")
}): Promise<ResultadoEnvio> {
  const LOG = args.prefixoLog || "[zapi]";
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000 + (args.delayTyping || 0) * 1000);
  let resp: Response;
  let data: any = {};
  try {
    resp = await fetch(urlEnvioTextoZapi(args.canal), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Client-Token": args.canal.clientToken },
      body: JSON.stringify(corpoTextoZapi(args.para, args.texto, args.delayTyping, args.mencionados)),
      signal: ctl.signal,
    });
    const txt = await resp.text().catch(() => "");
    try {
      data = JSON.parse(txt);
    } catch (_e) {
      data = { message: txt.slice(0, 300) };
    }
  } catch (e) {
    console.error(LOG, "fetch Z-API falhou:", e instanceof Error ? e.message : e);
    return { ok: false, status: 0, codigoMeta: null, mensagemMeta: "falha de conexao", foraDaJanela24h: false, resposta: null };
  } finally {
    clearTimeout(t);
  }
  const r = interpretarRespostaZapi(resp.status, data);
  if (!r.ok) console.error(LOG, "Z-API nao aceitou o envio:", resp.status, r.mensagemMeta.slice(0, 300));
  return r;
}

// ---------------------------------------------------------------------------
// CONEXAO: status e QR Code (tela de reconexao do CRM)
// ---------------------------------------------------------------------------
// GET /status       -> { connected, smartphoneConnected, error }
// GET /qr-code/image -> { value: "data:image/png;base64,..." } ou, em aparelho
//   que exige chave de acesso, { challenge: {...} } (concluir pelo painel).
// O WhatsApp troca o QR a cada ~20 s; o front pede um novo a cada 15 s.

export type RecursoInstanciaZapi =
  | "status"
  | "qr-code/image"
  | "chats"
  | "disconnect"
  | "update-webhook-connected"
  | "update-webhook-disconnected"
  | "device";

export function urlInstanciaZapi(canal: CanalZapi, recurso: RecursoInstanciaZapi): string {
  return `${ZAPI_API}/instances/${encodeURIComponent(canal.instancia)}/token/${encodeURIComponent(canal.token)}/${recurso}`;
}

export type StatusZapi =
  | { ok: true; conectado: boolean; celularOnline: boolean; detalhe: string }
  | { ok: false; status: number; detalhe: string };

export function interpretarStatusZapi(status: number, data: any): StatusZapi {
  if (status < 200 || status >= 300 || !data || typeof data.connected !== "boolean") {
    return { ok: false, status, detalhe: String((data && (data.error || data.message)) || `Z-API devolveu ${status}`).slice(0, 200) };
  }
  return {
    ok: true,
    conectado: data.connected === true,
    celularOnline: data.smartphoneConnected === true,
    detalhe: String(data.error || "").slice(0, 200),
  };
}

export type QrZapi =
  | { ok: true; imagem: string }
  | { ok: false; motivo: "chave_de_acesso" | "sem_qr"; detalhe: string };

// Aceita o base64 com ou sem o prefixo data:image.
export function interpretarQrZapi(status: number, data: any): QrZapi {
  if (data && data.challenge) return { ok: false, motivo: "chave_de_acesso", detalhe: "aparelho pede chave de acesso" };
  const v = data && typeof data.value === "string" ? data.value.trim() : "";
  if (status >= 200 && status < 300 && v) {
    if (/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v)) return { ok: true, imagem: v };
    if (/^[A-Za-z0-9+/=]+$/.test(v)) return { ok: true, imagem: "data:image/png;base64," + v };
  }
  return { ok: false, motivo: "sem_qr", detalhe: String((data && (data.error || data.message)) || `Z-API devolveu ${status}`).slice(0, 200) };
}

async function getZapi(url: string, clientToken: string, LOG: string): Promise<{ status: number; data: any }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { headers: { "Client-Token": clientToken }, signal: ctl.signal });
    const txt = await r.text().catch(() => "");
    let data: any = {};
    try {
      data = JSON.parse(txt);
    } catch (_e) {
      data = { message: txt.slice(0, 200) };
    }
    return { status: r.status, data };
  } catch (e) {
    console.error(LOG, "Z-API sem resposta:", e instanceof Error ? e.message : e);
    return { status: 0, data: { message: "falha de conexao" } };
  } finally {
    clearTimeout(t);
  }
}

export async function statusZapi(canal: CanalZapi, prefixoLog = "[zapi]"): Promise<StatusZapi> {
  const r = await getZapi(urlInstanciaZapi(canal, "status"), canal.clientToken, prefixoLog);
  return interpretarStatusZapi(r.status, r.data);
}

export async function qrCodeZapi(canal: CanalZapi, prefixoLog = "[zapi]"): Promise<QrZapi> {
  const r = await getZapi(urlInstanciaZapi(canal, "qr-code/image"), canal.clientToken, prefixoLog);
  return interpretarQrZapi(r.status, r.data);
}

// ---------------------------------------------------------------------------
// CONEXAO: avisos da Z-API, desconectar e apontar os avisos (tela WhatsApp)
// ---------------------------------------------------------------------------
// Conferido no cliente da Z-API que ja roda em producao na Plataforma WA
// (mesma conta Z-API) e em developer.z-api.io:
// - Webhook "Ao conectar":    { type: "ConnectedCallback", instanceId, phone, connected: true, momment }
// - Webhook "Ao desconectar": { type: "DisconnectedCallback", instanceId, momment, error, disconnected: true }
// - GET /disconnect -> { value: true }
// - GET /device -> { phone, name, ... } (celular conectado)
// - PUT /update-webhook-connected | /update-webhook-disconnected  { value: url } -> { value: true }
//   (so estes dois: o aviso de mensagens "Ao receber" NAO e tocado)

export type EventoConexaoZapi = { conectado: boolean; instancia: string; numero: string | null };

// null = nao e aviso de conexao (segue o caminho normal de mensagem).
export function eventoConexaoZapi(e: any): EventoConexaoZapi | null {
  if (!e || typeof e !== "object") return null;
  const instancia = String(e.instanceId || "").trim();
  if (e.type === "ConnectedCallback") return { conectado: true, instancia, numero: numeroCelularZapi(e.phone) };
  if (e.type === "DisconnectedCallback") return { conectado: false, instancia, numero: null };
  return null;
}

// Numero do celular conectado (aviso "Ao conectar" ou GET /device): so digitos,
// 10 a 15. Qualquer outra coisa vira null (nao troca o numero cadastrado).
export function numeroCelularZapi(v: unknown): string | null {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 10 && d.length <= 15 ? d : null;
}

// GET /device -> { phone, name, ... }: o numero que leu o QR Code.
export async function celularConectadoZapi(canal: CanalZapi, prefixoLog = "[zapi]"): Promise<string | null> {
  const r = await getZapi(urlInstanciaZapi(canal, "device"), canal.clientToken, prefixoLog);
  if (r.status < 200 || r.status >= 300) return null;
  return numeroCelularZapi(r.data && r.data.phone);
}

// URL do aviso de conexao: a mesma porta das mensagens (ic-meta-webhook,
// ?provedor=zapi&token=). Nunca logar: leva o segredo.
export function urlAvisoConexaoZapi(supabaseUrl: string, segredo: string): string {
  return `${supabaseUrl.replace(/\/$/, "")}/functions/v1/ic-meta-webhook?provedor=zapi&token=${encodeURIComponent(segredo)}`;
}

async function chamarZapi(
  url: string, clientToken: string, LOG: string, metodo: "GET" | "PUT", corpo?: unknown,
): Promise<{ status: number; data: any }> {
  if (metodo === "GET") return await getZapi(url, clientToken, LOG);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, {
      method: metodo,
      headers: { "Client-Token": clientToken, "Content-Type": "application/json" },
      body: JSON.stringify(corpo ?? {}),
      signal: ctl.signal,
    });
    const txt = await r.text().catch(() => "");
    let data: any = {};
    try {
      data = JSON.parse(txt);
    } catch (_e) {
      data = { message: txt.slice(0, 200) };
    }
    return { status: r.status, data };
  } catch (e) {
    console.error(LOG, "Z-API sem resposta:", e instanceof Error ? e.message : e);
    return { status: 0, data: { message: "falha de conexao" } };
  } finally {
    clearTimeout(t);
  }
}

export type ResultadoAcaoZapi = { ok: true } | { ok: false; status: number; detalhe: string };

export function interpretarAcaoZapi(status: number, data: any): ResultadoAcaoZapi {
  if (status >= 200 && status < 300 && !(data && data.error)) return { ok: true };
  return { ok: false, status, detalhe: String((data && (data.error || data.message)) || `Z-API devolveu ${status}`).slice(0, 200) };
}

export async function desconectarZapi(canal: CanalZapi, prefixoLog = "[zapi]"): Promise<ResultadoAcaoZapi> {
  const r = await chamarZapi(urlInstanciaZapi(canal, "disconnect"), canal.clientToken, prefixoLog, "GET");
  return interpretarAcaoZapi(r.status, r.data);
}

export async function apontarAvisosConexaoZapi(canal: CanalZapi, url: string, prefixoLog = "[zapi]"): Promise<ResultadoAcaoZapi> {
  for (const recurso of ["update-webhook-connected", "update-webhook-disconnected"] as const) {
    const r = await chamarZapi(urlInstanciaZapi(canal, recurso), canal.clientToken, prefixoLog, "PUT", { value: url });
    const res = interpretarAcaoZapi(r.status, r.data);
    if (!res.ok) return res;
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// CONVERSAS: lista de chats (retomada depois de uma queda)
// ---------------------------------------------------------------------------
// GET /chats?page=&pageSize= -> [{ phone, name, isGroup, unread, lastMessageTime }]
// Documentado em developer.z-api.io (Chats > Get chats): campos e paginacao.
// lastMessageTime vem como texto (ex.: "1622991687"); aceita segundos ou ms.
// A Z-API NAO devolve o texto das mensagens aqui, so quem e quando.

export type ChatZapi = { telefone: string; nome: string; grupo: boolean; naoLidas: number; ultimaEm: number | null };

export function interpretarChatsZapi(status: number, data: any): { ok: true; chats: ChatZapi[] } | { ok: false; detalhe: string } {
  if (status < 200 || status >= 300 || !Array.isArray(data)) {
    return { ok: false, detalhe: String((data && (data.error || data.message)) || `Z-API devolveu ${status}`).slice(0, 200) };
  }
  const chats: ChatZapi[] = [];
  for (const c of data) {
    if (!c || typeof c !== "object") continue;
    const fone = String(c.phone ?? "").trim();
    const grupo = c.isGroup === true || String(c.isGroup) === "true" || fone.includes("-group") || fone.includes("@g.us") || fone.includes("@newsletter") || fone.includes("@broadcast");
    const t = Number(c.lastMessageTime);
    const ultimaEm = Number.isFinite(t) && t > 0 ? (t > 1e12 ? t : t * 1000) : null;
    const n = Number(c.unread ?? c.messagesUnread);
    chats.push({
      telefone: fone.includes("@") ? fone : soDigitos(fone),
      nome: String(c.name ?? "").trim().slice(0, 120),
      grupo,
      naoLidas: Number.isFinite(n) && n > 0 ? Math.floor(n) : 0,
      ultimaEm,
    });
  }
  return { ok: true, chats };
}

export async function chatsZapi(canal: CanalZapi, pagina: number, porPagina: number, prefixoLog = "[zapi]"): Promise<{ ok: true; chats: ChatZapi[] } | { ok: false; detalhe: string }> {
  const url = `${urlInstanciaZapi(canal, "chats")}?page=${Math.max(1, Math.floor(pagina))}&pageSize=${Math.max(1, Math.floor(porPagina))}`;
  const r = await getZapi(url, canal.clientToken, prefixoLog);
  return interpretarChatsZapi(r.status, r.data);
}

// ---------------------------------------------------------------------------
// MENSAGENS DE UMA CONVERSA (retomada depois de uma queda)
// ---------------------------------------------------------------------------
// GET /chat-messages/{phone}?amount=N -> [{ messageId, phone, fromMe, momment,
// text | image | audio | ..., senderName, chatName }] (developer.z-api.io,
// Chats > Get message chats). A pagina lista tambem lastMessageId como
// obrigatorio sem dizer onde vai; sem ele, tenta de novo com o campo vazio.
// Mesmo formato do ReceivedCallback: o webhook reprocessa cada mensagem.

export function urlMensagensChatZapi(canal: CanalZapi, telefone: string, quantidade: number, comUltimaId: boolean): string {
  const base = `${ZAPI_API}/instances/${encodeURIComponent(canal.instancia)}/token/${encodeURIComponent(canal.token)}/chat-messages/${soDigitos(telefone)}`;
  return `${base}?amount=${Math.max(1, Math.floor(quantidade))}${comUltimaId ? "&lastMessageId=" : ""}`;
}

export function interpretarMensagensChatZapi(status: number, data: any): { ok: true; mensagens: any[] } | { ok: false; detalhe: string } {
  if (status < 200 || status >= 300 || !Array.isArray(data)) {
    return { ok: false, detalhe: String((data && (data.error || data.message)) || `Z-API devolveu ${status}`).slice(0, 200) };
  }
  return { ok: true, mensagens: data.filter((m) => m && typeof m === "object") };
}

export async function mensagensChatZapi(
  canal: CanalZapi, telefone: string, quantidade: number, prefixoLog = "[zapi]",
): Promise<{ ok: true; mensagens: any[] } | { ok: false; detalhe: string }> {
  const r1 = await getZapi(urlMensagensChatZapi(canal, telefone, quantidade, false), canal.clientToken, prefixoLog);
  const r = interpretarMensagensChatZapi(r1.status, r1.data);
  if (r.ok) return r;
  const r2 = await getZapi(urlMensagensChatZapi(canal, telefone, quantidade, true), canal.clientToken, prefixoLog);
  return interpretarMensagensChatZapi(r2.status, r2.data);
}

// ---------------------------------------------------------------------------
// LEITURA: marca a mensagem recebida como lida (tracinhos azuis)
// ---------------------------------------------------------------------------
// POST /read-message { phone, messageId } -> { value: true }
// (developer.z-api.io, Message > Read message). Melhor esforco: falhar so
// deixa a mensagem sem os tracinhos azuis.

export function urlLerMensagemZapi(canal: CanalZapi): string {
  return `${ZAPI_API}/instances/${encodeURIComponent(canal.instancia)}/token/${encodeURIComponent(canal.token)}/read-message`;
}

export async function lerMensagemZapi(canal: CanalZapi, telefone: string, messageId: string, prefixoLog = "[zapi]"): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(urlLerMensagemZapi(canal), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Client-Token": canal.clientToken },
      body: JSON.stringify({ phone: destinoZapi(telefone), messageId }),
      signal: ctl.signal,
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) console.warn(prefixoLog, "marcar como lida falhou:", r.status, String((data && (data.error || data.message)) || "").slice(0, 120));
    return r.ok;
  } catch (e) {
    console.warn(prefixoLog, "marcar como lida sem resposta:", e instanceof Error ? e.message : e);
    return false;
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------
// REACAO (POST /send-reaction): {phone, reaction, messageId}. Phone aceita id de
// grupo. Usado para deixar ✅ na resposta do time no grupo (SQL 52). Falha so
// vira log: a reacao e um sinal de cortesia, o CRM ja foi atualizado.
// ---------------------------------------------------------------------------
export function urlReacaoZapi(canal: CanalZapi): string {
  return `${ZAPI_API}/instances/${encodeURIComponent(canal.instancia)}/token/${encodeURIComponent(canal.token)}/send-reaction`;
}

export async function reagirMensagemZapi(
  canal: CanalZapi, destino: string, messageId: string, reacao: string, prefixoLog = "[zapi]",
): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(urlReacaoZapi(canal), {
      method: "POST",
      headers: { "Content-Type": "application/json", "Client-Token": canal.clientToken },
      body: JSON.stringify({ phone: destinoZapi(destino), reaction: reacao, messageId }),
      signal: ctl.signal,
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok || (data && data.error)) {
      console.warn(prefixoLog, "reacao nao enviada:", r.status, String((data && (data.error || data.message)) || "").slice(0, 120));
      return false;
    }
    return true;
  } catch (e) {
    console.warn(prefixoLog, "reacao sem resposta:", e instanceof Error ? e.message : e);
    return false;
  } finally {
    clearTimeout(t);
  }
}
