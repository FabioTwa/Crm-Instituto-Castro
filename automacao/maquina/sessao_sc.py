"""Máquina dedicada do IC: mantém o Support Clinic logado o tempo todo.

Como funciona
  * Abre um Chromium com PERFIL PRÓPRIO e permanente (a sessão sobrevive a
    reinício do programa e da máquina, enquanto o Support Clinic não expirar).
  * A cada 8-12 minutos confere, sem digitar nada, se ainda está logado.
  * Só quando a sessão caiu: busca usuário e senha no cofre do Supabase
    (função ic_maquina_credenciais, com a chave desta máquina), faz o login
    devagar, como uma pessoa, e volta a só conferir.
  * Captcha, código de verificação ou senha recusada: NÃO tenta passar. Avisa
    (estado "precisa_pessoa" -> alerta por e-mail, Claude e Duet) e espera uma
    pessoa resolver. Senha recusada só é tentada de novo depois de 60 minutos
    ou quando a senha for trocada no cofre, para não bloquear a conta.
  * Manda sinal de vida a cada conferência (ic_maquina_sinal).

Segurança
  * A senha nunca é gravada em disco nem impressa no log; fica só na memória
    durante o login.
  * A configuração (endereço, chave pública do Supabase e chave da máquina)
    fica em %LOCALAPPDATA%\\IC-Maquina\\config.json (fora do repositório).

Uso
  python sessao_sc.py              janela visível (padrão)
  python sessao_sc.py --oculto     sem janela
  python sessao_sc.py --uma-vez    confere/loga uma vez e sai (teste)
  python sessao_sc.py --exportar-agora   confere/loga, exporta a agenda de hoje e sai
"""
import datetime as dt
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import totem_exportar  # noqa: E402
import sc_agenda  # noqa: E402
from zoneinfo import ZoneInfo

VERSAO = "1.3.4"
SISTEMA = "support_clinic"
BASE = "https://app.supportclinic.com.br"
URL_LOGIN = BASE + "/login"
URL_INICIO = BASE + "/"
FUSO = ZoneInfo("America/Sao_Paulo")

PASTA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "IC-Maquina"
ARQ_CONFIG = PASTA / "config.json"
ARQ_TRAVA = PASTA / "sessao_sc.trava"
PERFIL = PASTA / "perfil-support-clinic"

INTERVALO = (480, 720)          # conferência a cada 8-12 min (só abre a tela; não loga)
MIN_ENTRE_LOGINS = 1800         # sessão que cai de novo em menos de 30 min = algo errado: para e avisa
ESPERA_SENHA_RECUSADA = 3600    # 60 min antes de tentar de novo
ESPERA_ERRO_REDE = (60, 120)
ESPERA_NAVEGADOR_FECHADO = (5, 10)  # navegador fechado (por alguém ou travou): reabre logo


def log(msg):
    agora = dt.datetime.now(FUSO).strftime("%d/%m %H:%M:%S")
    linha = f"[{agora}] {msg}"
    print(linha, flush=True)
    try:
        with open(PASTA / "sessao_sc.log", "a", encoding="utf-8") as f:
            f.write(linha + "\n")
    except OSError:
        pass


def carregar_config():
    cfg = {}
    if ARQ_CONFIG.exists():
        cfg = json.loads(ARQ_CONFIG.read_text(encoding="utf-8"))
    cfg.setdefault("supabase_url", os.environ.get("IC_SUPABASE_URL", ""))
    cfg.setdefault("apikey", os.environ.get("IC_SUPABASE_APIKEY", ""))
    cfg.setdefault("chave", os.environ.get("IC_MAQUINA_CHAVE", ""))
    faltando = [k for k in ("supabase_url", "apikey", "chave") if not cfg.get(k)]
    if faltando:
        raise SystemExit(f"Configuração incompleta ({', '.join(faltando)}). Arquivo: {ARQ_CONFIG}")
    return cfg


def rpc(cfg, funcao, corpo):
    url = cfg["supabase_url"].rstrip("/") + "/rest/v1/rpc/" + funcao
    req = urllib.request.Request(url, data=json.dumps(corpo).encode("utf-8"), method="POST", headers={
        "Content-Type": "application/json",
        "apikey": cfg["apikey"],
        "Authorization": "Bearer " + cfg["apikey"],
    })
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8") or "{}")


PULSO_VIDA_SEG = 180  # sinal de vida a cada 3 min também com o robô ocupado (alarme do banco: 15 min)
_ultimo_sinal = {"estado": None, "em": 0.0}


def pulso_vida(cfg, detalhe="ocupado"):
    """Repete o sinal "logado" se o último foi logado/relogou e já passou
    PULSO_VIDA_SEG. Chamado no meio das esperas e das tarefas longas (leitura
    dos livres, pedidos da Jully), que antes ficavam sem sinal e geravam
    alarme falso de "máquina sem sinal". Nunca mascara "precisa_pessoa"."""
    if _ultimo_sinal["estado"] not in ("logado", "relogou"):
        return
    if time.time() - _ultimo_sinal["em"] < PULSO_VIDA_SEG:
        return
    sinal(cfg, "logado", detalhe)


def sinal(cfg, estado, detalhe=None):
    _ultimo_sinal.update(estado=estado, em=time.time())
    try:
        r = rpc(cfg, "ic_maquina_sinal", {
            "p_chave": cfg["chave"], "p_sistema": SISTEMA, "p_estado": estado,
            "p_detalhe": detalhe, "p_versao": VERSAO,
        })
        if not r.get("ok"):
            log(f"sinal recusado: {r.get('erro')}")
    except Exception as e:  # sem internet: segue conferindo
        log(f"sinal não enviado ({type(e).__name__})")


def buscar_credenciais(cfg, motivo):
    r = rpc(cfg, "ic_maquina_credenciais", {"p_chave": cfg["chave"], "p_sistema": SISTEMA, "p_motivo": motivo})
    if not r.get("ok"):
        raise Parada(f"não consegui buscar a senha no cofre ({r.get('erro')})")
    return r["usuario"], r["senha"]


class NavegadorFechado(Exception):
    """A janela/o navegador do robô foi fechado: reabrir na hora."""


def navegador_fechado(pagina):
    # is_closed() só se atualiza quando o robô fala com o navegador; na espera ele
    # não fala. Por isso um evaluate mínimo antes. Erro no evaluate (ex.: página
    # navegando) NÃO conta como fechado: só vale o is_closed() depois dele.
    try:
        pagina.evaluate("1")
    except Exception:
        pass
    try:
        return pagina.is_closed()
    except Exception:
        return True


class Parada(Exception):
    """Precisa de uma pessoa: o programa não tenta passar sozinho."""


def _pid_da_trava():
    try:
        return int(ARQ_TRAVA.read_text().strip() or 0)
    except (OSError, ValueError):
        return 0


def _processo_vivo(pid):
    """Confere se o dono da trava ainda existe (sem matar nada)."""
    if pid <= 0 or pid == os.getpid():
        return False
    if os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        codigo = ctypes.c_ulong()
        k.GetExitCodeProcess(h, ctypes.byref(codigo))
        k.CloseHandle(h)
        return codigo.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


class Trava:
    """Garante um único programa por máquina (dois navegadores no mesmo perfil quebram)."""

    def __enter__(self):
        PASTA.mkdir(parents=True, exist_ok=True)
        try:
            self.fd = os.open(ARQ_TRAVA, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            idade = time.time() - ARQ_TRAVA.stat().st_mtime
            if idade < 900 and _processo_vivo(_pid_da_trava()):
                raise SystemExit("Já existe um programa da máquina rodando.")
            ARQ_TRAVA.unlink(missing_ok=True)
            self.fd = os.open(ARQ_TRAVA, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(self.fd, str(os.getpid()).encode())
        return self

    def tocar(self):
        try:
            os.utime(ARQ_TRAVA, None)
        except OSError:
            pass

    def __exit__(self, *a):
        os.close(self.fd)
        ARQ_TRAVA.unlink(missing_ok=True)


def digitar(pagina, seletor, texto):
    campo = pagina.locator(seletor)
    campo.click()
    time.sleep(random.uniform(0.8, 2.0))
    campo.press("Control+a")
    campo.press("Backspace")
    for letra in texto:
        pagina.keyboard.type(letra)
        time.sleep(random.uniform(0.10, 0.32))
    time.sleep(random.uniform(1.0, 2.5))


def tem_bloqueio(pagina):
    return pagina.locator(
        "iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='turnstile'], "
        "[class*='captcha'], [id*='captcha'], input[name*='code'], input[name*='otp'], input[name*='token2fa']"
    ).count() > 0


def na_tela_de_login(pagina):
    return "/login" in pagina.url or pagina.locator("input[name='password']").count() > 0


def conferir(pagina):
    """True = logado. Só abre a tela inicial; não digita nada."""
    pagina.goto(URL_INICIO, wait_until="domcontentloaded")
    time.sleep(random.uniform(2, 5))
    return not na_tela_de_login(pagina)


def logar(pagina, cfg, motivo):
    if "/login" not in pagina.url:
        pagina.goto(URL_LOGIN, wait_until="domcontentloaded")
    time.sleep(random.uniform(4, 9))
    if tem_bloqueio(pagina):
        raise Parada("o Support Clinic pediu captcha ou código de verificação")
    if pagina.locator("input[name='email']").count() != 1 or pagina.locator("input[name='password']").count() != 1:
        raise Parada("a tela de login do Support Clinic mudou; o robô não reconhece os campos")
    usuario, senha = buscar_credenciais(cfg, motivo)
    try:
        digitar(pagina, "input[name='email']", usuario)
        time.sleep(random.uniform(2, 5))
        digitar(pagina, "input[name='password']", senha)
    finally:
        usuario = senha = None  # noqa: F841 (tira da memória o quanto antes)
    time.sleep(random.uniform(2, 5))
    pagina.locator("form[action$='/login'] button[type='submit']").click()
    pagina.wait_for_load_state("domcontentloaded")
    time.sleep(random.uniform(5, 10))
    if tem_bloqueio(pagina):
        raise Parada("depois do login o Support Clinic pediu captcha ou código de verificação")
    if na_tela_de_login(pagina):
        raise Parada("o Support Clinic recusou o login (senha errada, usuário bloqueado ou acesso removido)")


def abrir(p, oculto):
    PERFIL.mkdir(parents=True, exist_ok=True)
    ctx = p.chromium.launch_persistent_context(
        str(PERFIL),
        headless=oculto,
        locale="pt-BR",
        timezone_id="America/Sao_Paulo",
        viewport={"width": 1366, "height": 768},
        accept_downloads=True,
    )
    pagina = ctx.pages[0] if ctx.pages else ctx.new_page()
    pagina.set_default_timeout(45000)
    return ctx, pagina


def ciclo(pagina, cfg, estado):
    """Uma conferência. estado guarda a última parada para não insistir."""
    if conferir(pagina):
        if estado.get("parado"):
            log("sessão voltou (uma pessoa resolveu)")
        ultimo = estado.get("ultimo_login")
        estado.clear()
        if ultimo:
            estado["ultimo_login"] = ultimo
        sinal(cfg, "logado")
        log("logado: nada a fazer")
        return True

    log("sessão caiu")
    parado_em = estado.get("parado")
    if parado_em and time.time() - parado_em < ESPERA_SENHA_RECUSADA:
        sinal(cfg, "precisa_pessoa", estado.get("motivo"))
        log("aguardando uma pessoa (não tento de novo antes de 60 min)")
        return
    ultimo = estado.get("ultimo_login")
    if ultimo and time.time() - ultimo < MIN_ENTRE_LOGINS:
        motivo = "a sessão caiu de novo menos de 30 min depois do último login; o robô parou para não insistir"
        estado.update(parado=time.time(), motivo=motivo)
        sinal(cfg, "precisa_pessoa", motivo)
        log(f"PAROU: {motivo}")
        return
    try:
        logar(pagina, cfg, "sessao_caiu")
    except Parada as e:
        estado.update(parado=time.time(), motivo=str(e))
        sinal(cfg, "precisa_pessoa", str(e))
        log(f"PAROU: {e}")
        return
    estado.clear()
    estado["ultimo_login"] = time.time()
    sinal(cfg, "relogou")
    log("logou de novo e ficou logado")
    return True


def esperar_com_pedidos(pagina, cfg, agenda, trava, segundos):
    """Espera até a próxima conferência, mas a cada ~10 s pergunta ao banco se
    a Jully pediu um agendamento (agenda real, SQL 81) e grava na hora."""
    fim = time.time() + segundos
    while time.time() < fim:
        time.sleep(min(sc_agenda.INTERVALO_PEDIDOS, max(0.5, fim - time.time())))
        # Antes só se notava o navegador fechado na conferência seguinte (8-12 min),
        # e nesse meio tempo o sinal seguia "logado" e um pedido da Jully dava erro.
        if navegador_fechado(pagina):
            raise NavegadorFechado()
        pulso_vida(cfg, "aguardando")
        try:
            if sc_agenda.pedidos(pagina, rpc, cfg, agenda, log):
                trava.tocar()
        except urllib.error.URLError:
            pass  # sem internet: tenta de novo em 10 s
        except Exception as e:
            if navegador_fechado(pagina):
                raise NavegadorFechado() from e
            log(f"agenda real: falha ao conferir pedidos ({type(e).__name__}: {str(e)[:200]})")
            time.sleep(30)


def main():
    oculto = "--oculto" in sys.argv
    exportar_agora = "--exportar-agora" in sys.argv
    uma_vez = "--uma-vez" in sys.argv or exportar_agora
    cfg = carregar_config()
    from playwright.sync_api import sync_playwright

    with Trava() as trava:
        log(f"programa da máquina {VERSAO} iniciado")
        estado = {}
        tarefas = {}  # estado da exportação do totem (separado do login)
        agenda = {}   # estado da agenda real da Jully (SQL 81)
        # sinal de vida durante exportações longas (busca de CPF), para não gerar alarme falso de "sem sinal"
        tarefas["pulso"] = lambda: sinal(cfg, "logado", "exportando agenda")
        while True:
            try:
                with sync_playwright() as p:
                    ctx, pagina = abrir(p, oculto)
                    # pedidos da Jully também no meio da busca de CPF do totem
                    tarefas["entre"] = lambda: (pulso_vida(cfg, "exportando agenda"),
                                                sc_agenda.pedidos_no_meio(pagina, rpc, cfg, agenda, log))
                    agenda["pulso"] = lambda: pulso_vida(cfg, "lendo horários livres")
                    try:
                        while True:
                            trava.tocar()
                            try:
                                logado = ciclo(pagina, cfg, estado)
                                if logado and exportar_agora:
                                    totem_exportar.exportar(pagina, rpc, cfg, "manual", log)
                                elif logado and not uma_vez:
                                    totem_exportar.tarefas(pagina, rpc, cfg, tarefas, log)
                                    sc_agenda.tarefas(pagina, rpc, cfg, agenda, log)
                            except urllib.error.URLError as e:
                                log(f"sem internet ou Supabase fora ({type(e).__name__})")
                            if uma_vez:
                                return 0
                            esperar_com_pedidos(pagina, cfg, agenda, trava, random.uniform(*INTERVALO))
                    finally:
                        try:
                            ctx.close()
                        except Exception:
                            pass
            except KeyboardInterrupt:
                log("encerrado pelo usuário")
                return 0
            except NavegadorFechado:
                log("navegador do robô foi fechado; reabrindo em seguida")
                sinal(cfg, "erro", "navegador fechado; reabrindo")
                if uma_vez:
                    return 3
                time.sleep(random.uniform(*ESPERA_NAVEGADOR_FECHADO))
            except Exception as e:  # navegador fechou/travou: reabre
                log(f"navegador caiu ({type(e).__name__}); reabrindo")
                sinal(cfg, "erro", f"navegador reaberto ({type(e).__name__})")
                if uma_vez:
                    return 3
                time.sleep(random.uniform(*ESPERA_ERRO_REDE))


if __name__ == "__main__":
    sys.exit(main())
