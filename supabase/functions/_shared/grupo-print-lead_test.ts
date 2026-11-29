import { assertEquals } from "jsr:@std/assert";
import { filaComItem, interesseDoPrint, leadDoPrint, nomeDoCard, nomeDoPrint, telefoneDoPrint, textoRecadoPrint } from "./grupo-print-lead.ts";

Deno.test("telefoneDoPrint: celular brasileiro completo", () => {
  assertEquals(telefoneDoPrint("+55 11 97984-0117"), "5511979840117");
  assertEquals(telefoneDoPrint("(11) 99345-0283"), "5511993450283");
});

Deno.test("telefoneDoPrint: cortado, mascarado, fixo ou vazio -> null", () => {
  assertEquals(telefoneDoPrint("+55 11 97984-01…"), null);
  assertEquals(telefoneDoPrint("+55 11 9****-0117"), null);
  assertEquals(telefoneDoPrint("+55 11 2020-8098"), null);
  assertEquals(telefoneDoPrint(""), null);
  assertEquals(telefoneDoPrint(null), null);
  assertEquals(telefoneDoPrint("+44 7700 900123"), null);
});

Deno.test("nomeDoPrint: primeiro nome, sem emoji nem til", () => {
  assertEquals(nomeDoPrint("PAULA 💗"), "Paula");
  assertEquals(nomeDoPrint("~ Elza Irene"), "Elza");
  assertEquals(nomeDoPrint("Dra. Ana"), "Ana");
  assertEquals(nomeDoPrint("💗"), null);
  assertEquals(nomeDoPrint(null), null);
});

Deno.test("interesseDoPrint: curto e seguro", () => {
  assertEquals(interesseDoPrint("Fazer uma avaliação nutrológica."), "fazer uma avaliação nutrológica");
  assertEquals(interesseDoPrint("saber o valor da consulta"), null);
  assertEquals(interesseDoPrint("dose de mounjaro"), null);
  assertEquals(interesseDoPrint("ligar 11 99999-9999"), null);
  assertEquals(interesseDoPrint("x".repeat(80)), null);
});

Deno.test("leadDoPrint: so conversa de lead com telefone legivel", () => {
  assertEquals(leadDoPrint({ conversa_de_lead: false, telefone: "+55 11 97984-0117" }), null);
  assertEquals(leadDoPrint({ conversa_de_lead: true, telefone: null }), null);
  assertEquals(leadDoPrint(null), null);
  const l = leadDoPrint({
    conversa_de_lead: true, telefone: "+55 11 99345-0283", nome_perfil: "PAULA 💗",
    lead_escreveu: true, interesse: "fazer uma avaliação nutrológica", origem: "instagram",
  });
  assertEquals(l, { telefone: "5511993450283", nome: "Paula", interesse: "fazer uma avaliação nutrológica", origem: "instagram" });
});

Deno.test("leadDoPrint: sem mensagem do lead, interesse fica de fora", () => {
  const l = leadDoPrint({
    conversa_de_lead: true, telefone: "+55 11 97984-0117", nome_perfil: "Elza Irene",
    lead_escreveu: false, interesse: "emagrecer", origem: "facebook",
  });
  assertEquals(l?.interesse, null);
});

Deno.test("textoRecadoPrint: com interesse", () => {
  const t = textoRecadoPrint({ telefone: "5511993450283", nome: "Paula", interesse: "fazer uma avaliação nutrológica", origem: "instagram" });
  assertEquals(t.split("\n\n").length, 3);
  assertEquals(t.startsWith("Oi, Paula, tudo bem? 😊 Aqui é a Jully, do Instituto Castro."), true);
  assertEquals(t.includes("pelo nosso anúncio no Instagram com interesse em fazer uma avaliação nutrológica"), true);
  assertEquals(t.endsWith("Posso te ajudar a dar andamento por aqui?"), true);
});

Deno.test("textoRecadoPrint: sem interesse e sem nome", () => {
  const t = textoRecadoPrint({ telefone: "5511979840117", nome: null, interesse: null, origem: null });
  assertEquals(t.startsWith("Oi, tudo bem? 😊"), true);
  assertEquals(t.includes("pelo WhatsApp, e quero garantir o seu atendimento"), true);
  assertEquals(t.endsWith("saúde ou emagrecimento?"), true);
});

Deno.test("nomeDoCard", () => {
  assertEquals(nomeDoCard({ telefone: "5511979840117", nome: "Elza", interesse: null, origem: null }), "Elza 0117");
  assertEquals(nomeDoCard({ telefone: "5511979840117", nome: null, interesse: null, origem: null }), "Sem nome 0117");
});

Deno.test("filaComItem: acrescenta no fim, sem repetir card", () => {
  const a = filaComItem("", { card: "c1", texto: "t1" });
  assertEquals(a, JSON.stringify([{ card: "c1", texto: "t1" }]));
  const b = filaComItem(a, { card: "c2", texto: "t2", grupo: "g", grupo_msg: "m" });
  assertEquals(JSON.parse(b!).length, 2);
  assertEquals(filaComItem(b, { card: "c1", texto: "outro" }), b);
  assertEquals(filaComItem("{lixo", { card: "c3", texto: "t3" }), null);
});
