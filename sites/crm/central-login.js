// IC · Central de atendimento dentro da entrada única do crm.institutocastro.com.br.
//
// Publicado como /ic-central-login.js e usado só na cópia do painel servida em /central
// (ferramentas/montar-site.mjs troca /ic-sistema-login.js por este arquivo). O ic-sistema
// (ic-sistema.vercel.app) continua com o próprio login, sem mudança nenhuma.
//
// Aqui não há tela de login: a sessão é a mesma do CRM (sessionStorage da aba, mesma chave
// padrão do Supabase), feita na entrada única. Quem entra na Central: quem tem acesso ao
// sistema (public.ic_sistema_tem_acesso, SQL 72), a mesma regra do ic-sistema.
(function () {
  'use strict';
  if (window.top === window.self) { location.replace('/' + location.hash); return; }

  document.documentElement.classList.add('ic-trava');
  var st = document.createElement('style');
  st.textContent = 'html.ic-trava .app{visibility:hidden}' +
    // O menu é o da entrada única; a logo também já está nela.
    '#nav{display:none!important}.app{grid-template-columns:minmax(0,1fr)!important}header>img{display:none}' +
    '#ic-central-msg{position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;padding:20px;background:#F9F9FE;font:15px/1.5 Inter,system-ui,sans-serif;color:#5F5F5F;text-align:center}' +
    '#ic-central-msg[hidden]{display:none}' +
    '#ic-central-msg button{margin-top:14px;min-height:44px;border-radius:99px;border:0;background:#0294AD;color:#fff;font:700 15px Manrope,sans-serif;padding:0 22px;cursor:pointer}';
  document.head.appendChild(st);

  function avisar(m) { try { parent.postMessage(m, location.origin); } catch (e) {} }

  function mensagem(texto, comBotao) {
    var box = document.getElementById('ic-central-msg');
    if (!box) {
      box = document.createElement('div');
      box.id = 'ic-central-msg';
      box.setAttribute('role', 'alert');
      document.body.appendChild(box);
    }
    box.innerHTML = '<div><p></p></div>';
    box.querySelector('p').textContent = texto;
    if (comBotao) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = 'Tentar de novo';
      b.addEventListener('click', function () { location.reload(); });
      box.firstChild.appendChild(b);
    }
    box.hidden = false;
  }

  function iniciar() {
    var cfg = window.IC_CONFIG || {};
    if (!window.supabase || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      return mensagem('Não foi possível carregar a Central. Confira a internet e tente de novo.', true);
    }
    var armazem;
    try { window.sessionStorage.setItem('ic_teste_storage', '1'); window.sessionStorage.removeItem('ic_teste_storage'); armazem = window.sessionStorage; } catch (e) { armazem = undefined; }
    // Mesmo armazenamento e mesma chave do CRM (index.html): uma sessão só por aba.
    var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storage: armazem }
    });
    window.IC_SB = sb;

    // Link dentro da Central (#agenda, #faltas...): a entrada única acompanha o endereço.
    window.addEventListener('hashchange', function () { avisar({ ic: 'central-tela', tela: location.hash.slice(1) }); });

    sb.auth.onAuthStateChange(function (evento) { if (evento === 'SIGNED_OUT') avisar({ ic: 'central-sem-sessao' }); });

    (async function () {
      try {
        var r = await sb.auth.getSession();
        var s = r && r.data && r.data.session;
        if (!s) return avisar({ ic: 'central-sem-sessao' });
        var a = await sb.rpc('ic_sistema_tem_acesso');
        if (a.error) {
          avisar({ ic: 'central-erro' });
          return mensagem('Não foi possível conferir o seu acesso à Central agora.', true);
        }
        if (a.data !== true) {
          avisar({ ic: 'central-acesso', ok: false });
          return mensagem('Este usuário não tem acesso à Central de atendimento. Fale com o administrador.', false);
        }
        document.documentElement.classList.remove('ic-trava');
        document.dispatchEvent(new CustomEvent('ic-sistema-entrou'));
        avisar({ ic: 'central-acesso', ok: true });
      } catch (e) {
        avisar({ ic: 'central-erro' });
        mensagem('Sem conexão com o servidor. Confira a internet e tente de novo.', true);
      }
    })();
  }

  if (document.body) iniciar();
  else document.addEventListener('DOMContentLoaded', iniciar);
})();
