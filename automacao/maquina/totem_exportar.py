"""Exportação da agenda do dia para o totem, usando a sessão já aberta.

Regras (Fabio, 14 e 17/12/2026):
  * Exportação completa da agenda do dia de madrugada (05:00-05:40).
  * Encaixe: a cada ~20 min, das 06:30 às 19:00 (seg-sáb), uma leitura leve
    (UMA chamada à agenda do dia). Se a lista de agendamentos mudou, faz nova
    exportação completa. Se não mudou, não manda nada.
  * CPF: o banco guarda (criptografado) o CPF de quem já veio antes. A máquina
    só busca no Support Clinic o CPF de paciente NOVO, um por vez, com pausa.
  * Nada de paciente vai para o log: só contagens.
  * Sessão caída (resposta vira tela de login) = devolve "sessao_caiu" e o
    ciclo normal cuida do login. Nunca loga daqui.
"""
import datetime as dt
import hashlib
import json
import random
import time
from zoneinfo import ZoneInfo

BASE = "https://app.supportclinic.com.br"
URL_AGENDA = BASE + "/atendimento/agenda/calendar"
URL_BUSCA = BASE + "/comercial/clientes/search"
FUSO = ZoneInfo("America/Sao_Paulo")

JANELA_NOITE = (dt.time(5, 0), dt.time(5, 40))
JANELA_ENCAIXE = (dt.time(6, 30), dt.time(19, 0))
INTERVALO_ENCAIXE = 20 * 60
PAUSA_BUSCA = (4.0, 9.0)
MAX_BUSCAS_POR_RODADA = 120
# Status que não vão para o totem (comparação sem acento, em minúsculas).
STATUS_FORA = ("cancel", "desmarc", "falt", "bloque")


class SessaoCaiu(Exception):
    pass


ENTRE_SEG = 20  # a cada ~20 s na busca de CPF, atende pedido da Jully (o banco desiste em 2 min)
PULSO_SEG = 180  # sinal de vida a cada 3 min durante a busca de CPF (alarme do banco: 15 min)


def _sem_acento(s):
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", s or "") if unicodedata.category(c) != "Mn").lower()


_FETCH = """async (u) => {
  const r = await fetch(u, {credentials: 'same-origin', headers: {
    'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, */*; q=0.01'}});
  return {status: r.status, ctype: r.headers.get('content-type') || '', url: r.url, texto: await r.text()};
}"""


def _get(pagina, url, params):
    """Faz a chamada DE DENTRO da tela do Support Clinic (mesmos cookies e
    cabeçalhos que a própria tela usa), em vez de uma requisição solta."""
    from urllib.parse import urlencode
    if not pagina.url.startswith(BASE):
        pagina.goto(BASE + "/", wait_until="domcontentloaded")
    r = pagina.evaluate(_FETCH, url + "?" + urlencode(params))
    ctype = (r.get("ctype") or "").lower()
    if r.get("status") in (401, 419) or "/login" in (r.get("url") or ""):
        raise SessaoCaiu()
    if r.get("status") != 200:
        raise RuntimeError(f"Support Clinic respondeu {r.get('status')}")
    try:
        return json.loads(r.get("texto") or "")
    except ValueError:
        raise RuntimeError(f"resposta não veio em JSON (tipo {ctype[:40] or 'vazio'})")


def ler_agenda(pagina, dia):
    inicio = dt.datetime.combine(dia, dt.time(0, 0), FUSO)
    fim = inicio + dt.timedelta(days=1)
    itens = _get(pagina, URL_AGENDA, {
        "status_id": "0", "vacancy_id": "0", "professional_id": "0", "client_id": "0",
        "freeEvents": "true", "start": inicio.isoformat(), "end": fim.isoformat(),
    })
    if not isinstance(itens, list):
        raise RuntimeError("a agenda não veio como lista")
    saida = []
    for it in itens:
        try:
            cliente = int(it.get("client_id") or 0)
        except (TypeError, ValueError):
            cliente = 0
        ini = str(it.get("start") or "")
        if cliente <= 0 or not ini.startswith(dia.isoformat()):
            continue  # bloqueio, horário livre ou outro dia
        if any(x in _sem_acento(str(it.get("status") or "")) for x in STATUS_FORA):
            continue
        saida.append(it)
    return saida


def assinatura(agenda):
    chaves = sorted(f"{a.get('id')}|{a.get('start')}|{a.get('client_id')}|{a.get('status_id')}" for a in agenda)
    return hashlib.sha256("\n".join(chaves).encode()).hexdigest()


def _hora(dia_txt):
    # "AAAA-MM-DD HH:MM:SS" no horário de Brasília -> ISO com fuso
    d = dt.datetime.strptime(dia_txt[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=FUSO)
    return d.isoformat()


def buscar_cpf(pagina, codigo):
    dados = _get(pagina, URL_BUSCA, {"q": str(codigo)})
    for r in (dados or {}).get("results", []):
        if str(r.get("id")) == str(codigo):
            return (r.get("cpf") or "").strip() or None
    return None


def _enviar(rpc, cfg, corpo):
    try:
        r = rpc(cfg, "ic_maquina_totem_importar", {"p_chave": cfg["chave"], "p": corpo})
    except Exception as e:
        corpo_erro = ""
        try:
            corpo_erro = e.read().decode("utf-8", "replace")[:300]  # erro do banco (sem dado de paciente)
        except Exception:
            pass
        raise RuntimeError(f"banco recusou ({type(e).__name__}) {corpo_erro}")
    if not r.get("ok"):
        raise RuntimeError(f"banco recusou a exportação ({r.get('erro')})")
    return r


def reenviar_pendente(rpc, cfg, estado, log):
    """Reenvia a última exportação que o banco recusou, SEM voltar ao Support Clinic."""
    pend = estado.get("pendente")
    if not pend:
        return False
    if pend["dia"] != dt.datetime.now(FUSO).date().isoformat():
        estado.pop("pendente", None)  # de outro dia: descarta
        return False
    r = _enviar(rpc, cfg, pend["corpo"])
    estado.pop("pendente", None)
    log(f"exportação reenviada: {r.get('agendamentos')} agendamentos, {r.get('pacientes')} pacientes, "
        f"{r.get('sem_cpf')} sem CPF")
    return pend["assinatura"]


def exportar(pagina, rpc, cfg, motivo, log, agenda=None, estado=None):
    dia = dt.datetime.now(FUSO).date()
    if agenda is None:
        agenda = ler_agenda(pagina, dia)

    pacientes = {}
    for a in agenda:
        cod = str(int(a["client_id"]))
        if cod not in pacientes:
            pacientes[cod] = {
                "codigo": cod,
                "nome": (a.get("completed_name") or a.get("name") or a.get("short_name") or "").strip(),
                "telefone": a.get("telephone") or "",
                "convenio": a.get("health_plan") or "",
            }

    faltando = []
    if pacientes:
        r = rpc(cfg, "ic_maquina_totem_cpf_faltando", {"p_chave": cfg["chave"], "p_codigos": list(pacientes)})
        if not r.get("ok"):
            raise RuntimeError(f"banco recusou a consulta de CPF ({r.get('erro')})")
        faltando = list(r.get("faltando") or [])

    buscados = sem = 0
    pulso = (estado or {}).get("pulso")
    entre = (estado or {}).get("entre")
    ultimo_pulso = ultimo_entre = time.monotonic()
    for cod in faltando[:MAX_BUSCAS_POR_RODADA]:
        if entre and time.monotonic() - ultimo_entre >= ENTRE_SEG:
            entre()  # pedido de agendamento da Jully não espera a busca de CPF acabar
            ultimo_entre = time.monotonic()
        if pulso and time.monotonic() - ultimo_pulso >= PULSO_SEG:
            pulso()  # avisa o banco que a máquina segue viva durante a busca de CPF
            ultimo_pulso = time.monotonic()
        time.sleep(random.uniform(*PAUSA_BUSCA))
        cpf = buscar_cpf(pagina, cod)
        buscados += 1
        if cpf:
            pacientes[cod]["cpf"] = cpf
        else:
            sem += 1

    corpo = {
        "origem": "support_clinic", "motivo": motivo,
        "periodo_inicio": dia.isoformat(), "periodo_fim": dia.isoformat(),
        "pacientes": list(pacientes.values()),
        "agendamentos": [{
            "codigo": str(a.get("id")),
            "paciente_codigo": str(int(a["client_id"])),
            "inicio": _hora(str(a["start"])),
            "fim": _hora(str(a["end"])) if a.get("end") else None,
            "profissional": a.get("professional") or None,
            "convenio": a.get("health_plan") or None,
            "status": a.get("status") or None,
        } for a in agenda],
    }
    try:
        r = _enviar(rpc, cfg, corpo)
    except Exception:
        if estado is not None:  # guarda só na memória para reenviar sem buscar de novo
            estado["pendente"] = {"dia": dia.isoformat(), "corpo": corpo, "assinatura": assinatura(agenda)}
        raise
    for p in corpo["pacientes"]:
        p.pop("cpf", None)  # tira da memória
    log(f"exportação {motivo}: {r.get('agendamentos')} agendamentos, {r.get('pacientes')} pacientes, "
        f"CPF buscado de {buscados} novo(s) ({sem} sem CPF no Support), "
        f"{r.get('cpf_reaproveitado')} reaproveitado(s), {r.get('sem_cpf')} ainda sem CPF")
    return assinatura(agenda)


def tarefas(pagina, rpc, cfg, estado, log):
    """Chamado a cada ciclo, só quando a sessão está logada."""
    agora = dt.datetime.now(FUSO)
    hoje = agora.date().isoformat()
    dia_util = agora.isoweekday() <= 6  # seg-sáb
    t = agora.time()
    if time.time() - estado.get("falha_em", 0) < 1800:
        return  # falhou há pouco: espera 30 min para não insistir no Support Clinic

    try:
        if estado.get("pendente"):
            sig = reenviar_pendente(rpc, cfg, estado, log)
            if sig:
                estado["assinatura"] = sig
                estado["export_dia"] = hoje
                estado["ultimo_encaixe"] = time.time()
                return

        # 1) Madrugada (ou primeira vez no dia, se a máquina estava desligada)
        if estado.get("export_dia") != hoje and dia_util and JANELA_NOITE[0] <= t <= JANELA_ENCAIXE[1]:
            motivo = "noite"  # base do dia (também quando a máquina estava desligada de madrugada)
            estado["assinatura"] = exportar(pagina, rpc, cfg, motivo, log, estado=estado)
            estado["export_dia"] = hoje
            estado["ultimo_encaixe"] = time.time()
            return

        # 2) Encaixes: leitura leve a cada ~20 min no horário da clínica
        if (estado.get("export_dia") == hoje and dia_util and JANELA_ENCAIXE[0] <= t <= JANELA_ENCAIXE[1]
                and time.time() - estado.get("ultimo_encaixe", 0) >= INTERVALO_ENCAIXE):
            estado["ultimo_encaixe"] = time.time()
            agenda = ler_agenda(pagina, agora.date())
            if assinatura(agenda) != estado.get("assinatura"):
                log("agenda do dia mudou (encaixe, remarcação ou cancelamento): nova exportação completa")
                estado["assinatura"] = exportar(pagina, rpc, cfg, "encaixe", log, agenda=agenda, estado=estado)
            else:
                log("encaixes: agenda do dia sem mudança")
    except SessaoCaiu:
        estado["falha_em"] = time.time()  # não insiste: espera 30 min
        log("a sessão caiu durante a exportação; o próximo ciclo cuida do login")
    except Exception as e:
        estado["falha_em"] = time.time()
        log(f"exportação falhou ({type(e).__name__}: {str(e)[:300]})")
        try:
            rpc(cfg, "ic_maquina_totem_falha", {"p_chave": cfg["chave"], "p_motivo": "noite",
                                                "p_erro": f"{type(e).__name__}: {str(e)[:200]}"})
        except Exception:
            pass
