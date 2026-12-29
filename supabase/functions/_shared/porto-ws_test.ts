import { assert, assertEquals } from "jsr:@std/assert";
import { conferirConvenioWS, conferirPortoWS, lerRespostaPorto, lerRespostaWS, operadoraWSLigada, resultadoPorto, resultadoWS } from "./porto-ws.ts";

const NS = 'xmlns="http://www.ans.gov.br/padroes/tiss/schemas"';
const SIM = `<soap:Envelope><soap:Body><respostaElegibilidadeWS ${NS}><respostaElegibilidade><reciboElegibilidade><registroANS>000582</registroANS><numeroCarteira>50290574000017</numeroCarteira><nomeBeneficiario>FULANO</nomeBeneficiario><respostaSolicitacao>S</respostaSolicitacao></reciboElegibilidade></respostaElegibilidade></respostaElegibilidadeWS></soap:Body></soap:Envelope>`;
const NAO_1013 = `<soap:Envelope><soap:Body><respostaElegibilidadeWS ${NS}><respostaElegibilidade><reciboElegibilidade><respostaSolicitacao>N</respostaSolicitacao><motivosNegativa><motivoNegativa><codigoGlosa>1013</codigoGlosa><descricaoGlosa>Cadastro do beneficiário com problemas</descricaoGlosa></motivoNegativa></motivosNegativa></reciboElegibilidade></respostaElegibilidade></respostaElegibilidadeWS></soap:Body></soap:Envelope>`;
const NAO_1016 = NAO_1013.replace("1013", "1016").replace("Cadastro do beneficiário com problemas", "Beneficiário sem cobertura");
const FAULT = `<soap:Envelope><soap:Body><soap:Fault><faultcode>soap:Client</faultcode><faultstring>TissVerificaElegibilidade:DestinatarioInvalido ---&gt; Usuário não encontrado!</faultstring></soap:Fault></soap:Body></soap:Envelope>`;

Deno.test("porto: lê S, N com glosa e fault", () => {
  assertEquals(lerRespostaPorto(200, SIM).tipo, "sim");
  const n = lerRespostaPorto(200, NAO_1013);
  assertEquals(n.tipo, "nao");
  if (n.tipo === "nao") assertEquals(n.glosas[0].codigo, "1013");
  assertEquals(lerRespostaPorto(500, FAULT).tipo, "falha");
  assertEquals(lerRespostaPorto(502, "<html>").tipo, "falha");
  assertEquals(lerRespostaPorto(200, "<x/>").tipo, "falha");
});

Deno.test("porto: resultado para a Jully", () => {
  assertEquals(resultadoPorto({ tipo: "sim" }).status, "ativo");
  assertEquals(resultadoPorto(lerRespostaPorto(200, NAO_1013)).status, "dados_incompletos");
  assertEquals(resultadoPorto(lerRespostaPorto(200, NAO_1016)).status, "inativo");
  assertEquals(resultadoPorto({ tipo: "falha", motivo: "x" }).status, "portal_indisponivel");
  assert(/nunca 'está coberto'/.test(resultadoPorto({ tipo: "sim" }).orientacao));
});

function sbFalso(env: string | null, registros: any[]) {
  return {
    rpc: async () => (env === null ? { data: null, error: { message: "senha_ausente" } } : { data: env, error: null }),
    from: () => ({ insert: async (l: any) => { registros.push(l); return { error: null }; } }),
  } as any;
}

Deno.test("porto: consulta registra só o final da carteirinha e sem nome", async () => {
  const reg: any[] = [];
  const r = await conferirPortoWS(sbFalso("<env/>", reg), "5029 0574 0000 1719", "t", (async () => new Response(SIM, { status: 200 })) as any);
  assertEquals(r.status, "ativo");
  assertEquals(reg.length, 1);
  assertEquals(reg[0].carteirinha_final, "1719");
  assertEquals(reg[0].resposta, "S");
  assert(!JSON.stringify(reg).includes("FULANO"));
  assert(!JSON.stringify(reg).includes("50290574"));
});

Deno.test("porto: carteirinha curta não consulta; senha ausente vira indisponível", async () => {
  const reg: any[] = [];
  let chamou = 0;
  const f = (async () => { chamou++; return new Response(SIM); }) as any;
  assertEquals((await conferirPortoWS(sbFalso("<env/>", reg), "123", "t", f)).status, "dados_incompletos");
  assertEquals(chamou, 0);
  assertEquals((await conferirPortoWS(sbFalso(null, reg), "502905740000171", "t", f)).status, "portal_indisponivel");
  assertEquals(chamou, 0);
});

Deno.test("porto: falha de rede tenta 2 vezes", async () => {
  const reg: any[] = [];
  let chamou = 0;
  const f = (async () => { chamou++; throw new Error("timeout"); }) as any;
  const r = await conferirPortoWS(sbFalso("<env/>", reg), "502905740000171", "t", f);
  assertEquals(r.status, "portal_indisponivel");
  assertEquals(chamou, 2);
  assert(String(reg[0].erro).startsWith("rede"));
});

// Resposta real da homologação da Amil (29/12, carteirinha de zeros), sem dados de paciente.
const AMIL_1001 = `<soapenv:Envelope xmlns:soapenv='http://schemas.xmlsoap.org/soap/envelope/' xmlns:ans='http://www.ans.gov.br/padroes/tiss/schemas'><soapenv:Body><ans:respostaElegibilidadeWS><ans:cabecalho><ans:falhaNegocio>1001</ans:falhaNegocio><ans:Padrao>4.03.00</ans:Padrao></ans:cabecalho><ans:respostaElegibilidade><ans:reciboElegibilidade><ans:registroANS>326305</ans:registroANS><ans:numeroCarteira>00000000000000000</ans:numeroCarteira><ans:nomeBeneficiario></ans:nomeBeneficiario><ans:respostaSolicitacao>N</ans:respostaSolicitacao><ans:motivosNegativa><ans:codigoGlosa>1001</ans:codigoGlosa><ans:descricaoGlosa>NÚMERO DA CARTEIRA INVÁLIDO</ans:descricaoGlosa></ans:motivosNegativa></ans:reciboElegibilidade></ans:respostaElegibilidade></ans:respostaElegibilidadeWS></soapenv:Body></soapenv:Envelope>`;
const AMIL_SIM = AMIL_1001.replace("<ans:falhaNegocio>1001</ans:falhaNegocio>", "").replace(/<ans:respostaSolicitacao>N<\/ans:respostaSolicitacao><ans:motivosNegativa>.*<\/ans:motivosNegativa>/, "<ans:respostaSolicitacao>S</ans:respostaSolicitacao>");

Deno.test("amil: lê a resposta TISS 4.03 e pede para conferir a carteirinha em 1001", () => {
  const n = lerRespostaWS(200, AMIL_1001);
  assertEquals(n.tipo, "nao");
  const r = resultadoWS("amil", n);
  assertEquals(r.status, "dados_incompletos");
  assertEquals(r.operadora, "amil");
  assert(/Amil/.test(r.orientacao) && !/Porto/.test(r.orientacao));
  assertEquals(resultadoWS("amil", lerRespostaWS(200, AMIL_SIM)).status, "ativo");
  // Firewall da Amil (403 HTML) = falha técnica, nunca "inativo".
  assertEquals(resultadoWS("amil", lerRespostaWS(403, "<title>Acesso Negado</title>")).status, "portal_indisponivel");
});

Deno.test("amil: usa a função e o endereço da Amil, manda User-Agent e registra a operadora", async () => {
  const reg: any[] = [];
  let rpc = "", url = "", ua = "";
  const sb = {
    rpc: async (n: string) => { rpc = n; return { data: "<env/>", error: null }; },
    from: () => ({ insert: async (l: any) => { reg.push(l); return { error: null }; } }),
  } as any;
  const f = (async (u: string, init: any) => { url = u; ua = init.headers["User-Agent"]; return new Response(AMIL_SIM, { status: 200 }); }) as any;
  const r = await conferirConvenioWS(sb, "amil", "0 8123 4567 8901 2345", "t", f);
  assertEquals(r.status, "ativo");
  assertEquals(rpc, "ic_amil_ws_pedido");
  assert(url.includes("grupoamil.com.br") && url.includes("v4.03.00"));
  assert(ua.length > 0 && !/Mozilla/.test(ua));
  assertEquals(reg[0].operadora, "amil");
  assertEquals(reg[0].carteirinha_final, "2345");
});

Deno.test("operadoraWSLigada: só liga a operadora com a chave em 'true'", () => {
  assertEquals(operadoraWSLigada({ porto_ws_ligado: "true" }, "porto"), "porto");
  assertEquals(operadoraWSLigada({ porto_ws_ligado: "true" }, "amil"), null);
  assertEquals(operadoraWSLigada({ amil_ws_ligado: "true" }, "amil"), "amil");
  assertEquals(operadoraWSLigada({ amil_ws_ligado: "false" }, "amil"), null);
});
