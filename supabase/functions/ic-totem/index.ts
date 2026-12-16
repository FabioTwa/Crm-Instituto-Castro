// ic-totem: ponte entre os aparelhos (totens e tablets) e o banco (SQL 65).
//
// Quem chama:
//   - o aplicativo do totem, com o header x-totem-senha (senha do aparelho,
//     criada por public.ic_totem_aparelho_definir; no banco fica só o hash);
//   - quem vigia (Claude Duet, análise de 1 h): GET ?t=<IC_TOTEM_STATUS_TOKEN>.
// Publicar: supabase functions deploy ic-totem --no-verify-jwt
//   (aparelho e vigia não têm login do Supabase; a autorização é a senha/token).
//
// CONTRATO
//   GET  ?t=TOKEN[&formato=json]   -> status SEM dado de paciente (texto curto; json se pedido)
//   POST {acao:'agenda'}           -> {ok, dia, agenda_de, sal, iteracoes, pacientes:[{chave, codigo,
//                                      nome_mascarado, primeiro_nome, convenio, token, consultas, checkin}]}
//                                     O CPF nunca sai daqui: vai só o código do dia (ver _shared/totem.ts).
//   POST {acao:'checkin', lote:[{id, chave, nome_curto, feito_em, offline, token}]}
//                                  -> {ok, itens:[{id, resultado:'gravado'|'ja_recebido'|'ja_feito'}]}
//   POST {acao:'sinal', versao, fila, agenda_de, erro?} -> {ok, agora}
//   POST {acao:'aviso', tipo:'cpf'|'naosou'|'sem', texto, chave?} -> {ok}
//   401 {ok:false, erro:'nao_autorizado'}   400 {ok:false, erro:...}
//
// VARIÁVEIS DE AMBIENTE
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (o Supabase injeta)
// Segredos (sal do CPF do dia e token da página de status) ficam no Vault e são
// lidos por public.ic_totem_config_funcao() (SQL 65b); nada para digitar no painel.
// Convênios que exigem token: crm_ia_config.totem_convenios_token (lista separada por vírgula).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { iguaisTempoConstante } from "../_shared/crypto.ts";
import { agendaParaAparelho, resumoStatus, validarLote } from "../_shared/totem.ts";

const LOG = "[ic-totem]";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-totem-senha",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function naoAutorizado(e: unknown): boolean {
  const m = (e as { code?: string; message?: string }) || {};
  return m.code === "42501" || /não autorizado/.test(String(m.message || ""));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

  const URL_SB = Deno.env.get("SUPABASE_URL") || "";
  const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!URL_SB || !SR) {
    console.error(LOG, "SUPABASE_URL/SERVICE_ROLE ausentes");
    return json({ ok: false, erro: "erro_interno" }, 500);
  }
  const sb = createClient(URL_SB, SR, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const { data: cfg, error: errCfg } = await sb.rpc("ic_totem_config_funcao");
    if (errCfg) throw errCfg;
    const segredoSal = String(cfg?.sal || "");
    const tokenStatus = String(cfg?.status_token || "");

    // ---- Status (vigia) ----
    if (req.method === "GET") {
      const u = new URL(req.url);
      const esperado = tokenStatus;
      if (!esperado || esperado.length < 24 || !iguaisTempoConstante(u.searchParams.get("t") || "", esperado)) {
        return json({ ok: false, erro: "nao_autorizado" }, 401);
      }
      const { data, error } = await sb.rpc("ic_totem_status");
      if (error) throw error;
      if (u.searchParams.get("formato") === "json") return json({ ok: true, ...data });
      return new Response(resumoStatus(data), {
        headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (req.method !== "POST") return json({ ok: false, erro: "metodo_nao_suportado" }, 405);

    const senha = req.headers.get("x-totem-senha") || "";
    if (senha.length < 24 || senha.length > 200) return json({ ok: false, erro: "nao_autorizado" }, 401);

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, erro: "payload_invalido" }, 400);
    }
    const acao = String(body?.acao || "");

    if (acao === "agenda") {
      const segredo = segredoSal;
      if (segredo.length < 24) {
        console.error(LOG, "segredo ic_totem_sal ausente no cofre");
        return json({ ok: false, erro: "erro_interno" }, 500);
      }
      const { data, error } = await sb.rpc("ic_totem_agenda_dia", { p_senha: senha });
      if (error) {
        if (naoAutorizado(error)) return json({ ok: false, erro: "nao_autorizado" }, 401);
        throw error;
      }
      const { data: conv } = await sb.from("crm_ia_config").select("valor").eq("chave", "totem_convenios_token").maybeSingle();
      const lista = String(conv?.valor || "").split(",");
      return json({ ok: true, ...(await agendaParaAparelho(data, segredo, lista)) });
    }

    if (acao === "checkin") {
      const v = validarLote(body.lote);
      if (!v.ok) return json({ ok: false, erro: v.erro }, 400);
      const { data, error } = await sb.rpc("ic_totem_checkin_lote", { p_senha: senha, p_lote: v.lote });
      if (error) {
        if (naoAutorizado(error)) return json({ ok: false, erro: "nao_autorizado" }, 401);
        throw error;
      }
      return json(data);
    }

    if (acao === "sinal") {
      const info: Record<string, unknown> = {
        versao: String(body.versao || "").slice(0, 40),
        fila: Math.max(0, Math.min(100000, Number(body.fila) || 0)),
      };
      if (body.agenda_de && !isNaN(new Date(String(body.agenda_de)).getTime())) info.agenda_de = String(body.agenda_de);
      if (body.erro) info.erro = String(body.erro).slice(0, 500);
      const { data, error } = await sb.rpc("ic_totem_sinal", { p_senha: senha, p_info: info });
      if (error) {
        if (naoAutorizado(error)) return json({ ok: false, erro: "nao_autorizado" }, 401);
        throw error;
      }
      return json(data);
    }

    if (acao === "aviso") {
      const tipo = String(body.tipo || "");
      if (!["cpf", "naosou", "sem"].includes(tipo)) return json({ ok: false, erro: "tipo_invalido" }, 400);
      const { error } = await sb.rpc("ic_totem_aviso", {
        p_senha: senha,
        p_tipo: tipo,
        p_texto: String(body.texto || "").slice(0, 200),
        p_chave: body.chave ? String(body.chave).slice(0, 100) : null,
      });
      if (error) {
        if (naoAutorizado(error)) return json({ ok: false, erro: "nao_autorizado" }, 401);
        throw error;
      }
      return json({ ok: true });
    }

    return json({ ok: false, erro: "acao_desconhecida" }, 400);
  } catch (e) {
    console.error(LOG, "erro:", e instanceof Error ? e.message : (e as { message?: string })?.message ?? e);
    return json({ ok: false, erro: "erro_interno" }, 500);
  }
});
