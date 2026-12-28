import { assert, assertEquals } from "jsr:@std/assert";
import {
  corpoTextoZapi,
  eventoConexaoZapi,
  numeroCelularZapi,
  interpretarAcaoZapi,
  urlAvisoConexaoZapi,
  msLeitura,
  segundosDigitando,
  urlLerMensagemZapi,
  envelopeZapi,
  interpretarQrZapi,
  interpretarRespostaZapi,
  interpretarStatusZapi,
  mensagemZapiParaMeta,
  motivoIgnorarZapi,
  tokenWebhookZapiValido,
  urlEnvioTextoZapi,
  urlInstanciaZapi,
  urlMidiaZapiPermitida,
} from "./zapi.ts";

// Formato do exemplo "Ao receber" da documentacao da Z-API.
const base = {
  isStatusReply: false,
  connectedPhone: "5511916863913",
  waitingMessage: false,
  isEdit: false,
  isGroup: false,
  isNewsletter: false,
  instanceId: "INST1",
  messageId: "3EB0ABC",
  phone: "5511999990000",
  fromMe: false,
  momment: 1632228638000,
  status: "RECEIVED",
  chatName: "Paciente",
  senderName: "Paciente Teste",
  broadcast: false,
  type: "ReceivedCallback",
};

Deno.test("token do webhook: precisa do segredo e de token igual", () => {
  assert(tokenWebhookZapiValido("abc", "abc"));
  assert(!tokenWebhookZapiValido("abc", ""));
  assert(!tokenWebhookZapiValido("", "abc"));
  assert(!tokenWebhookZapiValido("abd", "abc"));
});

Deno.test("texto recebido vira messages[] da Meta com contato", () => {
  const { envelope, tipo } = envelopeZapi({ ...base, text: { message: "Oi" } });
  assertEquals(tipo, "mensagem");
  assertEquals(envelope._ic_provedor, "zapi");
  assertEquals(envelope.zapi_instance_id, "INST1");
  const ch = envelope.entry[0].changes[0];
  assertEquals(ch.field, "messages");
  assertEquals(ch.value.metadata.display_phone_number, "5511916863913");
  assertEquals(ch.value.messages[0], { id: "3EB0ABC", timestamp: "1632228638", from: "5511999990000", type: "text", text: { body: "Oi" } });
  assertEquals(ch.value.contacts[0], { wa_id: "5511999990000", profile: { name: "Paciente Teste" } });
});

Deno.test("enviada pelo celular (fromMe) vira eco com o lead em 'to'", () => {
  const { envelope, tipo } = envelopeZapi({ ...base, fromMe: true, fromApi: false, text: { message: "Bom dia" } });
  assertEquals(tipo, "eco");
  const ch = envelope.entry[0].changes[0];
  assertEquals(ch.field, "smb_message_echoes");
  const m = ch.value.message_echoes[0];
  assertEquals(m.from, "5511916863913");
  assertEquals(m.to, "5511999990000");
  assertEquals(ch.value.contacts, undefined);
});

Deno.test("enviada pela API (CRM ou IA) e ignorada para a IA nao achar que humano assumiu", () => {
  assertEquals(motivoIgnorarZapi({ ...base, fromMe: true, fromApi: true, text: { message: "x" } }), "enviada pela api");
  const { envelope } = envelopeZapi({ ...base, fromMe: true, fromApi: true, text: { message: "x" } });
  assertEquals(envelope.entry, []);
});

Deno.test("grupo, canal, lista, status e outros callbacks sao ignorados", () => {
  assertEquals(motivoIgnorarZapi({ ...base, isGroup: true }), "grupo");
  assertEquals(motivoIgnorarZapi({ ...base, phone: "1203630@g.us" }), "grupo");
  assertEquals(motivoIgnorarZapi({ ...base, isNewsletter: true }), "canal");
  assertEquals(motivoIgnorarZapi({ ...base, broadcast: true }), "lista de transmissao");
  assertEquals(motivoIgnorarZapi({ ...base, isStatusReply: true }), "resposta a status");
  assertEquals(motivoIgnorarZapi({ ...base, waitingMessage: true }), "aguardando mensagem");
  assertEquals(motivoIgnorarZapi({ type: "MessageStatusCallback" }), "evento MessageStatusCallback");
  assertEquals(motivoIgnorarZapi(null), "payload invalido");
  assertEquals(motivoIgnorarZapi({ ...base, text: { message: "ok" } }), null);
});

Deno.test("modelo (template) de empresa e ignorado: nao vira card nem aciona a IA", () => {
  const modelo = {
    ...base,
    hydratedTemplate: { header: {}, message: "Pode nos contar? E uma pesquisa de 3 minutos.", footer: "", title: "", templateId: "1", hydratedButtons: [] },
  };
  assertEquals(motivoIgnorarZapi(modelo), "modelo de empresa");
  const { envelope } = envelopeZapi(modelo);
  assertEquals(envelope.entry, []);
  assertEquals(envelope._ic_ignorado, "modelo de empresa");
  // Mensagem comum continua passando.
  assertEquals(motivoIgnorarZapi({ ...base, text: { message: "Oi, quero agendar" } }), null);
});

Deno.test("audio leva o link e o tipo para a transcricao", () => {
  const m = mensagemZapiParaMeta({
    ...base,
    audio: { ptt: true, seconds: 10, audioUrl: "https://x.example/a.ogg", mimeType: "audio/ogg; codecs=opus" },
  });
  assertEquals(m.type, "audio");
  assertEquals(m.audio, { id: "", url: "https://x.example/a.ogg", mime_type: "audio/ogg; codecs=opus" });
});

Deno.test("imagem, documento, reacao e lista no vocabulario da Meta", () => {
  const img = mensagemZapiParaMeta({ ...base, image: { imageUrl: "https://i", mimeType: "image/jpeg", caption: "exame" } });
  assertEquals(img.type, "image");
  assertEquals(img.image.caption, "exame");
  const doc = mensagemZapiParaMeta({ ...base, document: { documentUrl: "https://d", fileName: "guia.pdf" } });
  assertEquals(doc.type, "document");
  assertEquals(doc.document.filename, "guia.pdf");
  const reac = mensagemZapiParaMeta({ ...base, reaction: { value: "👍" } });
  assertEquals(reac.reaction, { emoji: "👍" });
  const lista = mensagemZapiParaMeta({ ...base, listResponseMessage: { message: "Manhã", selectedRowId: "1" } });
  assertEquals(lista.interactive.list_reply, { id: "1", title: "Manhã" });
  const outro = mensagemZapiParaMeta({ ...base, poll: {} });
  assertEquals(outro.type, "unknown");
});

Deno.test("sem messageId ou telefone nao vira mensagem; @lid passa como veio", () => {
  assertEquals(mensagemZapiParaMeta({ ...base, messageId: "", text: { message: "x" } }), null);
  assertEquals(mensagemZapiParaMeta({ ...base, phone: "", text: { message: "x" } }), null);
  const lid = mensagemZapiParaMeta({ ...base, phone: "81896604192873@lid", text: { message: "x" } });
  assertEquals(lid.from, "81896604192873@lid");
});

Deno.test("envio: URL com instancia e token, corpo so com digitos", () => {
  assertEquals(
    urlEnvioTextoZapi({ instancia: "INST1", token: "TK", clientToken: "CT" }),
    "https://api.z-api.io/instances/INST1/token/TK/send-text",
  );
  assertEquals(corpoTextoZapi("+55 (11) 99999-0000", "Olá"), { phone: "5511999990000", message: "Olá" });
});

Deno.test("resposta da Z-API: sucesso so com 2xx e messageId", () => {
  const ok = interpretarRespostaZapi(200, { zaapId: "Z1", messageId: "M1", id: "M1" });
  assert(ok.ok);
  if (ok.ok) assertEquals(ok.wamid, "M1");
  const semId = interpretarRespostaZapi(200, {});
  assert(!semId.ok);
  const erro = interpretarRespostaZapi(400, { error: "null not allowed" });
  assert(!erro.ok);
  if (!erro.ok) assertEquals(erro.mensagemMeta, "null not allowed");
});

Deno.test("midia: so https", () => {
  assert(urlMidiaZapiPermitida("https://storage.example/a.ogg"));
  assert(!urlMidiaZapiPermitida("http://storage.example/a.ogg"));
  assert(!urlMidiaZapiPermitida("nada"));
});

Deno.test("delayTyping vai no corpo so quando pedido e cresce com o texto", () => {
  assertEquals(corpoTextoZapi("5511999990000", "Oi", 3), { phone: "5511999990000", message: "Oi", delayTyping: 3 });
  assertEquals(corpoTextoZapi("5511999990000", "Oi", 0), { phone: "5511999990000", message: "Oi" });
  assertEquals(segundosDigitando("Oi"), 4);
  assertEquals(segundosDigitando("x".repeat(140)), 8);
  assertEquals(segundosDigitando("x".repeat(60)), 6);
  assertEquals(segundosDigitando("x".repeat(2000)), 8);
});

Deno.test("conexao: URLs de status e QR com instancia e token", () => {
  const canal = { instancia: "ABC", token: "t/1", clientToken: "c" };
  assertEquals(urlInstanciaZapi(canal, "status"), "https://api.z-api.io/instances/ABC/token/t%2F1/status");
  assertEquals(urlInstanciaZapi(canal, "qr-code/image"), "https://api.z-api.io/instances/ABC/token/t%2F1/qr-code/image");
});

Deno.test("conexao: status conectado, desconectado e erro", () => {
  assertEquals(interpretarStatusZapi(200, { connected: true, smartphoneConnected: true, error: "" }), {
    ok: true, conectado: true, celularOnline: true, detalhe: "",
  });
  const off = interpretarStatusZapi(200, { connected: false, smartphoneConnected: false, error: "You are not connected." });
  assert(off.ok && off.conectado === false);
  assertEquals(interpretarStatusZapi(401, { error: "Instance not found" }).ok, false);
  assertEquals(interpretarStatusZapi(200, {}).ok, false);
});

Deno.test("conexao: QR com e sem prefixo, chave de acesso e vazio", () => {
  assertEquals(interpretarQrZapi(200, { value: "data:image/png;base64,iVBOR=" }), { ok: true, imagem: "data:image/png;base64,iVBOR=" });
  assertEquals(interpretarQrZapi(200, { value: "iVBOR=" }), { ok: true, imagem: "data:image/png;base64,iVBOR=" });
  const ch = interpretarQrZapi(200, { challenge: { rpId: "whatsapp.com" } });
  assert(!ch.ok && ch.motivo === "chave_de_acesso");
  const vazio = interpretarQrZapi(200, { value: "" });
  assert(!vazio.ok && vazio.motivo === "sem_qr");
  const html = interpretarQrZapi(200, { value: "<script>" });
  assert(!html.ok);
});

Deno.test("leitura: tempo cresce com o texto, de 2 a 8 s, e URL do read-message", () => {
  assertEquals(msLeitura(0), 2000);
  assertEquals(msLeitura(50), 4000);
  assertEquals(msLeitura(5000), 8000);
  assertEquals(urlLerMensagemZapi({ instancia: "INST", token: "TOK", clientToken: "CT" }), "https://api.z-api.io/instances/INST/token/TOK/read-message");
});

Deno.test("aviso de conexao: conectado, desconectado e o resto nao e aviso", () => {
  assertEquals(eventoConexaoZapi({ type: "ConnectedCallback", instanceId: "ABC", phone: "5511999999999", connected: true }), {
    conectado: true, instancia: "ABC", numero: "5511999999999",
  });
  assertEquals(eventoConexaoZapi({ type: "ConnectedCallback", instanceId: "ABC" })?.numero, null);
  assertEquals(eventoConexaoZapi({ type: "DisconnectedCallback", instanceId: " ABC ", disconnected: true }), {
    conectado: false, instancia: "ABC", numero: null,
  });
  assertEquals(eventoConexaoZapi({ type: "ReceivedCallback", instanceId: "ABC" }), null);
  assertEquals(eventoConexaoZapi(null), null);
  assertEquals(eventoConexaoZapi("x"), null);
});

Deno.test("conexao: URLs de desconectar e dos avisos; aviso aponta para a porta da Z-API", () => {
  const canal = { instancia: "ABC", token: "t", clientToken: "c" };
  assertEquals(urlInstanciaZapi(canal, "disconnect"), "https://api.z-api.io/instances/ABC/token/t/disconnect");
  assertEquals(urlInstanciaZapi(canal, "update-webhook-disconnected"), "https://api.z-api.io/instances/ABC/token/t/update-webhook-disconnected");
  assertEquals(
    urlAvisoConexaoZapi("https://x.supabase.co/", "a b"),
    "https://x.supabase.co/functions/v1/ic-meta-webhook?provedor=zapi&token=a%20b",
  );
});

Deno.test("acao na Z-API: so 2xx sem erro e sucesso", () => {
  assertEquals(interpretarAcaoZapi(200, { value: true }), { ok: true });
  assertEquals(interpretarAcaoZapi(200, { error: "Instance not found" }).ok, false);
  assertEquals(interpretarAcaoZapi(0, { message: "falha de conexao" }).ok, false);
  assertEquals(interpretarAcaoZapi(401, {}).ok, false);
});

Deno.test("numero do celular conectado: so digitos de 10 a 15", () => {
  assertEquals(numeroCelularZapi("+55 (11) 98888-7777"), "5511988887777");
  assertEquals(numeroCelularZapi("123"), null);
  assertEquals(numeroCelularZapi(null), null);
  assertEquals(numeroCelularZapi("1".repeat(16)), null);
});

Deno.test("resposta citando mensagem: referenceMessageId vai em context.id", () => {
  const m = mensagemZapiParaMeta({
    messageId: "3EB0DA149C88A9F5D00011", phone: "5511972663460", connectedPhone: "5511950612475",
    momment: 1798487511000, text: { message: "ótimo" }, referenceMessageId: "3EB0FF206DCFC8BDDB1FE8",
  });
  assertEquals(m.context, { id: "3EB0FF206DCFC8BDDB1FE8" });
  const sem = mensagemZapiParaMeta({ messageId: "X1", phone: "5511972663460", text: { message: "oi" } });
  assertEquals(sem.context, undefined);
});
