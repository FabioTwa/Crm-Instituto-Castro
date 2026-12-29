// Agendamento completo pela Jully (TESTE, pedido do Fabio em 16/12/2026).
//
// Valida, SO no numero de teste, as exigencias da reuniao de 14/12/2026
// ("Pendencias da reuniao - Central de Atendimento"), itens 1 e 2:
//   - marcar no mesmo dia com mais de um medico (a Jully cruza as agendas);
//   - oferecer outra especialidade no mesmo dia;
//   - sugerir o medico com quem o paciente ja passou;
//   - conferir o convenio ANTES de oferecer horario;
//   - lembretes 48 h, 24 h e 3 h antes;
//   - retorno so a partir do 32o dia, salvo pedido do medico;
//   - faltas: perguntar e registrar o motivo, lembrar o motivo quando a nova
//     marcacao cai na mesma faixa de horario, comentar com leveza quem
//     desmarcou da ultima vez e deixar nota interna para o medico.
//
// FASE DE TESTE: so vale para os numeros de crm_ia_config.agenda_teste_numeros.
// Lista vazia (ou chave ausente) = desligado e a Jully segue como sempre.
// A agenda e FICTICIA (tabela ic_agt_profissionais, SQL 66) e a conferencia
// do convenio e SIMULADA (ainda nao ha robo nos portais). Nada vai para card,
// Support Clinic, grupo ou avisos do time.
//
// Regras puras (sem rede e sem banco), para poder testar. O fluxo (banco,
// IA e envio) fica em agenda-teste-fluxo.ts.
import { numerosTeste } from "./ia-teste.ts";
import { canonicoTelefone, soDigitos, telefonePlausivel } from "./telefone.ts";
import { dataLocal, partesNoFuso } from "./horario.ts";

export const ETAPA_AGENDA_TESTE = "agenda_teste";
export const CHAVES_AGENDA_TESTE = ["agenda_teste_numeros", "modelo", "persona_nome", "persona_ficha", "checkin_numeros_teste", "porto_ws_ligado", "amil_ws_ligado", "agenda_sc_real_numeros", "agenda_sc_nota", "agenda_sc_retomar", "agenda_sc_retomar_auto", "agenda_real_no_crm",
  "funil_automatico", "aviso_agendamento_whatsapp", "callcenter_whatsapp"];
// Mensagens seguidas: espera este tempo e responde tudo junto.
export const MS_AGRUPAR_AGENDA = 8000;
// Conversa enviada a IA.
export const DIAS_CONTEXTO_AGENDA = 7;
export const MAX_MENSAGENS_CONTEXTO = 40;
// Retorno so a partir do 32o dia depois da ultima consulta realizada na mesma
// especialidade (convenio nao paga retorno antes), salvo pedido do medico.
export const DIAS_RETORNO = 32;
// Nao oferece horario que comece em menos de 2 h.
export const ANTECEDENCIA_MIN = 120;
// Agenda real (Support Clinic, so no numero de teste): o robo grava na hora e
// confere o horario no proprio Support Clinic; basta folga para gravar (encaixe do dia).
export const ANTECEDENCIA_REAL_MIN = 45;
// Ate quantos dias para frente a Jully procura horario.
export const DIAS_BUSCA = 60;
// Maior intervalo entre duas consultas do mesmo dia (multi-medico).
export const INTERVALO_MAX_MIN = 60;
// Fração dos horarios da agenda ficticia que ja "estao ocupados" (deterministico).
export const TAXA_OCUPADA = 45;
// Lembretes so saem entre 7h e 21h (horario de Brasilia).
export const LEMBRETE_HORA_INICIO = 7;
export const LEMBRETE_HORA_FIM = 21;

// Agenda REAL no Support Clinic (SQL 81): numeros em crm_ia_config.agenda_sc_real_numeros.
// "*" = todos os pacientes (29/12/2026; so vale junto com agenda_real_no_crm,
// ver agendaNoCrm: sem o fluxo do CRM, "*" nao liga nada).
export function agendaRealParaTodos(cfg: Record<string, string>): boolean {
  return String(cfg.agenda_sc_real_numeros || "").trim() === "*";
}

export function agendaRealPara(cfg: Record<string, string>, telefone: string): boolean {
  const tel = canonicoTelefone(telefone);
  if (agendaRealParaTodos(cfg)) return cfg.agenda_real_no_crm === "true" && telefonePlausivel(tel);
  return numerosTeste(cfg.agenda_sc_real_numeros).some((n) => canonicoTelefone(n) === tel);
}

// Agenda real DENTRO do atendimento normal (SQL 84, decisao do Fabio 29/12/2026):
// o paciente vira card no CRM, a conversa aparece no CRM, as regras da Jully de
// sempre valem (equipe respondeu = Jully calada, urgencia, reclamacao no grupo) e
// quem responde e a Jully da agenda real. Desliga com agenda_real_no_crm = 'false'
// (volta o fluxo separado, so para os numeros de teste).
export function agendaNoCrm(cfg: Record<string, string>, telefone: string): boolean {
  return cfg.agenda_real_no_crm === "true" && agendaRealPara(cfg, telefone);
}

// Telefones que as rotinas da agenda (lembretes, novas tentativas, repescagem do
// convenio) atendem. null = todos (agenda real ligada para todos no CRM).
export function telefonesDaAgenda(cfg: Record<string, string>): string[] | null {
  if (agendaRealParaTodos(cfg) && cfg.agenda_real_no_crm === "true") return null;
  return [...new Set([...numerosTeste(cfg.agenda_teste_numeros), ...numerosTeste(cfg.agenda_sc_real_numeros)])];
}

export function agendaTesteLigadaPara(cfg: Record<string, string>, telefone: string): boolean {
  const lista = numerosTeste(cfg.agenda_teste_numeros);
  return lista.length > 0 && lista.includes(canonicoTelefone(telefone));
}

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export type GradeDia = { dia_semana: number; inicio: string; fim: string };
export type Profissional = {
  id: string;
  nome: string;
  especialidade: string;
  minutos: number;
  grade: GradeDia[];
  ativo: boolean;
  // Agenda REAL (SQL 81): horarios livres lidos do Support Clinic pela maquina.
  // Presente = substitui a grade e a ocupacao ficticia.
  livres?: { inicio: string; fim: string }[] | null;
  sc?: { profissional: number; sala: number; leito: number; procPrimeira: number; procRetorno: number } | null;
};

export const STATUS_ATIVOS = ["agendada", "confirmada"] as const;
export type StatusConsulta = "agendada" | "confirmada" | "realizada" | "faltou" | "desmarcada" | "cancelada";
export type TipoConsulta = "primeira" | "retorno";

export type Consulta = {
  id: string;
  telefone: string;
  profissional_id: string;
  profissional_nome: string;
  especialidade: string;
  inicio: string; // ISO
  fim: string; // ISO
  tipo: TipoConsulta;
  pagamento: string; // "particular" ou nome da operadora
  status: StatusConsulta;
  motivo_falta: string | null;
  motivo_desmarcou: string | null;
  pedido_medico_retorno: boolean;
  nota_interna: string | null;
  lembretes_enviados: string[];
  criado_em: string; // ISO
};

export type ItemHorario = {
  profissional_id: string;
  profissional: string;
  especialidade: string;
  inicio: string; // ISO
  fim: string; // ISO
  hora: string; // "10h30"
};

export type Opcao = {
  id: string; // "o1", "o2"...
  data: string; // YYYY-MM-DD local
  dia: string; // "quinta-feira, 18/12"
  itens: ItemHorario[];
  lembrete_falta: { data: string; motivo: string; faixa: string } | null;
  outras_no_dia: ItemHorario[];
};

// ---------------------------------------------------------------------------
// Datas e textos
// ---------------------------------------------------------------------------

const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

function ymd(a: number, m: number, d: number): string {
  return `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function diaLocal(d: Date): string {
  const p = partesNoFuso(d);
  return ymd(p.ano, p.mes, p.dia);
}

// Soma dias a uma data local "YYYY-MM-DD".
export function somarDias(dia: string, n: number): string {
  const [a, m, d] = dia.split("-").map(Number);
  const x = new Date(Date.UTC(a, m - 1, d + n, 12));
  return ymd(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
}

export function diaSemana(dia: string): number {
  const [a, m, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d, 12)).getUTCDay();
}

export function diaLegivel(dia: string): string {
  const [, m, d] = dia.split("-").map(Number);
  return `${DIAS[diaSemana(dia)]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

export function dataCurta(dia: string): string {
  const [, m, d] = dia.split("-").map(Number);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

// 600 -> "10h"; 630 -> "10h30"
export function horaDeMinutos(min: number): string {
  const h = Math.floor(min / 60), mi = min % 60;
  return mi ? `${h}h${String(mi).padStart(2, "0")}` : `${h}h`;
}

export function minutosDoDia(d: Date): number {
  const p = partesNoFuso(d);
  return p.hora * 60 + p.minuto;
}

export function horaLegivel(iso: string): string {
  return horaDeMinutos(minutosDoDia(new Date(iso)));
}

function hhmm(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

// Faixa de horario usada nas faltas (blocos de 1 h que comecam na meia hora,
// como o Instituto fala: "10h30 às 11h30", "14h30 às 15h30").
export function faixaDe(min: number): { inicio: number; rotulo: string } {
  const k = Math.floor((min - 30) / 60);
  const inicio = 30 + 60 * k;
  return { inicio, rotulo: `${horaDeMinutos(inicio)} às ${horaDeMinutos(inicio + 60)}` };
}

export function semAcento(s: string): string {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
}

// Nome da especialidade -> chave comparavel.
export function chaveEspecialidade(s: string): string {
  const t = semAcento(s);
  if (/endocrin|endocrino/.test(t)) return "endocrinologia";
  if (/gastro|aparelho digestivo clin/.test(t)) return "gastroenterologia";
  if (/psicolog|psicologa|psicologo/.test(t)) return "psicologia";
  if (/nutric|nutricion/.test(t)) return "nutricao";
  if (/nutrolog/.test(t)) return "nutrologia";
  if (/ginecolog|gineco/.test(t)) return "ginecologia";
  if (/cirurg|bariatr|vesicula|hernia/.test(t)) return "cirurgia";
  if (/proctolog/.test(t)) return "proctologia";
  return t;
}

// Ofertas de outra especialidade no mesmo dia (reuniao 14/12: quem vem na
// ginecologia recebe a oferta de gastro ou endocrino).
export const OFERTA_MESMO_DIA: Record<string, string[]> = {
  ginecologia: ["gastroenterologia", "endocrinologia"],
  endocrinologia: ["nutricao", "gastroenterologia"],
  gastroenterologia: ["nutricao", "endocrinologia"],
  nutricao: ["endocrinologia", "psicologia"],
  psicologia: ["nutricao"],
  cirurgia: ["nutricao", "psicologia"],
};

// ---------------------------------------------------------------------------
// Agenda ficticia
// ---------------------------------------------------------------------------

// Hash simples e estavel (FNV-1a) para a agenda ficticia ter horarios "ja
// ocupados" sempre iguais, sem gravar nada.
export function hashTexto(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function ocupadoFicticio(profId: string, dia: string, min: number, taxa = TAXA_OCUPADA): boolean {
  return hashTexto(`${profId}|${dia}|${min}`) % 100 < taxa;
}

function sobrepoe(aIni: number, aFim: number, bIni: number, bFim: number): boolean {
  return aIni < bFim && bIni < aFim;
}

// Feriados em que a clinica nao abre (nacionais e de Sao Paulo, 2026-2027).
export const FERIADOS = new Set([
  "2026-12-25", "2027-01-01", "2027-01-25", "2027-02-08", "2027-02-09", "2027-03-26", "2027-04-21",
  "2027-05-01", "2027-05-27", "2027-07-09", "2027-09-07", "2027-10-12", "2027-11-02", "2027-11-15",
  "2027-11-20", "2027-12-25",
]);

// Horarios livres de um profissional num dia local.
export function slotsDoDia(
  prof: Profissional,
  dia: string,
  agora: Date,
  consultasAtivas: readonly Consulta[],
): ItemHorario[] {
  if (!prof.ativo || FERIADOS.has(dia)) return [];
  if (prof.livres) return slotsReais(prof, dia, agora, consultasAtivas);
  const dow = diaSemana(dia);
  const [a, m, d] = dia.split("-").map(Number);
  const passo = Math.max(10, Math.min(120, Math.floor(prof.minutos || 15)));
  const limite = agora.getTime() + ANTECEDENCIA_MIN * 60000;
  const doProf = consultasAtivas.filter((c) => c.profissional_id === prof.id && (STATUS_ATIVOS as readonly string[]).includes(c.status));
  const out: ItemHorario[] = [];
  for (const g of prof.grade || []) {
    if (Number(g.dia_semana) !== dow) continue;
    const ini = hhmm(g.inicio), fim = hhmm(g.fim);
    if (ini === null || fim === null) continue;
    for (let t = ini; t + passo <= fim; t += passo) {
      const inicio = dataLocal(a, m, d, Math.floor(t / 60), t % 60);
      if (inicio.getTime() < limite) continue;
      if (ocupadoFicticio(prof.id, dia, t)) continue;
      const fimD = new Date(inicio.getTime() + passo * 60000);
      if (doProf.some((c) => sobrepoe(inicio.getTime(), fimD.getTime(), Date.parse(c.inicio), Date.parse(c.fim)))) continue;
      out.push({
        profissional_id: prof.id,
        profissional: prof.nome,
        especialidade: prof.especialidade,
        inicio: inicio.toISOString(),
        fim: fimD.toISOString(),
        hora: horaDeMinutos(t),
      });
    }
  }
  return out.sort((x, y) => x.inicio.localeCompare(y.inicio));
}

// Horarios livres REAIS (Support Clinic) de um profissional num dia local.
function slotsReais(prof: Profissional, dia: string, agora: Date, consultasAtivas: readonly Consulta[]): ItemHorario[] {
  const limite = agora.getTime() + ANTECEDENCIA_REAL_MIN * 60000;
  const doProf = consultasAtivas.filter((c) => c.profissional_id === prof.id && (STATUS_ATIVOS as readonly string[]).includes(c.status));
  const out: ItemHorario[] = [];
  for (const l of prof.livres || []) {
    const ini = new Date(l.inicio), fim = new Date(l.fim);
    if (Number.isNaN(ini.getTime()) || Number.isNaN(fim.getTime()) || diaLocal(ini) !== dia) continue;
    if (ini.getTime() < limite) continue;
    if (doProf.some((c) => sobrepoe(ini.getTime(), fim.getTime(), Date.parse(c.inicio), Date.parse(c.fim)))) continue;
    out.push({
      profissional_id: prof.id, profissional: prof.nome, especialidade: prof.especialidade,
      inicio: ini.toISOString(), fim: fim.toISOString(), hora: horaDeMinutos(minutosDoDia(ini)),
    });
  }
  return out.sort((x, y) => x.inicio.localeCompare(y.inicio));
}

// ---------------------------------------------------------------------------
// Historico do paciente
// ---------------------------------------------------------------------------

export function ordenarPorInicio(cs: readonly Consulta[]): Consulta[] {
  return [...cs].sort((a, b) => a.inicio.localeCompare(b.inicio));
}

// Ultima consulta realizada na especialidade (para retorno e "medico de antes").
export function ultimaRealizada(historico: readonly Consulta[], especialidade: string): Consulta | null {
  const k = chaveEspecialidade(especialidade);
  const r = ordenarPorInicio(historico).filter((c) => c.status === "realizada" && chaveEspecialidade(c.especialidade) === k);
  return r.length ? r[r.length - 1] : null;
}

// Primeiro dia (local) em que o retorno pode ser marcado: ultima realizada + 32 dias.
export function retornoLiberadoEm(historico: readonly Consulta[], especialidade: string): string | null {
  const u = ultimaRealizada(historico, especialidade);
  return u ? somarDias(diaLocal(new Date(u.inicio)), DIAS_RETORNO) : null;
}

export function ultimaFaltaComMotivo(historico: readonly Consulta[]): Consulta | null {
  const r = ordenarPorInicio(historico).filter((c) => c.status === "faltou" && c.motivo_falta);
  return r.length ? r[r.length - 1] : null;
}

export function ultimaDesmarcada(historico: readonly Consulta[]): Consulta | null {
  const r = ordenarPorInicio(historico).filter((c) => c.status === "desmarcada");
  return r.length ? r[r.length - 1] : null;
}

// Falta ainda sem motivo registrado (a Jully pergunta com leveza).
export function faltaSemMotivo(historico: readonly Consulta[]): Consulta | null {
  const r = ordenarPorInicio(historico).filter((c) => c.status === "faltou" && !c.motivo_falta);
  return r.length ? r[r.length - 1] : null;
}

// Medicos com quem ja passou (consulta realizada), mais recente primeiro.
export function medicosDeAntes(historico: readonly Consulta[]): { profissional_id: string; profissional: string; especialidade: string; ultima: string }[] {
  const vistos = new Map<string, { profissional_id: string; profissional: string; especialidade: string; ultima: string }>();
  for (const c of ordenarPorInicio(historico).reverse()) {
    if (c.status !== "realizada" || vistos.has(c.profissional_id)) continue;
    vistos.set(c.profissional_id, { profissional_id: c.profissional_id, profissional: c.profissional_nome, especialidade: c.especialidade, ultima: diaLocal(new Date(c.inicio)) });
  }
  return [...vistos.values()];
}

// Nota interna para o medico (reuniao 14/12): o paciente faltou na ultima vez.
export function notaInternaFalta(historico: readonly Consulta[], agora: Date): string | null {
  const passadas = ordenarPorInicio(historico).filter((c) =>
    Date.parse(c.inicio) < agora.getTime() && ["realizada", "faltou"].includes(c.status)
  );
  const u = passadas[passadas.length - 1];
  if (!u || u.status !== "faltou") return null;
  const motivo = u.motivo_falta ? `, motivo informado: ${u.motivo_falta}` : ", motivo não informado";
  return `Paciente faltou em ${dataCurta(diaLocal(new Date(u.inicio)))} (${u.especialidade} com ${u.profissional_nome}${motivo}).`;
}

// ---------------------------------------------------------------------------
// Busca de horarios
// ---------------------------------------------------------------------------

export type Turno = "manha" | "tarde" | "qualquer";

export type ArgsBusca = {
  profissionais: readonly Profissional[];
  consultasAtivas: readonly Consulta[]; // todas as ativas da agenda de teste
  historico: readonly Consulta[]; // do paciente
  especialidades: readonly string[];
  profissionalPreferido?: string | null;
  turno?: Turno;
  aPartirDe?: string | null; // YYYY-MM-DD
  tipo: TipoConsulta;
  pedidoMedicoRetorno?: boolean;
  agora: Date;
};

export type ResultadoBusca = {
  ok: boolean;
  erro?: string;
  opcoes: Opcao[];
  especialidades_sem_profissional: string[];
  retorno: { especialidade: string; liberado_em: string | null; regra: string }[];
  preferido_sem_horario: boolean;
  primeiro_dia_buscado: string;
};

function noTurno(iso: string, turno: Turno): boolean {
  if (turno === "qualquer") return true;
  const min = minutosDoDia(new Date(iso));
  return turno === "manha" ? min < 12 * 60 : min >= 12 * 60;
}

function permutacoes<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [xs.slice()];
  const out: T[][] = [];
  xs.forEach((x, i) => {
    for (const p of permutacoes([...xs.slice(0, i), ...xs.slice(i + 1)])) out.push([x, ...p]);
  });
  return out;
}

function nomeCasa(nome: string, busca: string): boolean {
  const n = semAcento(nome).replace(/^(dra?|doutora?)\.?\s+/, "");
  const b = semAcento(busca).replace(/^(dra?|doutora?)\.?\s+/, "");
  return !!b && (n.includes(b) || b.includes(n.split(/\s+/)[0]));
}

// Encadeia uma consulta por especialidade no mesmo dia, sem sobrepor e com no
// maximo INTERVALO_MAX_MIN entre uma e outra. Tenta todas as ordens.
function cadeiaNoDia(slotsPorEsp: ItemHorario[][], turno: Turno): ItemHorario[] | null {
  let melhor: ItemHorario[] | null = null;
  for (const ordem of permutacoes(slotsPorEsp.map((_, i) => i))) {
    const primeiros = slotsPorEsp[ordem[0]].filter((s) => noTurno(s.inicio, turno));
    for (const s1 of primeiros) {
      const cadeia = [s1];
      let ok = true;
      for (let k = 1; k < ordem.length; k++) {
        const ant = cadeia[cadeia.length - 1];
        const fimAnt = Date.parse(ant.fim);
        const prox = slotsPorEsp[ordem[k]].find((s) => {
          const ini = Date.parse(s.inicio);
          return ini >= fimAnt && ini - fimAnt <= INTERVALO_MAX_MIN * 60000;
        });
        if (!prox) {
          ok = false;
          break;
        }
        cadeia.push(prox);
      }
      if (ok) {
        if (!melhor || cadeia[0].inicio < melhor[0].inicio) melhor = cadeia;
        break;
      }
    }
  }
  return melhor;
}

export function buscarOpcoes(args: ArgsBusca): ResultadoBusca {
  const turno: Turno = args.turno === "manha" || args.turno === "tarde" ? args.turno : "qualquer";
  const hoje = diaLocal(args.agora);
  const especs = [...new Set((args.especialidades || []).map(chaveEspecialidade).filter(Boolean))].slice(0, 4);
  const vazio = (erro: string): ResultadoBusca => ({
    ok: false, erro, opcoes: [], especialidades_sem_profissional: [], retorno: [], preferido_sem_horario: false, primeiro_dia_buscado: hoje,
  });
  if (!especs.length) return vazio("informe_especialidade");

  const ativos = args.profissionais.filter((p) => p.ativo);
  const porEsp = new Map<string, Profissional[]>();
  const semProf: string[] = [];
  for (const e of especs) {
    const ps = ativos.filter((p) => chaveEspecialidade(p.especialidade) === e);
    if (!ps.length) semProf.push(e);
    porEsp.set(e, ps);
  }
  if (semProf.length) {
    return { ...vazio("especialidade_sem_agenda"), especialidades_sem_profissional: semProf };
  }

  // Retorno: a partir do 32o dia da ultima consulta realizada (salvo pedido medico).
  let inicioBusca = args.aPartirDe && /^\d{4}-\d{2}-\d{2}$/.test(args.aPartirDe) && args.aPartirDe > hoje ? args.aPartirDe : hoje;
  const retorno: ResultadoBusca["retorno"] = [];
  if (args.tipo === "retorno") {
    for (const e of especs) {
      const lib = retornoLiberadoEm(args.historico, e);
      if (args.pedidoMedicoRetorno) {
        retorno.push({ especialidade: e, liberado_em: null, regra: "pedido_do_medico" });
      } else if (lib) {
        retorno.push({ especialidade: e, liberado_em: lib, regra: `a_partir_do_${DIAS_RETORNO}o_dia` });
        if (lib > inicioBusca) inicioBusca = lib;
      } else {
        retorno.push({ especialidade: e, liberado_em: null, regra: "sem_consulta_anterior_vira_primeira" });
      }
    }
  }

  // Medico preferido (pedido do paciente) ou, sem pedido, o de antes primeiro.
  const pref = String(args.profissionalPreferido || "").trim();
  const ordenar = (e: string, ps: Profissional[]): Profissional[] => {
    const antes = ultimaRealizada(args.historico, e);
    return [...ps].sort((a, b) => Number(b.id === antes?.profissional_id) - Number(a.id === antes?.profissional_id));
  };

  const tentar = (usarPref: boolean): Opcao[] => {
    const opcoes: Opcao[] = [];
    const falta = ultimaFaltaComMotivo(args.historico);
    const faixaFalta = falta ? faixaDe(minutosDoDia(new Date(falta.inicio))) : null;
    let diasComOpcao = 0;
    for (let i = 0; i <= DIAS_BUSCA && opcoes.length < 3; i++) {
      const dia = somarDias(inicioBusca, i);
      const dow = diaSemana(dia);
      if (dow === 0 || dow === 6) continue;
      const slotsPorEsp: ItemHorario[][] = [];
      let algumVazio = false;
      for (const e of especs) {
        let ps = ordenar(e, porEsp.get(e) || []);
        if (usarPref && pref) {
          const casados = ps.filter((p) => nomeCasa(p.nome, pref));
          if (casados.length) ps = casados;
        }
        // Horarios de todos os profissionais da especialidade, o de antes primeiro.
        const slots = ps.flatMap((p) => slotsDoDia(p, dia, args.agora, args.consultasAtivas));
        if (!slots.length) {
          algumVazio = true;
          break;
        }
        slotsPorEsp.push(slots.sort((x, y) => x.inicio.localeCompare(y.inicio)));
      }
      if (algumVazio) continue;

      const novas: ItemHorario[][] = [];
      if (especs.length === 1) {
        const doTurno = slotsPorEsp[0].filter((s) => noTurno(s.inicio, turno));
        if (doTurno.length) {
          novas.push([doTurno[0]]);
          // Segunda opcao no mesmo dia, pelo menos 1h30 depois da primeira.
          const outra = doTurno.find((s) => Date.parse(s.inicio) - Date.parse(doTurno[0].inicio) >= 90 * 60000);
          if (outra && diasComOpcao === 0) novas.push([outra]);
        }
      } else {
        const c = cadeiaNoDia(slotsPorEsp, turno);
        if (c) novas.push(c);
      }
      if (!novas.length) continue;
      diasComOpcao++;
      for (const itens of novas) {
        if (opcoes.length >= 3) break;
        const ordenados = [...itens].sort((x, y) => x.inicio.localeCompare(y.inicio));
        const faixa = faixaDe(minutosDoDia(new Date(ordenados[0].inicio)));
        const mesmaFaixa = !!(falta && faixaFalta && ordenados.some((it) => faixaDe(minutosDoDia(new Date(it.inicio))).inicio === faixaFalta.inicio));
        opcoes.push({
          id: `o${opcoes.length + 1}`,
          data: dia,
          dia: diaLegivel(dia),
          itens: ordenados,
          lembrete_falta: mesmaFaixa && falta
            ? { data: dataCurta(diaLocal(new Date(falta.inicio))), motivo: String(falta.motivo_falta), faixa: faixa.rotulo }
            : null,
          outras_no_dia: outrasNoDia({ ...args, especialidades: especs }, dia, ordenados),
        });
      }
    }
    return opcoes;
  };

  let opcoes = tentar(true);
  let preferidoSemHorario = false;
  if (!opcoes.length && pref) {
    opcoes = tentar(false);
    preferidoSemHorario = opcoes.length > 0;
  }
  return {
    ok: true,
    opcoes,
    especialidades_sem_profissional: [],
    retorno,
    preferido_sem_horario: preferidoSemHorario,
    primeiro_dia_buscado: inicioBusca,
  };
}

// Outra especialidade que encaixa no mesmo dia, logo antes ou logo depois.
export function outrasNoDia(args: ArgsBusca, dia: string, itens: readonly ItemHorario[]): ItemHorario[] {
  const pedidas = new Set(args.especialidades.map(chaveEspecialidade));
  const candidatas: string[] = [];
  for (const e of pedidas) for (const o of OFERTA_MESMO_DIA[e] || []) if (!pedidas.has(o) && !candidatas.includes(o)) candidatas.push(o);
  if (!candidatas.length || !itens.length) return [];
  const iniT = Date.parse(itens[0].inicio);
  const fimT = Date.parse(itens[itens.length - 1].fim);
  const out: ItemHorario[] = [];
  for (const e of candidatas) {
    const ps = args.profissionais.filter((p) => p.ativo && chaveEspecialidade(p.especialidade) === e);
    const slots = ps.flatMap((p) => slotsDoDia(p, dia, args.agora, args.consultasAtivas));
    const depois = slots.filter((s) => Date.parse(s.inicio) >= fimT && Date.parse(s.inicio) - fimT <= INTERVALO_MAX_MIN * 60000)
      .sort((x, y) => x.inicio.localeCompare(y.inicio))[0];
    const antes = slots.filter((s) => Date.parse(s.fim) <= iniT && iniT - Date.parse(s.fim) <= INTERVALO_MAX_MIN * 60000)
      .sort((x, y) => y.inicio.localeCompare(x.inicio))[0];
    const s = depois || antes;
    if (s) out.push(s);
    if (out.length >= 2) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Validacao da reserva (o servidor confere tudo de novo; a IA nao decide)
// ---------------------------------------------------------------------------

export type ErroReserva =
  | "sem_itens"
  | "profissional_invalido"
  | "horario_invalido"
  | "fora_da_grade"
  | "horario_ocupado"
  | "antecedencia"
  | "retorno_antes_do_prazo"
  | "itens_sobrepostos";

export function validarReserva(args: {
  itens: readonly { profissional_id: string; inicio: string }[];
  profissionais: readonly Profissional[];
  consultasAtivas: readonly Consulta[];
  historico: readonly Consulta[];
  tipo: TipoConsulta;
  pedidoMedicoRetorno?: boolean;
  ignorarConsultaId?: string | null; // remarcacao: o horario antigo nao conta como ocupado
  agora: Date;
}): { ok: true; itens: ItemHorario[] } | { ok: false; erro: ErroReserva; detalhe?: string } {
  if (!args.itens.length || args.itens.length > 4) return { ok: false, erro: "sem_itens" };
  const ativas = args.consultasAtivas.filter((c) => c.id !== args.ignorarConsultaId);
  const out: ItemHorario[] = [];
  for (const it of args.itens) {
    const prof = args.profissionais.find((p) => p.id === it.profissional_id && p.ativo);
    if (!prof) return { ok: false, erro: "profissional_invalido", detalhe: it.profissional_id };
    const ini = new Date(it.inicio);
    if (Number.isNaN(ini.getTime())) return { ok: false, erro: "horario_invalido", detalhe: it.inicio };
    if (ini.getTime() < args.agora.getTime() + (prof.livres ? ANTECEDENCIA_REAL_MIN : ANTECEDENCIA_MIN) * 60000) return { ok: false, erro: "antecedencia" };
    const dia = diaLocal(ini);
    const min = minutosDoDia(ini);
    // Esta dentro da grade e no passo do profissional?
    const daGrade = slotsDoDia(prof, dia, args.agora, [])
      .find((s) => s.inicio === ini.toISOString());
    const naGrade = prof.livres ? true : (prof.grade || []).some((g) => {
      const a = hhmm(g.inicio), b = hhmm(g.fim);
      return Number(g.dia_semana) === diaSemana(dia) && a !== null && b !== null && min >= a && min + prof.minutos <= b && (min - a) % prof.minutos === 0;
    });
    if (!naGrade) return { ok: false, erro: "fora_da_grade" };
    if (!daGrade) return { ok: false, erro: "horario_ocupado" };
    const livre = slotsDoDia(prof, dia, args.agora, ativas).some((s) => s.inicio === ini.toISOString());
    if (!livre) return { ok: false, erro: "horario_ocupado" };
    if (args.tipo === "retorno" && !args.pedidoMedicoRetorno) {
      const lib = retornoLiberadoEm(args.historico, prof.especialidade);
      if (lib && dia < lib) return { ok: false, erro: "retorno_antes_do_prazo", detalhe: lib };
    }
    out.push(daGrade);
  }
  const ord = [...out].sort((a, b) => a.inicio.localeCompare(b.inicio));
  for (let i = 1; i < ord.length; i++) {
    if (Date.parse(ord[i].inicio) < Date.parse(ord[i - 1].fim)) return { ok: false, erro: "itens_sobrepostos" };
  }
  return { ok: true, itens: ord };
}

// ---------------------------------------------------------------------------
// Convenio (SIMULADO no teste; Porto real pelo webservice quando
// crm_ia_config.porto_ws_ligado = true, ver porto-ws.ts / SQL 80)
// ---------------------------------------------------------------------------

export type StatusConvenio =
  | "ativo" // robo conferiu: plano ativo e atendido aqui
  | "inativo" // robo conferiu: plano inativo ou sem cobertura aqui
  | "portal_indisponivel" // robo nao conseguiu conferir
  | "dados_incompletos" // falta a carteirinha
  | "nao_atendido"; // operadora fora da lista (ou nao atende consulta)

export type ResultadoConvenio = { status: StatusConvenio; operadora: string; orientacao: string };

export function chaveOperadora(s: string): string {
  const t = semAcento(s);
  if (/porto|portomed|itau/.test(t)) return "porto";
  if (/amil/.test(t)) return "amil";
  if (/bradesco/.test(t)) return "bradesco";
  if (/sul\s*america|sulamerica/.test(t)) return "sulamerica";
  if (/allianz/.test(t)) return "allianz";
  if (/mediservice/.test(t)) return "mediservice";
  if (/notre|intermedica|gndi/.test(t)) return "notredame";
  if (/unimed|cnu|central nacional/.test(t)) return "unimed";
  if (/particular|sem convenio|nao tenho convenio/.test(t)) return "particular";
  return t;
}

const ROBO = new Set(["porto", "amil"]);
const PLANILHA_CONSULTA = new Set(["bradesco", "sulamerica", "allianz", "mediservice", "notredame"]);

// Regras da simulacao (para o Fabio testar cada caso):
//   carteirinha com menos de 6 digitos -> dados_incompletos
//   termina em 0 -> inativo; termina em 9 -> portal_indisponivel; outro -> ativo
export function conferirConvenioTeste(operadora: string, carteirinha: string, plano: string | null = null): ResultadoConvenio {
  const op = chaveOperadora(operadora);
  const dig = soDigitos(carteirinha || "");
  if (op === "particular") return { status: "ativo", operadora: "particular", orientacao: "Particular: siga para os horários." };
  if (ROBO.has(op)) {
    if (dig.length < 6) return { status: "dados_incompletos", operadora: op, orientacao: "Peça o número da carteirinha (só os números)." };
    const ult = dig[dig.length - 1];
    if (ult === "0") {
      return { status: "inativo", operadora: op, orientacao: "O portal mostrou o plano inativo ou sem cobertura para consulta aqui. Explique com cuidado e ofereça a consulta particular. Não diga que o paciente deve dinheiro nem dê detalhes do plano." };
    }
    if (ult === "9") {
      return { status: "portal_indisponivel", operadora: op, orientacao: "O portal da operadora não respondeu agora. Diga que não conseguiu confirmar o plano neste momento, que VOCÊ vai conferir de novo em alguns minutos e volta aqui com os horários. Não ofereça horário pelo convênio antes disso e não diga que a equipe vai conferir ou retornar. Se ela preferir não esperar, pode marcar como particular." };
    }
    return { status: "ativo", operadora: op, orientacao: "Plano ativo e atendido aqui. Diga 'seu plano está ativo e é atendido aqui' (nunca 'está coberto') e siga para os horários." };
  }
  if (PLANILHA_CONSULTA.has(op)) {
    // Operadoras da planilha do Instituto: a Jully confere pelo plano (no
    // teste, qualquer plano informado conta como aceito).
    if (!String(plano || "").trim()) {
      return { status: "dados_incompletos", operadora: op, orientacao: "Peça o nome do plano (vem escrito na carteirinha ou no app da operadora) e chame conferir_convenio de novo com o plano." };
    }
    return { status: "ativo", operadora: op, orientacao: "Plano aceito pela lista do Instituto. Diga 'seu plano é atendido aqui' (nunca 'está coberto') e siga para os horários." };
  }
  if (op === "unimed") {
    return { status: "nao_atendido", operadora: op, orientacao: "Por este convênio o Instituto atende só a cirurgia bariátrica; consultas não. Ofereça a consulta particular." };
  }
  return { status: "nao_atendido", operadora: op, orientacao: "Convênio fora da lista do Instituto. Ofereça a consulta particular, sem dizer que o convênio é atendido." };
}

// Nova conferencia depois de portal_indisponivel (teste: o portal "voltou").
export function conferirDeNovoTeste(operadora: string): ResultadoConvenio {
  const op = chaveOperadora(operadora);
  return { status: "ativo", operadora: op, orientacao: "Na nova conferência o plano apareceu ativo e atendido aqui." };
}

// buscar_horarios so roda depois de saber particular ou convenio, e convenio
// so depois de conferido "ativo" nesta conversa.
export function bloqueioDaBusca(
  pagamento: unknown,
  convenios: readonly { operadora: string; status: string }[],
): { erro: string; orientacao: string } | null {
  const p = String(pagamento ?? "").trim();
  if (!p) return { erro: "pagamento_nao_informado", orientacao: "Antes de buscar horários, pergunte se a consulta é particular ou pelo convênio." };
  const op = chaveOperadora(p);
  if (op === "particular") return null;
  if (convenios.some((c) => c.operadora === op && c.status === "ativo")) return null;
  return { erro: "convenio_nao_conferido", orientacao: "Confira o convênio com conferir_convenio antes de mostrar qualquer horário pelo convênio." };
}

// CPFs que a pessoa mandou nas ultimas mensagens: confere na hora (o texto da
// nota nunca repete o CPF inteiro).
export function notaCpfs(texto: string): string | null {
  const achados = [...String(texto || "").matchAll(/(?<!\d)(\d{3}\.?\d{3}\.?\d{3}-?\d{2})(?!\d)/g)].map((m) => soDigitos(m[1]));
  if (!achados.length) return null;
  return achados
    .map((d) => cpfValido(d)
      ? `CPF informado (final ${d.slice(-2)}): válido.`
      : `CPF informado (final ${d.slice(-2)}): INVÁLIDO. Diga com gentileza que o CPF não confere e peça de novo; não diga que recebeu ou anotou.`)
    .join(" ");
}

export function cpfValido(cpf: string): boolean {
  const d = soDigitos(cpf || "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const calc = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

// ---------------------------------------------------------------------------
// Lembretes 48 h / 24 h / 3 h
// ---------------------------------------------------------------------------

export const LEMBRETES = [
  { chave: "48h", horas: 48 },
  { chave: "24h", horas: 24 },
  { chave: "3h", horas: 3 },
] as const;
export type ChaveLembrete = typeof LEMBRETES[number]["chave"];

// Qual lembrete toca agora para esta consulta (ou null). So o da menor janela
// ja aberta (nao manda o de 48 h quando ja e hora do de 24 h), nunca dois do
// mesmo, nunca para consulta marcada ja dentro da janela (marcou hoje para
// amanha: nao chega "lembrete de 24 h" logo depois de confirmar), e so entre
// 7h e 21h.
export function lembreteDevido(c: Pick<Consulta, "inicio" | "criado_em" | "status" | "lembretes_enviados">, agora: Date): ChaveLembrete | null {
  if (!(STATUS_ATIVOS as readonly string[]).includes(c.status)) return null;
  const ini = Date.parse(c.inicio);
  if (!Number.isFinite(ini) || ini <= agora.getTime()) return null;
  const h = partesNoFuso(agora).hora;
  if (h < LEMBRETE_HORA_INICIO || h >= LEMBRETE_HORA_FIM) return null;
  const faltamH = (ini - agora.getTime()) / 3600000;
  const criado = Date.parse(c.criado_em);
  let devido: ChaveLembrete | null = null;
  for (const l of LEMBRETES) if (faltamH <= l.horas) devido = l.chave;
  if (!devido) return null;
  const janela = LEMBRETES.find((l) => l.chave === devido)!;
  if (Number.isFinite(criado) && criado > ini - janela.horas * 3600000) return null;
  if ((c.lembretes_enviados || []).includes(devido)) return null;
  return devido;
}

function listaConsultas(cs: readonly Consulta[]): string {
  return ordenarPorInicio(cs).map((c) => `• ${horaLegivel(c.inicio)}: ${c.especialidade} com ${c.profissional_nome}`).join("\n");
}

// Textos dos lembretes. Na API oficial da Meta viram modelos aprovados
// (rascunhos em docs/guia-agenda-teste-jully.md); no teste saem como texto.
export function textoLembrete(chave: ChaveLembrete, nome: string | null, consultasDoDia: readonly Consulta[]): string[] {
  const n = nome ? `, ${nome}` : "";
  const cs = ordenarPorInicio(consultasDoDia);
  const dia = diaLocal(new Date(cs[0].inicio));
  const uma = cs.length === 1;
  const desc = uma
    ? `sua consulta de *${cs[0].especialidade}* com ${cs[0].profissional_nome}`
    : "suas consultas";
  const quando = `${diaLegivel(dia)}`;
  if (chave === "48h") {
    return [
      `Olá${n}! Aqui é a Jully, do Instituto Castro 😊`,
      uma
        ? `Passando para lembrar de ${desc} na ${quando}, às ${horaLegivel(cs[0].inicio)}.`
        : `Passando para lembrar das ${desc} na ${quando}:\n${listaConsultas(cs)}`,
      "Podemos confirmar sua presença? Se precisar, também consigo trocar o dia ou o horário por aqui.",
    ];
  }
  if (chave === "24h") {
    return [
      uma
        ? `Olá${n}! ${desc[0].toUpperCase() + desc.slice(1)} é amanhã (${quando}), às ${horaLegivel(cs[0].inicio)}.`
        : `Olá${n}! Suas consultas são amanhã (${quando}):\n${listaConsultas(cs)}`,
      "📍 Av. Paes de Barros, 1378 — Mooca. Temos estacionamento com manobrista.",
      "Você confirma sua presença?",
    ];
  }
  return [
    uma
      ? `${nome ? nome + ", " : ""}${desc} é hoje, às ${horaLegivel(cs[0].inicio)}.`
      : `${nome ? nome + ", " : ""}suas consultas são hoje:\n${listaConsultas(cs)}`,
    "Chegue com uns 15 minutos de antecedência e faça o check-in no totem com o seu CPF. Até já! 😊",
  ];
}

// Mensagem depois da falta: pergunta o motivo, sem cobrar nem constranger.
export function textoPosFalta(nome: string | null, c: Consulta): string[] {
  return [
    `Oi${nome ? `, ${nome}` : ""}, tudo bem? Sentimos sua falta na consulta de ${c.especialidade} de ${dataCurta(diaLocal(new Date(c.inicio)))} 😊`,
    "Aconteceu alguma coisa? Se puder, me conte, que eu já te ajudo a remarcar no horário que ficar melhor para você.",
  ];
}

// ---------------------------------------------------------------------------
// Trava final: o que a Jully nunca manda (CFM 2.336/2023 e regras do Instituto)
// ---------------------------------------------------------------------------

export function motivoBloqueioAgenda(baloes: readonly string[]): string | null {
  const t = semAcento(baloes.join("\n"));
  const bruto = baloes.join("\n");
  // Valor diferente dos confirmados pelo Instituto (R$ 500,00).
  for (const m of bruto.matchAll(/r\$\s*([\d.]+(?:,\d{2})?)/gi)) {
    if (!/^500(,00)?$/.test(m[1].replace(/\./g, ""))) return "valor";
  }
  if (/\d+(,\d+)?\s*mg\b/.test(t)) return "dose";
  if (/\bvoce\s+(tem|esta com)\s+(uma?\s+)?(doenca|diabet|obesidade|gastrite|refluxo|hernia|cancer|tumor|infec|depress|ansiedade|calculo|pedra)/.test(t)) return "diagnostico";
  if (/\bgarant(o|imos)\s+(que|o\s+resultado|resultado)|vai\s+emagrecer\s+\d/.test(t)) return "promessa";
  if (/\bnao\s+sei\b|nao\s+tenho\s+(essa\s+)?informac/.test(t)) return "nao_sei";
  if (/ficticia|ficticio|simulad|ambiente de teste|modo teste|\brobo\b/.test(t)) return "tecnico";
  return null;
}

// Fala em reserva feita sem ter chamado reservar nesta resposta.
export function afirmaReservaSemReservar(baloes: readonly string[], usouReservar: boolean): boolean {
  if (usouReservar) return false;
  const t = semAcento(baloes.join("\n"));
  return /\b(reservei|separei|ja reservado|deixei\s+(o\s+|esse\s+|seu\s+|o\s+seu\s+)?horario\s+separado|vou\s+deixar\s+(o\s+|esse\s+|seu\s+|o\s+seu\s+)?horario\s+separado)\b/.test(t);
}

export const TEXTO_SEGURO_AGENDA = [
  "Só um instante, por favor, que eu já confiro tudo certinho para você 😊",
];

// ---------------------------------------------------------------------------
// Ferramentas da IA
// ---------------------------------------------------------------------------

export const FERRAMENTAS_AGENDA = [
  {
    name: "buscar_horarios",
    description:
      "Procura horários livres na agenda. Com mais de uma especialidade, só devolve dias em que TODAS encaixam no mesmo dia, uma depois da outra. Já aplica a regra do retorno (a partir do 32º dia) e coloca primeiro o médico com quem o paciente já passou. Chame antes de oferecer qualquer horário; nunca invente horário.",
    input_schema: {
      type: "object",
      properties: {
        especialidades: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4, description: "Ex.: [\"Endocrinologia\", \"Nutrição\"]" },
        profissional_preferido: { type: ["string", "null"], description: "Nome do médico que o paciente pediu, ou null." },
        turno: { type: "string", enum: ["manha", "tarde", "qualquer"] },
        a_partir_de: { type: ["string", "null"], description: "YYYY-MM-DD, se o paciente pediu a partir de um dia." },
        tipo: { type: "string", enum: ["primeira", "retorno"] },
        pagamento: { type: "string", description: "\"particular\" ou o nome da operadora do convênio (já conferido com conferir_convenio)." },
        pedido_medico_retorno: { type: "boolean", description: "true só se o paciente disser que o médico pediu o retorno antes do 32º dia." },
      },
      required: ["especialidades", "turno", "tipo", "pagamento"],
    },
  },
  {
    name: "conferir_convenio",
    description: "Confere o convênio (elegibilidade) ANTES de oferecer horário pelo convênio. Não use para particular. Para Bradesco, SulAmérica, Allianz, Mediservice e NotreDame, informe também o plano.",
    input_schema: {
      type: "object",
      properties: {
        operadora: { type: "string", description: "Ex.: Porto Seguro, Amil, Bradesco Saúde" },
        plano: { type: ["string", "null"] },
        carteirinha: { type: "string", description: "Número da carteirinha (só os números)." },
      },
      required: ["operadora", "carteirinha"],
    },
  },
  {
    name: "reservar",
    description:
      "Grava o agendamento depois que o paciente escolheu a opção e confirmou o resumo. Use os profissional_id e inicio EXATOS devolvidos por buscar_horarios. Para remarcar, informe substitui_consulta_id (o horário antigo é desmarcado junto).",
    input_schema: {
      type: "object",
      properties: {
        itens: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            properties: { profissional_id: { type: "string" }, inicio: { type: "string", description: "ISO exato da busca" } },
            required: ["profissional_id", "inicio"],
          },
        },
        nome_completo: { type: "string" },
        cpf: { type: "string" },
        pagamento: { type: "string", description: "\"particular\" ou o nome da operadora já conferida" },
        carteirinha: { type: ["string", "null"] },
        tipo: { type: "string", enum: ["primeira", "retorno"] },
        pedido_medico_retorno: { type: "boolean" },
        substitui_consulta_id: { type: ["string", "null"] },
        motivo_remarcacao: { type: ["string", "null"] },
      },
      required: ["itens", "nome_completo", "cpf", "pagamento", "tipo"],
    },
  },
  {
    name: "desmarcar",
    description: "Desmarca uma consulta do paciente (só depois de tentar manter ou remarcar, no máximo duas vezes). Registre o motivo.",
    input_schema: {
      type: "object",
      properties: { consulta_id: { type: "string" }, motivo: { type: "string" } },
      required: ["consulta_id", "motivo"],
    },
  },
  {
    name: "confirmar_presenca",
    description: "O paciente confirmou que vai (em geral respondendo a um lembrete).",
    input_schema: {
      type: "object",
      properties: { consulta_id: { type: "string" } },
      required: ["consulta_id"],
    },
  },
  {
    name: "registrar_motivo_falta",
    description: "Registra o motivo que o paciente contou para ter faltado.",
    input_schema: {
      type: "object",
      properties: { consulta_id: { type: "string" }, motivo: { type: "string", description: "Resumo curto nas palavras do paciente." } },
      required: ["consulta_id", "motivo"],
    },
  },
  {
    name: "passar_para_equipe",
    description:
      "Passa o caso para uma pessoa da equipe: urgência, dúvida clínica, reclamação, pedido explícito do paciente, convênio que a equipe confere ou cirurgia que precisa de avaliação.",
    input_schema: {
      type: "object",
      properties: {
        motivo: { type: "string", enum: ["urgencia", "duvida_clinica", "reclamacao", "pedido_humano", "convenio", "cirurgia", "outro"] },
        resumo: { type: "string" },
      },
      required: ["motivo", "resumo"],
    },
  },
];

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

// Tira do prompt da Jully as secoes que valem para o fluxo de hoje (o time
// marca) e que o fluxo completo substitui.
export const SECOES_SUBSTITUIDAS = ["Dados pessoais (LGPD)", "Agendamento", "Cancelamento ou desistência", "Uso das ferramentas"];

export function removerSecoes(prompt: string, titulos: readonly string[]): string {
  const partes = prompt.split(/\n(?=# )/);
  return partes
    .filter((p) => !titulos.some((t) => p.startsWith(`# ${t}`)))
    .join("\n")
    // Regra antiga: a central conferia o convenio depois do agendamento.
    .replace(/ A central de agendamento do Instituto é quem verifica a elegibilidade do convênio, depois que o agendamento é concluído,[^\n]*?desejado\."\)\. Nunca garanta a cobertura antes\./g, " Você mesma confere o convênio (conferir_convenio) antes de oferecer horário. Nunca garanta a cobertura.")
    .replace(/a central de agendamento verifica a elegibilidade do convênio depois do agendamento, e analisa/g, "a central de agendamento analisa")
    .replace(/propor_agendamento|solicitar_agendamento/g, "reservar")
    .replace(/encaminhar_central/g, "passar_para_equipe");
}

function linhaConsulta(c: Consulta): string {
  const dia = diaLocal(new Date(c.inicio));
  const partes = [
    `id=${c.id}`,
    `${diaLegivel(dia)} às ${horaLegivel(c.inicio)}`,
    `${c.especialidade} com ${c.profissional_nome}`,
    c.tipo === "retorno" ? "retorno" : "primeira consulta",
    c.pagamento === "particular" ? "particular" : `convênio ${c.pagamento}`,
    `status: ${c.status}`,
  ];
  if (c.status === "faltou") partes.push(c.motivo_falta ? `motivo da falta: ${c.motivo_falta}` : "motivo da falta: AINDA NÃO REGISTRADO");
  if (c.status === "desmarcada" && c.motivo_desmarcou) partes.push(`motivo: ${c.motivo_desmarcou}`);
  if (c.status === "faltou") partes.push(`faixa: ${faixaDe(minutosDoDia(new Date(c.inicio))).rotulo}`);
  if (c.lembretes_enviados?.length) partes.push(`lembretes enviados: ${c.lembretes_enviados.join(", ")}`);
  return "- " + partes.join(" · ");
}

export function contextoPaciente(historico: readonly Consulta[], agora: Date): string {
  const ord = ordenarPorInicio(historico);
  const agoraT = agora.getTime();
  const futuras = ord.filter((c) => Date.parse(c.inicio) >= agoraT && (STATUS_ATIVOS as readonly string[]).includes(c.status));
  const passadas = ord.filter((c) => !futuras.includes(c));
  const out: string[] = [];
  out.push(futuras.length ? "PRÓXIMAS CONSULTAS:\n" + futuras.map(linhaConsulta).join("\n") : "PRÓXIMAS CONSULTAS: nenhuma.");
  out.push(passadas.length ? "HISTÓRICO:\n" + passadas.slice(-10).map(linhaConsulta).join("\n") : "HISTÓRICO: nenhum (paciente novo).");
  const antes = medicosDeAntes(historico);
  if (antes.length) out.push("MÉDICOS COM QUEM JÁ PASSOU: " + antes.map((m) => `${m.profissional} (${m.especialidade}, última em ${dataCurta(m.ultima)})`).join("; "));
  const semMotivo = faltaSemMotivo(historico);
  if (semMotivo) out.push(`PENDENTE: o paciente faltou em ${dataCurta(diaLocal(new Date(semMotivo.inicio)))} (id=${semMotivo.id}) e o motivo ainda não foi registrado.`);
  const desm = ultimaDesmarcada(historico);
  if (desm) out.push(`ÚLTIMA DESMARCAÇÃO: ${dataCurta(diaLocal(new Date(desm.inicio)))}, ${desm.especialidade}${desm.motivo_desmarcou ? ` (motivo: ${desm.motivo_desmarcou})` : ""}.`);
  return out.join("\n\n");
}

export function montarPromptAgenda(args: {
  base: string; // prompt da Jully (montarSystemPrompt) ja sem as secoes substituidas
  agora: Date;
  primeiroNome: string | null;
  contexto: string; // contextoPaciente
  especialidades: string[]; // da agenda
  ultimaBusca: string | null; // resumo das ultimas opcoes oferecidas
  convenioConferido: string | null; // resumo da ultima conferencia
}): string {
  const p = partesNoFuso(args.agora);
  const hoje = diaLocal(args.agora);
  return `${args.base}

# AGENDAMENTO COMPLETO (vale no lugar das regras antigas de agendamento)
Agora é ${diaLegivel(hoje)}, ${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")} (horário de Brasília). Você mesma marca, remarca e desmarca as consultas por aqui, usando as ferramentas. Nunca diga que o time vai ligar para marcar.

Especialidades com agenda: ${args.especialidades.join(", ")}.

## Dados do paciente (LGPD: peça só o necessário, 1 ou 2 por mensagem)
- Para marcar: nome completo, CPF (é o que a pessoa vai digitar no totem para o check-in) e se é particular ou convênio. Convênio: operadora, plano e número da carteirinha.
- Ao pedir o CPF, explique em uma frase curta por que precisa: "Preciso do seu CPF para deixar o cadastro pronto e você fazer o check-in no totem no dia."
- Se o CPF não tiver 11 números, peça de novo com gentileza. Nunca repita o CPF inteiro na mensagem.
- Nunca peça foto de documento, token, exames ou detalhes de saúde.

## Ordem do atendimento para marcar
1. Entenda o que a pessoa procura e qual especialidade (ou quais) ela quer.
2. Pergunte se é primeira consulta ou retorno. Retorno: a regra do Instituto é a partir do 32º dia depois da última consulta na mesma especialidade, salvo pedido do médico. Se ainda não deu o prazo, explique com leveza e ofereça a partir da data liberada. Se a pessoa disser que o médico pediu para voltar antes, use pedido_medico_retorno.
3. Particular ou convênio: pergunte SEMPRE antes de buscar ou oferecer qualquer horário (buscar_horarios exige essa resposta). CONVÊNIO: confira com conferir_convenio antes ("Um instante, vou confirmar seu plano."). Siga a orientação que a ferramenta devolver. Nunca diga "está coberto" nem "cirurgia aprovada". A conferência do convênio é sua: nunca diga que a central ou a equipe vai conferir, verificar a cobertura ou retornar.
4. Médico: se a pessoa já passou com alguém da especialidade (lista abaixo), sugira o mesmo médico ("Quer manter com a Dra. X, com quem você já passou?"). Se ela pedir um médico, use profissional_preferido.
5. Mais de uma especialidade (ex.: endócrino e nutrição, gastro e psicóloga, ginecologia e endócrino): pergunte se ela prefere fazer tudo no mesmo dia e, se sim, busque todas juntas. A busca devolve dias em que todos os médicos encaixam, uma consulta depois da outra.
6. Dia e turno de preferência, depois buscar_horarios. Ofereça no máximo 2 ou 3 opções, de forma simples ("Tenho quinta, 18/12, às 10h com a Dra. Helena e às 10h15 com a Dra. Beatriz. Pode ser?").
7. Outra especialidade no mesmo dia (pedido do Instituto, obrigatório): se a opção escolhida trouxer "outras_no_dia", ofereça UMA vez, leve e sem insistir, logo depois que a pessoa escolher o horário. Depois de ginecologia, ofereça sempre a gastroenterologia ou a endocrinologia que vier em "outras_no_dia" ("Aproveitando que você já vem na quinta, temos horário com a endocrinologista logo depois, às 11h. Quer aproveitar?"). Se ela não quiser, siga.
8. Antes de gravar, repita o resumo (dia, hora, médico, especialidade, particular ou convênio) e pergunte se está certo. Com o "sim", chame reservar com os itens EXATOS da busca. Só diga que está marcado depois que reservar devolver ok. Antes disso o horário NÃO está guardado (outras pessoas marcam em paralelo): nunca diga "reservei", "separei" ou "deixei o horário separado"; diga "assim que você confirmar, eu reservo".
- CPF: quando houver "CONFERÊNCIA DO CPF" abaixo, siga o que ela diz.
9. Confirmação: dia, hora e médico de cada consulta, endereço (Av. Paes de Barros, 1378 — Mooca), estacionamento com manobrista, chegar 15 minutos antes, documento com foto (e carteirinha, se convênio) e check-in no totem pelo CPF. Diga que vai mandar um lembrete antes da consulta.
- Se reservar devolver horario_ocupado: peça desculpas em uma frase ("esse horário acabou de ser preenchido") e ofereça a próxima opção da busca (ou busque de novo).

## Faltas e desmarcações (tom sempre leve: o Instituto não quer constranger nem perder o paciente)
- Se houver PENDENTE de falta sem motivo e a pessoa responder contando o que houve, registre com registrar_motivo_falta, acolha ("imagina, acontece!") e ofereça remarcar.
- Se a opção escolhida vier com "lembrete_falta" (mesma faixa de horário da última falta), comente com carinho ANTES de confirmar, usando o motivo: "Da última vez você precisou levar seu filho na escola. Esse horário não atrapalha?". Se atrapalhar, ofereça outro horário.
- Se houver ÚLTIMA DESMARCAÇÃO, ao confirmar a nova consulta comente de leve, sem cobrar ("Da última vez rolou um imprevisto, né? Se precisar mudar, é só me avisar por aqui com antecedência que eu reorganizo para você 😊"). Uma vez só.
- Quando a pessoa quiser desmarcar: acolha, pergunte o motivo e tente manter ou remarcar (no máximo duas tentativas gentis). Se continuar decidida, use desmarcar com o motivo.
- Remarcar = buscar_horarios e depois reservar com substitui_consulta_id.

## Lembretes
- Você manda lembretes 48 h, 24 h e 3 h antes. Quando a pessoa responder a um lembrete confirmando, use confirmar_presenca e agradeça curto. Se quiser trocar, siga como remarcação.

## Quando passar para a equipe (passar_para_equipe)
- Só nestes casos: urgência (oriente pronto-socorro ou 192 na hora), dúvida clínica, reclamação, pedido explícito para falar com uma pessoa, cirurgia que precisa de avaliação antes de marcar.
- Diga que a equipe vai dar sequência, sem prometer horário de retorno.
- Agendamento, conferência de convênio, remarcação e desmarcação são sempre seus, do começo ao fim: nunca passe para a equipe nem diga que alguém vai retornar sobre isso.

## Nunca
- Nunca invente horário, médico, especialidade, valor ou regra. Horário só de buscar_horarios.
- Nunca diga que não sabe; quando faltar algo, diga que o médico confirma na consulta.
- Nunca fale de sistema, agenda eletrônica, robô, teste, simulação ou qualquer coisa técnica.
- Nunca diagnostique, indique remédio ou dose, nem prometa resultado (CFM 2.336/2023).
- Horário escrito como "10h" ou "10h30"; datas como "quinta, 18/12".

# SITUAÇÃO DESTE PACIENTE
Primeiro nome: ${args.primeiroNome || "não informado (não invente)"}.

${args.contexto}

ÚLTIMAS OPÇÕES DE HORÁRIO OFERECIDAS NESTA CONVERSA:
${args.ultimaBusca || "(nenhuma ainda)"}

CONVÊNIO CONFERIDO NESTA CONVERSA:
${args.convenioConferido || "(nenhum ainda)"}

Responda à(s) última(s) mensagem(ns) do paciente. Use as ferramentas quando precisar e, no fim, escreva só o texto da sua resposta (parágrafos curtos separados por linha em branco; cada parágrafo vira um balão).`;
}

// Resumo das opcoes para guardar e mostrar na proxima rodada.
export function resumoOpcoes(r: ResultadoBusca): string {
  if (!r.opcoes.length) return "Nenhuma opção encontrada.";
  return r.opcoes.map((o) => {
    const itens = o.itens.map((i) => `${i.hora} ${i.especialidade} com ${i.profissional} [profissional_id=${i.profissional_id}, inicio=${i.inicio}]`).join(" + ");
    const extra = o.outras_no_dia.length
      ? ` | outras no dia: ${o.outras_no_dia.map((i) => `${i.hora} ${i.especialidade} com ${i.profissional} [profissional_id=${i.profissional_id}, inicio=${i.inicio}]`).join("; ")}`
      : "";
    const falta = o.lembrete_falta ? ` | lembrete_falta: faltou em ${o.lembrete_falta.data} nesta faixa (${o.lembrete_falta.faixa}), motivo: ${o.lembrete_falta.motivo}` : "";
    return `${o.id}: ${o.dia}: ${itens}${extra}${falta}`;
  }).join("\n");
}

// Comandos do numero de teste (nunca chegam a IA).
export type ComandoTeste = "reiniciar" | "faltei" | "lembrete" | "agenda" | "ajuda";
export function lerComandoTeste(texto: string): ComandoTeste | null {
  const t = semAcento(texto).replace(/\s+/g, " ");
  const m = /^#teste\s*(\w+)?/.exec(t);
  if (!m) return null;
  const c = m[1] || "ajuda";
  if (/^reinici|^zerar|^reset/.test(c)) return "reiniciar";
  if (/^falt/.test(c)) return "faltei";
  if (/^lembr/.test(c)) return "lembrete";
  if (/^agenda|^consult/.test(c)) return "agenda";
  return "ajuda";
}

export const TEXTO_AJUDA_TESTE = [
  "🧪 Comandos do teste da agenda:",
  "• #teste agenda: mostra suas consultas de teste\n• #teste faltei: marca a próxima consulta como falta e a Jully pergunta o motivo\n• #teste lembrete: manda agora o lembrete da próxima consulta\n• #teste reiniciar: apaga tudo e volta ao histórico inicial",
];

// Historico inicial do teste (relativo a hoje): gastro realizada ha 50 dias
// (retorno liberado), endocrino realizada ha 20 dias (retorno so no 32o dia),
// nutricao com falta ha 10 dias as 10h45 (faixa 10h30 as 11h30, motivo do
// filho na escola) e psicologia desmarcada ha 5 dias.
export function historicoInicial(agora: Date, profs: readonly Profissional[]): Omit<Consulta, "id" | "telefone" | "criado_em" | "lembretes_enviados">[] {
  const hoje = diaLocal(agora);
  const de = (esp: string) => profs.find((p) => chaveEspecialidade(p.especialidade) === esp);
  const mk = (esp: string, diasAtras: number, hora: number, minuto: number, status: StatusConsulta, extra: Partial<Consulta> = {}) => {
    const p = de(esp);
    if (!p) return null;
    let dia = somarDias(hoje, -diasAtras);
    while ([0, 6].includes(diaSemana(dia))) dia = somarDias(dia, -1);
    const [a, m, d] = dia.split("-").map(Number);
    const ini = dataLocal(a, m, d, hora, minuto);
    return {
      profissional_id: p.id,
      profissional_nome: p.nome,
      especialidade: p.especialidade,
      inicio: ini.toISOString(),
      fim: new Date(ini.getTime() + p.minutos * 60000).toISOString(),
      tipo: "primeira" as TipoConsulta,
      pagamento: "particular",
      status,
      motivo_falta: null,
      motivo_desmarcou: null,
      pedido_medico_retorno: false,
      nota_interna: null,
      ...extra,
    };
  };
  return [
    mk("gastroenterologia", 50, 9, 0, "realizada"),
    mk("endocrinologia", 20, 14, 0, "realizada"),
    mk("nutricao", 10, 10, 45, "faltou", { motivo_falta: "precisou levar o filho na escola" }),
    mk("psicologia", 5, 15, 0, "desmarcada", { motivo_desmarcou: "imprevisto no trabalho" }),
  ].filter((x): x is NonNullable<typeof x> => !!x);
}
