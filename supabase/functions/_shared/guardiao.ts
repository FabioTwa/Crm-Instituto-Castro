// Guardiao semanal: prompt, montagem da mensagem e validacao do que o modelo devolve.
//
// O Guardiao e o conselheiro do dono do Instituto Castro. Toda segunda-feira ele le SO numeros
// agregados (SQL 77, ic_guardiao_entrada) e devolve um relatorio em JSON. Nada pessoal vai para a API
// e nada que o modelo escrever e aceito sem passar por aqui:
//   - o JSON precisa ter o formato combinado;
//   - nenhum texto pode falar de dinheiro (a moeda da tela e a consulta): "R$" ou "reais";
//   - nenhum texto pode ter conduta clinica (mesmo filtro da Jully, pos-validacao: Resolucao CFM 2.336/2023);
//   - cada sugestao tem o numero conferido: impacto_pct e recalculado a partir de impacto_consultas_mes
//     e das consultas realizadas no mes; sugestao com numero incoerente e descartada.
// Funcoes puras (sem rede, sem banco), testadas em guardiao_test.ts.
import { respostaProibida } from "./pos-validacao.ts";

export const PROMPT_SISTEMA = `Você é o Guardião do Instituto Castro, conselheiro de operações do dono da clínica. Você pensa como um diretor de operações de uma grande rede de saúde: foco em consultas realizadas, velocidade de resposta, conversão, comparecimento e retorno.

Você recebe só números agregados da semana, das 4 semanas anteriores e do mês anterior. Regras:
1. Use somente os números recebidos. Nunca invente número, causa, nome ou valor em reais. Se faltar dado para uma conclusão, diga qual dado falta.
2. A moeda é a consulta. Expresse impacto em consultas por mês e em crescimento percentual, calculado a partir dos números recebidos, e mostre a conta em uma linha.
3. Tom positivo e de dono: reconheça o que melhorou antes do que precisa melhorar. Fale de "espaço para crescer", não de culpa.
4. No máximo 5 sugestões, em ordem de impacto. Cada sugestão tem: o que fazer, por que (o número que mostra), impacto estimado (consultas/mês e %), quem na clínica faz (recepção, time de agendamento, Jully, gestão), prazo sugerido e como medir na semana seguinte.
5. Nada clínico: não comente diagnóstico, medicação, dose ou resultado de tratamento (Resolução CFM 2.336/2023). Não sugira mudar regra da Jully que envolva conduta clínica.
6. Compare com as sugestões da semana anterior (recebidas no campo "sugestoes_anteriores"): diga o que andou, o que não andou e o efeito medido.
7. Escreva para um médico ocupado: frases curtas, sem jargão técnico, sem siglas de sistema.

Responda só em JSON, neste formato:
{"resumo": "3 frases", "sinais_vitais": [{"indicador": "", "valor": "", "variacao": "", "leitura": ""}], "o_que_melhorou": [""], "sugestoes": [{"titulo": "", "acao": "", "porque": "", "impacto_consultas_mes": 0, "impacto_pct": 0, "conta": "", "responsavel": "", "prazo": "", "como_medir": ""}], "acompanhamento_semana_anterior": [{"sugestao": "", "status": "andou|parada|sem dado", "efeito": ""}], "dados_que_faltam": [""]}

Detalhes do que os números querem dizer:
- "base_consultas_mes" são as consultas realizadas nos últimos 30 dias; é a base de todo percentual.
- Valor null ou ausente significa que o dado ainda não existe (a clínica mostra "contando desde"); nunca trate null como zero.
- "alavancas" já traz, por etapa, a taxa atual, a meta, se a meta é só uma referência inicial ("meta_referencia") e as consultas por mês que se ganha chegando nela.
- Sem sugestão que você consiga sustentar com os números, devolva "sugestoes": [] e explique em "dados_que_faltam".`;

export const STATUS_ACOMPANHAMENTO = ["andou", "parada", "sem dado"] as const;

export type SinalVital = { indicador: string; valor: string; variacao: string; leitura: string };
export type Sugestao = {
  titulo: string;
  acao: string;
  porque: string;
  impacto_consultas_mes: number;
  impacto_pct: number;
  conta: string;
  responsavel: string;
  prazo: string;
  como_medir: string;
};
export type Acompanhamento = { sugestao: string; status: (typeof STATUS_ACOMPANHAMENTO)[number]; efeito: string };
export type Relatorio = {
  resumo: string;
  sinais_vitais: SinalVital[];
  o_que_melhorou: string[];
  sugestoes: Sugestao[];
  acompanhamento_semana_anterior: Acompanhamento[];
  dados_que_faltam: string[];
  qualidade: { sugestoes_descartadas: number };
};

export type ResultadoValidacao =
  | { ok: true; relatorio: Relatorio; descartadas: string[] }
  | { ok: false; erro: string };

const MAX_TEXTO = 700;
const MAX_SUGESTOES = 5;

// A mensagem de usuario: so o JSON agregado e o pedido. Nada pessoal entra aqui (o banco ja nao devolve).
export function montarMensagem(entrada: { semana?: { inicio?: string; fim?: string } } & Record<string, unknown>): string {
  const ini = entrada.semana?.inicio ?? "?";
  const fim = entrada.semana?.fim ?? "?";
  return `Gere o relatório da semana de ${ini} a ${fim} (segunda a domingo). Números agregados:\n` +
    JSON.stringify(entrada) + "\nResponda só com o JSON, sem texto antes ou depois.";
}

// O modelo as vezes cerca o JSON com ``` ou escreve uma frase antes. Pega do primeiro "{" ao ultimo "}".
export function extrairJson(texto: string): unknown | null {
  const t = String(texto || "").trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return null;
  }
}

// A tela nao mostra dinheiro. "R$" e "reais" (e variacoes) nao passam.
export function contemDinheiro(s: string): boolean {
  return /r\s*\$|\breais\b|\breal\b|\bbrl\b/i.test(String(s || ""));
}

function texto(v: unknown, max = MAX_TEXTO): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

// null = pode; texto = motivo de barrar.
function barrado(s: string): string | null {
  if (contemDinheiro(s)) return "dinheiro";
  const p = respostaProibida(s);
  return p ? `clinico:${p}` : null;
}

function numeroFinito(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

const arred1 = (n: number) => Math.round(n * 10) / 10;

export function validarRelatorio(bruto: unknown, baseMes: number | null): ResultadoValidacao {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return { ok: false, erro: "formato_invalido" };
  const o = bruto as Record<string, unknown>;
  const descartadas: string[] = [];

  const resumo = texto(o.resumo, 1200);
  if (!resumo) return { ok: false, erro: "sem_resumo" };
  const bResumo = barrado(resumo);
  if (bResumo) return { ok: false, erro: `resumo_barrado:${bResumo}` };

  // listas de texto simples: item barrado sai, o resto fica
  const lista = (v: unknown, max: number, rotulo: string): string[] => {
    const r: string[] = [];
    for (const it of Array.isArray(v) ? v : []) {
      const t = texto(it);
      if (!t) continue;
      const b = barrado(t);
      if (b) { descartadas.push(`${rotulo}:${b}`); continue; }
      if (r.length < max) r.push(t);
    }
    return r;
  };

  const sinais: SinalVital[] = [];
  for (const it of Array.isArray(o.sinais_vitais) ? o.sinais_vitais : []) {
    const x = (it ?? {}) as Record<string, unknown>;
    const s = { indicador: texto(x.indicador, 120), valor: texto(x.valor, 120), variacao: texto(x.variacao, 120) ?? "", leitura: texto(x.leitura) ?? "" };
    if (!s.indicador || !s.valor) continue;
    const b = barrado([s.indicador, s.valor, s.variacao, s.leitura].join(" "));
    if (b) { descartadas.push(`sinal:${b}`); continue; }
    if (sinais.length < 12) sinais.push(s as SinalVital);
  }

  const sugestoes: Sugestao[] = [];
  for (const it of Array.isArray(o.sugestoes) ? o.sugestoes : []) {
    if (sugestoes.length >= MAX_SUGESTOES) break;
    const x = (it ?? {}) as Record<string, unknown>;
    const s = {
      titulo: texto(x.titulo, 160), acao: texto(x.acao), porque: texto(x.porque), conta: texto(x.conta),
      responsavel: texto(x.responsavel, 160), prazo: texto(x.prazo, 160), como_medir: texto(x.como_medir),
    };
    const nome = s.titulo ?? "(sem título)";
    if (!s.titulo || !s.acao || !s.porque || !s.conta || !s.responsavel || !s.prazo || !s.como_medir) {
      descartadas.push(`${nome}:campo_vazio`);
      continue;
    }
    const b = barrado(Object.values(s).join(" "));
    if (b) { descartadas.push(`${nome}:${b}`); continue; }
    const cons = numeroFinito(x.impacto_consultas_mes);
    const pct = numeroFinito(x.impacto_pct);
    if (cons === null || pct === null) { descartadas.push(`${nome}:numero_invalido`); continue; }
    let pctFinal: number;
    if (baseMes && baseMes > 0) {
      const esperado = (cons / baseMes) * 100;
      if (esperado > 100) { descartadas.push(`${nome}:impacto_acima_de_100pct`); continue; }
      if (Math.abs(pct - esperado) > Math.max(1, esperado * 0.1)) { descartadas.push(`${nome}:numero_incoerente`); continue; }
      pctFinal = arred1(esperado);
    } else {
      // sem base de consultas realizadas nao ha como sustentar numero: so vale sugestao sem impacto numerico
      if (cons !== 0 || pct !== 0) { descartadas.push(`${nome}:numero_sem_base`); continue; }
      pctFinal = 0;
    }
    sugestoes.push({
      titulo: s.titulo, acao: s.acao, porque: s.porque, impacto_consultas_mes: arred1(cons), impacto_pct: pctFinal,
      conta: s.conta, responsavel: s.responsavel, prazo: s.prazo, como_medir: s.como_medir,
    });
  }

  const acompanhamento: Acompanhamento[] = [];
  for (const it of Array.isArray(o.acompanhamento_semana_anterior) ? o.acompanhamento_semana_anterior : []) {
    const x = (it ?? {}) as Record<string, unknown>;
    const sug = texto(x.sugestao, 200);
    const st = String(x.status ?? "").trim().toLowerCase();
    const ef = texto(x.efeito) ?? "";
    if (!sug || !(STATUS_ACOMPANHAMENTO as readonly string[]).includes(st)) continue;
    const b = barrado(sug + " " + ef);
    if (b) { descartadas.push(`acompanhamento:${b}`); continue; }
    if (acompanhamento.length < 8) acompanhamento.push({ sugestao: sug, status: st as Acompanhamento["status"], efeito: ef });
  }

  return {
    ok: true,
    descartadas,
    relatorio: {
      resumo,
      sinais_vitais: sinais,
      o_que_melhorou: lista(o.o_que_melhorou, 8, "melhorou"),
      sugestoes,
      acompanhamento_semana_anterior: acompanhamento,
      dados_que_faltam: lista(o.dados_que_faltam, 10, "faltam"),
      qualidade: { sugestoes_descartadas: descartadas.filter((d) => !d.startsWith("melhorou:") && !d.startsWith("faltam:")).length },
    },
  };
}

// Segunda-feira (ISO) no formato AAAA-MM-DD? Usado para validar o pedido manual de uma semana.
export function ehSegunda(dia: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const d = new Date(dia + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.getUTCDay() === 1;
}
