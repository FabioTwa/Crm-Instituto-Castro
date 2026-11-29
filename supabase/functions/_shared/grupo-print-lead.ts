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

// Ferramenta que a IA e obrigada a chamar (tool_choice) com o que leu no print.
export const FERRAMENTA_PRINT = {
  name: "registrar_print",
  description: "Registra o que esta escrito no print de uma conversa do WhatsApp.",
  input_schema: {
    type: "object",
    properties: {
      conversa_de_lead: {
        type: "boolean",
        description: "true so se a imagem for o print de uma conversa do WhatsApp com um contato (pessoa interessada em atendimento da clinica). false para qualquer outra coisa.",
      },
      telefone: {
        type: ["string", "null"],
        description: "Telefone do contato EXATAMENTE como aparece no print (ex.: +55 11 97984-0117). null se nao estiver inteiro e legivel.",
      },
      nome_perfil: {
        type: ["string", "null"],
        description: "Nome do perfil do contato como aparece no print (ex.: o texto depois de ~). null se nao houver.",
      },
      lead_escreveu: {
        type: "boolean",
        description: "true se o contato escreveu alguma mensagem propria (fora mensagens automaticas da clinica).",
      },
      interesse: {
        type: ["string", "null"],
        description: "So se o contato escreveu o que quer: o interesse em poucas palavras, comecando por verbo no infinitivo ou substantivo, para completar a frase 'com interesse em ...' (ex.: 'fazer uma avaliação nutrológica'). Use as palavras do contato. null se ele nao disse.",
      },
      origem: {
        type: ["string", "null"],
        enum: ["facebook", "instagram", "anuncio", null],
        description: "Se o print mostra que o contato veio de anuncio: 'facebook', 'instagram' ou 'anuncio' (sem rede identificada). null se nao mostra.",
      },
    },
    required: ["conversa_de_lead", "telefone", "nome_perfil", "lead_escreveu", "interesse", "origem"],
  },
} as const;

export const SISTEMA_PRINT =
  "Voce le prints de conversas do WhatsApp de uma clinica medica. Transcreva SO o que esta visivel na imagem, " +
  "sem deduzir nem completar nada. Ignore fotos de perfil. Nunca invente telefone, nome ou interesse: " +
  "se algo nao estiver legivel, use null. Responda SEMPRE e SOMENTE chamando a ferramenta registrar_print, uma vez, " +
  "mesmo quando a imagem nao for uma conversa (nesse caso conversa_de_lead = false).";

export type LeituraPrint = {
  conversa_de_lead: boolean;
  telefone: string | null;
  nome_perfil: string | null;
  lead_escreveu: boolean;
  interesse: string | null;
  origem: "facebook" | "instagram" | "anuncio" | null;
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

// Valida o que a IA leu. null = nao e lead com telefone legivel (nada a fazer).
export function leadDoPrint(l: Partial<LeituraPrint> | null | undefined): LeadDoPrint | null {
  if (!l || l.conversa_de_lead !== true) return null;
  const telefone = telefoneDoPrint(l.telefone);
  if (!telefone) return null;
  const origem = l.origem === "facebook" || l.origem === "instagram" || l.origem === "anuncio" ? l.origem : null;
  return {
    telefone,
    nome: nomeDoPrint(l.nome_perfil),
    interesse: l.lead_escreveu === true ? interesseDoPrint(l.interesse) : null,
    origem,
  };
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
