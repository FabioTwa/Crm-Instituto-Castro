// IC · Login do sistema interno (IC_SITE=sistema).
//
// A página do sistema é o painel do administrador (sites/sistema/painel-administrador.html).
// Este arquivo esconde o painel até conferir a sessão e mostra o login por cima.
// O acesso fica salvo no aparelho (localStorage, chave ic_recepcao_auth) e só é pedido
// de novo se a sessão cair (senha trocada, usuário desativado, token recusado).
// Quem entra: usuário ativo do CRM (public.ic_sistema_tem_acesso, SQL 70).
(function () {
  'use strict';

  var CSS = '' +
    'html.ic-trava .app{visibility:hidden}' +
    '#ic-login{position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:20px;background:#F9F9FE;font:15px/1.5 Inter,system-ui,sans-serif;color:#5F5F5F}' +
    '#ic-login[hidden]{display:none}' +
    '#ic-login .cx{width:100%;max-width:420px;background:#fff;border:1px solid #2C2C771A;border-radius:20px;padding:28px;display:flex;flex-direction:column;gap:14px;box-shadow:0 8px 30px #0E0E250F}' +
    '#ic-login h1{margin:0;font:800 24px/1.2 Manrope,sans-serif;color:#0E0E25}' +
    '#ic-login p{margin:0}' +
    '#ic-login input{width:100%;min-height:48px;padding:10px 14px;border-radius:12px;border:1px solid #2C2C7733;font:16px Inter,sans-serif;color:#0E0E25;box-sizing:border-box}' +
    '#ic-login input:focus-visible,#ic-login button:focus-visible{outline:3px solid #2D6298;outline-offset:2px}' +
    '#ic-login button{min-height:48px;border-radius:99px;border:0;background:#0294AD;color:#fff;font:700 16px Manrope,sans-serif;cursor:pointer}' +
    '#ic-login button:hover{background:#2D6298}' +
    '#ic-login button[disabled]{opacity:.5;pointer-events:none}' +
    '#ic-login .e{padding:10px 14px;border-radius:12px;background:#C02B0A14;color:#C02B0A;font-weight:600}' +
    '#ic-login .e[hidden]{display:none}' +
    '#ic-sair{margin-left:4px}';

  document.documentElement.classList.add('ic-trava');
  var st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);

  function montar() {
    var box = document.createElement('div');
    box.id = 'ic-login';
    box.innerHTML =
      '<form class="cx" novalidate aria-label="Entrar">' +
      '<h1>Central de Atendimento</h1>' +
      '<p id="ic-login-msg">Carregando…</p>' +
      '<div id="ic-login-campos" hidden style="display:flex;flex-direction:column;gap:12px">' +
      '<input id="ic-email" type="email" autocomplete="username" placeholder="E-mail" required>' +
      '<input id="ic-senha" type="password" autocomplete="current-password" placeholder="Senha" required>' +
      '<p class="e" id="ic-erro" role="alert" hidden></p>' +
      '<button id="ic-entrar" type="submit">Entrar</button>' +
      '</div></form>';
    document.body.appendChild(box);
    return box;
  }

  function iniciar() {
    var box = montar();
    var $ = function (id) { return document.getElementById(id); };
    var campos = $('ic-login-campos');
    function mostrarLogin(msg) {
      document.documentElement.classList.add('ic-trava');
      box.hidden = false;
      campos.hidden = false;
      campos.style.display = 'flex';
      $('ic-login-msg').textContent = 'Entre com o seu usuário. O acesso fica salvo neste aparelho e só é pedido de novo se a conexão com a conta cair.';
      erro(msg || '');
    }
    function erro(msg) { var e = $('ic-erro'); e.textContent = msg; e.hidden = !msg; }
    function liberar(email) {
      box.hidden = true;
      document.documentElement.classList.remove('ic-trava');
      var head = document.querySelector('header');
      if (head && !$('ic-sair')) {
        var b = document.createElement('button');
        b.id = 'ic-sair'; b.type = 'button'; b.className = 'btn s g';
        b.textContent = 'Sair'; b.title = email || '';
        b.addEventListener('click', sair);
        head.appendChild(b);
      }
      document.dispatchEvent(new CustomEvent('ic-sistema-entrou'));
    }

    var cfg = window.IC_CONFIG || {};
    if (!window.supabase || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      mostrarLogin('Não foi possível carregar o sistema. Confira a internet e atualize a página.');
      $('ic-entrar').disabled = true;
      return;
    }
    // Mesma chave da recepção (/totem-app/recepcao): um login só por aparelho.
    var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storageKey: 'ic_recepcao_auth' }
    });
    window.IC_SB = sb;

    async function conferir(sessao) {
      var r = await sb.rpc('ic_sistema_tem_acesso');
      if (r.error) return mostrarLogin('Não foi possível conferir o seu acesso agora. Tente de novo.');
      if (r.data !== true) {
        await sb.auth.signOut({ scope: 'local' }).catch(function () {});
        return mostrarLogin('Este usuário não tem acesso ao sistema. Fale com o administrador.');
      }
      liberar((sessao.user && sessao.user.email) || '');
    }
    async function sair() {
      await sb.auth.signOut({ scope: 'local' }).catch(function () {});
      mostrarLogin('');
    }

    box.querySelector('form').addEventListener('submit', async function (ev) {
      ev.preventDefault(); erro('');
      var email = $('ic-email').value.trim(), senha = $('ic-senha').value;
      if (!email || !senha) return erro('Preencha e-mail e senha.');
      var bt = $('ic-entrar'); bt.disabled = true; bt.textContent = 'Entrando…';
      try {
        var r = await sb.auth.signInWithPassword({ email: email, password: senha });
        if (r.error || !r.data || !r.data.session) return erro('Não foi possível entrar. Confira e-mail e senha.');
        $('ic-senha').value = '';
        await conferir(r.data.session);
      } catch (e) {
        erro('Sem conexão com o servidor. Tente de novo.');
      } finally { bt.disabled = false; bt.textContent = 'Entrar'; }
    });

    sb.auth.onAuthStateChange(function (evento) { if (evento === 'SIGNED_OUT') mostrarLogin(''); });

    sb.auth.getSession().then(function (r) {
      var s = r && r.data && r.data.session;
      if (s) return conferir(s);
      mostrarLogin('');
    }).catch(function () { mostrarLogin('Sem conexão com o servidor. Atualize a página.'); });
  }

  if (document.body) iniciar();
  else document.addEventListener('DOMContentLoaded', iniciar);
})();
