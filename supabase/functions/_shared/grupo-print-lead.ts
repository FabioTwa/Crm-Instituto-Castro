// Lead que chegou no numero antigo e foi mandado como PRINT no grupo do IC
// (29/11/2026, pedido do Fabio, thread "Captar leads enviados no grupo do IC").
//
// O time do Instituto manda no grupo o print da conversa do WhatsApp de um lead
// que ainda caiu no numero antigo (campanhas antigas). O CRM le o print com a
// mesma IA da Jully (so a imagem vai para a API), tira nome, telefone e o que a
// pessoa pediu, cria o card em "Lead Novo" e poe um recado na fila de recados
// aprovados (crm_ia_config.recados_fila): um paciente por vez, com intervalo,
// so seg-sab das 8h as 20h. Depois do envio, a Jully reage com ✅ no print.
//
// Aqui ficam so as regras puras (testaveis): ferramenta de extracao, validacao
// do que a IA leu e o texto do recado. Nada inventado: sem telefone legivel,
// nada e enviado; o interesse so entra no texto se o lead escreveu.

import { canonicoTelefone, telefoneBrPlausivel } from "./telefone.ts";
import { primeiroNomeDe } from "./texto.ts";

export const ETAPA_PRINT_LEAD = "grupo_print_lead";
export const CHAVE_PRINT_LEAD_LIGADO = "grupo_print_leads_ligado";

// Ferramenta que a IA chama com o que leu no print. Desde 30/11/2026 o print
// pode ser uma conversa (1 contato) ou a LISTA de conversas do numero antigo
// (varios contatos), pedido do Fabio.
const CONTATO_SCHEMA = {
  type: "object",
  properties: {
    telefone: {
      type: ["string", "null"],
      description: "Telefone do contato EXATAMENTE como aparece (ex.: +55 11 97984-0117). null se nao estiver inteiro e legivel.",
    },
    nome_perfil: {
      type: ["string", "null"],
      description: "Nome do perfil como aparece (ex.: o texto depois de ~). null se so aparece o numero.",
    },
    parece_lead: {
      type: "boolean",
      description: "true so se o que aparece mostra uma pessoa procurando atendimento da clinica (ex.: 'vim atraves do anuncio', pergunta sobre consulta/tratamento, ou a saudacao automatica de anuncio). false para grupos, a propria conta ('Eu'), equipe, fornecedores ou qualquer duvida.",
    },
    lead_escreveu: {
      type: "boolean",
      description: "true se a mensagem do contato aparece INTEIRA (nao cortada com '...').",
    },
    interesse: {
      type: ["string", "null"],
      description: "So se a mensagem inteira do contato diz o que quer: o interesse em poucas palavras para completar 'com interesse em ...' (ex.: 'fazer uma avaliação nutrológica'), com as palavras do contato. null se nao disse ou se a mensagem esta cortada.",
    },
    origem: {
      type: ["string", "null"],
      enum: ["facebook", "instagram", "anuncio", null],
      description: "'facebook' ou 'instagram' se o print mostra o anuncio dessa rede; 'anuncio' se mostra anuncio sem rede (inclusive 'vim atraves do anuncio'); null se nao mostra.",
    },
  },
  required: ["telefone", "nome_perfil", "parece_lead", "lead_escreveu", "interesse", "origem"],
} as const;

export const FERRAMENTA_PRINT = {
  name: "registrar_print",
  description: "Registra o que esta visivel no print do WhatsApp.",
  input_schema: {
    type: "object",
    properties: {
      tipo_print: {
        type: "string",
        enum: ["conversa", "lista_conversas", "outro"],
        description: "'conversa' = tela de UMA conversa aberta; 'lista_conversas' = tela inicial do WhatsApp com a lista de conversas; 'outro' = qualquer outra imagem.",
      },
      contatos: {
        type: "array",
        description: "Em 'conversa', o contato da conversa (1 item). Em 'lista_conversas', cada linha da lista, na ordem. Em 'outro', vazio.",
        items: CONTATO_SCHEMA,
      },
    },
    required: ["tipo_print", "contatos"],
  },
} as const;

export const SISTEMA_PRINT =
  "Voce le prints do WhatsApp de uma clinica medica: a tela de uma conversa ou a lista de conversas. Transcreva SO o que " +
  "esta visivel na imagem, sem deduzir nem completar nada. Ignore fotos de perfil. Nunca invente telefone, nome ou " +
  "interesse: se algo nao estiver legivel, use null. Responda SEMPRE e SOMENTE chamando a ferramenta registrar_print, " +
  "uma vez, mesmo quando a imagem nao for do WhatsApp (nesse caso tipo_print = 'outro' e contatos vazio).";

export type ContatoPrint = {
  telefone: string | null;
  nome_perfil: string | null;
  parece_lead: boolean;
  lead_escreveu: boolean;
  interesse: string | null;
  origem: "facebook" | "instagram" | "anuncio" | null;
};

export type LeituraPrint = {
  tipo_print: "conversa" | "lista_conversas" | "outro";
  contatos: ContatoPrint[];
};

export type LeadDoPrint = {
  telefone: string; // canonico (55 + DDD + numero)
  nome: string | null; // primeiro nome, so exibicao
  interesse: string | null;
  origem: "facebook" | "instagram" | "anuncio" | null;
};

// Telefone do print: so celular brasileiro completo (o print mostra o numero
// inteiro). Qualquer duvida -> null (nada e enviado).
export function telefoneDoPrint(bruto: unknown): string | null {
  const s = String(bruto ?? "").trim();
  if (!s || /[*xX?…]/.test(s)) return null; // numero mascarado ou cortado
  const c = canonicoTelefone(s);
  if (!telefoneBrPlausivel(c) || c.length !== 13 || c[4] !== "9") return null;
  return c;
}

// "PAULA 💗" -> "Paula"; "~ Elza Irene" -> "Elza". Sem nome confiavel -> null.
export function nomeDoPrint(bruto: unknown): string | null {
  const p = primeiroNomeDe(String(bruto ?? "").replace(/^[~\s]+/, ""));
  if (!p || p.length > 20 || /\d/.test(p)) return null;
  return p.charAt(0).toLocaleUpperCase("pt-BR") + p.slice(1).toLocaleLowerCase("pt-BR");
}

// Interesse curto e sem nada que a Jully nao possa repetir (valor, dose,
// remedio, link, numero). Qualquer duvida -> null (texto sem interesse).
export function interesseDoPrint(bruto: unknown): string | null {
  const s = String(bruto ?? "").replace(/\s+/g, " ").trim().replace(/[.!?;:,]+$/, "");
  if (!s || s.length < 4 || s.length > 70) return null;
  if (/\d|r\$|https?:|www\.|@/i.test(s)) return null;
  if (/\b(dose|remedio|remédio|medicação|medicacao|medicamento|valor|preço|preco)\b/i.test(s)) return null;
  return s.charAt(0).toLocaleLowerCase("pt-BR") + s.slice(1);
}

// Valida UM contato lido. null = nao parece lead ou sem telefone legivel.
export function leadDoContato(c: Partial<ContatoPrint> | null | undefined): LeadDoPrint | null {
  if (!c || c.parece_lead !== true) return null;
  const telefone = telefoneDoPrint(c.telefone);
  if (!telefone) return null;
  const origem = c.origem === "facebook" || c.origem === "instagram" || c.origem === "anuncio" ? c.origem : null;
  return {
    telefone,
    nome: nomeDoPrint(c.nome_perfil),
    interesse: c.lead_escreveu === true ? interesseDoPrint(c.interesse) : null,
    origem,
  };
}

export type ResultadoLeitura = { tipo: "conversa" | "lista_conversas" | "outro"; leads: LeadDoPrint[]; ignorados: number };

// Valida a leitura inteira: leads unicos por telefone (no maximo 15 por print).
export function leadsDoPrint(l: Partial<LeituraPrint> | null | undefined): ResultadoLeitura {
  const tipo = l && (l.tipo_print === "conversa" || l.tipo_print === "lista_conversas") ? l.tipo_print : "outro";
  const contatos = tipo === "outro" || !Array.isArray(l?.contatos) ? [] : (l!.contatos as Partial<ContatoPrint>[]);
  const vistos = new Set<string>();
  const leads: LeadDoPrint[] = [];
  let ignorados = 0;
  for (const c of contatos.slice(0, 15)) {
    const lead = leadDoContato(c);
    if (!lead || vistos.has(lead.telefone)) {
      ignorados++;
      continue;
    }
    vistos.add(lead.telefone);
    leads.push(lead);
  }
  return { tipo, leads, ignorados };
}

// Recado da Jully (aprovado pelo Fabio em 29/11/2026). Paragrafos separados
// por linha em branco viram baloes.
export function textoRecadoPrint(lead: LeadDoPrint): string {
  const oi = lead.nome ? `Oi, ${lead.nome}, tudo bem? 😊` : "Oi, tudo bem? 😊";
  const por = lead.origem === "facebook"
    ? "pelo nosso anúncio no Facebook"
    : lead.origem === "instagram"
    ? "pelo nosso anúncio no Instagram"
    : lead.origem === "anuncio"
    ? "pelo nosso anúncio"
    : "pelo WhatsApp";
  const intro = `${oi} Aqui é a Jully, do Instituto Castro.`;
  if (lead.interesse) {
    return [
      intro,
      `Vi que você nos chamou ${por} com interesse em ${lead.interesse}, e quero garantir o seu atendimento. Este é o nosso número oficial agora.`,
      "Posso te ajudar a dar andamento por aqui?",
    ].join("\n\n");
  }
  return [
    intro,
    `Vi que você nos chamou ${por}, e quero garantir o seu atendimento. Este é o nosso número oficial agora.`,
    "Me conta: o que você está buscando, saúde ou emagrecimento?",
  ].join("\n\n");
}

// Nome do card: mesmo padrao do webhook (nome + 4 ultimos digitos).
export function nomeDoCard(lead: LeadDoPrint): string {
  const ult4 = lead.telefone.slice(-4);
  return lead.nome ? `${lead.nome} ${ult4}` : `Sem nome ${ult4}`;
}

export type ItemFila = { card: string; texto: string; grupo?: string; grupo_msg?: string };

// Acrescenta um item no fim da fila (JSON). Fila ilegivel -> null (nao mexe).
export function filaComItem(bruto: string | null | undefined, item: ItemFila): string | null {
  const s = String(bruto ?? "").trim();
  let fila: unknown[] = [];
  if (s) {
    try {
      const v = JSON.parse(s);
      if (!Array.isArray(v)) return null;
      fila = v;
    } catch (_e) {
      return null;
    }
  }
  if (fila.some((x: any) => x && x.card === item.card)) return JSON.stringify(fila);
  return JSON.stringify([...fila, item]);
}
