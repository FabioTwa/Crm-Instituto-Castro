import { assert, assertEquals } from "jsr:@std/assert";
import {
  agendaParaPrompt, checkinLigadoPara, consultaDoSupportClinic, lerAgendaTeste, lerRespostaCheckin, montarPromptCheckin,
  motivoBloqueioCheckin, resolverDia, saudacaoDaHora,
} from "./checkin.ts";

// 04/12/2026 14:00 em Sao Paulo (UTC-3), sexta-feira.
const AGORA = new Date("2026-12-04T17:00:00Z");

Deno.test("checkin so liga para os numeros da lista", () => {
  const cfg = { checkin_numeros_teste: "5511972663460" };
  assert(checkinLigadoPara(cfg, "5511972663460"));
  assert(checkinLigadoPara(cfg, "11972663460"));
  assert(!checkinLigadoPara(cfg, "5511950612475"));
  assert(!checkinLigadoPara({}, "5511972663460"));
  assert(!checkinLigadoPara({ checkin_numeros_teste: "" }, "5511972663460"));
});

Deno.test("resolverDia entende hoje, amanha, ontem, +N e data", () => {
  assertEquals(resolverDia("hoje", AGORA), "2026-12-04");
  assertEquals(resolverDia("amanhã", AGORA), "2026-12-05");
  assertEquals(resolverDia("ontem", AGORA), "2026-12-03");
  assertEquals(resolverDia("+28", AGORA), "2027-01-01");
  assertEquals(resolverDia("2026-12-10", AGORA), "2026-12-10");
  assertEquals(resolverDia("semana que vem", AGORA), null);
});

Deno.test("hoje vira o dia local mesmo de madrugada em UTC", () => {
  // 05/12 01:30 UTC = 04/12 22:30 em Sao Paulo.
  assertEquals(resolverDia("hoje", new Date("2026-12-05T01:30:00Z")), "2026-12-04");
});

Deno.test("lerAgendaTeste valida e descarta lixo", () => {
  const r = lerAgendaTeste(JSON.stringify({
    paciente: "Fabio",
    consultas: [
      { dia: "hoje", hora: "16:00", profissional: "Dr. Leandro Perandin de Castro", especialidade: "Cirurgia", convenio: "Amil", primeira_vez: false },
      { dia: "hoje", hora: "9:30", profissional: "Dra. Priscilla Martins", convenio: "Particular" },
      { dia: "xyz", hora: "10:00", profissional: "Alguem" },
      { dia: "hoje", hora: "", profissional: "Sem hora" },
    ],
  }), AGORA);
  assertEquals(r.paciente, "Fabio");
  assertEquals(r.consultas.length, 2);
  assertEquals(r.consultas[1].hora, "09:30");
  assertEquals(r.consultas[0].primeiraVez, false);
  assertEquals(lerAgendaTeste("nao e json", AGORA), { paciente: null, consultas: [] });
});

Deno.test("agendaParaPrompt separa hoje e outros dias, em ordem", () => {
  const { consultas } = lerAgendaTeste(JSON.stringify({
    consultas: [
      { dia: "hoje", hora: "16:00", profissional: "Dr. B", convenio: "Amil" },
      { dia: "hoje", hora: "09:00", profissional: "Dr. A", convenio: "Particular", primeira_vez: true },
      { dia: "+3", hora: "10:00", profissional: "Dr. C" },
      { dia: "+60", hora: "10:00", profissional: "Longe" },
    ],
  }), AGORA);
  const t = agendaParaPrompt(consultas, AGORA);
  assert(t.indexOf("09:00 com Dr. A") < t.indexOf("16:00 com Dr. B"));
  assert(t.includes("convênio Amil"));
  assert(t.includes("particular · primeira consulta"));
  assert(t.includes("OUTROS DIAS"));
  assert(t.includes("segunda-feira, 07/12"));
  assert(!t.includes("Longe"));
  assert(agendaParaPrompt([], AGORA).startsWith("NENHUMA"));
});

Deno.test("consulta do Support Clinic: horario local e cancelada fora", () => {
  const c = consultaDoSupportClinic({ inicio: "2026-12-04T19:00:00Z", tipo: "Consulta", profissional: "Leandro Perandin", status: "Agendado" });
  assertEquals(c && c.data, "2026-12-04");
  assertEquals(c && c.hora, "16:00");
  assertEquals(consultaDoSupportClinic({ inicio: "2026-12-04T19:00:00Z", tipo: null, profissional: null, status: "Cancelado" }), null);
  assertEquals(consultaDoSupportClinic({ inicio: null, tipo: null, profissional: null, status: "Agendado" }), null);
});

Deno.test("lerRespostaCheckin exige formato e limita baloes", () => {
  assertEquals(lerRespostaCheckin(null), null);
  assertEquals(lerRespostaCheckin({ e_checkin: true, situacao: "chegada_confirmada", baloes: [], avisar_equipe: null }), null);
  const r = lerRespostaCheckin({ e_checkin: true, situacao: "xxx", baloes: ["a", "b", "c", "d", "e"], avisar_equipe: "" });
  assertEquals(r && r.situacao, "outro");
  assertEquals(r && r.baloes.length, 4);
  assertEquals(r && r.avisarEquipe, null);
  const n = lerRespostaCheckin({ e_checkin: false, situacao: "outro", baloes: [], avisar_equipe: null });
  assertEquals(n && n.eCheckin, false);
});

Deno.test("trava: nunca pede token, valor, 'nao sei' nem documento", () => {
  assertEquals(motivoBloqueioCheckin(["Pode me enviar o token aqui?"]), "pediu_token");
  assertEquals(motivoBloqueioCheckin(["Qual é o seu token?"]), "pediu_token");
  assertEquals(motivoBloqueioCheckin(["A consulta custa R$ 500"]), "valor");
  assertEquals(motivoBloqueioCheckin(["Não sei informar"]), "nao_sei");
  assertEquals(motivoBloqueioCheckin(["Me envie seu CPF, por favor"]), "dado_pessoal");
  assertEquals(motivoBloqueioCheckin(["Check-in feito! ✅", "Passe na recepção e informe o token do convênio que chegou no seu celular."]), null);
  assertEquals(motivoBloqueioCheckin(["Envie o token para mim"]), "pediu_token");
  assertEquals(motivoBloqueioCheckin(["Pode subir ao 2º andar, lá chamam pelo nome 😊"]), null);
});

Deno.test("saudacao pela hora local", () => {
  assertEquals(saudacaoDaHora(new Date("2026-12-04T12:00:00Z")), "Bom dia"); // 09h
  assertEquals(saudacaoDaHora(AGORA), "Boa tarde"); // 14h
  assertEquals(saudacaoDaHora(new Date("2026-12-04T22:00:00Z")), "Boa noite"); // 19h
});

Deno.test("prompt leva agenda, nome e regras-chave", () => {
  const p = montarPromptCheckin({ agora: AGORA, paciente: "Fabio", agenda: "HOJE: - 16:00 com Dr. X", historico: [] });
  assert(p.includes("Fabio"));
  assert(p.includes("16:00 com Dr. X"));
  assert(p.includes("2º andar"));
  assert(p.includes("PELO NOME"));
  assert(p.includes("Peça o token"));
  assert(p.includes("sexta-feira, 04/12"));
});
