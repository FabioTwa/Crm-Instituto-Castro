// IC · Tela "Usuários" do sistema interno (IC_SITE=sistema).
//
// Entra no menu do painel do administrador depois do login (ic-sistema-login.js).
// Só aparece para Admin com acesso ao Sistema (public.ic_sistema_pode_gerir, SQL 72).
//   - Criar usuário: função ic-usuarios (a conta no Auth precisa da service_role,
//     que fica só no servidor). Senha forte, mesmas regras do CRM.
//   - Destinar: Sistema, Recepção e Totem por pessoa (ic_sistema_definir_acesso).
//     Totem só pode ser dado por quem já é da equipe do totem.
// Também coloca o "Sair" no fim do menu.
(function () {
  'use strict';

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var ICON_USU = '<path d="M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1"/><circle cx="9" cy="7" r="3.5"/><path d="M19 8v6M22 11h-6"/>';
  var ICON_SAIR = '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/>';
  var AREAS = [
    ['sistema', 'Sistema', 'Painel do administrador (este site)'],
    ['recepcao', 'Recepção', 'Tablet da recepção (ic-recepcao)'],
    ['totem', 'Totem', 'Ativar e trocar aparelhos do totem']
  ];
  var ERROS = {
    senha_fraca: 'Senha fraca. Use 8 ou mais caracteres com maiúscula, minúscula, número e símbolo.',
    email_ja_cadastrado: 'Já existe um usuário com este e-mail.',
    payload_invalido: 'Confira nome, e-mail e perfil.',
    perfil_invalido: 'Perfil inválido.',
    somente_admin: 'Só administradores podem criar usuários.'
  };

  var sb = null, D = null, carregando = false;

  function senhaForte(s) {
    return typeof s === 'string' && s.length >= 8 && s.length <= 72 &&
      /[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s) && /[^A-Za-z0-9]/.test(s);
  }
  function aviso(msg) {
    var el = document.getElementById('usu-msg'); if (el) el.textContent = msg;
  }
  function msgErro(e) {
    var m = String((e && (e.message || e.erro)) || '');
    return ERROS[m] || m || 'Não foi possível concluir agora. Tente de novo.';
  }

  function sair() {
    if (!sb) return;
    sb.auth.signOut({ scope: 'local' }).catch(function () {}).then(function () { location.hash = ''; location.reload(); });
  }

  function botaoSairNoMenu() {
    var nav = document.getElementById('nav');
    if (!nav || document.getElementById('ic-sair-nav')) return;
    var a = document.createElement('a');
    a.id = 'ic-sair-nav'; a.href = '#sair';
    a.innerHTML = '<svg viewBox="0 0 24 24">' + ICON_SAIR + '</svg>Sair';
    a.addEventListener('click', function (ev) { ev.preventDefault(); sair(); });
    var sep = document.createElement('div'); sep.className = 'sep';
    nav.appendChild(sep); nav.appendChild(a);
  }

  function instalarTela() {
    if (document.getElementById('v-usuarios')) return;
    var nav = document.getElementById('nav');
    var link = document.createElement('a');
    link.href = '#usuarios'; link.dataset.v = 'usuarios';
    link.innerHTML = '<svg viewBox="0 0 24 24">' + ICON_USU + '</svg>Usuários';
    var sair = document.getElementById('ic-sair-nav');
    if (sair && sair.previousElementSibling) nav.insertBefore(link, sair.previousElementSibling); else nav.appendChild(link);

    var ref = document.getElementById('v-sobre');
    var sec = document.createElement('section');
    sec.className = 'v'; sec.id = 'v-usuarios';
    sec.innerHTML =
      '<div class="vh"><div><span class="eb">Central de Atendimento</span><h1>Usuários</h1>' +
      '<p>Crie usuários e escolha onde cada um entra: Sistema, Recepção e Totem. As mudanças valem na hora e ficam registradas (quem mudou e quando).</p></div>' +
      '<div class="sp"></div><button class="btn p" id="usu-novo" type="button">Novo usuário</button></div>' +
      '<div class="card" id="usu-form" hidden style="margin-bottom:16px"></div>' +
      '<p class="demo" id="usu-msg" role="status" style="min-height:1.5em"></p>' +
      '<div class="card"><div id="usu-lista">Carregando…</div></div>' +
      '<p class="demo" style="margin-top:12px">O CRM (crm.institutocastro.com.br) continua liberado para todo usuário ativo, com as telas do perfil. ' +
      'Totem: só quem já é da equipe do totem pode dar esse acesso.</p>';
    ref.parentNode.insertBefore(sec, ref.nextSibling);

    document.getElementById('usu-novo').addEventListener('click', abrirForm);
    sec.addEventListener('change', async function (ev) {
      var cb = ev.target.closest('input[data-area]');
      if (!cb) return;
      cb.disabled = true;
      var r = await sb.rpc('ic_sistema_definir_acesso', { p_user: cb.dataset.id, p_area: cb.dataset.area, p_valor: cb.checked });
      if (r.error) { cb.checked = !cb.checked; aviso(msgErro(r.error)); }
      else aviso('Acesso atualizado.');
      await carregar();
    });
    // O painel guarda as telas dentro de um bloco (não dá para mexer na lista dele):
    // a troca para "Usuários" é feita aqui, depois da troca normal do painel.
    window.addEventListener('hashchange', mostrarSeFor);
    mostrarSeFor();
  }

  function mostrarSeFor() {
    if (location.hash !== '#usuarios') return;
    document.querySelectorAll('.v').forEach(function (v) { v.classList.toggle('on', v.id === 'v-usuarios'); });
    document.querySelectorAll('nav a').forEach(function (a) { a.classList.toggle('on', a.dataset.v === 'usuarios'); });
    window.scrollTo(0, 0);
  }

  function abrirForm() {
    var f = document.getElementById('usu-form');
    var perfis = (D && D.perfis) || ['Admin'];
    f.hidden = false;
    f.innerHTML =
      '<h2 style="margin:0 0 12px">Novo usuário</h2>' +
      '<form id="usu-f" novalidate style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;align-items:end">' +
      '<label>Nome<br><input type="text" id="uf-nome" maxlength="120" autocomplete="off" style="width:100%"></label>' +
      '<label>E-mail<br><input type="text" id="uf-email" inputmode="email" maxlength="254" autocomplete="off" style="width:100%"></label>' +
      '<label>Senha inicial<br><input type="text" id="uf-senha" maxlength="72" autocomplete="new-password" style="width:100%"></label>' +
      '<label>Perfil no CRM<br><select id="uf-perfil" style="width:100%">' + perfis.map(function (p) { return '<option' + (p === 'SDR' ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') + '</select></label>' +
      '<fieldset style="grid-column:1/-1;border:0;padding:0;margin:0;display:flex;gap:18px;flex-wrap:wrap"><legend class="demo" style="margin-bottom:6px">Onde entra</legend>' +
      AREAS.map(function (a) {
        var bloq = a[0] === 'totem' && !(D && D.pode_totem);
        return '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="uf-' + a[0] + '"' + (a[0] === 'recepcao' ? ' checked' : '') + (bloq ? ' disabled' : '') + '> ' + a[1] + '</label>';
      }).join('') + '</fieldset>' +
      '<p class="demo" style="grid-column:1/-1;margin:0">Senha com 8 ou mais caracteres, maiúscula, minúscula, número e símbolo. Passe a senha à pessoa por um canal seguro.</p>' +
      '<p id="uf-erro" role="alert" style="grid-column:1/-1;margin:0;color:var(--bad);font-weight:600"></p>' +
      '<div style="grid-column:1/-1;display:flex;gap:10px"><button class="btn p" type="submit" id="uf-salvar">Criar usuário</button><button class="btn g" type="button" id="uf-cancelar">Cancelar</button></div>' +
      '</form>';
    document.getElementById('uf-cancelar').addEventListener('click', function () { f.hidden = true; f.innerHTML = ''; });
    document.getElementById('usu-f').addEventListener('submit', criar);
    document.getElementById('uf-nome').focus();
  }

  async function criar(ev) {
    ev.preventDefault();
    var $ = function (id) { return document.getElementById(id); };
    var erro = function (m) { $('uf-erro').textContent = m || ''; };
    var nome = $('uf-nome').value.trim(), email = $('uf-email').value.trim().toLowerCase();
    var senha = $('uf-senha').value, perfil = $('uf-perfil').value;
    erro('');
    if (!nome) return erro('Preencha o nome.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return erro('E-mail inválido.');
    if (!senhaForte(senha)) return erro(ERROS.senha_fraca);
    var bt = $('uf-salvar'); bt.disabled = true; bt.textContent = 'Criando…';
    try {
      var r = await sb.functions.invoke('ic-usuarios', { body: { acao: 'criar', name: nome, email: email, password: senha, perfil: perfil } });
      var corpo = r.data;
      if (r.error) {
        try { corpo = await r.error.context.json(); } catch (e) { corpo = null; }
        return erro(msgErro(corpo || r.error));
      }
      if (!corpo || !corpo.ok || !corpo.id) return erro(msgErro(corpo));
      var falhas = [];
      for (var i = 0; i < AREAS.length; i++) {
        var a = AREAS[i][0], cb = $('uf-' + a);
        if (cb && cb.checked && !cb.disabled) {
          var x = await sb.rpc('ic_sistema_definir_acesso', { p_user: corpo.id, p_area: a, p_valor: true });
          if (x.error) falhas.push(AREAS[i][1]);
        }
      }
      $('usu-form').hidden = true; $('usu-form').innerHTML = '';
      aviso(falhas.length ? 'Usuário criado, mas não foi possível liberar: ' + falhas.join(', ') + '. Marque na lista.' : 'Usuário criado.');
      await carregar();
    } catch (e) {
      erro('Sem conexão com o servidor. Tente de novo.');
    } finally { bt.disabled = false; bt.textContent = 'Criar usuário'; }
  }

  function render() {
    var el = document.getElementById('usu-lista');
    if (!el || !D) return;
    var us = D.usuarios || [];
    el.innerHTML = us.length ? '<table class="stack"><thead><tr><th>Nome</th><th>E-mail</th><th>Perfil no CRM</th>' +
      AREAS.map(function (a) { return '<th title="' + esc(a[2]) + '">' + a[1] + '</th>'; }).join('') + '</tr></thead><tbody>' +
      us.map(function (u) {
        return '<tr' + (u.ativo ? '' : ' style="opacity:.55"') + '><td><b style="color:var(--ink)">' + esc(u.nome) + '</b>' +
          (u.id === D.eu ? ' <span class="tag tg-ac">você</span>' : '') + (u.ativo ? '' : ' <span class="tag tg-mu">inativo</span>') + '</td>' +
          '<td>' + esc(u.email) + '</td><td>' + esc(u.perfil || '—') + '</td>' +
          AREAS.map(function (a) {
            var bloq = !u.ativo || (a[0] === 'totem' && !D.pode_totem) || (u.id === D.eu && (a[0] === 'sistema' || (a[0] === 'totem' && u.totem)));
            return '<td><input type="checkbox" aria-label="' + a[1] + ' para ' + esc(u.nome) + '" data-id="' + esc(u.id) + '" data-area="' + a[0] + '"' +
              (u[a[0]] ? ' checked' : '') + (bloq ? ' disabled' : '') + ' style="width:20px;height:20px"></td>';
          }).join('') + '</tr>';
      }).join('') + '</tbody></table>' : 'Nenhum usuário.';
  }

  async function carregar() {
    if (carregando) return;
    carregando = true;
    try {
      var r = await sb.rpc('ic_sistema_usuarios');
      if (r.error) { var l = document.getElementById('usu-lista'); if (l) l.textContent = 'Não foi possível carregar os usuários agora.'; return; }
      D = r.data; render();
    } finally { carregando = false; }
  }

  document.addEventListener('ic-sistema-entrou', async function () {
    sb = window.IC_SB;
    if (!sb) return;
    botaoSairNoMenu();
    var r = await sb.rpc('ic_sistema_pode_gerir');
    if (r.error || r.data !== true) return;
    instalarTela();
    carregar();
  });
})();
