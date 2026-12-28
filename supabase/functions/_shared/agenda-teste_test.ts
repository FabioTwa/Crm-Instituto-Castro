import { assert, assertEquals } from "jsr:@std/assert";
import {
  afirmaReservaSemReservar, agendaTesteLigadaPara, bloqueioDaBusca, buscarOpcoes, conferirDeNovoTeste, notaCpfs, chaveEspecialidade, chaveOperadora, conferirConvenioTeste, type Consulta, contextoPaciente,
  cpfValido, diaLocal, faixaDe, historicoInicial, lembreteDevido, lerComandoTeste, montarPromptAgenda, motivoBloqueioAgenda,
  notaInternaFalta, type Profissional, removerSecoes, retornoLiberadoEm, SECOES_SUBSTITUIDAS, slotsDoDia, textoLembrete,
  textoPosFalta, validarReserva,
} from "./agenda-teste.ts";
import { montarSystemPrompt } from "./ia-prompt.ts";

// 16/12/2026 14:00 em Sao Paulo (UTC-3), quarta-feira.
const AGORA = new Date("2026-12-16T17:00:00Z");
const TEL = "5511972663460";

const g = (dia_semana: number, inicio: string, fim: string) => ({ dia_semana, inicio, fim });
const PROFS: Profissional[] = [
  { id: "endo-helena", nome: "Dra. Helena Prado", especialidade: "Endocrinologia", minutos: 15, ativo: true, grade: [g(1, "08:00", "12:00"), g(3, "08:00", "12:00"), g(4, "14:00", "18:00")] },
  { id: "gastro-ricardo", nome: "Dr. Ricardo Alves", especialidade: "Gastroenterologia", minutos: 15, ativo: true, grade: [g(1, "08:00", "12:00"), g(2, "14:00", "18:00"), g(3, "08:00", "12:00"), g(4, "08:00", "12:00")] },
  { id: "nutri-beatriz", nome: "Dra. Beatriz Lima", especialidade: "Nutrição", minutos: 15, ativo: true, grade: [g(1, "09:00", "12:00"), g(2, "09:00", "12:00"), g(3, "09:00", "12:00"), g(4, "14:00", "18:00")] },
  { id: "psico-camila", nome: "Dra. Camila Souza", especialidade: "Psicologia", minutos: 15, ativo: true, grade: [g(2, "08:00", "12:00"), g(3, "08:00", "12:00"), g(4, "14:00", "17:00")] },
  { id: "gineco-paulo", nome: "Dr. Paulo Mendes", especialidade: "Ginecologia", minutos: 15, ativo: true, grade: [g(2, "08:00", "12:00"), g(4, "14:00", "18:00"), g(5, "08:00", "12:00")] },
];

function historico(): Consulta[] {
  return historicoInicial(AGORA, PROFS).map((c, i) => ({
    ...c, id: `h${i}`, telefone: TEL, criado_em: "2026-10-01T12:00:00Z", lembretes_enviados: [],
  }));
}

Deno.test("teste da agenda so liga para os numeros da lista", () => {
  const cfg = { agenda_teste_numeros: TEL };
  assert(agendaTesteLigadaPara(cfg, TEL));
  assert(agendaTesteLigadaPara(cfg, "11972663460"));
  assert(!agendaTesteLigadaPara(cfg, "5511950612475"));
  assert(!agendaTesteLigadaPara({}, TEL));
  assert(!agendaTesteLigadaPara({ agenda_teste_numeros: "" }, TEL));
});

Deno.test("faixa de horario comeca na meia hora", () => {
  assertEquals(faixaDe(10 * 60 + 45).rotulo, "10h30 às 11h30");
  assertEquals(faixaDe(10 * 60 + 30).rotulo, "10h30 às 11h30");
  assertEquals(faixaDe(10 * 60 + 15).rotulo, "9h30 às 10h30");
  assertEquals(faixaDe(14 * 60 + 30).rotulo, "14h30 às 15h30");
  assertEquals(faixaDe(8 * 60).rotulo, "7h30 às 8h30");
});

Deno.test("especialidade e operadora entendem os jeitos de escrever", () => {
  assertEquals(chaveEspecialidade("endócrino"), "endocrinologia");
  assertEquals(chaveEspecialidade("Gastro"), "gastroenterologia");
  assertEquals(chaveEspecialidade("nutricionista"), "nutricao");
  assertEquals(chaveEspecialidade("psicóloga"), "psicologia");
  assertEquals(chaveEspecialidade("ginecologista"), "ginecologia");
  assertEquals(chaveOperadora("Porto Seguro Saúde"), "porto");
  assertEquals(chaveOperadora("AMIL 400"), "amil");
  assertEquals(chaveOperadora("Sul América"), "sulamerica");
});

Deno.test("slots: respeitam grade, antecedencia de 2 h e consulta ja marcada", () => {
  // Quarta 16/12 14:00: Helena atende de manha na quarta, ja passou.
  assertEquals(slotsDoDia(PROFS[0], "2026-12-16", AGORA, []).length, 0);
  const qui = slotsDoDia(PROFS[0], "2026-12-17", AGORA, []);
  assert(qui.length > 0);
  assert(qui.every((s) => s.hora >= "14h" && s.hora < "18h"));
  const ocupada: Consulta = {
    ...historico()[0], id: "x", profissional_id: "endo-helena", inicio: qui[0].inicio, fim: qui[0].fim, status: "agendada",
  };
  const depois = slotsDoDia(PROFS[0], "2026-12-17", AGORA, [ocupada]);
  assert(!depois.some((s) => s.inicio === qui[0].inicio));
});

Deno.test("multi-medico: todas as especialidades no mesmo dia, em sequencia", () => {
  const r = buscarOpcoes({
    profissionais: PROFS, consultasAtivas: [], historico: [], especialidades: ["Endocrinologia", "Nutrição"],
    turno: "qualquer", tipo: "primeira", agora: AGORA,
  });
  assert(r.ok);
  assert(r.opcoes.length > 0);
  for (const o of r.opcoes) {
    assertEquals(o.itens.length, 2);
    assertEquals(new Set(o.itens.map((i) => diaLocal(new Date(i.inicio)))).size, 1);
    assert(Date.parse(o.itens[1].inicio) >= Date.parse(o.itens[0].fim));
    assert(Date.parse(o.itens[1].inicio) - Date.parse(o.itens[0].fim) <= 60 * 60000);
    assertEquals(new Set(o.itens.map((i) => chaveEspecialidade(i.especialidade))), new Set(["endocrinologia", "nutricao"]));
  }
  // dias diferentes entre as opcoes
  assertEquals(new Set(r.opcoes.map((o) => o.data)).size, r.opcoes.length);
});

Deno.test("especialidade sem agenda e devolvida como erro", () => {
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: [], especialidades: ["Neurologia"], turno: "qualquer", tipo: "primeira", agora: AGORA });
  assert(!r.ok);
  assertEquals(r.erro, "especialidade_sem_agenda");
});

Deno.test("retorno so a partir do 32o dia, salvo pedido do medico", () => {
  const h = historico();
  const lib = retornoLiberadoEm(h, "Endocrinologia")!;
  const realizada = h.find((c) => c.especialidade === "Endocrinologia")!;
  const diasDepois = Math.round((Date.parse(lib + "T12:00:00Z") - Date.parse(diaLocal(new Date(realizada.inicio)) + "T12:00:00Z")) / 86400000);
  assertEquals(diasDepois, 32);
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: h, especialidades: ["Endocrinologia"], turno: "qualquer", tipo: "retorno", agora: AGORA });
  assert(r.opcoes.length > 0);
  assert(r.opcoes.every((o) => o.data >= lib));
  const pedido = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: h, especialidades: ["Endocrinologia"], turno: "qualquer", tipo: "retorno", pedidoMedicoRetorno: true, agora: AGORA });
  assert(pedido.opcoes[0].data < lib);
  // A reserva tambem barra.
  const v = validarReserva({
    itens: [{ profissional_id: pedido.opcoes[0].itens[0].profissional_id, inicio: pedido.opcoes[0].itens[0].inicio }],
    profissionais: PROFS, consultasAtivas: [], historico: h, tipo: "retorno", agora: AGORA,
  });
  assertEquals(v.ok, false);
  if (!v.ok) assertEquals(v.erro, "retorno_antes_do_prazo");
});

Deno.test("medico de antes vem primeiro; preferido sem horario cai para os outros", () => {
  const h = historico();
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: h, especialidades: ["Gastroenterologia"], turno: "qualquer", tipo: "primeira", agora: AGORA });
  assertEquals(r.opcoes[0].itens[0].profissional_id, "gastro-ricardo");
  const pref = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: h, especialidades: ["Nutrição"], profissionalPreferido: "Beatriz", turno: "qualquer", tipo: "primeira", agora: AGORA });
  assert(pref.opcoes.every((o) => o.itens[0].profissional_id === "nutri-beatriz"));
});

Deno.test("opcao na mesma faixa da ultima falta traz o motivo", () => {
  const h = historico();
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: h, especialidades: ["Nutrição"], turno: "manha", tipo: "primeira", agora: AGORA });
  const naFaixa = r.opcoes.filter((o) => o.itens.some((i) => faixaDe(new Date(i.inicio).getUTCHours() * 60 - 180 + new Date(i.inicio).getUTCMinutes()).inicio === 630));
  for (const o of naFaixa) assertEquals(o.lembrete_falta?.motivo, "precisou levar o filho na escola");
  const foraDaFaixa = r.opcoes.filter((o) => !naFaixa.includes(o));
  for (const o of foraDaFaixa) assertEquals(o.lembrete_falta, null);
});

Deno.test("ginecologia oferece gastro ou endocrino no mesmo dia", () => {
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: [], especialidades: ["Ginecologia"], turno: "qualquer", tipo: "primeira", agora: AGORA });
  const comOferta = r.opcoes.filter((o) => o.outras_no_dia.length);
  assert(comOferta.length > 0);
  for (const o of comOferta) {
    for (const x of o.outras_no_dia) {
      assert(["gastroenterologia", "endocrinologia"].includes(chaveEspecialidade(x.especialidade)));
      assertEquals(diaLocal(new Date(x.inicio)), o.data);
    }
  }
});

Deno.test("validarReserva: horario ocupado, fora da grade e antecedencia", () => {
  const r = buscarOpcoes({ profissionais: PROFS, consultasAtivas: [], historico: [], especialidades: ["Psicologia"], turno: "qualquer", tipo: "primeira", agora: AGORA });
  const it = r.opcoes[0].itens[0];
  const ok = validarReserva({ itens: [it], profissionais: PROFS, consultasAtivas: [], historico: [], tipo: "primeira", agora: AGORA });
  assert(ok.ok);
  const ocupada: Consulta = { ...historico()[0], id: "y", profissional_id: it.profissional_id, inicio: it.inicio, fim: it.fim, status: "agendada" };
  const oc = validarReserva({ itens: [it], profissionais: PROFS, consultasAtivas: [ocupada], historico: [], tipo: "primeira", agora: AGORA });
  assert(!oc.ok && oc.erro === "horario_ocupado");
  // Remarcacao: o horario antigo da propria consulta nao conta como ocupado.
  const rem = validarReserva({ itens: [it], profissionais: PROFS, consultasAtivas: [ocupada], historico: [], tipo: "primeira", ignorarConsultaId: "y", agora: AGORA });
  assert(rem.ok);
  const fora = validarReserva({ itens: [{ profissional_id: it.profissional_id, inicio: "2026-12-20T15:00:00Z" }], profissionais: PROFS, consultasAtivas: [], historico: [], tipo: "primeira", agora: AGORA });
  assert(!fora.ok && fora.erro === "fora_da_grade");
  const cedo = validarReserva({ itens: [{ profissional_id: it.profissional_id, inicio: "2026-12-16T17:30:00Z" }], profissionais: PROFS, consultasAtivas: [], historico: [], tipo: "primeira", agora: AGORA });
  assert(!cedo.ok && cedo.erro === "antecedencia");
});

Deno.test("convenio simulado cobre cada caso", () => {
  assertEquals(conferirConvenioTeste("Porto Seguro", "123456781").status, "ativo");
  assertEquals(conferirConvenioTeste("Amil", "123456780").status, "inativo");
  assertEquals(conferirConvenioTeste("Amil", "123456789").status, "portal_indisponivel");
  assertEquals(conferirConvenioTeste("Porto", "123").status, "dados_incompletos");
  assertEquals(conferirConvenioTeste("Bradesco Saúde", "123456781").status, "dados_incompletos");
  assertEquals(conferirConvenioTeste("Bradesco Saúde", "123456781", "Nacional Flex").status, "ativo");
  assert(!/equipe/.test(conferirConvenioTeste("Amil", "123456789").orientacao.replace("não diga que a equipe", "")));
  assertEquals(conferirDeNovoTeste("Amil").status, "ativo");
  assertEquals(conferirConvenioTeste("Unimed", "123456781").status, "nao_atendido");
  assertEquals(conferirConvenioTeste("Hapvida", "123456781").status, "nao_atendido");
});

Deno.test("CPF valido", () => {
  assert(cpfValido("529.982.247-25"));
  assert(!cpfValido("529.982.247-24"));
  assert(!cpfValido("111.111.111-11"));
  assert(!cpfValido("123"));
});

Deno.test("lembretes 48h, 24h e 3h: uma vez cada, so no horario e nao logo depois de marcar", () => {
  const base = { status: "agendada" as const, lembretes_enviados: [] as string[], criado_em: "2026-12-10T12:00:00Z" };
  // consulta sexta 18/12 10:00 local = 13:00Z
  const c = { ...base, inicio: "2026-12-18T13:00:00Z" };
  assertEquals(lembreteDevido(c, new Date("2026-12-16T13:30:00Z")), "48h"); // 47,5 h antes, 10h30 local
  assertEquals(lembreteDevido({ ...c, lembretes_enviados: ["48h"] }, new Date("2026-12-16T13:30:00Z")), null);
  assertEquals(lembreteDevido({ ...c, lembretes_enviados: ["48h"] }, new Date("2026-12-17T13:30:00Z")), "24h");
  assertEquals(lembreteDevido({ ...c, lembretes_enviados: ["48h", "24h"] }, new Date("2026-12-18T10:30:00Z")), "3h"); // 7h30 local
  // fora do horario (madrugada) nao manda
  assertEquals(lembreteDevido(c, new Date("2026-12-16T05:00:00Z")), null);
  // marcada a menos de 24 h da consulta: nao manda o de 24 h logo depois de confirmar
  assertEquals(lembreteDevido({ ...c, criado_em: "2026-12-17T14:00:00Z" }, new Date("2026-12-17T15:00:00Z")), null);
  // mas o de 3 h sai normalmente
  assertEquals(lembreteDevido({ ...c, criado_em: "2026-12-17T14:00:00Z" }, new Date("2026-12-18T10:30:00Z")), "3h");
  // desmarcada nao recebe
  assertEquals(lembreteDevido({ ...c, status: "desmarcada" as any }, new Date("2026-12-16T13:30:00Z")), null);
});

Deno.test("textos de lembrete e pos-falta", () => {
  const h = historico();
  const c = { ...h[0], inicio: "2026-12-18T13:00:00Z", fim: "2026-12-18T13:15:00Z", status: "agendada" as const };
  const l48 = textoLembrete("48h", "Fabio", [c]);
  assert(l48[0].includes("Fabio"));
  assert(l48.join(" ").includes("10h"));
  const dois = textoLembrete("24h", null, [c, { ...c, id: "z", especialidade: "Nutrição", inicio: "2026-12-18T13:15:00Z" }]);
  assert(dois[0].includes("Suas consultas"));
  const pf = textoPosFalta("Fabio", h[2]);
  assert(pf.join(" ").includes("Sentimos sua falta"));
  assert(!/multa|cobran/i.test(pf.join(" ")));
});

Deno.test("nota interna para o medico quando faltou na ultima", () => {
  const h = historico();
  const n = notaInternaFalta(h, AGORA);
  assert(n && n.includes("faltou em") && n.includes("filho") && !n.includes("última consulta"));
  const semFalta = h.filter((c) => c.status !== "faltou");
  assertEquals(notaInternaFalta(semFalta, AGORA), null);
});

Deno.test("trava final", () => {
  assertEquals(motivoBloqueioAgenda(["A consulta custa R$ 500,00."]), null);
  assertEquals(motivoBloqueioAgenda(["A consulta custa R$ 350,00."]), "valor");
  assertEquals(motivoBloqueioAgenda(["Use 2,5 mg por semana"]), "dose");
  assertEquals(motivoBloqueioAgenda(["Pelo que conta, você tem gastrite"]), "diagnostico");
  assertEquals(motivoBloqueioAgenda(["Não sei informar"]), "nao_sei");
  assertEquals(motivoBloqueioAgenda(["É uma agenda fictícia"]), "tecnico");
  assertEquals(motivoBloqueioAgenda(["Você tem horário na quinta às 10h?"]), null);
});

Deno.test("comandos do numero de teste", () => {
  assertEquals(lerComandoTeste("#teste reiniciar"), "reiniciar");
  assertEquals(lerComandoTeste("#Teste faltei"), "faltei");
  assertEquals(lerComandoTeste("#teste lembrete"), "lembrete");
  assertEquals(lerComandoTeste("#teste agenda"), "agenda");
  assertEquals(lerComandoTeste("#teste"), "ajuda");
  assertEquals(lerComandoTeste("quero marcar"), null);
});

Deno.test("prompt: tira as regras antigas de agendamento e traz a situacao do paciente", () => {
  const base = removerSecoes(montarSystemPrompt({ primeiroNome: "Fabio", funil: null, etapa: null, exemplos: [], agoraLocal: "quarta-feira, 16/12/2026 14:00", preAgendamento: null }), SECOES_SUBSTITUIDAS);
  assert(!base.includes("# Agendamento\n"));
  assert(!base.includes("# Dados pessoais (LGPD)"));
  assert(!base.includes("propor_agendamento"));
  assert(base.includes("# REGRAS OBRIGATÓRIAS"));
  const p = montarPromptAgenda({
    base, agora: AGORA, primeiroNome: "Fabio", contexto: contextoPaciente(historico(), AGORA),
    especialidades: ["Endocrinologia", "Nutrição"], ultimaBusca: null, convenioConferido: null,
  });
  assert(p.includes("AGENDAMENTO COMPLETO"));
  assert(p.includes("32º dia"));
  assert(p.includes("MÉDICOS COM QUEM JÁ PASSOU"));
  assert(p.includes("ÚLTIMA DESMARCAÇÃO"));
  assert(p.includes("faixa: 10h30 às 11h30"));
});

Deno.test("feriado nao tem horario", () => {
  // 25/12/2026 e sexta: Paulo atende sexta de manha, mas e Natal.
  assertEquals(slotsDoDia(PROFS[4], "2026-12-25", AGORA, []).length, 0);
  assert(slotsDoDia(PROFS[4], "2027-01-08", AGORA, []).length > 0);
});

Deno.test("busca so depois de particular ou convenio conferido", () => {
  assertEquals(bloqueioDaBusca("", [])?.erro, "pagamento_nao_informado");
  assertEquals(bloqueioDaBusca("particular", []), null);
  assertEquals(bloqueioDaBusca("Amil", [])?.erro, "convenio_nao_conferido");
  assertEquals(bloqueioDaBusca("Amil", [{ operadora: "amil", status: "inativo" }])?.erro, "convenio_nao_conferido");
  assertEquals(bloqueioDaBusca("Amil Saúde", [{ operadora: "amil", status: "ativo" }]), null);
});

Deno.test("CPF conferido na hora, sem repetir o numero", () => {
  const ruim = notaCpfs("Ricardo, 111.111.111-11")!;
  assert(ruim.includes("INVÁLIDO") && !ruim.includes("111.111"));
  assert(notaCpfs("meu cpf é 529.982.247-25")!.includes("válido"));
  assert(notaCpfs("52998224725")!.includes("final 25"));
  assertEquals(notaCpfs("quinta às 10h"), null);
});

Deno.test("trava: falar em reserva antes de gravar", () => {
  assert(afirmaReservaSemReservar(["Ótimo! Reservei essa opção na minha lista."], false));
  assert(afirmaReservaSemReservar(["Vou deixar o seu horário separado: terça às 8h."], false));
  assert(!afirmaReservaSemReservar(["Pronto, reservei sua consulta."], true));
  assert(!afirmaReservaSemReservar(["Assim que você confirmar, eu reservo."], false));
  assert(!afirmaReservaSemReservar(["Sua consulta está marcada para segunda."], false));
});

Deno.test("prompt: tira a regra antiga da central conferir o convenio depois", () => {
  const base = removerSecoes(montarSystemPrompt({ primeiroNome: null, funil: null, etapa: null, exemplos: [], agoraLocal: "quarta-feira, 16/12/2026 14:00", preAgendamento: null }), SECOES_SUBSTITUIDAS);
  assert(!/depois que o agendamento é concluído/.test(base));
  assert(!/verifica a elegibilidade do convênio depois do agendamento/.test(base));
});

// Agenda REAL (SQL 81): horarios livres vindos do Support Clinic.
Deno.test("agenda real: usa so os livres do Support Clinic e respeita a antecedencia", () => {
  const sonia: Profissional = {
    id: "sc-51747", nome: "Dra. Sonia", especialidade: "Nutrição", minutos: 20, ativo: true, grade: [],
    livres: [
      { inicio: "2026-12-16T17:20:00Z", fim: "2026-12-16T17:40:00Z" }, // 14h20, menos de 2 h: fora
      { inicio: "2026-12-17T12:20:00Z", fim: "2026-12-17T12:40:00Z" }, // quinta 9h20
      { inicio: "2026-12-17T12:40:00Z", fim: "2026-12-17T13:00:00Z" },
    ],
  };
  assertEquals(slotsDoDia(sonia, "2026-12-16", AGORA, []).length, 0);
  const s = slotsDoDia(sonia, "2026-12-17", AGORA, []);
  assertEquals(s.map((x) => x.hora), ["9h20", "9h40"]);
  const ok = validarReserva({ itens: [{ profissional_id: "sc-51747", inicio: "2026-12-17T12:40:00.000Z" }], profissionais: [sonia], consultasAtivas: [], historico: [], tipo: "primeira", agora: AGORA });
  assert(ok.ok);
  const fora = validarReserva({ itens: [{ profissional_id: "sc-51747", inicio: "2026-12-17T13:00:00.000Z" }], profissionais: [sonia], consultasAtivas: [], historico: [], tipo: "primeira", agora: AGORA });
  assert(!fora.ok && fora.erro === "horario_ocupado");
  const r = buscarOpcoes({ profissionais: [sonia], consultasAtivas: [], historico: [], especialidades: ["nutrição"], tipo: "primeira", agora: AGORA });
  assert(r.ok && r.opcoes.length >= 1 && r.opcoes[0].itens[0].hora === "9h20");
});
