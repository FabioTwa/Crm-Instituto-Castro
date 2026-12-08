import { assertEquals } from "jsr:@std/assert@1";
import { moverNaoLidasParaOFim } from "./turno-no-envio.ts";

const lead = (exibicao: string, criada_em: string) => ({ autor: "lead", exibicao, criada_em });
const ia = (exibicao: string, criada_em: string) => ({ autor: "ia", exibicao, criada_em });

Deno.test("caso Stella: pergunta no meio dos baloes vira a vez dela", () => {
  const msgs = [
    lead("Oi, quero saber da cirurgia", "2026-12-07T20:12:20.000Z"),
    ia("Olá, Stella! Tudo bem?", "2026-12-07T20:12:55.000Z"),
    lead("vocês são de onde?", "2026-12-07T20:13:03.880Z"),
    ia("A consulta é com o cirurgião.", "2026-12-07T20:13:04.400Z"),
  ];
  const r = moverNaoLidasParaOFim(msgs, "2026-12-07T20:12:20.000Z");
  assertEquals(r.movidas, 1);
  assertEquals(r.mensagens.map((m) => m.exibicao), [
    "Oi, quero saber da cirurgia", "Olá, Stella! Tudo bem?", "A consulta é com o cirurgião.", "vocês são de onde?",
  ]);
});

Deno.test("mensagem ja lida antes da resposta: nada muda", () => {
  const msgs = [lead("Oi", "2026-12-07T20:12:20.000Z"), lead("tudo bem?", "2026-12-07T20:12:25.000Z"), ia("Olá!", "2026-12-07T20:12:55.000Z")];
  const r = moverNaoLidasParaOFim(msgs, "2026-12-07T20:12:25.000Z");
  assertEquals(r.movidas, 0);
  assertEquals(r.mensagens, msgs);
});

Deno.test("sem a marca leu_ate (respostas antigas ou textos fixos): nada muda", () => {
  const msgs = [lead("Oi", "2026-12-07T20:12:20.000Z"), lead("e ai?", "2026-12-07T20:13:00.000Z"), ia("Olá!", "2026-12-07T20:13:01.000Z")];
  assertEquals(moverNaoLidasParaOFim(msgs, null).mensagens, msgs);
  assertEquals(moverNaoLidasParaOFim(msgs, "lixo").movidas, 0);
});

Deno.test("paciente ja falou por ultimo: mantem a ordem e junta as nao lidas", () => {
  const msgs = [
    lead("Oi", "2026-12-07T20:12:20.000Z"),
    lead("aceita Amil?", "2026-12-07T20:13:00.000Z"),
    ia("Olá!", "2026-12-07T20:13:01.000Z"),
    lead("e Porto?", "2026-12-07T20:13:30.000Z"),
  ];
  const r = moverNaoLidasParaOFim(msgs, "2026-12-07T20:12:20.000Z");
  assertEquals(r.mensagens.map((m) => m.exibicao), ["Oi", "Olá!", "aceita Amil?", "e Porto?"]);
});

Deno.test("sem mensagem da Jully: nada muda", () => {
  const msgs = [lead("Oi", "2026-12-07T20:12:20.000Z")];
  assertEquals(moverNaoLidasParaOFim(msgs, "2026-12-07T20:00:00.000Z").movidas, 0);
});
