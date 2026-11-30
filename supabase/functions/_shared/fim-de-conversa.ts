// Fim de conversa educado (pedido do Fabio, 30/11/2026): a Jully se despede UMA
// vez e nao insiste. Ela fica quieta quando as mensagens novas da pessoa sao:
//  - so reacoes (❤️, 👍) a mensagens, ou
//  - so agradecimento/despedida curta ("obg", "ok", "igualmente", emoji) logo
//    depois de a Jully ja ter se despedido (ultima mensagem dela sem pergunta).
// Qualquer pedido, duvida ou pergunta faz a Jully responder normalmente.

export type MsgNova = { mensagem: string; tipo?: string | null };

function limpar(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function ehReacao(m: MsgNova): boolean {
  return m.tipo === "reacao" || /^reagiu(\s|$)/i.test(String(m.mensagem || "").trim());
}

const SO_EMOJI = /^[\s\p{Extended_Pictographic}‍️\u{1F3FB}-\u{1F3FF}!.,]+$/u;
const DESPEDIDA = /\b(ok|okay|okey|blz|beleza|obg|obgd|obrigad[oa]s?|brigad[oa]|valeu|vlw|show|perfeito|certo|combinado|ta bom|tudo bem|tmb|tambem|igualmente|semana|abraco|abracos|beijo|beijos|bjs|ate mais|ate logo|tchau|amem|deus abencoe|de nada|imagina|salvo|salvei|salvando|anotado)\b/;
const PEDIDO = /\?|\b(agend|marc|quero|queria|gostaria|preciso|consulta|horario|valor|preco|quanto|convenio|plano|duvida|pode|poderia|como|onde|quando|qual|nao entendi|ajuda)/;

export function ehSoDespedida(texto: string): boolean {
  const t = limpar(String(texto || ""));
  if (!t) return false;
  if (SO_EMOJI.test(t)) return true;
  if (t.length > 80 || PEDIDO.test(t)) return false;
  return DESPEDIDA.test(t);
}

// "reacao" | "despedida" = nao responder; null = responder normalmente.
export function motivoParaFicarQuieta(novas: MsgNova[], ultimaDaJully: string | null): "reacao" | "despedida" | null {
  if (!novas.length) return null;
  if (novas.every(ehReacao)) return "reacao";
  const jaSeDespediu = !!ultimaDaJully && !String(ultimaDaJully).includes("?");
  if (jaSeDespediu && novas.every((m) => ehReacao(m) || ehSoDespedida(m.mensagem))) return "despedida";
  return null;
}
