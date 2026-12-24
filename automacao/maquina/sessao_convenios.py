"""Máquina dedicada do IC: mantém os portais de convênio logados (Porto e Amil).

Mesmo modelo do Support Clinic (sessao_sc.py, SQL 67 e 69):
  * Cada portal tem o seu Chromium com PERFIL PRÓPRIO e permanente (a sessão
    sobrevive a reinício do programa e da máquina, enquanto o portal deixar).
  * A cada 8-12 minutos (cada portal no seu tempo, nunca juntos) confere, sem
    digitar nada, se ainda está logado.
  * Só quando a sessão caiu: busca usuário e senha no cofre do Supabase
    (ic_maquina_credenciais, com a chave desta máquina) e faz o login devagar,
    como uma pessoa.
  * Captcha visível, código de verificação, senha recusada ou tela diferente:
    NÃO tenta passar. Avisa (estado "precisa_pessoa" -> alerta) e espera uma
    pessoa resolver. Não tenta de novo antes de 60 minutos nem se a sessão
    cair de novo em menos de 30 minutos.
  * Manda sinal de vida de cada portal a cada conferência (ic_maquina_sinal).
  * Nenhum paciente é consultado aqui: este programa só mantém o login.

Segurança
  * A senha nunca vai para disco nem para log; fica só na memória durante o
    login.
  * Porto: usar SEMPRE o login Operacional. Nunca o Master do IC.
  * Configuração em %LOCALAPPDATA%\\IC-Maquina\\config.json (a mesma do
    Support Clinic). Portais ligados: "portais": ["porto"] (padrão) ou
    ["porto", "amil"].

Uso
  python sessao_convenios.py              janela visível (padrão)
  python sessao_convenios.py --oculto     sem janela
  python sessao_convenios.py --uma-vez    confere/loga cada portal uma vez e sai (teste)
  python sessao_convenios.py --uma-vez --portal porto   só um portal
  python sessao_convenios.py --login-manual --portal porto
      abre a janela do programa e espera (até 10 min) uma pessoa entrar à mão;
      a sessão fica guardada no perfil e o programa só a mantém viva depois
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
from zoneinfo import ZoneInfo

VERSAO = "1.1.0"
FUSO = ZoneInfo("America/Sao_Paulo")

PASTA = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "IC-Maquina"
ARQ_CONFIG = PASTA / "config.json"
ARQ_TRAVA = PASTA / "sessao_convenios.trava"
ARQ_LOG = PASTA / "sessao_convenios.log"

INTERVALO = (480, 720)          # conferência a cada 8-12 min por portal (não loga)
MIN_ENTRE_LOGINS = 1800         # caiu de novo em menos de 30 min = algo errado: para e avisa
ESPERA_PARADO = 3600            # 60 min antes de tentar de novo depois de uma parada
ESPERA_ERRO_REDE = (60, 120)
TEMPO_TELA = 25                 # segundos esperando a tela decidir entre "logado" e "login"

# Captcha VISÍVEL (desafio) ou pedido de código. O reCAPTCHA invisível da
# Porto fica sempre na página e não conta: só o desafio aberto bloqueia.
SELETOR_DESAFIO = (
    "iframe[src*='recaptcha'][src*='bframe'], iframe[title*='desafio' i], "
    "iframe[title*='challenge' i], iframe[src*='hcaptcha'], iframe[src*='turnstile']"
)
SELETOR_CODIGO = (
    "input[name*='otp' i], input[name*='token' i], input[name*='codigo' i], "
    "input[id*='otp' i], input[id*='token' i], input[autocomplete='one-time-code']"
)

PORTAIS = {
    "porto": {
        "nome": "Porto (Portal do Prestador)",
        "url": "https://prestadores.portosaude.com.br/portal-prestador/",
        "campo_usuario": "#username-signIn-input",
        "campo_senha": "#password-singIn-input",
        "botao": "button[type='submit']:has-text('Entrar')",
        # Página inicial logada tem o acesso rápido "Consultar elegibilidade"
        "marca_logado": "text=/Consultar elegibilidade|Verifica[cç][aã]o de Elegibilidade/i",
        "so_numeros": True,       # o login é o CPF
        "cookies_rejeitar": None,
    },
    "amil": {
        "nome": "Amil (Portal do Credenciado)",
        "url": "https://credenciado.amil.com.br/",
        "campo_usuario": "#login-usuario",
        "campo_senha": "#login-senha",
        "botao": "button[type='submit']:has-text('Entrar')",
        # Telas logadas da Amil ainda não foram vistas: logado = saiu do /login
        # e não há campo de senha na tela.
        "marca_logado": None,
        "so_numeros": False,
        "cookies_rejeitar": "#onetrust-reject-all-handler",
    },
}


def log(msg):
    agora = dt.datetime.now(FUSO).strftime("%d/%m %H:%M:%S")
    linha = f"[{agora}] {msg}"
    print(linha, flush=True)
    try:
        PASTA.mkdir(parents=True, exist_ok=True)
        with open(ARQ_LOG, "a", encoding="utf-8") as f:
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
    cfg.setdefault("portais", ["porto"])
    faltando = [k for k in ("supabase_url", "apikey", "chave") if not cfg.get(k)]
    if faltando:
        raise SystemExit(f"Configuração incompleta ({', '.join(faltando)}). Arquivo: {ARQ_CONFIG}")
    desconhecidos = [p for p in cfg["portais"] if p not in PORTAIS]
    if desconhecidos:
        raise SystemExit(f"Portal desconhecido em 'portais': {', '.join(desconhecidos)} (use porto e/ou amil)")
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


def sinal(cfg, sistema, estado, detalhe=None):
    try:
        r = rpc(cfg, "ic_maquina_sinal", {
            "p_chave": cfg["chave"], "p_sistema": sistema, "p_estado": estado,
            "p_detalhe": detalhe,
        })
        if not r.get("ok"):
            log(f"[{sistema}] sinal recusado: {r.get('erro')}")
    except Exception as e:  # sem internet: segue conferindo
        log(f"[{sistema}] sinal não enviado ({type(e).__name__})")


class Parada(Exception):
    """Precisa de uma pessoa: o programa não tenta passar sozinho."""


def buscar_credenciais(cfg, sistema, motivo):
    try:
        r = rpc(cfg, "ic_maquina_credenciais", {"p_chave": cfg["chave"], "p_sistema": sistema, "p_motivo": motivo})
    except urllib.error.URLError as e:
        raise Parada(f"não consegui falar com o cofre ({type(e).__name__})") from None
    if not r.get("ok"):
        erro = r.get("erro")
        if erro == "sem_credenciais":
            raise Parada("a senha deste portal ainda não foi guardada no cofre (SQL 69)")
        raise Parada(f"não consegui buscar a senha no cofre ({erro})")
    return r["usuario"], r["senha"]


# ---------------------------------------------------------------------------
# Trava: um programa de convênios por máquina (dois navegadores no mesmo
# perfil quebram). Independente da trava do Support Clinic.
# ---------------------------------------------------------------------------
def _processo_vivo(pid):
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
    def __enter__(self):
        PASTA.mkdir(parents=True, exist_ok=True)
        try:
            self.fd = os.open(ARQ_TRAVA, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                pid = int(ARQ_TRAVA.read_text().strip() or 0)
            except (OSError, ValueError):
                pid = 0
            idade = time.time() - ARQ_TRAVA.stat().st_mtime
            if idade < 900 and _processo_vivo(pid):
                raise SystemExit("Já existe um programa de convênios rodando nesta máquina.")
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


# ---------------------------------------------------------------------------
# Tela
# ---------------------------------------------------------------------------
def _visivel(pagina, seletor):
    loc = pagina.locator(seletor)
    for i in range(min(loc.count(), 5)):
        try:
            if loc.nth(i).is_visible():
                return True
        except Exception:
            pass
    return False


def tem_bloqueio(pagina):
    if _visivel(pagina, SELETOR_DESAFIO) or _visivel(pagina, SELETOR_CODIGO):
        return True
    try:
        texto = pagina.locator("body").inner_text(timeout=5000).lower()
    except Exception:
        return False
    return any(t in texto for t in (
        "código de verificação", "codigo de verificacao", "código enviado", "digite o código",
        "não sou um robô", "nao sou um robo", "verificação em duas etapas",
    ))


def rejeitar_cookies(pagina, p):
    """Banner de cookies: escolhe só os essenciais ("Rejeitar todos")."""
    if not p["cookies_rejeitar"]:
        return
    try:
        botao = pagina.locator(p["cookies_rejeitar"])
        if botao.count() and botao.first.is_visible():
            time.sleep(random.uniform(1.0, 2.5))
            botao.first.click()
            time.sleep(random.uniform(1.0, 2.0))
    except Exception:
        pass


TEXTOS_FECHAR = ("Fechar", "Sair", "Entendi", "Ok", "OK", "Continuar", "Ciente", "Agora não", "Pular")


def fechar_avisos(pagina):
    """Fecha avisos/modais que o portal mostra ao entrar (só os visíveis).

    Clica apenas em botões de dispensar (Fechar, Sair, Entendi, OK, X) dentro
    de janelas de aviso; nunca em botões de ação do portal.
    """
    fechados = 0
    for _ in range(6):  # no máximo 6 avisos em sequência
        alvo = None
        for dialogo in pagina.locator("[role='dialog'], [role='alertdialog'], .MuiDialog-root, .modal.show").all():
            try:
                if not dialogo.is_visible():
                    continue
            except Exception:
                continue
            for texto in TEXTOS_FECHAR:
                b = dialogo.get_by_role("button", name=texto, exact=True)
                if b.count() and b.first.is_visible():
                    alvo = b.first
                    break
            if alvo is None:
                b = dialogo.locator("button[aria-label*='fechar' i], button[aria-label*='close' i]")
                if b.count() and b.first.is_visible():
                    alvo = b.first
            if alvo is not None:
                break
        if alvo is None:
            break
        time.sleep(random.uniform(1.0, 2.5))
        try:
            alvo.click()
            fechados += 1
        except Exception:
            break
        time.sleep(random.uniform(1.0, 2.0))
    return fechados


def erro_na_tela(pagina):
    """Texto curto do erro que o portal mostrou no login (sem dado pessoal)."""
    for sel in ("[role='alert']", ".Mui-error", "[class*='error' i]", "[class*='erro' i]", "[class*='toast' i]"):
        try:
            loc = pagina.locator(sel)
            for i in range(min(loc.count(), 5)):
                el = loc.nth(i)
                if el.is_visible():
                    t = " ".join(el.inner_text(timeout=2000).split())
                    if t:
                        return "".join(c for c in t if not c.isdigit())[:120]
        except Exception:
            pass
    return ""


def situacao(pagina, p):
    """'logado', 'login' ou 'indefinido'. Só olha a tela; não digita nada."""
    fim = time.time() + TEMPO_TELA
    while time.time() < fim:
        try:
            if pagina.locator(p["campo_senha"]).count() and pagina.locator(p["campo_senha"]).first.is_visible():
                return "login"
            if p["marca_logado"]:
                if _visivel(pagina, p["marca_logado"]):
                    return "logado"
            elif "/login" not in pagina.url and pagina.locator("input[type='password']").count() == 0:
                # Amil: espera a tela assentar antes de dar "logado"
                time.sleep(3)
                if "/login" not in pagina.url and pagina.locator("input[type='password']").count() == 0:
                    return "logado"
        except Exception:
            pass
        time.sleep(1.5)
    return "indefinido"


def conferir(pagina, p):
    pagina.goto(p["url"], wait_until="domcontentloaded")
    time.sleep(random.uniform(3, 6))
    rejeitar_cookies(pagina, p)
    fechar_avisos(pagina)
    return situacao(pagina, p)


def digitar(pagina, seletor, texto):
    campo = pagina.locator(seletor).first
    campo.click()
    time.sleep(random.uniform(0.8, 2.0))
    campo.press("Control+a")
    campo.press("Backspace")
    for letra in texto:
        pagina.keyboard.type(letra)
        time.sleep(random.uniform(0.10, 0.32))
    time.sleep(random.uniform(1.0, 2.5))


def logar(pagina, cfg, sistema, p, motivo):
    time.sleep(random.uniform(3, 7))
    if tem_bloqueio(pagina):
        raise Parada(f"o portal {p['nome']} pediu captcha ou código de verificação antes do login")
    if pagina.locator(p["campo_usuario"]).count() != 1 or pagina.locator(p["campo_senha"]).count() != 1:
        raise Parada(f"a tela de login do portal {p['nome']} mudou; o robô não reconhece os campos")
    usuario, senha = buscar_credenciais(cfg, sistema, motivo)
    try:
        if p["so_numeros"]:
            usuario = "".join(c for c in usuario if c.isdigit())
        digitar(pagina, p["campo_usuario"], usuario)
        time.sleep(random.uniform(2, 5))
        digitar(pagina, p["campo_senha"], senha)
    finally:
        usuario = senha = None  # noqa: F841 (tira da memória o quanto antes)
    time.sleep(random.uniform(2, 5))
    pagina.locator(p["botao"]).first.click()
    try:
        pagina.wait_for_load_state("domcontentloaded")
    except Exception:
        pass
    time.sleep(random.uniform(6, 11))
    if tem_bloqueio(pagina):
        raise Parada(f"depois do login o portal {p['nome']} pediu captcha ou código de verificação")
    fechar_avisos(pagina)
    estado = situacao(pagina, p)
    if estado == "login":
        msg = erro_na_tela(pagina)
        raise Parada(
            f"o portal {p['nome']} recusou o login"
            + (f' (mensagem do portal: "{msg}")' if msg else
               " sem mensagem na tela (provável verificação anti-robô; se o login manual funciona, "
               "entre uma vez à mão na janela do programa)"))
    if estado != "logado":
        raise Parada(f"depois do login o portal {p['nome']} abriu uma tela que o robô não reconhece")


# ---------------------------------------------------------------------------
# Ciclo por portal
# ---------------------------------------------------------------------------
def ciclo(pagina, cfg, sistema, estado):
    p = PORTAIS[sistema]
    atual = conferir(pagina, p)
    if atual == "logado":
        if estado.get("parado"):
            log(f"[{sistema}] sessão voltou (uma pessoa resolveu)")
        ultimo = estado.get("ultimo_login")
        estado.clear()
        if ultimo:
            estado["ultimo_login"] = ultimo
        sinal(cfg, sistema, "logado")
        log(f"[{sistema}] logado: nada a fazer")
        return
    if atual == "indefinido":
        # Portal lento ou fora do ar: não loga às cegas; tenta na próxima.
        sinal(cfg, sistema, "erro", "tela não carregou (portal lento ou fora do ar)")
        log(f"[{sistema}] tela não carregou; confiro de novo na próxima rodada")
        return

    log(f"[{sistema}] sessão caiu")
    parado_em = estado.get("parado")
    if parado_em and time.time() - parado_em < ESPERA_PARADO:
        sinal(cfg, sistema, "precisa_pessoa", estado.get("motivo"))
        log(f"[{sistema}] aguardando uma pessoa (não tento de novo antes de 60 min)")
        return
    ultimo = estado.get("ultimo_login")
    if ultimo and time.time() - ultimo < MIN_ENTRE_LOGINS:
        motivo = "a sessão caiu de novo menos de 30 min depois do último login; o robô parou para não insistir"
        estado.update(parado=time.time(), motivo=motivo)
        sinal(cfg, sistema, "precisa_pessoa", motivo)
        log(f"[{sistema}] PAROU: {motivo}")
        return
    try:
        logar(pagina, cfg, sistema, p, "sessao_caiu")
    except Parada as e:
        estado.update(parado=time.time(), motivo=str(e))
        sinal(cfg, sistema, "precisa_pessoa", str(e))
        log(f"[{sistema}] PAROU: {e}")
        return
    estado.clear()
    estado["ultimo_login"] = time.time()
    sinal(cfg, sistema, "relogou")
    log(f"[{sistema}] logou de novo e ficou logado")


def abrir(p, sistema, oculto):
    perfil = PASTA / f"perfil-{sistema}"
    perfil.mkdir(parents=True, exist_ok=True)
    opcoes = dict(
        headless=oculto,
        locale="pt-BR",
        timezone_id="America/Sao_Paulo",
        viewport={"width": 1366, "height": 768},
    )
    try:
        # Chrome instalado na máquina, quando houver (mais parecido com uma pessoa)
        ctx = p.chromium.launch_persistent_context(str(perfil), channel="chrome", **opcoes)
    except Exception:
        ctx = p.chromium.launch_persistent_context(str(perfil), **opcoes)
    pagina = ctx.pages[0] if ctx.pages else ctx.new_page()
    pagina.set_default_timeout(45000)
    return ctx, pagina


def login_manual(pw, cfg, sistema):
    """Plano B quando o portal barra o login automático: a pessoa entra à mão."""
    p = PORTAIS[sistema]
    ctx, pagina = abrir(pw, sistema, False)
    try:
        if conferir(pagina, p) == "logado":
            log(f"[{sistema}] já estava logado")
            sinal(cfg, sistema, "logado")
            return 0
        log(f"[{sistema}] aguardando uma pessoa entrar à mão nesta janela (até 10 min)")
        fim = time.time() + 600
        while time.time() < fim:
            time.sleep(10)
            fechar_avisos(pagina)
            if situacao(pagina, p) == "logado":
                sinal(cfg, sistema, "logado")
                log(f"[{sistema}] login manual feito; sessão guardada no perfil do programa")
                return 0
        log(f"[{sistema}] ninguém entrou em 10 min")
        return 4
    finally:
        try:
            ctx.close()
        except Exception:
            pass


def main():
    oculto = "--oculto" in sys.argv
    uma_vez = "--uma-vez" in sys.argv
    cfg = carregar_config()
    portais = list(cfg["portais"])
    if "--portal" in sys.argv:
        i = sys.argv.index("--portal")
        escolhido = sys.argv[i + 1] if i + 1 < len(sys.argv) else ""
        if escolhido not in PORTAIS:
            raise SystemExit("use --portal porto ou --portal amil")
        portais = [escolhido]
    if not portais:
        raise SystemExit("Nenhum portal ligado em 'portais' no config.json.")
    from playwright.sync_api import sync_playwright

    if "--login-manual" in sys.argv:
        if len(portais) != 1:
            raise SystemExit("use --login-manual com --portal porto ou --portal amil")
        with Trava():
            with sync_playwright() as pw:
                return login_manual(pw, cfg, portais[0])

    with Trava() as trava:
        log(f"programa dos convênios {VERSAO} iniciado ({', '.join(portais)})")
        estados = {s: {} for s in portais}
        # primeiras conferências espaçadas, para os portais não serem abertos juntos
        proxima = {s: time.time() + n * random.uniform(60, 120) for n, s in enumerate(portais)}
        while True:
            try:
                with sync_playwright() as pw:
                    abertos = {}
                    try:
                        for s in portais:
                            abertos[s] = abrir(pw, s, oculto)
                        feitos = set()
                        while True:
                            trava.tocar()
                            agora = time.time()
                            for s in portais:
                                if agora < proxima[s]:
                                    continue
                                try:
                                    ciclo(abertos[s][1], cfg, s, estados[s])
                                except urllib.error.URLError as e:
                                    log(f"[{s}] sem internet ou Supabase fora ({type(e).__name__})")
                                proxima[s] = time.time() + random.uniform(*INTERVALO)
                                feitos.add(s)
                            if uma_vez and feitos >= set(portais):
                                return 0
                            time.sleep(15)
                    finally:
                        for ctx, _ in abertos.values():
                            try:
                                ctx.close()
                            except Exception:
                                pass
            except KeyboardInterrupt:
                log("encerrado pelo usuário")
                return 0
            except Exception as e:  # navegador fechou/travou: reabre
                log(f"navegador caiu ({type(e).__name__}); reabrindo")
                for s in portais:
                    sinal(cfg, s, "erro", f"navegador reaberto ({type(e).__name__})")
                if uma_vez:
                    return 3
                time.sleep(random.uniform(*ESPERA_ERRO_REDE))


if __name__ == "__main__":
    sys.exit(main())
