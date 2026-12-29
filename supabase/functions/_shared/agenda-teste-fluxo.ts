// Fluxo do agendamento completo pela Jully (TESTE, 16/12/2026): banco, IA e
// envio. Regras puras em agenda-teste.ts; guia em docs/guia-agenda-teste-jully.md.
//
// So roda para os numeros de crm_ia_config.agenda_teste_numeros. Tudo fica nas
// tabelas de teste (SQL 66): ic_agt_profissionais (agenda ficticia),
// ic_agt_consultas (consultas do teste) e ic_agt_mensagens (TODA a conversa,
// inclusive o que as ferramentas fizeram). Nada vai para card, Support Clinic,
// grupo ou avisos do time.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  agendaNoCrm, agendaRealPara, agendaTesteLigadaPara, buscarOpcoes, telefonesDaAgenda, CHAVES_AGENDA_TESTE, type ChaveLembrete, type Consulta, conferirConvenioTeste,
  afirmaReservaSemReservar, bloqueioDaBusca, conferirDeNovoTeste, contextoPaciente, cpfValido, notaCpfs, DIAS_CONTEXTO_AGENDA, diaLocal, FERRAMENTAS_AGENDA, historicoInicial, lembreteDevido,
  lerComandoTeste, MAX_MENSAGENS_CONTEXTO, montarPromptAgenda, motivoBloqueioAgenda, MS_AGRUPAR_AGENDA, notaInternaFalta,
  ordenarPorInicio, type Profissional, removerSecoes, resumoOpcoes, SECOES_SUBSTITUIDAS, STATUS_ATIVOS, TEXTO_AJUDA_TESTE,
  TEXTO_SEGURO_AGENDA, textoLembrete, textoPosFalta, validarReserva, diaLegivel, horaLegivel, chaveOperadora,
  type ItemHorario, type TipoConsulta,
} from "./agenda-teste.ts";
import { montarSystemPrompt, paraWhatsApp, partesDaResposta } from "./ia-prompt.ts";
import { numerosTeste } from "./ia-teste.ts";
import { canonicoTelefone, soDigitos } from "./telefone.ts";
import { canalDaCasa } from "./aviso-interno.ts";
import { enviarTextoCanal } from "./whatsapp-envio.ts";
import { enviarTextoZapi, lerMensagemZapi, msLeitura, segundosDigitando } from "./zapi.ts";
import { partesNoFuso } from "./horario.ts";
import { conferirConvenioWS, operadoraWSLigada, type OperadoraWS } from "./porto-ws.ts";
import { cardDoTelefone, type Envio, type GanchosCrm, ganchosDeAvisos } from "./agenda-crm.ts";

type Supa = SupabaseClient<any, "public", any>;

const LOG = "[agenda-teste]";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MAX_RODADAS_FERRAMENTA = 8;
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function lerConfig(sb: Supa): Promise<Record<string, string> | null> {
  const { data, error } = await sb.from("crm_ia_config").select("chave, valor").in("chave", CHAVES_AGENDA_TESTE);
  if (error) {
    console.error(LOG, "config ilegivel:", error.message);
    return null;
  }
  const cfg: Record<string, string> = {};
  for (const r of (data as any[]) || []) cfg[r.chave] = String(r.valor ?? "").trim();
  return cfg;
}

async function gravarMensagem(
  sb: Supa, tel: string, de: "paciente" | "jully" | "sistema" | "ferramenta", texto: string,
  dados: Record<string, unknown> | null = null, messageId: string | null = null,
): Promise<number | null> {
  const { data, error } = await sb.from("ic_agt_mensagens")
    .insert({ telefone: tel, de, texto: texto.slice(0, 4000), dados, message_id: messageId }).select("id").single();
  if (error) {
    console.error(LOG, "mensagem nao gravada:", error.message);
    return null;
  }
  return (data as any)?.id ?? null;
}

// real = false: agenda ficticia (SQL 66). real = true: profissionais do Support
// Clinic com os horarios livres que a maquina leu (SQL 81).
async function lerProfissionais(sb: Supa, real = false): Promise<Profissional[]> {
  const { data, error } = await sb.from("ic_agt_profissionais")
    .select("id, nome, especialidade, minutos, grade, ativo, sc_profissional_id, sc_sala_id, sc_leito_id, sc_proc_primeira, sc_proc_retorno")
    .eq("fonte", real ? "support_clinic" : "ficticia").order("ordem");
  if (error) {
    console.error(LOG, "agenda ilegivel:", error.message);
    return [];
  }
  const profs: Profissional[] = ((data as any[]) || []).map((p) => ({
    id: String(p.id), nome: String(p.nome), especialidade: String(p.especialidade), minutos: Number(p.minutos) || 15,
    grade: Array.isArray(p.grade) ? p.grade : [], ativo: p.ativo !== false,
    livres: real ? [] : null,
    sc: real ? {
      profissional: Number(p.sc_profissional_id), sala: Number(p.sc_sala_id), leito: Number(p.sc_leito_id),
      procPrimeira: Number(p.sc_proc_primeira), procRetorno: Number(p.sc_proc_retorno),
    } : null,
  }));
  if (!real || !profs.length) return profs;
  const hoje = diaLocal(new Date());
  const { data: hs, error: errH } = await sb.from("ic_sc_horarios").select("profissional_id, inicio, fim")
    .in("profissional_id", profs.map((p) => p.id)).gte("dia", hoje).order("inicio").limit(5000);
  if (errH) {
    console.error(LOG, "horarios reais ilegiveis:", errH.message);
    return profs;
  }
  const porProf = new Map(profs.map((p) => [p.id, p]));
  for (const h of (hs as any[]) || []) {
    porProf.get(String(h.profissional_id))?.livres?.push({ inicio: new Date(h.inicio).toISOString(), fim: new Date(h.fim).toISOString() });
  }
  return profs;
}

// Agenda real: a maquina dedicada grava no Support Clinic. Espera o resultado.
const MS_ESPERA_MAQUINA = 120000;
async function gravarNoSupportClinic(e: Estado, it: ItemHorario, prof: Profissional, nome: string, cpf: string, tipo: TipoConsulta): Promise<{ ok: true; pedido: string; sc: string } | { ok: false; erro: string; pedido: string | null }> {
  if (!prof.sc) return { ok: false, erro: "profissional_sem_support_clinic", pedido: null };
  const { data: id, error } = await e.sb.rpc("ic_sc_pedido_criar", { p: {
    telefone: e.tel, paciente_nome: nome, cpf, profissional_id: prof.id, inicio: it.inicio, fim: it.fim,
    procedimento_id: tipo === "retorno" ? prof.sc.procRetorno : prof.sc.procPrimeira,
    sala_id: prof.sc.sala, leito_id: prof.sc.leito, nota: e.notaSc,
  } });
  if (error || !id) {
    console.error(LOG, "pedido ao Support Clinic nao criado:", error?.message);
    return { ok: false, erro: "falha_ao_gravar", pedido: null };
  }
  const pedido = String(id);
  const ate = Date.now() + MS_ESPERA_MAQUINA;
  while (Date.now() < ate) {
    await esperar(3000);
    const { data: r } = await e.sb.from("ic_sc_pedidos").select("status, erro, sc_agendamento_id").eq("id", pedido).maybeSingle();
    const st = String((r as any)?.status || "");
    if (st === "ok") return { ok: true, pedido, sc: String((r as any).sc_agendamento_id || "") };
    if (st === "erro" || st === "expirado") return { ok: false, erro: String((r as any).erro || st), pedido };
  }
  // A maquina nao pegou a tempo: cancela o pedido se ainda estiver na fila.
  await e.sb.from("ic_sc_pedidos").update({ status: "expirado", erro: "sem_resposta_da_maquina", cpf_cifrado: null, terminado_em: new Date().toISOString() })
    .eq("id", pedido).eq("status", "pendente");
  const { data: fim } = await e.sb.from("ic_sc_pedidos").select("status, sc_agendamento_id").eq("id", pedido).maybeSingle();
  if ((fim as any)?.status === "ok") return { ok: true, pedido, sc: String((fim as any).sc_agendamento_id || "") };
  return { ok: false, erro: (fim as any)?.status === "em_andamento" ? "maquina_ainda_gravando" : "sem_resposta_da_maquina", pedido };
}

function paraConsulta(l: any): Consulta {
  return {
    id: String(l.id), telefone: String(l.telefone), profissional_id: String(l.profissional_id), profissional_nome: String(l.profissional_nome),
    especialidade: String(l.especialidade), inicio: new Date(l.inicio).toISOString(), fim: new Date(l.fim).toISOString(),
    tipo: l.tipo === "retorno" ? "retorno" : "primeira", pagamento: String(l.pagamento || "particular"), status: l.status,
    motivo_falta: l.motivo_falta ?? null, motivo_desmarcou: l.motivo_desmarcou ?? null, pedido_medico_retorno: !!l.pedido_medico_retorno,
    nota_interna: l.nota_interna ?? null, lembretes_enviados: Array.isArray(l.lembretes_enviados) ? l.lembretes_enviados : [],
    criado_em: new Date(l.criado_em).toISOString(),
  };
}

const COLUNAS_CONSULTA = "id, telefone, profissional_id, profissional_nome, especialidade, inicio, fim, tipo, pagamento, status, motivo_falta, motivo_desmarcou, pedido_medico_retorno, nota_interna, lembretes_enviados, criado_em";

async function consultasDo(sb: Supa, tel: string): Promise<Consulta[]> {
  const { data, error } = await sb.from("ic_agt_consultas").select(COLUNAS_CONSULTA).eq("telefone", tel).order("inicio");
  if (error) {
    console.error(LOG, "consultas ilegiveis:", error.message);
    return [];
  }
  return ((data as any[]) || []).map(paraConsulta);
}

async function consultasAtivas(sb: Supa): Promise<Consulta[]> {
  const { data, error } = await sb.from("ic_agt_consultas").select(COLUNAS_CONSULTA)
    .in("status", [...STATUS_ATIVOS]).gte("inicio", new Date(Date.now() - 86400000).toISOString());
  if (error) {
    console.error(LOG, "agenda ativa ilegivel:", error.message);
    return [];
  }
  return ((data as any[]) || []).map(paraConsulta);
}

// Primeiro uso (ou #teste reiniciar): historico inicial para testar retorno,
// medico de antes, falta com motivo e desmarcacao.
async function semearHistorico(sb: Supa, tel: string, nome: string | null, profs: Profissional[], agora: Date): Promise<void> {
  const linhas = historicoInicial(agora, profs).map((c) => ({ ...c, telefone: tel, paciente_nome: nome, origem: "historico_inicial" }));
  if (!linhas.length) return;
  const { error } = await sb.from("ic_agt_consultas").insert(linhas);
  if (error) console.error(LOG, "historico inicial nao gravado:", error.message);
}

async function nomeDoCard(sb: Supa, tel: string): Promise<string | null> {
  const { data } = await sb.from("clientes_crm").select("nome").eq("numero_whatsapp", tel).is("deleted_at", null).limit(1).maybeSingle();
  const nome = String((data as any)?.nome || "").replace(/\s+\d{4}$/, "").trim();
  if (!nome || /^sem\s*nome/i.test(nome)) return null;
  return nome.split(/\s+/)[0].replace(/[^\p{L}'-]/gu, "") || null;
}

// ---------------------------------------------------------------------------
// Envio como pessoa (le, digita, um balao por vez)
// ---------------------------------------------------------------------------

async function enviarBaloes(sb: Supa, tel: string, baloes: string[], messageIdLido: string | null, leitura: number, simular = false): Promise<number> {
  return (await enviarBaloesComIds(sb, tel, baloes, messageIdLido, leitura, simular)).enviados;
}

async function enviarBaloesComIds(sb: Supa, tel: string, baloes: string[], messageIdLido: string | null, leitura: number, simular = false): Promise<Envio> {
  const ids: Record<string, string> = {};
  // Simulador (ic-agenda-simulador): nada sai pelo WhatsApp.
  if (simular) return { enviados: baloes.length, ids };
  const canal = await canalDaCasa(sb, LOG);
  if (!canal) {
    console.error(LOG, "sem canal de envio");
    return { enviados: 0, ids };
  }
  const zapi = canal.provedor === "zapi" ? { instancia: canal.instancia, token: canal.token, clientToken: canal.clientToken } : null;
  if (zapi && messageIdLido) await lerMensagemZapi(zapi, tel, messageIdLido, LOG);
  if (leitura > 0) await esperar(msLeitura(leitura));
  let enviados = 0;
  for (let i = 0; i < baloes.length; i++) {
    if (i > 0) await esperar(1000 + Math.floor(Math.random() * 1500));
    const r = zapi
      ? await enviarTextoZapi({ canal: zapi, para: tel, texto: baloes[i], prefixoLog: LOG, delayTyping: segundosDigitando(baloes[i]) })
      : await enviarTextoCanal(canal, tel, baloes[i], LOG, { simularDigitacao: true });
    if (!r.ok) break;
    const wamid = String((r as any).wamid || "").trim();
    if (wamid && /^[A-Za-z0-9_-]{6,80}$/.test(wamid)) ids[wamid] = baloes[i].slice(0, 600);
    enviados++;
  }
  return { enviados, ids };
}

// Texto da mensagem que o paciente citou (um balao da Jully ou uma mensagem dele).
async function textoCitado(sb: Supa, tel: string, citadaId: string | null): Promise<string | null> {
  const id = String(citadaId || "").trim();
  if (!id || !/^[A-Za-z0-9_-]{6,80}$/.test(id)) return null;
  try {
    const { data: daJully } = await sb.from("ic_agt_mensagens").select("dados").eq("telefone", tel).eq("de", "jully")
      .not(`dados->ids->>${id}`, "is", null).order("id", { ascending: false }).limit(1);
    const t = (daJully as any[])?.[0]?.dados?.ids?.[id];
    if (t) return `Jully: ${String(t)}`;
    const { data: doPaciente } = await sb.from("ic_agt_mensagens").select("texto").eq("telefone", tel).eq("message_id", id).limit(1);
    const p = (doPaciente as any[])?.[0]?.texto;
    if (p) return `Paciente: ${String(p)}`;
    // Agenda no CRM: o balao da Jully saiu pelo envio do CRM e esta em crm_conversas.
    const { data: noCrm } = await sb.from("crm_conversas").select("mensagem, direcao").eq("zapi_message_id", id).limit(1);
    const c = (noCrm as any[])?.[0];
    if (c?.mensagem) return `${c.direcao === "enviada" ? "Jully" : "Paciente"}: ${String(c.mensagem)}`;
  } catch (e) {
    console.error(LOG, "mensagem citada nao encontrada:", e instanceof Error ? e.message : e);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ferramentas (o servidor executa e confere tudo)
// ---------------------------------------------------------------------------

type Estado = {
  sb: Supa;
  tel: string;
  agora: Date;
  profs: Profissional[];
  historico: Consulta[];
  nome: string | null;
  convenios: { operadora: string; status: string; carteirinha_final: string }[];
  // SQL 80: crm_ia_config.porto_ws_ligado = true -> Porto conferida de verdade.
  portoReal: boolean;
  // SQL 85: crm_ia_config.amil_ws_ligado = true -> Amil conferida de verdade.
  amilReal?: boolean;
  // SQL 81: agenda real no Support Clinic (a maquina grava cada reserva).
  agendaReal: boolean;
  notaSc: string;
  // Rodada da nova tentativa automatica (o paciente ja ouviu "estou finalizando").
  retomadaAuto?: boolean;
  // Falhou de novo e ha outra tentativa marcada: nao manda mensagem nesta rodada.
  silenciar?: boolean;
  // Agenda no CRM (SQL 84): o atendimento normal entrega o envio e os avisos.
  ganchos?: GanchosCrm;
};

async function comGancho(nome: string, f: () => Promise<unknown>): Promise<void> {
  try {
    await f();
  } catch (e) {
    console.error(LOG, `gancho ${nome} falhou:`, e instanceof Error ? e.message : e);
  }
}

function soConsultaDoPaciente(e: Estado, id: unknown): Consulta | null {
  return e.historico.find((c) => c.id === String(id || "")) || null;
}

async function executarFerramenta(e: Estado, nome: string, input: any): Promise<Record<string, unknown>> {
  if (nome === "buscar_horarios") {
    const bloqueio = bloqueioDaBusca(input?.pagamento, e.convenios);
    if (bloqueio) return { ok: false, ...bloqueio };
    const ativas = await consultasAtivas(e.sb);
    const r = buscarOpcoes({
      profissionais: e.profs, consultasAtivas: ativas, historico: e.historico,
      especialidades: Array.isArray(input?.especialidades) ? input.especialidades.map(String) : [],
      profissionalPreferido: input?.profissional_preferido ?? null, turno: input?.turno, aPartirDe: input?.a_partir_de ?? null,
      tipo: input?.tipo === "retorno" ? "retorno" : "primeira", pedidoMedicoRetorno: !!input?.pedido_medico_retorno, agora: e.agora,
    });
    await gravarMensagem(e.sb, e.tel, "ferramenta", resumoOpcoes(r), { ferramenta: nome, entrada: input, resultado: r });
    return r as unknown as Record<string, unknown>;
  }

  if (nome === "conferir_convenio") {
    const operadora = String(input?.operadora || "");
    const carteirinha = String(input?.carteirinha || "");
    const opChave = chaveOperadora(operadora);
    const opWS: OperadoraWS | null = opChave === "porto" && e.portoReal ? "porto" : opChave === "amil" && e.amilReal ? "amil" : null;
    const real = opWS !== null;
    const r = opWS
      ? await conferirConvenioWS(e.sb, opWS, carteirinha, `agenda_teste:${e.tel}`)
      : conferirConvenioTeste(operadora, carteirinha, input?.plano ? String(input.plano) : null);
    const final = soDigitos(carteirinha).slice(-4);
    e.convenios.push({ operadora: r.operadora, status: r.status, carteirinha_final: final });
    await gravarMensagem(e.sb, e.tel, "ferramenta", `convênio ${r.operadora}: ${r.status}${opWS ? ` (${opWS === "amil" ? "Amil" : "Porto"}, webservice)` : ""}`, {
      ferramenta: nome, operadora: r.operadora, plano: input?.plano ?? null, carteirinha_final: final, resultado: r.status,
      real,
      // Só quando a Porto não respondeu: a nova conferência automática precisa do número.
      ...(real && r.status === "portal_indisponivel" ? { carteirinha_repescagem: soDigitos(carteirinha) } : {}),
    });
    return r as unknown as Record<string, unknown>;
  }

  if (nome === "reservar") {
    const itens = Array.isArray(input?.itens) ? input.itens.map((i: any) => ({ profissional_id: String(i?.profissional_id || ""), inicio: String(i?.inicio || "") })) : [];
    const tipo = input?.tipo === "retorno" ? "retorno" : "primeira";
    if (!cpfValido(String(input?.cpf || ""))) return { ok: false, erro: "cpf_invalido", orientacao: "Peça o CPF de novo, com gentileza (11 números)." };
    const nomeCompleto = String(input?.nome_completo || "").replace(/\s+/g, " ").trim();
    if (nomeCompleto.split(" ").length < 2) return { ok: false, erro: "nome_incompleto", orientacao: "Peça o nome completo." };
    const pagamento = String(input?.pagamento || "particular").trim();
    const op = chaveOperadora(pagamento);
    if (op !== "particular") {
      const ok = e.convenios.some((c) => c.operadora === op && c.status === "ativo");
      if (!ok) return { ok: false, erro: "convenio_nao_conferido", orientacao: "Confira o convênio com conferir_convenio antes de marcar pelo convênio (ou marque como particular, se a pessoa preferir)." };
    }
    const substitui = input?.substitui_consulta_id ? soConsultaDoPaciente(e, input.substitui_consulta_id) : null;
    if (input?.substitui_consulta_id && !substitui) return { ok: false, erro: "consulta_para_remarcar_nao_encontrada" };
    const ativas = await consultasAtivas(e.sb);
    const v = validarReserva({
      itens, profissionais: e.profs, consultasAtivas: ativas, historico: e.historico, tipo,
      pedidoMedicoRetorno: !!input?.pedido_medico_retorno, ignorarConsultaId: substitui?.id ?? null, agora: e.agora,
    });
    if (!v.ok) {
      await gravarMensagem(e.sb, e.tel, "ferramenta", `reserva recusada: ${v.erro}`, { ferramenta: nome, entrada: { ...input, cpf: "***" }, erro: v.erro, detalhe: v.detalhe ?? null });
      return { ok: false, erro: v.erro, detalhe: v.detalhe ?? null };
    }
    const nota = notaInternaFalta(e.historico, e.agora);
    const cpf = soDigitos(String(input.cpf));
    // Agenda real: cada horario e gravado no Support Clinic pela maquina ANTES
    // de virar consulta aqui. Falhou = nada e confirmado ao paciente.
    const scIds: { pedido: string; sc: string }[] = [];
    if (e.agendaReal) {
      for (const it of v.itens) {
        const prof = e.profs.find((p) => p.id === it.profissional_id)!;
        const g = await gravarNoSupportClinic(e, it, prof, nomeCompleto, cpf, tipo);
        await gravarMensagem(e.sb, e.tel, "ferramenta", g.ok
          ? `support clinic: gravado ${horaLegivel(it.inicio)} ${it.especialidade} (agendamento ${g.sc || "?"})`
          : `support clinic: NÃO gravado ${horaLegivel(it.inicio)} ${it.especialidade} (${g.erro})`, {
          ferramenta: "support_clinic", pedido: g.pedido, ok: g.ok, erro: g.ok ? null : g.erro, sc_agendamento_id: g.ok ? g.sc : null,
        });
        if (!g.ok) {
          const ocupado = /ocupad|indispon|choque/i.test(g.erro);
          if (ocupado && e.profs.find((p) => p.id === it.profissional_id)?.livres) {
            prof.livres = (prof.livres || []).filter((l) => l.inicio !== it.inicio);
          }
          // Falha tecnica (robo fora, ocupado ou reiniciando): a Jully tenta de
          // novo sozinha e o paciente recebe uma mensagem so, com o resultado.
          const tentativa = ocupado ? 0 : await agendarNovaTentativa(e, it);
          if (tentativa && e.retomadaAuto) e.silenciar = true;
          return {
            ok: false, erro: ocupado ? "horario_ocupado" : "sistema_da_clinica_nao_confirmou",
            ja_gravados: scIds.length,
            orientacao: ocupado
              ? "Esse horário acabou de ser ocupado na agenda da clínica. Busque de novo e ofereça outro."
              : tentativa
                ? "A reserva ainda está sendo finalizada no sistema da clínica e você vai tentar de novo sozinha em poucos minutos. Diga numa frase curta que está finalizando a reserva e confirma aqui em instantes. Não diga que falhou, não diga que está marcado e não ofereça outro horário."
                : "Não deu para confirmar no sistema da clínica agora. Não diga que está marcado; diga que vai confirmar e já retorna, sem detalhes técnicos.",
          };
        }
        scIds.push({ pedido: g.pedido, sc: g.sc });
      }
    }
    const linhas = v.itens.map((it, i) => ({
      telefone: e.tel, paciente_nome: nomeCompleto, cpf_final: cpf.slice(-4), profissional_id: it.profissional_id,
      profissional_nome: it.profissional, especialidade: it.especialidade, inicio: it.inicio, fim: it.fim, tipo, pagamento: op === "particular" ? "particular" : pagamento,
      carteirinha_final: input?.carteirinha ? soDigitos(String(input.carteirinha)).slice(-4) : null, status: "agendada",
      pedido_medico_retorno: !!input?.pedido_medico_retorno, nota_interna: nota, origem: "jully",
      ...(e.agendaReal ? { sc_pedido_id: scIds[i]?.pedido ?? null, sc_agendamento_id: scIds[i]?.sc || null } : {}),
    }));
    const { data, error } = await e.sb.from("ic_agt_consultas").insert(linhas).select(COLUNAS_CONSULTA);
    if (error) {
      // Corrida: alguem pegou o horario entre a conferencia e a gravacao (indice unico).
      const ocupado = /duplicate|unique|ic_agt_consultas_horario/i.test(error.message);
      console.error(LOG, "reserva nao gravada:", error.message);
      return { ok: false, erro: ocupado ? "horario_ocupado" : "falha_ao_gravar" };
    }
    if (substitui) {
      await e.sb.from("ic_agt_consultas").update({ status: "desmarcada", motivo_desmarcou: String(input?.motivo_remarcacao || "remarcou") , atualizado_em: new Date().toISOString() })
        .eq("id", substitui.id).eq("telefone", e.tel);
    }
    const novas = ((data as any[]) || []).map(paraConsulta);
    e.historico.push(...novas);
    if (substitui) substitui.status = "desmarcada";
    await gravarMensagem(e.sb, e.tel, "ferramenta", `reservado: ${novas.map((c) => `${diaLegivel(diaLocal(new Date(c.inicio)))} ${horaLegivel(c.inicio)} ${c.especialidade}`).join(" + ")}`, {
      ferramenta: nome, consultas: novas.map((c) => c.id), substitui: substitui?.id ?? null, nota_interna: nota,
    });
    if (e.ganchos) await comGancho("aoReservar", () => e.ganchos!.aoReservar(novas, substitui));
    return {
      ok: true,
      consultas: novas.map((c) => ({ id: c.id, dia: diaLegivel(diaLocal(new Date(c.inicio))), hora: horaLegivel(c.inicio), profissional: c.profissional_nome, especialidade: c.especialidade })),
      remarcou: substitui ? substitui.id : null,
    };
  }

  if (nome === "desmarcar") {
    const c = soConsultaDoPaciente(e, input?.consulta_id);
    if (!c || !(STATUS_ATIVOS as readonly string[]).includes(c.status)) return { ok: false, erro: "consulta_nao_encontrada" };
    const motivo = String(input?.motivo || "").slice(0, 300) || "não informado";
    const { error } = await e.sb.from("ic_agt_consultas").update({ status: "desmarcada", motivo_desmarcou: motivo, atualizado_em: new Date().toISOString() })
      .eq("id", c.id).eq("telefone", e.tel);
    if (error) return { ok: false, erro: "falha_ao_gravar" };
    c.status = "desmarcada";
    c.motivo_desmarcou = motivo;
    await gravarMensagem(e.sb, e.tel, "ferramenta", `desmarcada: ${c.id}`, { ferramenta: nome, consulta: c.id, motivo });
    if (e.ganchos) await comGancho("aoDesmarcar", () => e.ganchos!.aoDesmarcar(c, motivo));
    return { ok: true };
  }

  if (nome === "confirmar_presenca") {
    const c = soConsultaDoPaciente(e, input?.consulta_id);
    if (!c || !(STATUS_ATIVOS as readonly string[]).includes(c.status)) return { ok: false, erro: "consulta_nao_encontrada" };
    await e.sb.from("ic_agt_consultas").update({ status: "confirmada", atualizado_em: new Date().toISOString() }).eq("id", c.id).eq("telefone", e.tel);
    c.status = "confirmada";
    await gravarMensagem(e.sb, e.tel, "ferramenta", `confirmada: ${c.id}`, { ferramenta: nome, consulta: c.id });
    return { ok: true };
  }

  if (nome === "registrar_motivo_falta") {
    const c = soConsultaDoPaciente(e, input?.consulta_id);
    if (!c || c.status !== "faltou") return { ok: false, erro: "falta_nao_encontrada" };
    const motivo = String(input?.motivo || "").slice(0, 300);
    if (!motivo) return { ok: false, erro: "motivo_vazio" };
    await e.sb.from("ic_agt_consultas").update({ motivo_falta: motivo, atualizado_em: new Date().toISOString() }).eq("id", c.id).eq("telefone", e.tel);
    c.motivo_falta = motivo;
    await gravarMensagem(e.sb, e.tel, "ferramenta", `motivo da falta: ${motivo}`, { ferramenta: nome, consulta: c.id, motivo });
    return { ok: true };
  }

  if (nome === "passar_para_equipe") {
    const motivo = String(input?.motivo || "outro");
    const resumo = String(input?.resumo || "").slice(0, 500);
    // Fora do CRM (teste separado) nada vai ao grupo nem ao time: fica registrado.
    let avisada = false;
    if (e.ganchos) {
      try {
        avisada = await e.ganchos.passarParaEquipe(motivo, resumo);
      } catch (err) {
        console.error(LOG, "gancho passarParaEquipe falhou:", err instanceof Error ? err.message : err);
      }
    }
    await gravarMensagem(e.sb, e.tel, "ferramenta", `${e.ganchos ? (avisada ? "passou para a equipe" : "passagem registrada no CRM (aviso não saiu)") : "passaria para a equipe"}: ${motivo}`, {
      ferramenta: nome, motivo, resumo, no_crm: !!e.ganchos, avisada,
    });
    return { ok: true, observacao: "Equipe avisada. Diga à pessoa que a equipe vai dar sequência, sem prometer horário." };
  }

  return { ok: false, erro: "ferramenta_desconhecida" };
}

// ---------------------------------------------------------------------------
// IA (Claude com ferramentas)
// ---------------------------------------------------------------------------

async function chamarClaude(apiKey: string, modelo: string, sistema: string, mensagens: any[]): Promise<{ data: any; ok: boolean; status: number }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 50000);
  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: modelo, max_tokens: 1500, system: sistema, tools: FERRAMENTAS_AGENDA, messages: mensagens }),
      signal: ctl.signal,
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) console.error(LOG, "Anthropic devolveu", r.status, String(data?.error?.message || "").slice(0, 200));
    return { data, ok: r.ok, status: r.status };
  } catch (err) {
    console.error(LOG, "IA sem resposta:", err instanceof Error ? err.message : err);
    return { data: null, ok: false, status: 0 };
  } finally {
    clearTimeout(t);
  }
}

async function responderComIA(e: Estado, cfg: Record<string, string>, sistema: string, conversa: string): Promise<{ texto: string; tokensIn: number; tokensOut: number; erro: string | null; ferramentas: string[] }> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
  if (!apiKey) return { texto: "", tokensIn: 0, tokensOut: 0, erro: "sem_chave", ferramentas: [] };
  const modelo = cfg.modelo || "claude-sonnet-5-5";
  const mensagens: any[] = [{ role: "user", content: conversa }];
  let tokensIn = 0, tokensOut = 0;
  const usadas: string[] = [];
  let revisou = false;
  for (let rodada = 0; rodada < MAX_RODADAS_FERRAMENTA; rodada++) {
    const r = await chamarClaude(apiKey, modelo, sistema, mensagens);
    if (!r.ok || !r.data) return { texto: "", tokensIn, tokensOut, erro: `http_${r.status}`, ferramentas: usadas };
    tokensIn += r.data?.usage?.input_tokens || 0;
    tokensOut += r.data?.usage?.output_tokens || 0;
    const blocos: any[] = Array.isArray(r.data.content) ? r.data.content : [];
    const chamadas = blocos.filter((b) => b?.type === "tool_use");
    if (chamadas.length) {
      mensagens.push({ role: "assistant", content: blocos });
      const resultados = [];
      for (const ch of chamadas) {
        usadas.push(ch.name);
        let res: Record<string, unknown>;
        try {
          res = await executarFerramenta(e, ch.name, ch.input || {});
        } catch (err) {
          console.error(LOG, "ferramenta falhou:", ch.name, err instanceof Error ? err.message : err);
          res = { ok: false, erro: "falha_interna" };
        }
        resultados.push({ type: "tool_result", tool_use_id: ch.id, content: JSON.stringify(res).slice(0, 12000) });
      }
      mensagens.push({ role: "user", content: resultados });
      continue;
    }
    const texto = blocos.filter((b) => b?.type === "text").map((b) => String(b.text || "")).join("\n\n").trim();
    const baloes = partesDaResposta(paraWhatsApp(texto));
    const bloqueio = !baloes.length ? "vazio" : motivoBloqueioAgenda(baloes) || (afirmaReservaSemReservar(baloes, usadas.includes("reservar")) ? "reserva_antes_de_gravar" : null);
    if (bloqueio && !revisou) {
      // Uma revisao: pede para reescrever sem o que a trava barrou.
      revisou = true;
      mensagens.push({ role: "assistant", content: blocos.length ? blocos : [{ type: "text", text: "(vazio)" }] });
      mensagens.push({ role: "user", content: `A revisão do Instituto barrou essa resposta (motivo: ${bloqueio}). Reescreva a resposta ao paciente seguindo as regras, sem isso.` });
      continue;
    }
    return { texto: bloqueio ? "" : texto, tokensIn, tokensOut, erro: bloqueio ? `bloqueada_${bloqueio}` : null, ferramentas: usadas };
  }
  return { texto: "", tokensIn, tokensOut, erro: "rodadas_esgotadas", ferramentas: usadas };
}

function horaCurta(iso: string): string {
  const p = partesNoFuso(new Date(iso));
  return `${String(p.dia).padStart(2, "0")}/${String(p.mes).padStart(2, "0")} ${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Comandos do numero de teste
// ---------------------------------------------------------------------------

async function tratarComando(sb: Supa, tel: string, comando: string, profs: Profissional[], agora: Date, messageId: string, simular = false, real = false): Promise<Record<string, unknown>> {
  const nome = await nomeDoCard(sb, tel);
  let resposta: string[] = [];
  if (comando === "reiniciar") {
    await sb.from("ic_agt_consultas").delete().eq("telefone", tel);
    await sb.from("ic_agt_mensagens").delete().eq("telefone", tel);
    if (real) {
      resposta = ["🧪 Teste reiniciado: conversa apagada. Agenda REAL do Support Clinic (agendamentos com a descrição de teste). O que já foi gravado no Support Clinic continua lá até ser desmarcado."];
    } else {
      await semearHistorico(sb, tel, nome, profs, agora);
      resposta = ["🧪 Teste reiniciado: conversa apagada e histórico inicial recriado (gastro há 50 dias, endócrino há 20 dias, falta na nutrição às 10h45 e psicologia desmarcada). Pode começar a conversa."];
    }
  } else if (comando === "agenda") {
    const cs = ordenarPorInicio(await consultasDo(sb, tel));
    resposta = [cs.length
      ? "🧪 Suas consultas de teste:\n" + cs.map((c) => `• ${horaCurta(c.inicio)} ${c.especialidade} (${c.profissional_nome}) · ${c.status}${c.motivo_falta ? ` · falta: ${c.motivo_falta}` : ""}${c.nota_interna ? `\n   nota ao médico: ${c.nota_interna}` : ""}`).join("\n")
      : "🧪 Nenhuma consulta de teste."];
  } else if (comando === "faltei") {
    const cs = await consultasDo(sb, tel);
    const alvo = ordenarPorInicio(cs).find((c) => (STATUS_ATIVOS as readonly string[]).includes(c.status));
    if (!alvo) {
      resposta = ["🧪 Não há consulta marcada para simular a falta. Marque uma com a Jully primeiro."];
    } else {
      // A falta so faz sentido no passado: a consulta vai para ontem, no mesmo horario.
      const dur = Date.parse(alvo.fim) - Date.parse(alvo.inicio);
      const ini = new Date(Date.parse(alvo.inicio));
      const ontem = new Date(agora.getTime() - 86400000);
      ini.setUTCFullYear(ontem.getUTCFullYear(), ontem.getUTCMonth(), ontem.getUTCDate());
      if (ini.getTime() > agora.getTime()) ini.setTime(ini.getTime() - 86400000);
      alvo.inicio = ini.toISOString();
      alvo.fim = new Date(ini.getTime() + dur).toISOString();
      await sb.from("ic_agt_consultas").update({ status: "faltou", motivo_falta: null, inicio: alvo.inicio, fim: alvo.fim, atualizado_em: new Date().toISOString() }).eq("id", alvo.id);
      await gravarMensagem(sb, tel, "sistema", `falta simulada: ${alvo.id}`, { comando, consulta: alvo.id }, messageId);
      const baloes = textoPosFalta(nome, alvo);
      const env = await enviarBaloes(sb, tel, baloes, null, 0, simular);
      await gravarMensagem(sb, tel, "jully", baloes.join("\n\n"), { pos_falta: alvo.id, enviados: env });
      return { agenda_teste: "comando", comando, enviados: env };
    }
  } else if (comando === "lembrete") {
    const cs = await consultasDo(sb, tel);
    const prox = ordenarPorInicio(cs).find((c) => (STATUS_ATIVOS as readonly string[]).includes(c.status) && Date.parse(c.inicio) > agora.getTime());
    if (!prox) {
      resposta = ["🧪 Não há consulta futura para lembrar. Marque uma com a Jully primeiro."];
    } else {
      const doDia = cs.filter((c) => (STATUS_ATIVOS as readonly string[]).includes(c.status) && diaLocal(new Date(c.inicio)) === diaLocal(new Date(prox.inicio)));
      const faltamH = (Date.parse(prox.inicio) - agora.getTime()) / 3600000;
      const chave: ChaveLembrete = faltamH <= 3 ? "3h" : faltamH <= 24 ? "24h" : "48h";
      const baloes = textoLembrete(chave, nome, doDia);
      await gravarMensagem(sb, tel, "sistema", `lembrete simulado ${chave}`, { comando, consultas: doDia.map((c) => c.id) }, messageId);
      const env = await enviarBaloes(sb, tel, baloes, null, 0, simular);
      await gravarMensagem(sb, tel, "jully", baloes.join("\n\n"), { lembrete: chave, consultas: doDia.map((c) => c.id), enviados: env, simulado: true });
      return { agenda_teste: "comando", comando, enviados: env };
    }
  } else {
    resposta = TEXTO_AJUDA_TESTE;
  }
  const env = await enviarBaloes(sb, tel, resposta, null, 0, simular);
  await gravarMensagem(sb, tel, "sistema", resposta.join("\n\n"), { comando, enviados: env }, messageId);
  return { agenda_teste: "comando", comando, enviados: env };
}

// ---------------------------------------------------------------------------
// Entrada: mensagem do numero de teste
// ---------------------------------------------------------------------------

// Devolve null quando o numero nao esta no teste (o fluxo normal segue).
// Nunca lanca erro: fora do teste qualquer falha devolve null (a Jully de
// sempre atende); dentro do teste, a falha fica no log e nao cai na Jully de sempre.
export async function tratarAgendaTeste(sb: Supa, telBruto: string, messageId: string, texto: string, citadaId: string | null = null): Promise<Record<string, unknown> | null> {
  let cfg: Record<string, string> | null = null;
  try {
    cfg = await lerConfig(sb);
  } catch (e) {
    console.error(LOG, "config falhou:", e instanceof Error ? e.message : e);
    return null;
  }
  if (!cfg) return null;
  const tel = canonicoTelefone(telBruto);
  // Agenda no CRM (SQL 84): o paciente segue o fluxo normal (card, conversa,
  // avisos) e a ic-ia-pre-atendimento chama atenderAgendaNoCrm.
  if (agendaNoCrm(cfg, tel)) return null;
  if (!agendaTesteLigadaPara(cfg, tel)) return null;
  // O teste de check-in (SQL 64), se ligado para o mesmo numero, tem prioridade.
  if (numerosTeste(cfg.checkin_numeros_teste).includes(tel)) return null;
  try {
    return await atenderNoTeste(sb, cfg, tel, messageId, texto, false, citadaId);
  } catch (e) {
    console.error(LOG, "falhou:", e instanceof Error ? e.message : e);
    return { agenda_teste: "erro" };
  }
}

// simular = true: usado so pelo ic-agenda-simulador (telefones ficticios 5500000000NNN);
// nao espera o agrupamento e nao envia nada pelo WhatsApp.
export async function atenderNoTeste(sb: Supa, cfg: Record<string, string>, tel: string, messageId: string, texto: string, simular = false, citadaId: string | null = null): Promise<Record<string, unknown> | null> {

  const agora0 = new Date();
  const real = agendaRealPara(cfg, tel) && !simular;
  const profs = await lerProfissionais(sb, real);
  if (!profs.length) {
    console.error(LOG, real ? "agenda real vazia (SQL 81 aplicado?)" : "agenda ficticia vazia (SQL 66 aplicado?)");
    return null;
  }
  // Idempotencia: a mesma mensagem (reenvio do provedor) nao responde duas vezes.
  const { data: jaVeio } = await sb.from("ic_agt_mensagens").select("id").eq("message_id", messageId).limit(1);
  if (jaVeio && (jaVeio as any[]).length) return { agenda_teste: "repetida" };

  const comando = lerComandoTeste(texto);
  if (comando) {
    // Primeiro uso: cria o historico inicial antes do comando.
    const { count } = await sb.from("ic_agt_consultas").select("id", { count: "exact", head: true }).eq("telefone", tel);
    if (!count && comando !== "reiniciar" && !real) await semearHistorico(sb, tel, await nomeDoCard(sb, tel), profs, agora0);
    return await tratarComando(sb, tel, comando, profs, agora0, messageId, simular, real);
  }

  // 1) Guarda a mensagem (toda a conversa fica no banco).
  // Resposta citando uma mensagem: guarda o texto citado junto (a Jully le os dois).
  const citada = await textoCitado(sb, tel, citadaId);
  const entradaId = await gravarMensagem(sb, tel, "paciente", texto, citada ? { citou: citada.slice(0, 600) } : null, messageId);
  if (entradaId === null) return null;

  // 2) Mensagens seguidas: espera e responde tudo junto (so a ultima rodada responde).
  if (!simular) await esperar(MS_AGRUPAR_AGENDA);
  const { data: depois } = await sb.from("ic_agt_mensagens").select("id").eq("telefone", tel).eq("de", "paciente").gt("id", entradaId).limit(1);
  if (depois && (depois as any[]).length) return { agenda_teste: "agrupada" };

  return await responderAgora(sb, cfg, tel, profs, messageId, texto, simular, null);
}

// Monta o contexto, chama a IA e envia. Com "novidade" (sem mensagem nova do
// paciente), a Jully retoma a conversa por conta propria (ex.: o convenio que
// nao deu para conferir agora foi conferido de novo).
const FERRAMENTAS_QUE_MUDAM = new Set(["reservar", "desmarcar", "confirmar_presenca", "registrar_motivo_falta", "passar_para_equipe"]);

async function responderAgora(
  sb: Supa, cfg: Record<string, string>, tel: string, profs: Profissional[], messageId: string | null, texto: string,
  simular: boolean, novidade: string | null, retomadaAuto = false, ganchos: GanchosCrm | null = null,
): Promise<Record<string, unknown>> {
  const agora = new Date();
  const nome = await nomeDoCard(sb, tel);
  const real = agendaRealPara(cfg, tel) && !simular;
  // Agenda no CRM, rodada sozinha (lembrete nao passa aqui; nova tentativa,
  // repescagem): os avisos ao time e o card valem igual.
  const noCrm = !simular && agendaNoCrm(cfg, tel);
  if (!ganchos && noCrm) {
    const card = await cardDoTelefone(sb, tel);
    if (card) ganchos = ganchosDeAvisos(sb, cfg, tel, card, { funilAutomatico: String(cfg.funil_automatico ?? "true").toLowerCase() !== "false" });
  }
  const { count } = await sb.from("ic_agt_consultas").select("id", { count: "exact", head: true }).eq("telefone", tel);
  if (!count && !real) await semearHistorico(sb, tel, nome, profs, agora);
  const historico = await consultasDo(sb, tel);

  // 3) Conversa dos ultimos dias (paciente, Jully e o que as ferramentas fizeram).
  const desde = new Date(agora.getTime() - DIAS_CONTEXTO_AGENDA * 86400000).toISOString();
  const { data: msgs } = await sb.from("ic_agt_mensagens").select("id, de, texto, dados, criado_em")
    .eq("telefone", tel).gte("criado_em", desde).order("id", { ascending: false }).limit(MAX_MENSAGENS_CONTEXTO);
  const linhas = ((msgs as any[]) || []).reverse();
  const pendentes: string[] = [];
  const hist: string[] = [];
  let ultimoPacienteId = 0;
  let ultimaBusca: string | null = null;
  let convenioConferido: string | null = null;
  const convenios: Estado["convenios"] = [];
  for (const l of linhas) {
    const em = horaCurta(l.criado_em);
    if (l.de === "paciente") {
      const cit = l.dados?.citou ? `[respondendo à mensagem citada: "${String(l.dados.citou).replace(/\s+/g, " ").slice(0, 300)}"] ` : "";
      hist.push(`Paciente (${em}): ${cit}${l.texto}`);
      pendentes.push(cit + String(l.texto));
      ultimoPacienteId = Math.max(ultimoPacienteId, Number(l.id) || 0);
    } else if (l.de === "jully") {
      hist.push(`Jully (${em}): ${l.texto}`);
      pendentes.length = 0;
    } else if (l.de === "ferramenta") {
      hist.push(`[registro ${em}] ${String(l.texto).split("\n")[0].slice(0, 200)}`);
      if (l.dados?.ferramenta === "buscar_horarios") ultimaBusca = `(${em})\n${l.texto}`;
      if (l.dados?.ferramenta === "conferir_convenio") {
        convenioConferido = `${l.dados.operadora}: ${l.dados.resultado} (carteirinha final ${l.dados.carteirinha_final || "?"}, ${em})`;
        convenios.push({ operadora: String(l.dados.operadora), status: String(l.dados.resultado), carteirinha_final: String(l.dados.carteirinha_final || "") });
      }
    }
  }
  const ultimas = novidade ? "" : (pendentes.length ? pendentes : [texto]).join("\n");
  const cpfs = ultimas ? notaCpfs(ultimas) : null;
  const conversa = `CONVERSA ATÉ AGORA (últimos ${DIAS_CONTEXTO_AGENDA} dias):\n${hist.join("\n") || "(primeira mensagem)"}\n\n` +
    (novidade
      ? `NOVIDADE (o paciente não mandou mensagem nova; você retoma a conversa por conta própria, sem novo cumprimento longo):\n${novidade}`
      : `ÚLTIMA(S) MENSAGEM(NS) DO PACIENTE, AINDA SEM RESPOSTA:\n${ultimas}`) +
    (cpfs ? `\n\nCONFERÊNCIA DO CPF: ${cpfs}` : "");

  // 4) Prompt: a Jully de sempre, com o agendamento completo no lugar do antigo.
  const p = partesNoFuso(agora);
  const DIAS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
  const agoraLocal = `${DIAS[p.diaSemana]}, ${String(p.dia).padStart(2, "0")}/${String(p.mes).padStart(2, "0")}/${p.ano} ${String(p.hora).padStart(2, "0")}:${String(p.minuto).padStart(2, "0")}`;
  const base = removerSecoes(montarSystemPrompt({
    primeiroNome: nome, funil: null, etapa: null, exemplos: [], agoraLocal,
    persona: { nome: cfg.persona_nome || null, ficha: cfg.persona_ficha || null }, preAgendamento: null,
  }), SECOES_SUBSTITUIDAS);
  const especialidades = [...new Set(profs.filter((x) => x.ativo).map((x) => x.especialidade))];
  const sistema = montarPromptAgenda({
    base, agora, primeiroNome: nome, contexto: contextoPaciente(historico, agora), especialidades, ultimaBusca, convenioConferido,
  });

  // 5) IA com ferramentas.
  const estado: Estado = { sb, tel, agora, profs, historico, nome, convenios, portoReal: cfg.porto_ws_ligado === "true" && !simular,
    amilReal: cfg.amil_ws_ligado === "true" && !simular,
    agendaReal: real, notaSc: (cfg.agenda_sc_nota || "TESTE CRM - NÃO ATENDER. Agendado pela Jully (WhatsApp).").slice(0, 300),
    retomadaAuto, ...(ganchos ? { ganchos } : {}) };
  const inicio = Date.now();
  const ia = await responderComIA(estado, cfg, sistema, conversa);
  const latencia = Date.now() - inicio;
  const baloes = ia.texto ? partesDaResposta(paraWhatsApp(ia.texto)) : [...TEXTO_SEGURO_AGENDA];

  // 6) Chegou mensagem nova do paciente enquanto a IA pensava: a rodada dela
  // responde tudo junto (evita duas respostas seguidas). So descarta se esta
  // rodada nao mexeu na agenda (reserva/desmarcacao precisam ser contadas).
  if (!simular && !novidade && ultimoPacienteId && !ia.ferramentas.some((f) => FERRAMENTAS_QUE_MUDAM.has(f))) {
    const { data: nova } = await sb.from("ic_agt_mensagens").select("id").eq("telefone", tel).eq("de", "paciente")
      .gt("id", ultimoPacienteId).limit(1);
    if (nova && (nova as any[]).length) return { agenda_teste: "agrupada_depois" };
    // No CRM a mensagem nova ainda nao esta aqui (entra quando a rodada dela roda).
    if (ganchos?.chegouNova && await ganchos.chegouNova().catch(() => false)) return { agenda_teste: "agrupada_depois" };
  }

  // 6b) Nova tentativa automatica que falhou de novo, com outra ja marcada:
  // segura a mensagem (o paciente so recebe o resultado final).
  if (estado.silenciar) {
    await gravarMensagem(sb, tel, "sistema", "reserva ainda não gravada; nova tentativa automática marcada (mensagem segurada)", {
      ferramentas: ia.ferramentas, segurada: baloes.join("\n\n").slice(0, 500),
    });
    return { agenda_teste: "segurada_nova_tentativa" };
  }

  // 7) Envio como pessoa. No CRM: pela fila do atendimento normal (grava a conversa).
  // Fora do CRM, mas com a agenda no CRM ligada (lembrete, nova tentativa,
  // repescagem do convenio): envia direto e copia a conversa para o card.
  const envio = ganchos?.enviar
    ? await ganchos.enviar(baloes)
    : await enviarBaloesComIds(sb, tel, baloes, messageId, ultimas.length, simular);
  if (!ganchos?.enviar && noCrm) await espelharNoCrm(sb, tel, envio, baloes);
  const enviados = envio.enviados;
  await gravarMensagem(sb, tel, "jully", baloes.join("\n\n"), {
    enviados, ids: envio.ids, erro: ia.erro, ferramentas: ia.ferramentas, modelo: cfg.modelo || "claude-sonnet-5-5",
    tokens_entrada: ia.tokensIn, tokens_saida: ia.tokensOut, latencia_ms: latencia,
  });
  if (ia.erro) console.error(LOG, "resposta com problema:", ia.erro);
  return { agenda_teste: "respondida", enviados, erro: ia.erro };
}

// ---------------------------------------------------------------------------
// Agenda real DENTRO do atendimento normal (SQL 84, 29/12/2026)
// ---------------------------------------------------------------------------

export type MensagemCrm = { messageId: string; texto: string; citadaId: string | null };

// Chamado pela ic-ia-pre-atendimento depois das regras de sempre (equipe
// respondeu, urgencia, reclamacao, limites). "mensagens" = as do paciente ainda
// sem resposta, ja gravadas em crm_conversas. Entram tambem na conversa da agenda
// (ic_agt_mensagens), que guarda o que as ferramentas fizeram.
export async function atenderAgendaNoCrm(
  sb: Supa, tel: string, mensagens: MensagemCrm[], ganchos: GanchosCrm,
): Promise<Record<string, unknown>> {
  const cfg = await lerConfig(sb);
  if (!cfg) return { agenda_teste: "sem_config" };
  if (!agendaNoCrm(cfg, tel)) return { agenda_teste: "fora_da_agenda" };
  const profs = await lerProfissionais(sb, true);
  if (!profs.length) {
    console.error(LOG, "agenda real vazia (SQL 81 aplicado?)");
    return { agenda_teste: "agenda_vazia" };
  }
  const ultima = mensagens[mensagens.length - 1];
  if (!ultima) return { agenda_teste: "sem_mensagem" };
  // Comandos #teste: so nos numeros de teste (nunca para paciente).
  const comando = lerComandoTeste(ultima.texto);
  if (comando && agendaTesteLigadaPara(cfg, tel)) {
    return await tratarComando(sb, tel, comando, profs, new Date(), ultima.messageId, false, true);
  }
  let novas = 0;
  for (const m of mensagens) {
    const { data: jaVeio } = await sb.from("ic_agt_mensagens").select("id").eq("message_id", m.messageId).limit(1);
    if (jaVeio && (jaVeio as any[]).length) continue;
    const citada = await textoCitado(sb, tel, m.citadaId);
    const id = await gravarMensagem(sb, tel, "paciente", m.texto, citada ? { citou: citada.slice(0, 600) } : null, m.messageId);
    if (id !== null) novas++;
  }
  // Nada novo: so responde se a ultima resposta da Jully nao saiu (ex.: sem a vez
  // de enviar; o CRM chama de novo pela fila de pendentes). Senao e reenvio do
  // provedor ou outra rodada ja respondeu.
  if (!novas && !(await semRespostaEnviada(sb, tel))) return { agenda_teste: "repetida" };
  return await responderAgora(sb, cfg, tel, profs, ultima.messageId, ultima.texto, false, null, false, ganchos);
}

async function semRespostaEnviada(sb: Supa, tel: string): Promise<boolean> {
  const { data } = await sb.from("ic_agt_mensagens").select("de, dados").eq("telefone", tel)
    .in("de", ["paciente", "jully"]).order("id", { ascending: false }).limit(10);
  for (const l of (data as any[]) || []) {
    if (l.de === "paciente") return true;
    if (Number(l.dados?.enviados) > 0) return false;
  }
  return false;
}

// Mensagem que a agenda mandou fora da fila do CRM (lembrete, nova tentativa,
// repescagem): copia para a conversa do card, como mensagem da Jully.
async function espelharNoCrm(sb: Supa, tel: string, envio: Envio, baloes: string[], extra: Record<string, unknown> = {}): Promise<void> {
  if (!envio.enviados) return;
  try {
    const { data: cards } = await sb.from("clientes_crm").select("id, vendedor_id")
      .eq("numero_whatsapp", tel).is("deleted_at", null).order("ultima_mensagem_em", { ascending: false, nullsFirst: false }).limit(1);
    const card = (cards as any[])?.[0];
    if (!card) return;
    const porTexto = new Map<string, string>();
    for (const [wamid, t] of Object.entries(envio.ids)) porTexto.set(t, wamid);
    const agora = Date.now();
    const linhas = baloes.slice(0, envio.enviados).map((b, i) => ({
      cliente_crm_id: card.id, vendedor_id: card.vendedor_id, numero_lead: tel, direcao: "enviada", autor: "ia",
      mensagem: b, tipo: "texto", zapi_message_id: porTexto.get(b.slice(0, 600)) || null,
      criada_em: new Date(agora + i).toISOString(), payload_raw: { ia: true, agenda_real: true, ...extra },
    }));
    const { error } = await sb.from("crm_conversas").insert(linhas);
    if (error) console.error(LOG, "copia para o CRM recusada:", error.message);
  } catch (e) {
    console.error(LOG, "copia para o CRM falhou:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------
// Lembretes 48 h / 24 h / 3 h (chamado pelo varredor, 1x por minuto)
// ---------------------------------------------------------------------------

export async function lembretesAgendaTeste(sb: Supa, agora: Date = new Date()): Promise<number> {
  const cfg = await lerConfig(sb);
  if (!cfg) return 0;
  // null = todos (agenda real ligada para todos no CRM).
  const lista = telefonesDaAgenda(cfg);
  if (lista && !lista.length) return 0;
  try {
    await conveniosPendentes(sb, cfg, lista, agora);
  } catch (e) {
    console.error(LOG, "convenios pendentes:", e instanceof Error ? e.message : e);
  }
  try {
    await retomarReservaSc(sb, cfg, lista);
  } catch (e) {
    console.error(LOG, "retomar reserva:", e instanceof Error ? e.message : e);
  }
  try {
    await retomarAutomatico(sb, cfg, lista);
  } catch (e) {
    console.error(LOG, "nova tentativa automatica:", e instanceof Error ? e.message : e);
  }
  let q = sb.from("ic_agt_consultas").select(COLUNAS_CONSULTA).in("status", [...STATUS_ATIVOS])
    .gt("inicio", agora.toISOString()).lt("inicio", new Date(agora.getTime() + 49 * 3600000).toISOString());
  if (lista) q = q.in("telefone", lista);
  const { data, error } = await q;
  if (error) {
    console.error(LOG, "lembretes: consultas ilegiveis:", error.message);
    return 0;
  }
  const cs = ((data as any[]) || []).map(paraConsulta);
  // Agrupa por telefone + dia (varias consultas no mesmo dia = um lembrete so).
  const grupos = new Map<string, { chave: ChaveLembrete; consultas: Consulta[] }>();
  for (const c of cs) {
    const chave = lembreteDevido(c, agora);
    if (!chave) continue;
    const k = `${c.telefone}|${diaLocal(new Date(c.inicio))}|${chave}`;
    if (!grupos.has(k)) grupos.set(k, { chave, consultas: [] });
    grupos.get(k)!.consultas.push(c);
  }
  let enviados = 0;
  for (const [k, g] of grupos) {
    const tel = k.split("|")[0];
    // Trava antes de enviar: marca o lembrete; se outra rodada ja marcou, pula.
    const ids = g.consultas.map((c) => c.id);
    const { data: marcadas, error: errM } = await sb.rpc("ic_agt_marcar_lembrete", { p_ids: ids, p_chave: g.chave });
    if (errM) {
      console.error(LOG, "lembrete nao marcado:", errM.message);
      continue;
    }
    const doGrupo = g.consultas.filter((c) => ((marcadas as any[]) || []).map(String).includes(c.id));
    if (!doGrupo.length) continue;
    // Junta as outras consultas ativas do mesmo dia (o texto lista todas).
    const nome = await nomeDoCard(sb, tel);
    const baloes = textoLembrete(g.chave, nome, doGrupo);
    const envio = await enviarBaloesComIds(sb, tel, baloes, null, 0);
    const env = envio.enviados;
    if (agendaNoCrm(cfg, tel)) await espelharNoCrm(sb, tel, envio, baloes, { lembrete: g.chave });
    await gravarMensagem(sb, tel, "jully", baloes.join("\n\n"), { lembrete: g.chave, consultas: doGrupo.map((c) => c.id), enviados: env, ids: envio.ids });
    if (env) enviados++;
  }
  return enviados;
}

// ---------------------------------------------------------------------------
// Reserva que o Support Clinic nao gravou (falha do sistema, ja corrigida):
// crm_ia_config.agenda_sc_retomar = telefone(s) do teste. Uma vez so: a chave
// e limpa ANTES de responder, e a Jully retoma sozinha, tentando de novo o
// horario combinado com os dados que o paciente ja confirmou.
// ---------------------------------------------------------------------------

async function retomarReservaSc(sb: Supa, cfg: Record<string, string>, lista: string[] | null): Promise<number> {
  const pedidos = numerosTeste(cfg.agenda_sc_retomar || "").filter((t) => (!lista || lista.includes(t)) && agendaRealPara(cfg, t));
  if (!pedidos.length) return 0;
  const { data: limpou, error } = await sb.from("crm_ia_config").update({ valor: "" })
    .eq("chave", "agenda_sc_retomar").eq("valor", cfg.agenda_sc_retomar).select("chave");
  if (error || !(limpou as any[])?.length) return 0; // outra rodada ja pegou
  let feitas = 0;
  for (const tel of pedidos) {
    const profs = await lerProfissionais(sb, true);
    await responderAgora(sb, cfg, tel, profs, null, "", false,
      "A reserva anterior não foi gravada por uma falha no sistema da clínica, que já foi corrigida. " +
      "Tente reservar AGORA de novo o mesmo horário que a pessoa confirmou, com os dados que ela já informou (use buscar_horarios e reservar), sem pedir nada de novo. " +
      "Só diga que está confirmado se reservar der ok. Se falhar, diga que ainda não conseguiu e que a equipe vai verificar; não ofereça outro dia. Comece com uma frase curta dizendo que retornou como combinado.");
    feitas++;
  }
  return feitas;
}

// ---------------------------------------------------------------------------
// Nova tentativa AUTOMATICA (Fabio, 28/12): falha tecnica ao gravar no Support
// Clinic (robo fora, ocupado ou reiniciando) -> ate MAX_TENTATIVAS_SC em
// JANELA_TENTATIVAS_MIN, uma a cada ESPERA_TENTATIVA_MIN, so com a maquina
// viva. Fila em crm_ia_config.agenda_sc_retomar_auto (JSON [{tel, depois}]).
// Chamado junto com os lembretes (1x por minuto).
// ---------------------------------------------------------------------------

const MAX_TENTATIVAS_SC = 3;
const JANELA_TENTATIVAS_MIN = 20;
const ESPERA_TENTATIVA_MIN = 2;
const DESISTE_SEM_MAQUINA_MIN = 15;

type Tentativa = { tel: string; depois: string };

export function lerFilaTentativas(valor: string | undefined): Tentativa[] {
  try {
    const v = JSON.parse(valor || "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.tel === "string" && typeof x.depois === "string") : [];
  } catch {
    return [];
  }
}

async function gravarFila(sb: Supa, antes: string, fila: Tentativa[]): Promise<boolean> {
  const { data, error } = await sb.from("crm_ia_config").update({ valor: JSON.stringify(fila) })
    .eq("chave", "agenda_sc_retomar_auto").eq("valor", antes).select("chave");
  return !error && !!(data as any[])?.length;
}

// Devolve o numero da tentativa (1..MAX) ou 0 se nao marcou outra.
async function agendarNovaTentativa(e: Estado, it: ItemHorario): Promise<number> {
  try {
    const desde = new Date(Date.now() - JANELA_TENTATIVAS_MIN * 60000).toISOString();
    const { data: falhas } = await e.sb.from("ic_sc_pedidos").select("erro")
      .eq("telefone", e.tel).eq("profissional_id", it.profissional_id).eq("inicio", it.inicio)
      .in("status", ["erro", "expirado"]).gte("criado_em", desde);
    const tecnicas = ((falhas as any[]) || []).filter((f) => !/^horario_ocupado/i.test(String(f.erro || ""))).length;
    if (tecnicas >= MAX_TENTATIVAS_SC) return 0;
    for (let i = 0; i < 3; i++) {
      const { data: row } = await e.sb.from("crm_ia_config").select("valor").eq("chave", "agenda_sc_retomar_auto").maybeSingle();
      if (!row) {
        console.error(LOG, "nova tentativa: chave agenda_sc_retomar_auto ausente");
        return 0;
      }
      const antes = String((row as any).valor ?? "");
      const fila = lerFilaTentativas(antes).filter((x) => x.tel !== e.tel);
      fila.push({ tel: e.tel, depois: new Date(Date.now() + ESPERA_TENTATIVA_MIN * 60000).toISOString() });
      if (await gravarFila(e.sb, antes, fila)) return tecnicas || 1;
    }
  } catch (err) {
    console.error(LOG, "nova tentativa nao marcada:", err instanceof Error ? err.message : err);
  }
  return 0;
}

async function maquinaScViva(sb: Supa): Promise<boolean> {
  const { data } = await sb.from("ic_maquinas").select("sessoes").limit(20);
  const limite = Date.now() - DESISTE_SEM_MAQUINA_MIN * 60000;
  return ((data as any[]) || []).some((m) => {
    const s = m?.sessoes?.support_clinic;
    return !!s && ["logado", "relogou"].includes(String(s.estado)) && new Date(String(s.em)).getTime() >= limite;
  });
}

async function retomarAutomatico(sb: Supa, cfg: Record<string, string>, lista: string[] | null): Promise<number> {
  const antes = cfg.agenda_sc_retomar_auto ?? "";
  const fila = lerFilaTentativas(antes);
  if (!fila.length) return 0;
  const agora = Date.now();
  const vencidas = fila.filter((x) => new Date(x.depois).getTime() <= agora);
  if (!vencidas.length) return 0;
  const viva = await maquinaScViva(sb);
  // Sem maquina: espera ate DESISTE_SEM_MAQUINA_MIN; depois desiste e avisa.
  const fazer = vencidas.filter((x) => viva || agora - new Date(x.depois).getTime() >= DESISTE_SEM_MAQUINA_MIN * 60000);
  if (!fazer.length) return 0;
  const resto = fila.filter((x) => !fazer.includes(x));
  if (!(await gravarFila(sb, antes, resto))) return 0; // outra rodada ja pegou
  let feitas = 0;
  for (const t of fazer) {
    if ((lista && !lista.includes(t.tel)) || !agendaRealPara(cfg, t.tel)) continue;
    const profs = await lerProfissionais(sb, true);
    if (viva) {
      await responderAgora(sb, cfg, t.tel, profs, null, "", false,
        "Você disse à pessoa que estava finalizando a reserva. Tente reservar AGORA de novo o mesmo horário que ela confirmou, com os dados que ela já informou (use buscar_horarios e reservar), sem pedir nada de novo. " +
        "Se reservar der ok, confirme a consulta. Se o horário tiver sido ocupado, peça desculpas e ofereça os próximos horários. " +
        "Se ainda falhar, diga que não conseguiu concluir agora e que a equipe vai verificar, sem detalhes técnicos. Não repita cumprimento.", true);
    } else {
      await responderAgora(sb, cfg, t.tel, profs, null, "", false,
        "Você disse à pessoa que estava finalizando a reserva, mas o sistema da clínica continua sem responder. Não tente reservar de novo agora. " +
        "Diga que ainda não conseguiu concluir a reserva e que a equipe vai verificar; não diga que está marcado e não ofereça outro dia. Não repita cumprimento.");
    }
    feitas++;
  }
  return feitas;
}

// ---------------------------------------------------------------------------
// Convenio que nao deu para conferir (portal fora): a Jully confere de novo
// sozinha depois de MIN_REPESCAGEM e retoma a conversa com o resultado.
// Chamado junto com os lembretes (1x por minuto).
// ---------------------------------------------------------------------------

const MIN_REPESCAGEM = 5;
const MAX_HORAS_REPESCAGEM = 6;

async function conveniosPendentes(sb: Supa, cfg: Record<string, string>, lista: string[] | null, agora: Date): Promise<number> {
  const ate = new Date(agora.getTime() - MIN_REPESCAGEM * 60000).toISOString();
  const desde = new Date(agora.getTime() - MAX_HORAS_REPESCAGEM * 3600000).toISOString();
  let q = sb.from("ic_agt_mensagens").select("id, telefone, dados, criado_em")
    .eq("de", "ferramenta").eq("dados->>ferramenta", "conferir_convenio").gte("criado_em", desde).order("id");
  if (lista) q = q.in("telefone", lista);
  const { data, error } = await q;
  if (error) {
    console.error(LOG, "repescagem: leitura falhou:", error.message);
    return 0;
  }
  // Ultima conferencia de cada telefone: so repesca se ela foi portal_indisponivel.
  const ultima = new Map<string, any>();
  for (const l of (data as any[]) || []) ultima.set(String(l.telefone), l);
  let feitas = 0;
  for (const [tel, l] of ultima) {
    if (l.dados?.resultado !== "portal_indisponivel" || String(l.criado_em) > ate) continue;
    const opWS = l.dados?.real === true ? operadoraWSLigada(cfg, chaveOperadora(String(l.dados?.operadora || ""))) : null;
    const real = opWS !== null;
    if (l.dados?.real === true && !real) continue; // desligado no meio: não simula em cima de uma consulta real
    const r = opWS
      ? await conferirConvenioWS(sb, opWS, String(l.dados?.carteirinha_repescagem || ""), `agenda_teste:${tel}:repescagem`)
      : conferirDeNovoTeste(String(l.dados?.operadora || ""));
    // Grava antes de responder: a proxima rodada ja ve a conferencia nova e nao repete.
    const id = await gravarMensagem(sb, tel, "ferramenta", `convênio ${r.operadora}: ${r.status} (nova conferência)`, {
      ferramenta: "conferir_convenio", operadora: r.operadora, plano: l.dados?.plano ?? null,
      carteirinha_final: l.dados?.carteirinha_final ?? "", resultado: r.status, repescagem_de: l.id, real,
      ...(real && r.status === "portal_indisponivel" ? { carteirinha_repescagem: l.dados?.carteirinha_repescagem } : {}),
    });
    if (id === null) continue;
    const profs = await lerProfissionais(sb, agendaRealPara(cfg, tel));
    await responderAgora(sb, cfg, tel, profs, null, "", false,
      `Você conferiu de novo o convênio ${r.operadora} e agora deu: ${r.status}. ${r.orientacao} Avise a pessoa em uma frase e, se ela ainda quiser marcar, busque e ofereça os horários pelo convênio.`);
    feitas++;
  }
  return feitas;
}
