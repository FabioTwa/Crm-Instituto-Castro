import { assert, assertEquals } from "jsr:@std/assert";
import { contemDinheiro, ehSegunda, extrairJson, montarMensagem, PROMPT_SISTEMA, validarRelatorio } from "./guardiao.ts";

const sug = (extra: Record<string, unknown> = {}) => ({
  titulo: "Lembrete de véspera",
  acao: "Mandar lembrete na véspera para quem agendou.",
  porque: "Comparecimento em 82%, meta de 90%.",
  impacto_consultas_mes: 5,
  impacto_pct: 8.8,
  conta: "57 consultas x (90/82 - 1)",
  responsavel: "Recepção",
  prazo: "2 semanas",
  como_medir: "Taxa de falta da semana",
  ...extra,
});
const base = (extra: Record<string, unknown> = {}) => ({
  resumo: "Semana boa. O comparecimento ainda tem espaço para crescer.",
  sinais_vitais: [{ indicador: "Consultas realizadas", valor: "28", variacao: "+4", leitura: "acima da média" }],
  o_que_melhorou: ["Resposta em menos de 1 minuto"],
  sugestoes: [sug()],
  acompanhamento_semana_anterior: [{ sugestao: "Lembretes", status: "andou", efeito: "falta caiu 2 pontos" }],
  dados_que_faltam: ["Horários livres"],
  ...extra,
});

Deno.test("relatório válido passa e o percentual é recalculado pela base do mês", () => {
  const r = validarRelatorio(base({ sugestoes: [sug({ impacto_pct: 9 })] }), 57);
  assert(r.ok);
  if (r.ok) {
    assertEquals(r.relatorio.sugestoes.length, 1);
    assertEquals(r.relatorio.sugestoes[0].impacto_pct, 8.8); // 5/57 = 8,77%
    assertEquals(r.descartadas.length, 0);
  }
});

Deno.test("sugestão com percentual incoerente é descartada", () => {
  const r = validarRelatorio(base({ sugestoes: [sug({ impacto_pct: 40 }), sug({ titulo: "Outra", impacto_consultas_mes: 3, impacto_pct: 5.3 })] }), 57);
  assert(r.ok);
  if (r.ok) {
    assertEquals(r.relatorio.sugestoes.map((s) => s.titulo), ["Outra"]);
    assertEquals(r.relatorio.qualidade.sugestoes_descartadas, 1);
  }
});

Deno.test("impacto acima de 100% da base é descartado", () => {
  const r = validarRelatorio(base({ sugestoes: [sug({ impacto_consultas_mes: 80, impacto_pct: 140 })] }), 57);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.sugestoes.length, 0);
});

Deno.test("sem base de consultas, sugestão com número é descartada", () => {
  const r = validarRelatorio(base(), null);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.sugestoes.length, 0);
});

Deno.test("R$ e 'reais' barram o texto", () => {
  assert(contemDinheiro("ganho de R$ 5 mil"));
  assert(contemDinheiro("ganho de r$5"));
  assert(contemDinheiro("cerca de 300 reais"));
  assert(!contemDinheiro("5 consultas por mês"));
  const r = validarRelatorio(base({ sugestoes: [sug({ porque: "Isso vale R$ 900 por mês" })] }), 57);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.sugestoes.length, 0);
  const r2 = validarRelatorio(base({ resumo: "Perdemos R$ 1.000" }), 57);
  assertEquals(r2.ok, false);
});

Deno.test("conduta clínica barra a sugestão (mesmo filtro da Jully)", () => {
  const r = validarRelatorio(base({ sugestoes: [sug({ acao: "Pedir que a Jully explique a dose de Ozempic" })] }), 57);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.sugestoes.length, 0);
});

Deno.test("no máximo 5 sugestões e campos vazios descartam", () => {
  const muitas = Array.from({ length: 8 }, (_, i) => sug({ titulo: "S" + i, impacto_consultas_mes: 1, impacto_pct: 1.8 }));
  const r = validarRelatorio(base({ sugestoes: muitas }), 57);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.sugestoes.length, 5);
  const r2 = validarRelatorio(base({ sugestoes: [sug({ como_medir: "" })] }), 57);
  assert(r2.ok);
  if (r2.ok) assertEquals(r2.relatorio.sugestoes.length, 0);
});

Deno.test("status de acompanhamento fora da lista é ignorado", () => {
  const r = validarRelatorio(base({ acompanhamento_semana_anterior: [{ sugestao: "x", status: "talvez", efeito: "" }, { sugestao: "y", status: "parada", efeito: "sem mudança" }] }), 57);
  assert(r.ok);
  if (r.ok) assertEquals(r.relatorio.acompanhamento_semana_anterior.map((a) => a.status), ["parada"]);
});

Deno.test("formato inválido e resumo ausente falham", () => {
  assertEquals(validarRelatorio(null, 57).ok, false);
  assertEquals(validarRelatorio([], 57).ok, false);
  assertEquals(validarRelatorio({ sugestoes: [] }, 57).ok, false);
});

Deno.test("extrairJson aceita cerca de código e texto em volta", () => {
  assertEquals(extrairJson('```json\n{"a":1}\n```'), { a: 1 });
  assertEquals(extrairJson('Aqui está: {"a":{"b":2}} pronto'), { a: { b: 2 } });
  assertEquals(extrairJson("sem json"), null);
  assertEquals(extrairJson("{quebrado"), null);
});

Deno.test("mensagem leva a semana e só o JSON de agregados", () => {
  const m = montarMensagem({ semana: { inicio: "2026-12-14", fim: "2026-12-20" }, base_consultas_mes: 57 });
  assert(m.includes("2026-12-14 a 2026-12-20"));
  assert(m.includes('"base_consultas_mes":57'));
});

Deno.test("o prompt traz as regras combinadas", () => {
  assert(PROMPT_SISTEMA.includes("A moeda é a consulta"));
  assert(PROMPT_SISTEMA.includes("2.336/2023"));
  assert(PROMPT_SISTEMA.includes("sugestoes_anteriores"));
  assert(!/R\$/.test(PROMPT_SISTEMA));
});

Deno.test("ehSegunda", () => {
  assert(ehSegunda("2026-12-14"));
  assert(!ehSegunda("2026-12-15"));
  assert(!ehSegunda("14/12/2026"));
});
