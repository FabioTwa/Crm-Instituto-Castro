import { assertEquals } from "jsr:@std/assert@1";
import { ehSoDespedida, motivoParaFicarQuieta } from "./fim-de-conversa.ts";

const despedidaJully = "Tudo bem, Cristiane! Uma ótima semana para vocês! 😊";
const perguntaJully = "Você prefere consulta presencial ou online?";

Deno.test("so reacao: fica quieta", () => {
  assertEquals(motivoParaFicarQuieta([{ mensagem: "reagiu ❤️", tipo: "reacao" }], perguntaJully), "reacao");
  assertEquals(motivoParaFicarQuieta([{ mensagem: "reagiu 👍" }], despedidaJully), "reacao");
});

Deno.test("agradecimento depois da despedida: fica quieta", () => {
  for (const t of ["Ok \nObg uma ótima semana pra vc tmb ☺️", "Obrigada!", "ok", "☺️", "Valeu, igualmente", "Aa sim ok\nSalvando o número"]) {
    assertEquals(motivoParaFicarQuieta([{ mensagem: t }], despedidaJully), "despedida", t);
  }
});

Deno.test("agradecimento depois de pergunta da Jully: responde", () => {
  assertEquals(motivoParaFicarQuieta([{ mensagem: "Obrigada" }], perguntaJully), null);
});

Deno.test("pedido ou duvida: sempre responde", () => {
  for (const t of ["ok, quero agendar", "Obrigada! Quanto custa?", "Por enquanto não", "Aceita convênio SulAmérica", "Master Ii", "ok mas como funciona", "Bom dia"]) {
    assertEquals(motivoParaFicarQuieta([{ mensagem: t }], despedidaJully), null, t);
  }
  assertEquals(motivoParaFicarQuieta([{ mensagem: "reagiu ❤️", tipo: "reacao" }, { mensagem: "Quero marcar" }], despedidaJully), null);
});

Deno.test("ehSoDespedida", () => {
  assertEquals(ehSoDespedida("👍"), true);
  assertEquals(ehSoDespedida("Quero marcar"), false);
  assertEquals(ehSoDespedida(""), false);
});
