// Mensagem automatica de sistema (codigo de confirmacao/verificacao de Facebook,
// Instagram, Google, bancos, apps...). Nao e lead: nao cria card, nao reativa card
// apagado e a Jully NAO responde (30/11/2026: o card "Facebook Business", apagado
// a pedido do Fabio, voltou com um codigo do Facebook e a Jully conversou com ele).
//
// Conservador: exige um CODIGO (4 a 8 digitos, 123-456 ou G-123456) E uma palavra de
// codigo/verificacao, ou o aviso tipico "nao compartilhe". Paciente que manda
// numero solto (telefone, carteirinha, CPF) nao cai aqui.

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const TEM_CODIGO = /(?:^|[^\d])(?:g-)?(?:\d{4,8}|\d{3}[- ]\d{3})(?:[^\d]|$)/i;
const PALAVRA_CODIGO =
  /\b(codigo|code|cod\.?|otp|pin|token)\b[^\n]{0,40}\b(confirmacao|verificacao|seguranca|acesso|login|autenticacao|confirmation|verification|security|login|access)\b|\b(confirmacao|verificacao|verification|confirmation)\b[^\n]{0,20}\b(codigo|code)\b|\bseu codigo\b|\byour code\b|\bis your\b[^\n]{0,30}\bcode\b|\be seu codigo\b/;
const NAO_COMPARTILHE = /\b(nao compartilhe|nunca compartilhe|nao informe|do not share|don'?t share|never share)\b/;

export function ehMensagemAutomatica(texto: string | null | undefined): boolean {
  const t = semAcento(String(texto || "")).trim();
  if (!t || t.length > 600) return false;
  if (!TEM_CODIGO.test(t)) return false;
  return PALAVRA_CODIGO.test(t) || NAO_COMPARTILHE.test(t);
}
