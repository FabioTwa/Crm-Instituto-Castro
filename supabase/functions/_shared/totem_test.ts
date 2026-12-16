import { assert, assertEquals } from "jsr:@std/assert@1";
import { agendaParaAparelho, codigoDoDia, cpfLimpo, resumoStatus, salDoDia, validarLote } from "./totem.ts";

const SEG = "segredo-de-teste-com-mais-de-24-caracteres";

Deno.test("cpfLimpo valida dígitos", () => {
  assertEquals(cpfLimpo("526.018.159-06"), "52601815906");
  assertEquals(cpfLimpo("11111111111"), null);
  assertEquals(cpfLimpo("52601815907"), null);
  assertEquals(cpfLimpo(""), null);
});

Deno.test("sal muda por dia e código é estável", async () => {
  const s1 = await salDoDia(SEG, "2026-12-15");
  const s2 = await salDoDia(SEG, "2026-12-16");
  assert(s1 !== s2);
  const a = await codigoDoDia("526.018.159-06", s1);
  const b = await codigoDoDia("52601815906", s1);
  assertEquals(a, b);
  assert(a !== await codigoDoDia("52601815906", s2));
  assertEquals(await codigoDoDia("123", s1), null);
});

Deno.test("agenda para o aparelho não leva CPF", async () => {
  const r = await agendaParaAparelho({
    dia: "2026-12-15",
    agenda_de: null,
    pacientes: [
      { chave: "support_clinic:1", cpf: "52601815906", nome_mascarado: "Ca*** So***", primeiro_nome: "Carla", convenio: "Amil", consultas: [], checkin: null },
      { chave: "support_clinic:2", cpf: null, nome_mascarado: "Ri**", primeiro_nome: "Rita", convenio: "Particular", consultas: [], checkin: null },
    ],
  }, SEG, ["amil"]);
  const txt = JSON.stringify(r);
  assert(!txt.includes("52601815906"));
  const ps = r.pacientes as Record<string, unknown>[];
  assertEquals(ps[0].token, true);
  assertEquals(ps[1].token, false);
  assertEquals(ps[1].codigo, null);
  assertEquals(String(ps[0].codigo).length, 64);
});

Deno.test("resumo do status sem dado de paciente", () => {
  const t = resumoStatus({
    situacao: "falha",
    agora: "2026-12-15T13:00:00Z",
    em_horario: true,
    aparelhos: [{ nome: "Totem 1", online: false, ultimo_sinal: "2026-12-15T12:42:00Z", fila_pendente: 3 }],
    problemas: [{ o_que: "Aparelho sem sinal", aparelho: "Totem 1", desde: "2026-12-15T12:47:00Z", motivo_provavel: "Provável queda de internet." }],
    ultima_exportacao: { quando: "2026-12-15T05:00:00Z" },
    checkins_hoje: 12,
  });
  assert(t.startsWith("SITUACAO: FALHA"));
  assert(t.includes("Totem 1: SEM SINAL, último sinal 09:42, 3 check-in(s) na fila"));
  assert(t.includes("tablet"));
});

Deno.test("validarLote", () => {
  assertEquals(validarLote([]).ok, false);
  assertEquals(validarLote([{ id: "x", chave: "support_clinic:1" }]).ok, false);
  const r = validarLote([{ id: "11111111-1111-1111-1111-111111111111", chave: "support_clinic:1", feito_em: "2026-12-15T12:00:00Z", offline: true }]);
  assert(r.ok);
  if (r.ok) assertEquals(r.lote[0].offline, true);
});
