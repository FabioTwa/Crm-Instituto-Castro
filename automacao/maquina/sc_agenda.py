"""Agenda REAL da Jully no Support Clinic (SQL 81, pedido do Fabio em 28/12/2026).

Só vale para os números de teste em crm_ia_config.agenda_sc_real_numeros
(vazio = desligado: a máquina não lê nem grava nada daqui).

O que faz, usando a sessão já aberta do programa:
  1. Horários livres: a cada ~30 min (seg-sáb, 06h30-20h), lê a tela
     "Horários disponíveis" de cada profissional da lista (só leitura) para os
     próximos dias úteis e manda para o banco. A Jully só oferece esses.
  2. Pedido de agendamento: a cada ~10 s pergunta ao banco se a Jully pediu
     uma gravação. Se pediu, grava UM agendamento, na hora:
       a) acha o paciente pelo CPF (ou faz o cadastro rápido, sem marcar os
          envios de e-mail/WhatsApp ao paciente);
       b) confere no "validar" do Support Clinic se o profissional e o leito
          estão livres naquele horário (a tela só avisa; nós barramos);
       c) envia o formulário da tela de agendar (tipo Simples, procedimento,
          profissional, data, hora, sala, leito, descrição), sem agendamento
          online e sem envio ao paciente;
       d) confere na agenda do dia que o agendamento apareceu e devolve o id.

Nada de paciente vai para o log: só ids e horários.
Sessão caída = não grava; o pedido volta como erro e a Jully não confirma.
"""
import datetime as dt
import json
import random
import re
import time
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

BASE = "https://app.supportclinic.com.br"
FUSO = ZoneInfo("America/Sao_Paulo")
URL_LIVRES = BASE + "/atendimento/agenda/agendamento/horarios/disponiveis"
URL_VALIDAR = BASE + "/atendimento/agendar-atendimentos/validar"
URL_BUSCA = BASE + "/comercial/clientes/search"
URL_CADASTRO = BASE + "/comercial/clientes/cadastro-rapido"
URL_AGENDA = BASE + "/atendimento/agenda/calendar"

INTERVALO_LIVRES = 30 * 60
DIAS_UTEIS_LIVRES = 10
JANELA_LIVRES = (dt.time(6, 30), dt.time(20, 0))
PAUSA_LEITURA = (1.5, 3.5)
INTERVALO_PEDIDOS = 10  # segundos entre perguntas ao banco (não toca no Support Clinic)


class SessaoCaiu(Exception):
    pass


_FETCH = """async ([u, metodo, corpo]) => {
  const meta = document.querySelector('meta[name="csrf-token"]');
  const h = {'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, text/html, */*; q=0.01'};
  if (meta) h['X-CSRF-TOKEN'] = meta.content;
  const op = {credentials: 'same-origin', method: metodo, headers: h, redirect: 'follow'};
  if (corpo !== null) { h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'; op.body = corpo; }
  const r = await fetch(u, op);
  return {status: r.status, url: r.url, redirected: r.redirected, texto: await r.text()};
}"""


def _na_casa(pagina):
    if not pagina.url.startswith(BASE):
        pagina.goto(BASE + "/", wait_until="domcontentloaded")


def _req(pagina, url, params=None, metodo="GET", corpo=None):
    _na_casa(pagina)
    alvo = url + ("?" + urlencode(params, doseq=True) if params else "")
    r = pagina.evaluate(_FETCH, [alvo, metodo, corpo])
    if r.get("status") in (401, 419) or "/login" in (r.get("url") or ""):
        raise SessaoCaiu()
    return r


def _json(pagina, url, params=None):
    r = _req(pagina, url, params)
    if r.get("status") != 200:
        raise RuntimeError(f"Support Clinic respondeu {r.get('status')} em {url.replace(BASE, '')}")
    try:
        return json.loads(r.get("texto") or "")
    except ValueError:
        raise RuntimeError(f"resposta não veio em JSON em {url.replace(BASE, '')}")


def _digitos(s):
    return re.sub(r"\D", "", str(s or ""))


def _cpf_mascara(c):
    return f"{c[0:3]}.{c[3:6]}.{c[6:9]}-{c[9:11]}"


def _cel_mascara(tel):
    d = _digitos(tel)
    if d.startswith("55") and len(d) in (12, 13):
        d = d[2:]
    if len(d) == 11:
        return f"({d[0:2]}) {d[2:7]}-{d[7:]}"
    if len(d) == 10:
        return f"({d[0:2]}) {d[2:6]}-{d[6:]}"
    return d


def _dias_uteis(n):
    d = dt.datetime.now(FUSO).date()
    out = []
    while len(out) < n:
        if d.isoweekday() <= 6:  # seg-sáb
            out.append(d)
        d += dt.timedelta(days=1)
    return out


# ---------------------------------------------------------------------------
# 1. Horários livres
# ---------------------------------------------------------------------------

def ler_livres(pagina, prof, dia):
    dados = _json(pagina, URL_LIVRES, {
        "professionals[]": [prof["sc"]], "room": prof["sala"], "vacancy": prof["leito"], "date": dia.isoformat(),
    })
    for item in dados or []:
        if str(item.get("id")) == str(prof["sc"]):
            return [[a[:5], b[:5]] for a, b in (item.get("schedules") or [])]
    return []


def atualizar_livres(pagina, rpc, cfg, profs, log, entre=None):
    """Lê os livres profissional a profissional. `entre` é chamado depois de
    gravar cada um no banco, para atender pedidos da Jully no meio da leitura
    (a função do banco desiste do pedido em 2 min). Chamar só ENTRE
    profissionais: um pedido gravado aqui já tira o horário da lista (status
    ok) e os profissionais ainda não lidos vêm do Support já ocupados."""
    total = 0
    dias = _dias_uteis(DIAS_UTEIS_LIVRES)
    for prof in profs:
        lista = {}
        for dia in dias:
            time.sleep(random.uniform(*PAUSA_LEITURA))
            lista[dia.isoformat()] = ler_livres(pagina, prof, dia)
        r = rpc(cfg, "ic_maquina_sc_horarios_gravar", {"p_chave": cfg["chave"], "p": {"profissional_id": prof["id"], "dias": lista}})
        if not r.get("ok"):
            raise RuntimeError(f"banco recusou os horários ({r.get('erro')})")
        total += r.get("horarios") or 0
        if entre:
            entre()
    log(f"agenda real: {total} horários livres lidos de {len(profs)} profissional(is)")


# ---------------------------------------------------------------------------
# 2. Gravação de um agendamento
# ---------------------------------------------------------------------------

def _achar_paciente(pagina, cpf, nome=None):
    # Regra do Fabio: o paciente é achado SEMPRE pelo CPF, mesmo com nome
    # diferente. A busca pode não casar só com dígitos, então tenta dígitos,
    # máscara e, por último, o nome; aceita só quem tem o MESMO CPF.
    buscas = [cpf, _cpf_mascara(cpf)] + ([nome.strip()] if nome and nome.strip() else [])
    for q in buscas:
        dados = _json(pagina, URL_BUSCA, {"q": q})
        lista = dados.get("results", []) if isinstance(dados, dict) else (dados if isinstance(dados, list) else [])
        for r in lista:
            if isinstance(r, dict) and _digitos(r.get("cpf")) == cpf:
                return str(r.get("id"))
        time.sleep(random.uniform(0.5, 1.2))
    return None


def _motivo_422(texto):
    """Só os nomes dos campos e as mensagens de validação (sem dados do paciente)."""
    try:
        j = json.loads(texto or "{}")
        erros = j.get("errors") if isinstance(j, dict) else None
        if isinstance(erros, dict):
            return re.sub(r"\d{3,}|\S+@\S+", "***", "; ".join(f"{k}: {str((v or [''])[0])[:80]}" for k, v in list(erros.items())[:5]))
        if isinstance(j, dict) and j.get("message"):
            return re.sub(r"\d{3,}|\S+@\S+", "***", str(j["message"])[:120])
    except Exception:
        pass
    return "sem detalhe"


def _cadastrar(pagina, nome, cpf, telefone):
    cel = _cel_mascara(telefone)
    corpo = urlencode({
        "name": nome, "telephone": cel, "cellphone": cel, "whatsapp": cel, "cpf": cpf, "email": "",
        "scheduleDate": "", "health_plan": "", "professional_name": "",
        "_token": pagina.evaluate("() => (document.querySelector('meta[name=\"csrf-token\"]') || {}).content || ''"),
    })
    r = _req(pagina, URL_CADASTRO, metodo="POST", corpo=corpo)
    if r.get("status") not in (200, 201, 302):
        detalhe = _motivo_422(r.get("texto")) if r.get("status") == 422 else ""
        raise RuntimeError(f"cadastro rápido recusado ({r.get('status')}{': ' + detalhe if detalhe else ''})")


def _token_do_form(pagina, cliente, profissional):
    r = _req(pagina, f"{BASE}/atendimento/agendar-atendimentos/agendamento/{cliente}/criar", {"professional": profissional})
    if r.get("status") != 200:
        raise RuntimeError(f"tela de agendar respondeu {r.get('status')}")
    m = re.search(r'id="form-schedule".*?name="_token"\s+value="([^"]+)"', r.get("texto") or "", re.S) \
        or re.search(r'name="_token"\s+value="([^"]+)"', r.get("texto") or "")
    if not m:
        raise RuntimeError("tela de agendar sem _token (a tela mudou?)")
    return m.group(1)


def _validar(pagina, p):
    v = _json(pagina, URL_VALIDAR, {
        "start": f"{p['data']} {p['hora']}", "end": f"{p['data']} {p['hora_fim']}",
        "vacancy": p["leito"], "professional": p["profissional"], "throw": 0,
    })
    problemas = [str(v.get(k)) for k in ("date", "vacancy", "schedule_day") if v.get(k) is not True]
    if v.get("hollidays") is not True:
        problemas.append("feriado")
    return problemas


def _agendamento_do_dia(pagina, cliente, p):
    inicio = dt.datetime.fromisoformat(p["data"]).replace(tzinfo=FUSO)
    itens = _json(pagina, URL_AGENDA, {
        "status_id": "0", "vacancy_id": "0", "professional_id": str(p["profissional"]), "client_id": "0",
        "freeEvents": "true", "start": inicio.isoformat(), "end": (inicio + dt.timedelta(days=1)).isoformat(),
    })
    for it in itens or []:
        if str(it.get("client_id")) == str(cliente) and str(it.get("start") or "")[11:16] == p["hora"]:
            return str(it.get("id"))
    return None


def gravar(pagina, p, log):
    """Devolve dict para ic_maquina_sc_pedido_resultado (sem o id)."""
    cpf = _digitos(p.get("cpf"))
    if len(cpf) != 11:
        return {"ok": False, "erro": "cpf_invalido"}
    hoje = dt.datetime.now(FUSO)
    quando = dt.datetime.fromisoformat(f"{p['data']}T{p['hora']}").replace(tzinfo=FUSO)
    if quando < hoje + dt.timedelta(minutes=30) or quando.isoweekday() == 7:
        return {"ok": False, "erro": "horario_invalido"}

    cliente = _achar_paciente(pagina, cpf, p.get("nome"))
    novo = False
    if not cliente:
        time.sleep(random.uniform(1, 2))
        _cadastrar(pagina, p["nome"], cpf, p.get("telefone"))
        time.sleep(random.uniform(1, 2))
        cliente = _achar_paciente(pagina, cpf, p.get("nome"))
        if not cliente:
            return {"ok": False, "erro": "cadastro_nao_confirmado"}
        novo = True
    cpf = None  # noqa: F841 (tira da memória)

    time.sleep(random.uniform(1, 2))
    problemas = _validar(pagina, p)
    if problemas:
        log(f"agenda real: horário {p['data']} {p['hora']} recusado pelo validar ({'; '.join(x[:60] for x in problemas)})")
        return {"ok": False, "erro": "horario_ocupado: " + "; ".join(x[:80] for x in problemas), "sc_paciente_id": cliente, "paciente_novo": novo}

    if _agendamento_do_dia(pagina, cliente, p):
        return {"ok": False, "erro": "ja_existe_agendamento_neste_horario", "sc_paciente_id": cliente, "paciente_novo": novo}

    time.sleep(random.uniform(1, 2))
    token = _token_do_form(pagina, cliente, p["profissional"])
    hora_fim = p["hora_fim"]
    try:
        r = _json(pagina, f"{BASE}/clinico/tratamentos/{p['procedimento']}/duracao", {"start": p["hora"]})
        if isinstance(r, str) and re.match(r"^\d{2}:\d{2}$", r):
            hora_fim = r
    except RuntimeError:
        pass
    corpo = urlencode([
        ("_token", token), ("client_id", cliente), ("schedule_online", ""), ("helena_schedule_id", ""),
        ("type_id", "1"), ("consult_id", str(p["procedimento"])), ("professional_id", str(p["profissional"])),
        ("frequency", "7"), ("max_sessions", "10"), ("current_sessions", "1"),
        ("date[]", p["data"]), ("time_start[]", p["hora"]), ("time_end[]", hora_fim),
        ("room_id", str(p["sala"])), ("vacancy_id", str(p["leito"])), ("note", p.get("nota") or ""),
        ("whatsapp_schedule_online", ""), ("email_schedule_online", ""),
    ])
    time.sleep(random.uniform(1, 2))
    r = _req(pagina, f"{BASE}/atendimento/agendar-atendimentos/agendamento/{cliente}/criar", metodo="POST", corpo=corpo)
    log(f"agenda real: salvar respondeu {r.get('status')} ({'redirecionou' if r.get('redirected') else 'sem redirecionar'})")
    time.sleep(random.uniform(2, 3))
    ag = _agendamento_do_dia(pagina, cliente, p)
    if not ag:
        return {"ok": False, "erro": f"salvou_mas_nao_apareceu_na_agenda (status {r.get('status')})", "sc_paciente_id": cliente, "paciente_novo": novo}
    log(f"agenda real: agendamento {ag} gravado ({p['data']} {p['hora']}, profissional {p['profissional']})")
    return {"ok": True, "sc_paciente_id": cliente, "sc_agendamento_id": ag, "paciente_novo": novo}


# ---------------------------------------------------------------------------
# Chamado pelo programa principal
# ---------------------------------------------------------------------------

def pedidos(pagina, rpc, cfg, estado, log):
    """Pergunta ao banco se há pedido; grava um. Devolve True se gravou/tentou."""
    r = rpc(cfg, "ic_maquina_sc_pedido_pegar", {"p_chave": cfg["chave"]})
    if not r.get("ok"):
        if not estado.get("aviso_pedido"):
            log(f"agenda real: banco recusou ({r.get('erro')})")
            estado["aviso_pedido"] = True
        return False
    p = r.get("pedido")
    if not p:
        return False
    log(f"agenda real: pedido {p['id'][:8]} para {p['data']} {p['hora']} (profissional {p['profissional']})")
    try:
        res = gravar(pagina, p, log)
    except SessaoCaiu:
        res = {"ok": False, "erro": "sessao_do_support_clinic_caiu"}
    except Exception as e:
        res = {"ok": False, "erro": f"{type(e).__name__}: {str(e)[:200]}"}
    p["cpf"] = None
    rpc(cfg, "ic_maquina_sc_pedido_resultado", {"p_chave": cfg["chave"], "p": {"id": p["id"], **res}})
    if not res.get("ok"):
        log(f"agenda real: pedido {p['id'][:8]} NÃO gravado ({res.get('erro')})")
    return True


def pedidos_no_meio(pagina, rpc, cfg, estado, log):
    """Atende um pedido da Jully no meio de uma tarefa longa (leitura dos
    livres, exportação do totem). Nunca derruba a tarefa: erro de rede ou do
    banco só fica no log e a tarefa segue."""
    try:
        return pedidos(pagina, rpc, cfg, estado, log)
    except SessaoCaiu:
        raise
    except Exception as e:
        log(f"agenda real: falha ao conferir pedidos no meio da tarefa ({type(e).__name__}: {str(e)[:200]})")
        return False


def tarefas(pagina, rpc, cfg, estado, log):
    """Horários livres de tempos em tempos (só quando o teste real está ligado)."""
    agora = dt.datetime.now(FUSO)
    if agora.isoweekday() == 7 or not (JANELA_LIVRES[0] <= agora.time() <= JANELA_LIVRES[1]):
        return
    if time.time() - estado.get("livres_em", 0) < INTERVALO_LIVRES:
        return
    if time.time() - estado.get("falha_em", 0) < 900:
        return
    try:
        r = rpc(cfg, "ic_maquina_sc_profissionais", {"p_chave": cfg["chave"]})
        if not r.get("ok") or not r.get("ligado"):
            estado["livres_em"] = time.time()
            return
        def entre():
            if estado.get("pulso"):
                estado["pulso"]()  # sinal de vida durante a leitura longa
            pedidos_no_meio(pagina, rpc, cfg, estado, log)
        atualizar_livres(pagina, rpc, cfg, r.get("profissionais") or [], log, entre=entre)
        estado["livres_em"] = time.time()
    except SessaoCaiu:
        estado["falha_em"] = time.time()
        log("agenda real: a sessão caiu durante a leitura dos horários")
    except Exception as e:
        estado["falha_em"] = time.time()
        log(f"agenda real: leitura dos horários falhou ({type(e).__name__}: {str(e)[:200]})")
