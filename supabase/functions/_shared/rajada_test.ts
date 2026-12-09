import { assertEquals } from "jsr:@std/assert@1";
import { decidirRajada, rajadaDoConfig } from "./rajada.ts";

const t0 = Date.parse("2026-10-16T17:00:00.000Z");
const msg = (id: string, ms: number) => ({ id, criada_em: new Date(t0 + ms).toISOString() });

Deno.test("mensagem mais nova do lead: a invocacao antiga desiste", () => {
  assertEquals(decidirRajada({ gatilhoId: "a", ultimaDoLead: msg("b", 500), agoraMs: t0 + 1000, inicioEsperaMs: t0 }), { acao: "absorvida" });
});

Deno.test("pessoa ainda digitando: espera completar 30 s de silencio", () => {
  assertEquals(decidirRajada({ gatilhoId: "a", ultimaDoLead: msg("a", 0), agoraMs: t0 + 1000, inicioEsperaMs: t0 + 1000 }), { acao: "esperar", ms: 29000 });
});

Deno.test("30 s sem mensagem nova: responde", () => {
  assertEquals(decidirRajada({ gatilhoId: "a", ultimaDoLead: msg("a", 0), agoraMs: t0 + 30000, inicioEsperaMs: t0 }), { acao: "responder" });
});

Deno.test("teto: nunca segura mais que 60 s desde o inicio da espera", () => {
  assertEquals(decidirRajada({ gatilhoId: "a", ultimaDoLead: msg("a", 59500), agoraMs: t0 + 60500, inicioEsperaMs: t0 }), { acao: "responder" });
});

Deno.test("silencio e teto vindos da config", () => {
  assertEquals(
    decidirRajada({ gatilhoId: "a", ultimaDoLead: msg("a", 0), agoraMs: t0 + 1000, inicioEsperaMs: t0, silencioMs: 3000, tetoMs: 12000 }),
    { acao: "esperar", ms: 2000 },
  );
});

Deno.test("sem leitura da ultima mensagem: responde (nao trava a IA)", () => {
  assertEquals(decidirRajada({ gatilhoId: "a", ultimaDoLead: null, agoraMs: t0, inicioEsperaMs: t0 }), { acao: "responder" });
});

Deno.test("rajadaDoConfig: padrao 30/60, limites e teto nunca abaixo do silencio", () => {
  assertEquals(rajadaDoConfig({}), { silencioMs: 30000, tetoMs: 60000 });
  assertEquals(rajadaDoConfig({ rajada_silencio_segundos: "5", rajada_teto_segundos: "20" }), { silencioMs: 5000, tetoMs: 20000 });
  assertEquals(rajadaDoConfig({ rajada_silencio_segundos: "200", rajada_teto_segundos: "10" }), { silencioMs: 60000, tetoMs: 60000 });
  assertEquals(rajadaDoConfig({ rajada_silencio_segundos: "x", rajada_teto_segundos: "999" }), { silencioMs: 30000, tetoMs: 90000 });
});

import { rodadaAnteriorEnviando } from "./rajada.ts";
const lg = (etapa: string, decisao: string, ms: number, detalhe?: unknown) =>
  ({ etapa_pipeline: etapa, decisao, criado_em: new Date(t0 + ms).toISOString(), detalhe });

Deno.test("rodada anterior: caso Angela 09/12, baloes ainda saindo (parte 3 de 4) segura a rodada nova", () => {
  const logs = [
    lg("envio", "enviada", 30000, { de: 4, parte: 3 }),
    lg("envio", "enviada", 20000, { de: 4, parte: 2 }),
    lg("envio", "enviada", 10000, { de: 4, parte: 1 }),
    lg("claude", "respondeu", 0),
  ];
  assertEquals(rodadaAnteriorEnviando(logs, t0 + 35000), true);
});

Deno.test("rodada anterior: ultima parte enviada libera", () => {
  const logs = [lg("envio", "enviada", 40000, { de: 4, parte: 4 }), lg("envio", "enviada", 30000, { de: 4, parte: 3 })];
  assertEquals(rodadaAnteriorEnviando(logs, t0 + 41000), false);
});

Deno.test("rodada anterior: IA pensou e ainda nao mandou o primeiro balao segura", () => {
  assertEquals(rodadaAnteriorEnviando([lg("pos_validacao", "ok", 100), lg("claude", "respondeu", 0)], t0 + 2000), true);
  assertEquals(rodadaAnteriorEnviando([lg("fila", "vez", 100), lg("claude", "respondeu", 0)], t0 + 2000), true);
});

Deno.test("rodada anterior: desistiu, ficou sem vez ou mandou texto fixo libera", () => {
  assertEquals(rodadaAnteriorEnviando([lg("rajada", "absorvida_depois_da_ia", 100), lg("claude", "respondeu", 0)], t0 + 2000), false);
  assertEquals(rodadaAnteriorEnviando([lg("fila", "sem_vez", 100), lg("claude", "respondeu", 0)], t0 + 2000), false);
  assertEquals(rodadaAnteriorEnviando([lg("envio", "enviada_fixa", 100)], t0 + 2000), false);
  assertEquals(rodadaAnteriorEnviando([lg("envio", "erro_envio", 100, { de: 4, parte: 2 })], t0 + 2000), false);
});

Deno.test("rodada anterior: registro velho nunca trava; etapas sem relacao sao ignoradas", () => {
  assertEquals(rodadaAnteriorEnviando([lg("envio", "enviada", 0, { de: 4, parte: 1 })], t0 + 121000), false);
  assertEquals(rodadaAnteriorEnviando([lg("flags", "ligada", 5000), lg("envio", "enviada", 0, { de: 2, parte: 1 })], t0 + 6000), true);
  assertEquals(rodadaAnteriorEnviando([], t0), false);
});
