// IC · Entrada única do crm.institutocastro.com.br (sites/crm/index.html).
//
// Publicado como /ic-moldura-crm.js e carregado só na cópia do CRM servida em /crm
// (ferramentas/montar-site.mjs). O CRM é o mesmo de sempre, com dados reais; este arquivo:
//   1. esconde o menu lateral e a barra do celular do CRM (o menu é o da entrada única);
//   2. deixa a entrada única entrar e sair usando o próprio login do CRM (handleLogin /
//      handleLogout: mesmas regras, limite de tentativas e registro no histórico);
//   3. avisa a entrada única do estado do login, da tela aberta, das telas que a pessoa
//      pode ver (as mesmas do menu do CRM) e da faixa de WhatsApp desconectado;
//   4. passa o histórico (voltar/avançar) para a entrada única.
// A sessão continua em sessionStorage (sai ao fechar a aba), como no CRM de antes.
(function () {
  'use strict';
  if (window.top === window.self) return;   // aberto fora da entrada única: o <head> já redirecionou para "/"

  var st = document.createElement('style');
  st.textContent = '#ic-sidebar,#ic-barra,#ic-faixa-whatsapp{display:none!important}' +
    '.main-content{margin-left:0!important}' +
    '@media (max-width:768px){.main-content{padding-top:20px!important;padding-bottom:20px!important}}';
  document.head.appendChild(st);

  // Telas do CRM que aparecem no menu da entrada única (mesma lista de sites/crm/index.html).
  var TELAS = ['view-painel', 'view-crm', 'view-leads', 'view-acoes-dia', 'view-agendamentos', 'view-whatsapp',
    'view-usuarios', 'view-permissoes', 'view-pipelines', 'view-redistribuir-leads', 'view-audit-log', 'view-meu-perfil'];

  function avisar(m) { try { parent.postMessage(m, location.origin); } catch (e) {} }

  // Histórico: quem guarda as entradas (voltar/avançar) é a entrada única. O CRM continua chamando
  // pushState/replaceState como sempre; aqui as duas só trocam o endereço deste quadro e avisam a
  // entrada única, que cria (push) ou troca (replace) a entrada dela. No voltar, ela devolve o
  // endereço e o estado e dispara o popstate do CRM (sites/crm/index.html, encaminharCrm).
  var trocar = history.replaceState.bind(history);
  function copiavel(estado) { try { return estado == null ? null : JSON.parse(JSON.stringify(estado)); } catch (e) { return null; } }
  history.pushState = function (estado, titulo, url) {
    trocar(estado, titulo, url);
    avisar({ ic: 'crm-historico', novo: true, estado: copiavel(estado), hash: location.hash });
  };
  history.replaceState = function (estado, titulo, url) {
    trocar(estado, titulo, url);
    avisar({ ic: 'crm-historico', novo: false, estado: copiavel(estado), hash: location.hash });
  };
  function logado() { return typeof currentUser !== 'undefined' && !!currentUser; }
  // Pelo estilo, não pelo layout: enquanto a entrada única mostra o login, este quadro fica escondido e não tem layout.
  function visivel(el) {
    if (!el) return false;
    for (var x = el; x && x.nodeType === 1; x = x.parentElement) if (getComputedStyle(x).display === 'none') return false;
    return true;
  }

  // carregando | login | erro | logado
  function estado() {
    var app = document.getElementById('app-authenticated');
    var appAberto = !!(app && app.style.display === 'flex');
    if (logado() && appAberto) return 'logado';
    if (!logado() && visivel(document.getElementById('login-email'))) return 'login';
    if (!logado() && appAberto) return 'erro';   // tela "Sua sessão expirou" / "Não foi possível carregar"
    return 'carregando';
  }

  // Mesma regra do menu do CRM: item escondido no menu lateral = tela sem acesso.
  function itemVisivel(btn) {
    for (var el = btn; el && el.id !== 'ic-sidebar' && el !== document.body; el = el.parentElement) {
      if (el.style && el.style.display === 'none') return false;
    }
    return true;
  }
  function telas() {
    var r = {};
    TELAS.forEach(function (v) {
      var btn = document.querySelector('#ic-sidebar .sidebar-item[onclick*="showView(\'' + v + '\')"]');
      if (btn) r[v] = itemVisivel(btn);
      else r[v] = typeof podeVisualizar === 'function' ? !!podeVisualizar(v) : false;
    });
    return r;
  }

  function telaAtiva() {
    var v = document.querySelector('[id^="view-"].active');
    return v ? v.id : '';
  }

  function usuario() {
    var n = document.getElementById('user-name');
    return { nome: n ? n.textContent.trim() : '', perfil: (typeof crmUserPerfil !== 'undefined' && crmUserPerfil) || '' };
  }

  function faixa() {
    var f = document.getElementById('ic-faixa-whatsapp');
    if (!f) return null;
    var t = f.querySelector('[data-ic="texto"]');
    return { texto: t ? t.textContent : '', botao: !!f.querySelector('[data-ic="reconectar"]') };
  }

  // Chamados pela entrada única (mesma origem).
  window.icMoldura = {
    estado: estado,
    entrar: async function (email, senha) {
      if (estado() !== 'login' || typeof handleLogin !== 'function') return { recarregar: true };
      document.getElementById('login-email').value = email;
      document.getElementById('login-senha').value = senha;
      try {
        await handleLogin({ preventDefault: function () {} });
      } catch (e) {
        return { ok: false, erro: 'Sem conexão com o servidor. Tente de novo.' };
      } finally {
        document.getElementById('login-senha').value = '';
      }
      if (logado()) return { ok: true };
      var err = document.getElementById('login-error');
      return { ok: false, erro: (err && err.style.display !== 'none' && err.textContent.trim()) || 'Não foi possível entrar. Confira e-mail e senha.' };
    },
    sair: async function () {
      if (typeof handleLogout === 'function' && logado()) await handleLogout();
    },
    ir: function (view) {
      if (typeof showView === 'function' && logado() && telas()[view] !== false) showView(view);
    }
  };

  // Um pulso a cada 400 ms; só manda o que mudou.
  var ultimo = {};
  function mudou(chave, valor) {
    var s = JSON.stringify(valor);
    if (ultimo[chave] === s) return false;
    ultimo[chave] = s;
    return true;
  }
  function pulso() {
    var e = estado();
    if (mudou('estado', e)) avisar({ ic: 'crm-estado', estado: e });
    if (e !== 'logado') { ultimo.telas = ultimo.usuario = ultimo.tela = ultimo.faixa = undefined; return; }
    var t = telas();
    if (mudou('telas', t)) avisar({ ic: 'crm-telas', telas: t });
    var u = usuario();
    if (mudou('usuario', u)) avisar({ ic: 'crm-usuario', usuario: u });
    var tela = telaAtiva();
    if (mudou('tela', tela)) avisar({ ic: 'crm-tela', view: tela });
    var f = faixa();
    if (mudou('faixa', f)) avisar({ ic: 'crm-faixa', faixa: f });
  }
  setInterval(pulso, 400);
  pulso();
})();
