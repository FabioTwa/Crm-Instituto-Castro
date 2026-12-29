import { assert, assertEquals } from "jsr:@std/assert";
import { motivoHandoffDaAgenda, textoAvisoDesmarcouSc, textoAvisoPassagemAgenda, textoAvisoReservaSc } from "./agenda-crm.ts";
import { agendaNoCrm, agendaRealPara, agendaRealParaTodos, telefonesDaAgenda } from "./agenda-teste.ts";

const TEL = "5511972663460";
const OUTRO = "5511988887777";

Deno.test("agenda no CRM: so com a chave ligada e o numero na agenda real", () => {
  assert(!agendaNoCrm({ agenda_sc_real_numeros: TEL }, TEL));
  assert(!agendaNoCrm({ agenda_sc_real_numeros: TEL, agenda_real_no_crm: "false" }, TEL));
  assert(agendaNoCrm({ agenda_sc_real_numeros: TEL, agenda_real_no_crm: "true" }, TEL));
  assert(agendaNoCrm({ agenda_sc_real_numeros: TEL, agenda_real_no_crm: "true" }, "11972663460"));
  assert(!agendaNoCrm({ agenda_sc_real_numeros: TEL, agenda_real_no_crm: "true" }, OUTRO));
});

Deno.test("'*' liga para todos so dentro do CRM", () => {
  const todos = { agenda_sc_real_numeros: "*", agenda_real_no_crm: "true" };
  assert(agendaRealParaTodos(todos));
  assert(agendaRealPara(todos, OUTRO));
  assert(agendaNoCrm(todos, OUTRO));
  assert(!agendaRealPara(todos, "123"));
  // Sem o fluxo do CRM, "*" nao liga ninguem (o fluxo separado nao tem card nem avisos).
  const semCrm = { agenda_sc_real_numeros: "*", agenda_real_no_crm: "false" };
  assert(!agendaRealPara(semCrm, OUTRO));
  assert(!agendaNoCrm(semCrm, OUTRO));
});

Deno.test("rotinas da agenda: lista dos testes ou todos", () => {
  assertEquals(telefonesDaAgenda({ agenda_teste_numeros: TEL, agenda_sc_real_numeros: TEL }), [TEL]);
  assertEquals(telefonesDaAgenda({ agenda_teste_numeros: "", agenda_sc_real_numeros: OUTRO }), [OUTRO]);
  assertEquals(telefonesDaAgenda({ agenda_sc_real_numeros: "*", agenda_real_no_crm: "true" }), null);
  assertEquals(telefonesDaAgenda({ agenda_sc_real_numeros: "*", agenda_teste_numeros: TEL }), [TEL]);
});

Deno.test("motivo da passagem vira motivo do CRM", () => {
  assertEquals(motivoHandoffDaAgenda("urgencia"), "urgencia");
  assertEquals(motivoHandoffDaAgenda("reclamacao"), "reclamacao");
  assertEquals(motivoHandoffDaAgenda("duvida_clinica"), "duvida_clinica");
  assertEquals(motivoHandoffDaAgenda("convenio"), "pedido_humano");
  assertEquals(motivoHandoffDaAgenda("qualquer"), "pedido_humano");
});

const C = { inicio: "2026-12-30T13:00:00Z", profissional: "Dra. Julia", especialidade: "Cirurgia", pagamento: "particular", codigoSc: "14138414" };

Deno.test("aviso de reserva traz horario, medico e codigo do Support Clinic", () => {
  const t = textoAvisoReservaSc({ nome: "Maria Souza", telefone: OUTRO, consultas: [C] });
  assert(t.includes("Consulta marcada pela Jully"));
  assert(t.includes("Maria Souza"));
  assert(t.includes("(11) 98888-7777"));
  assert(t.includes("Dra. Julia"));
  assert(t.includes("SC 14138414"));
  assert(t.includes("particular"));
  assert(!t.includes("Desmarcar"));
});

Deno.test("remarcacao pede para desmarcar o horario antigo no Support Clinic", () => {
  const t = textoAvisoReservaSc({ nome: "Maria", telefone: OUTRO, consultas: [C], remarcadaDe: { ...C, codigoSc: "999", pagamento: "porto" } });
  assert(t.includes("remarcada"));
  assert(t.includes("Desmarcar no Support Clinic o horário antigo"));
  assert(t.includes("SC 999"));
  assert(t.includes("convênio porto"));
});

Deno.test("desmarcacao avisa que a Jully nao desmarca no Support Clinic", () => {
  const t = textoAvisoDesmarcouSc({ nome: "Maria", telefone: OUTRO, consulta: C, motivo: "viagem" });
  assert(t.includes("desmarcou"));
  assert(t.includes("viagem"));
  assert(t.includes("Desmarcar no Support Clinic"));
});

Deno.test("passagem para a equipe mostra o motivo legivel", () => {
  const t = textoAvisoPassagemAgenda({ nome: "Maria", telefone: OUTRO, motivo: "urgencia", resumo: "dor forte" });
  assert(t.includes("URGÊNCIA"));
  assert(t.includes("dor forte"));
  const c = textoAvisoPassagemAgenda({ nome: "Maria", telefone: OUTRO, motivo: "convenio" });
  assert(c.includes("Convênio para a equipe conferir"));
});
