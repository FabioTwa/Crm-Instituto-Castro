// ic-guardiao: o relatorio semanal do Guardiao (SQL 77).
//
// Le SO numeros agregados do banco (public.ic_guardiao_entrada), pede ao Claude o relatorio em JSON,
// valida (_shared/guardiao.ts) e grava em public.ic_guardiao_relatorios.
//
// QUEM CHAMA
//   a) o cron do banco (segunda 7h de Sao Paulo e nova tentativa 7h15), com o header
//      x-ic-guardiao = token do cofre do banco (ic_guardiao_token), conferido por
//      public.ic_guardiao_token_confere (SQL 78); se existir o segredo IC_GUARDIAO_TOKEN, vale ele;
//   b) o botao "Gerar agora" da Mesa do Diretor, com o JWT de quem esta logado; a funcao confere
//      public.ic_painel_tem_acesso() COM o JWT da pessoa (nao com a service role).
//      Gerar custa uma chamada a IA: so quem tem o Painel Geral (por pessoa, SQL 60), nao todo usuario da Central.
// Publicar: supabase functions deploy ic-guardiao --no-verify-jwt
//   (o cron nao tem JWT; a autorizacao e o token ou o JWT conferido aqui dentro).
//
// CONTRATO
//   POST {acao:'gerar', semana_inicio?:'AAAA-MM-DD' (segunda), so_se_falhou?:boolean, origem?:'cron'|'nova_tentativa'|'manual'}
//     200 {ok:true, id, semana_inicio, status:'ok', sugestoes, descartadas}
//     200 {ok:true, ignorado:'ja_gerado'|'em_andamento'}
//     200 {ok:false, id, erro:'...'}   (falha ja gravada em ic_guardiao_relatorios, status 'erro')
//     401 nao_autorizado   403 sem_acesso   400 payload_invalido
//
// LGPD: o que vai para a API sao so agregados (nome, telefone e CPF nao existem na entrada). O erro
// gravado nunca leva texto da resposta do modelo, so um codigo curto.
//
// VARIAVEIS DE AMBIENTE
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY   (o Supabase injeta)
//   IC_GUARDIAO_TOKEN   (opcional desde o SQL 78; sem ele, o token do cron e o do cofre do banco)
//   ANTHROPIC_API_KEY                                            (a mesma da Jully)
// O modelo vem de crm_ia_config.modelo (padrao claude-sonnet-5-5), igual a Jully.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { corsHeaders, erroGenerico, json } from "../_shared/http.ts";
import { iguaisTempoConstante } from "../_shared/crypto.ts";
import { tokenDoHeader } from "../_shared/auth.ts";
import { ehSegunda, extrairJson, montarMensagem, PROMPT_SISTEMA, validarRelatorio } from "../_shared/guardiao.ts";

const LOG = "[ic-guardiao]";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const TIMEOUT_ANTHROPIC_MS = 100_000;
const MAX_TOKENS = 4096;
const MODELO_PADRAO = "claude-sonnet-5-5";
const EM_ANDAMENTO_MIN = 5; // um "gerando" mais novo que isto bloqueia outro pedido

type Origem = "cron" | "nova_tentativa" | "manual";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, erro: "metodo_nao_suportado" }, 405);

  try {
    const URL_SB = Deno.env.get("SUPABASE_URL") || "";
    const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const ANON = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!URL_SB || !SR) {
      console.error(LOG, "SUPABASE_URL/SERVICE_ROLE ausentes");
      return json({ ok: false, erro: "erro_interno" }, 500);
    }
    const sb = createClient(URL_SB, SR, { auth: { persistSession: false, autoRefreshToken: false } });

    // ---- quem chama
    const esperado = Deno.env.get("IC_GUARDIAO_TOKEN") || "";
    const tokenCron = req.headers.get("x-ic-guardiao") || "";
    let doCron = false;
    let quem: string | null = null;
    if (tokenCron) {
      // 1) segredo da função, se existir; 2) senão, o token do cofre do banco (SQL 78)
      let ok = false;
      if (esperado.length >= 24) {
        ok = iguaisTempoConstante(tokenCron, esperado);
      } else if (tokenCron.length >= 24) {
        const { data: confere, error: ec } = await sb.rpc("ic_guardiao_token_confere", { p_token: tokenCron });
        if (ec) {
          console.error(LOG, "ic_guardiao_token_confere falhou:", ec.message);
          return json({ ok: false, erro: "erro_interno" }, 500);
        }
        ok = confere === true;
      }
      if (!ok) return json({ ok: false, erro: "nao_autorizado" }, 401);
      doCron = true;
    } else {
      const jwt = tokenDoHeader(req);
      if (!jwt || !ANON) return json({ ok: false, erro: "nao_autorizado" }, 401);
      const { data: u, error: eu } = await sb.auth.getUser(jwt);
      if (eu || !u || !u.user || !u.user.email) return json({ ok: false, erro: "nao_autorizado" }, 401);
      // a checagem de acesso roda COMO a pessoa (ic_usuario_atual le o JWT dela)
      const sbUser = createClient(URL_SB, ANON, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: "Bearer " + jwt } },
      });
      const { data: tem, error: ea } = await sbUser.rpc("ic_painel_tem_acesso");
      if (ea) {
        console.error(LOG, "ic_painel_tem_acesso falhou:", ea.message);
        return json({ ok: false, erro: "erro_interno" }, 500);
      }
      if (tem !== true) return json({ ok: false, erro: "sem_acesso" }, 403);
      quem = String(u.user.email).toLowerCase();
    }

    // ---- pedido
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch { /* corpo vazio vale como {acao:'gerar'} */ }
    if (body.acao !== undefined && body.acao !== "gerar") return json({ ok: false, erro: "payload_invalido" }, 400);
    const origem: Origem = doCron ? (body.origem === "nova_tentativa" ? "nova_tentativa" : "cron") : "manual";
    const soSeFalhou = doCron && body.so_se_falhou === true;
    let semanaInicio = "";
    if (body.semana_inicio !== undefined) {
      if (typeof body.semana_inicio !== "string" || !ehSegunda(body.semana_inicio)) return json({ ok: false, erro: "payload_invalido" }, 400);
      semanaInicio = body.semana_inicio;
    } else {
      const { data: alvo, error: ew } = await sb.rpc("ic_guardiao_semana_alvo");
      if (ew || !alvo || !(alvo as any).inicio) return erroGenerico(LOG, ew ?? "semana_alvo_vazia");
      semanaInicio = String((alvo as any).inicio);
    }

    // ---- ja existe?
    const { data: existentes, error: eex } = await sb
      .from("ic_guardiao_relatorios")
      .select("id, status, gerado_em")
      .eq("unidade", "IC")
      .eq("semana_inicio", semanaInicio)
      .order("gerado_em", { ascending: false })
      .limit(10);
    if (eex) return erroGenerico(LOG, eex);
    const lista = existentes ?? [];
    const agora = Date.now();
    if (lista.some((r: any) => r.status === "gerando" && agora - new Date(r.gerado_em).getTime() < EM_ANDAMENTO_MIN * 60_000)) {
      return json({ ok: true, ignorado: "em_andamento" });
    }
    // o cron nao refaz o que ja deu certo; a nova tentativa so age se a das 7h falhou; "Gerar agora" refaz
    if (doCron && lista.some((r: any) => r.status === "ok")) return json({ ok: true, ignorado: "ja_gerado" });
    if (soSeFalhou && lista.some((r: any) => r.status === "ok")) return json({ ok: true, ignorado: "ja_gerado" });

    // ---- chave e modelo
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY") || "";
    const { data: cfgModelo } = await sb.from("crm_ia_config").select("valor").eq("chave", "modelo").maybeSingle();
    const modelo = String((cfgModelo as any)?.valor || "").trim() || MODELO_PADRAO;

    // ---- linha "gerando"
    const { data: criada, error: ec } = await sb
      .from("ic_guardiao_relatorios")
      .insert({ semana_inicio: semanaInicio, semana_fim: somarDias(semanaInicio, 6), unidade: "IC", status: "gerando", modelo, origem, gerado_por: quem })
      .select("id")
      .single();
    if (ec || !criada) return erroGenerico(LOG, ec ?? "insert_vazio");
    const id = String((criada as any).id);

    const falhar = async (codigo: string, extra: Record<string, unknown> = {}) => {
      await sb.from("ic_guardiao_relatorios").update({ status: "erro", erro: codigo.slice(0, 200), ...extra }).eq("id", id);
      console.error(LOG, "falhou:", codigo);
      return json({ ok: false, id, erro: codigo });
    };

    if (!apiKey) return await falhar("sem_chave_anthropic");

    // ---- entrada (so agregados)
    const { data: entrada, error: ee } = await sb.rpc("ic_guardiao_entrada", { p_semana_inicio: semanaInicio });
    if (ee || !entrada) return await falhar("entrada_indisponivel");
    await sb.from("ic_guardiao_relatorios").update({ entrada_agregada: entrada }).eq("id", id);
    const baseMes = Number((entrada as any).base_consultas_mes);
    const base = Number.isFinite(baseMes) && baseMes > 0 ? baseMes : null;

    // ---- Claude
    const resp = await chamarClaude(apiKey, modelo, montarMensagem(entrada as any));
    if (resp.erro) return await falhar(resp.erro, { tokens_entrada: resp.tokens_entrada, tokens_saida: resp.tokens_saida });
    const bruto = extrairJson(resp.texto);
    const v = validarRelatorio(bruto, base);
    if (!v.ok) return await falhar("resposta_invalida:" + v.erro, { tokens_entrada: resp.tokens_entrada, tokens_saida: resp.tokens_saida });

    const { error: eg } = await sb
      .from("ic_guardiao_relatorios")
      .update({
        status: "ok",
        relatorio: v.relatorio,
        erro: null,
        tokens_entrada: resp.tokens_entrada,
        tokens_saida: resp.tokens_saida,
        gerado_em: new Date().toISOString(),
      })
      .eq("id", id);
    if (eg) return erroGenerico(LOG, eg);
    return json({
      ok: true, id, semana_inicio: semanaInicio, status: "ok",
      sugestoes: v.relatorio.sugestoes.length, descartadas: v.descartadas.length,
    });
  } catch (e) {
    return erroGenerico(LOG, e);
  }
});

function somarDias(dia: string, n: number): string {
  const d = new Date(dia + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function chamarClaude(
  apiKey: string,
  modelo: string,
  mensagem: string,
): Promise<{ texto: string; erro: string | null; tokens_entrada: number | null; tokens_saida: number | null }> {
  const vazio = (erro: string) => ({ texto: "", erro, tokens_entrada: null, tokens_saida: null });
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_ANTHROPIC_MS);
  try {
    const r = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION },
      body: JSON.stringify({
        model: modelo,
        max_tokens: MAX_TOKENS,
        system: PROMPT_SISTEMA,
        messages: [{ role: "user", content: mensagem }],
        output_config: { effort: "medium" },
      }),
      signal: ctl.signal,
    });
    clearTimeout(t);
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error(LOG, "Anthropic devolveu", r.status, String(data?.error?.message || "").slice(0, 300));
      return vazio(`anthropic_http_${r.status}`);
    }
    let texto = "";
    for (const b of Array.isArray(data.content) ? data.content : []) {
      if (b && b.type === "text" && b.text) texto += (texto ? "\n" : "") + String(b.text);
    }
    const stop = String(data.stop_reason || "");
    const tin = data.usage?.input_tokens != null ? Number(data.usage.input_tokens) : null;
    const tout = data.usage?.output_tokens != null ? Number(data.usage.output_tokens) : null;
    if (stop === "refusal") return { texto: "", erro: "anthropic_recusou", tokens_entrada: tin, tokens_saida: tout };
    if (stop === "max_tokens") return { texto: "", erro: "anthropic_cortou_resposta", tokens_entrada: tin, tokens_saida: tout };
    return { texto: texto.trim(), erro: texto.trim() ? null : "anthropic_resposta_vazia", tokens_entrada: tin, tokens_saida: tout };
  } catch (e) {
    clearTimeout(t);
    const abortado = e instanceof Error && e.name === "AbortError";
    console.error(LOG, "Anthropic fetch falhou:", abortado ? "timeout" : (e instanceof Error ? e.message : e));
    return vazio(abortado ? "anthropic_timeout" : "anthropic_rede");
  }
}
