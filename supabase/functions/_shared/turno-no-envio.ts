// Mensagem do paciente que chega ENQUANTO a Jully ainda manda os baloes da
// resposta (caso Stella, 07/12/2026): cada balao so e gravado em crm_conversas
// depois de sair, entao a mensagem do paciente fica ANTES do ultimo balao na
// ordem do banco e parecia "ja respondida" (sem_turno_do_lead). Nunca descarta.
//
// Cada balao da Jully grava payload_raw.leu_ate = criada_em da ultima mensagem
// do paciente que ela tinha lido ao montar a resposta. Mensagem do paciente
// mais nova que esse leu_ate nao foi lida: vai para o fim, depois dos baloes,
// e vira a vez do paciente.

export type MsgTurno = { autor: string; exibicao: string | null; criada_em: string };

function ehLead(m: MsgTurno): boolean {
  return String(m.autor || "").toLowerCase() === "lead";
}

// leuAte: leu_ate da resposta mais recente da Jully (null = sem a marca, nada muda).
export function moverNaoLidasParaOFim<T extends MsgTurno>(mensagens: T[], leuAte: string | null): { mensagens: T[]; movidas: number } {
  const limite = leuAte ? Date.parse(leuAte) : NaN;
  if (!Number.isFinite(limite) || !mensagens.length) return { mensagens, movidas: 0 };
  let ultimaJully = -1;
  for (let i = mensagens.length - 1; i >= 0; i--) {
    if (!ehLead(mensagens[i])) { ultimaJully = i; break; }
  }
  if (ultimaJully < 0) return { mensagens, movidas: 0 };
  const antes: T[] = [];
  const naoLidas: T[] = [];
  for (let i = 0; i <= ultimaJully; i++) {
    const m = mensagens[i];
    const t = Date.parse(String(m.criada_em || ""));
    if (ehLead(m) && Number.isFinite(t) && t > limite) naoLidas.push(m);
    else antes.push(m);
  }
  if (!naoLidas.length) return { mensagens, movidas: 0 };
  return { mensagens: [...antes, ...naoLidas, ...mensagens.slice(ultimaJully + 1)], movidas: naoLidas.length };
}
