// Tablet da recepção do IC (ligado ao banco, SQL 65).
// Login com o usuário do CRM (fica salvo no tablet: login único). Lê a lista do
// dia a cada 20 s. Sem internet, mostra a última lista guardada e a faixa
// "sem conexão"; as ações precisam de internet (a recepção anota e lança depois).
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var pad2 = function (n) { return String(n).padStart(2, '0'); };
  var hm = function (iso) { if (!iso) return '--:--'; var d = new Date(iso); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  var hfmt = function (h) { var p = String(h || '').split(':'); return (+p[0]) + 'h' + (p[1] || '00'); };
  var curto = function (n) { var p = String(n || '').split(' ').filter(Boolean); return (p[0] || '') + (p.length > 1 ? ' ' + p[p.length - 1][0] + '.' : ''); };
  function cpfMask(d) { d = d || ''; var o = d.slice(0, 3); if (d.length > 3) o += '.' + d.slice(3, 6); if (d.length > 6) o += '.' + d.slice(6, 9); if (d.length > 9) o += '-' + d.slice(9, 11); return o; }

  var cfg = window.IC_CONFIG || {};
  if (!window.supabase || !cfg.SUPABASE_URL) {
    document.body.innerHTML = '<div class="cfg"><h1>Sem conexão</h1><p>Não foi possível abrir a recepção. Confira a internet e atualize.</p></div>';
    return;
  }
  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: true, persistSession: true, storageKey: 'ic_recepcao_auth', detectSessionInUrl: false }
  });

  var CACHE = 'ic_recepcao_ultimo';
  var D = null, semRedeDesde = null;
  var R = { tab: 'cheg', sel: null, modo: null, q: '', err: '', cpfVisto: null, busy: false };
  var ST = {
    nao: ['Não chegou', ''], checkin: ['Check-in feito', 'b'], token_pendente: ['Token pendente', 'a'],
    liberado: ['Liberado', 'g'], em_consulta: ['Em consulta', 'b']
  };
  function st(p) { return p.checkin ? p.checkin.status : 'nao'; }
  // Sem check-in pelo totem/recepção, mostra o status do Support Clinic (SQL 76), quando houver.
  var SC = {
    sc_atendimento: ['Em atendimento (Support Clinic)', 'b'], sc_espera: ['Na sala de espera (Support Clinic)', 'b'],
    sc_atendido: ['Atendido (Support Clinic)', 'g'], sc_atrasado: ['Atrasado', 'a']
  };
  function sc(p) {
    if (p.checkin) return null;
    var ss = (p.consultas || []).map(function (c) { return String(c.status_sc || '').toLowerCase(); });
    if (ss.some(function (x) { return x.indexOf('em atendimento') >= 0; })) return 'sc_atendimento';
    if (ss.some(function (x) { return x.indexOf('espera') >= 0; })) return 'sc_espera';
    if (ss.length && ss.every(function (x) { return x.indexOf('atendido') >= 0; })) return 'sc_atendido';
    if (ss.some(function (x) { return x.indexOf('atrasad') >= 0; })) return 'sc_atrasado';
    if (ss.some(function (x) { return x.indexOf('atendido') >= 0; })) return 'sc_atendimento';
    return null;
  }
  function rotulo(p) { var k = sc(p); return k ? SC[k] : ST[st(p)]; }
  function chegou(p) { var k = sc(p); return st(p) !== 'nao' || (k && k !== 'sc_atrasado'); }

  function telaLogin(msg) {
    document.body.innerHTML = '<div class="cfg"><img class="logo-cfg" src="/totem-app/logo-instituto-castro.svg" alt="Instituto Castro"><h1>Recepção · login</h1><p>Use o usuário do CRM. O login fica salvo neste tablet.</p>' +
      '<input id="le" type="email" autocomplete="username" placeholder="E-mail">' +
      '<input id="ls" type="password" autocomplete="current-password" placeholder="Senha">' +
      (msg ? '<p class="e">' + esc(msg) + '</p>' : '') + '<button class="bt" id="lok">Entrar</button></div>';
    $('#lok').onclick = async function () {
      var r = await sb.auth.signInWithPassword({ email: $('#le').value.trim(), password: $('#ls').value });
      if (r.error) return telaLogin('Não foi possível entrar. Confira e-mail e senha.');
      location.reload();
    };
  }

  async function atualizar() {
    var r = await sb.rpc('ic_totem_recepcao_dia');
    if (r.error) {
      if (r.error.code === '42501') {
        // Sem login ou sem acesso à recepção (SQL 72): volta ao login explicando.
        if (/recep/i.test(r.error.message || '')) {
          await sb.auth.signOut({ scope: 'local' }).catch(function () {});
          return telaLogin('Este usuário não tem acesso à recepção. Fale com o administrador.');
        }
        return telaLogin();
      }
      if (!semRedeDesde) semRedeDesde = new Date().toISOString();
      if (!D) { try { D = JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch (e) { D = null; } }
    } else {
      D = r.data; semRedeDesde = null;
      try { localStorage.setItem(CACHE, JSON.stringify(D)); } catch (e) { /* cheio */ }
    }
    render();
  }

  function faixas() {
    var h = '';
    if (semRedeDesde) h += '<div class="faixa r">Tablet sem conexão desde ' + hm(semRedeDesde) + '. Mostrando a última lista; anote os check-ins e lance quando voltar.</div>';
    ((D && D.aparelhos) || []).forEach(function (a) {
      if (a.tipo === 'totem' && !a.online) h += '<div class="faixa">' + esc(a.nome) + ' sem conexão desde ' + hm(a.ultimo_sinal) + '. Os check-ins feitos nele sobem quando voltar; na dúvida, faça pela recepção.</div>';
      else if (a.tipo === 'totem' && a.fila_pendente) h += '<div class="faixa">' + esc(a.nome) + ': ' + a.fila_pendente + ' check-in(s) ainda subindo.</div>';
    });
    $('#rfaixas').innerHTML = h;
  }

  function linha(p) {
    var s = rotulo(p);
    return '<button class="rw ' + (R.sel === p.chave ? 'sel' : '') + '" data-p="' + esc(p.chave) + '">' +
      '<b>' + esc(curto(p.nome)) + (p.consultas.length > 1 ? '<small>' + p.consultas.length + ' consultas hoje</small>' : '') + '</b>' +
      '<span class="h">' + hfmt(p.consultas[0].hora) + '</span>' +
      '<span class="e">' + esc(p.consultas.map(function (c) { return c.especialidade || 'Consulta'; }).join(' + ')) + '<small>' + esc(p.consultas[0].marca || '') + '</small></span>' +
      '<span class="c">' + esc(p.convenio || '') + '</span><span class="pl ' + s[1] + '">' + s[0] + '</span></button>';
  }
  var cab = '<div class="hd"><span>Paciente</span><span>Hora</span><span>Consulta</span><span>Convênio</span><span>Status</span></div>';

  function render() {
    if (!D) { $('#rl').innerHTML = '<p class="empty">Carregando…</p>'; return; }
    faixas();
    var ps = D.pacientes || [];
    var ch = ps.filter(chegou).length;
    var tk = ps.filter(function (p) { return st(p) === 'token_pendente'; }).length;
    var av = (D.avisos || []).length;
    $('#rinfo').textContent = 'Recepção · ' + ch + ' de ' + ps.length + ' chegaram · agenda de ' + (D.agenda_de ? new Date(D.agenda_de).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca');
    var T = [['cheg', 'Chegadas de hoje', ''], ['tok', 'Token pendente', tk ? '<i>' + tk + '</i>' : ''], ['av', 'Avisos', av ? '<i class="r">' + av + '</i>' : ''], ['cad', 'Buscar / ajustar cadastro', '']];
    $('#rtabs').innerHTML = T.map(function (t) { return '<button data-t="' + t[0] + '" class="' + (R.tab === t[0] ? 'on' : '') + '">' + t[1] + t[2] + '</button>'; }).join('');
    $('#rtit').textContent = T.filter(function (t) { return t[0] === R.tab; })[0][1];
    var h = '';
    if (R.tab === 'cheg') {
      var l = ps.filter(chegou).concat(ps.filter(function (p) { return !chegou(p); }));
      h = l.length ? cab + l.map(linha).join('') : '<p class="empty">Nenhum paciente na agenda de hoje.</p>';
    } else if (R.tab === 'tok') {
      var t2 = ps.filter(function (p) { return st(p) === 'token_pendente'; });
      h = t2.length ? cab + t2.map(linha).join('') : '<p class="empty">Nenhum token pendente.</p>';
    } else if (R.tab === 'av') {
      h = (D.avisos || []).length ? D.avisos.map(function (a) {
        return '<div class="av ' + (a.aviso === 'sem' ? 's' : '') + '"><div><b>' + esc(a.texto) + '</b><span>' + hm(a.em) + ' · Totem</span></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' + (a.chave ? '<button class="sb" data-aj="' + esc(a.chave) + '">Abrir paciente</button>' : '') +
          '<button class="sb gh" data-ok="' + a.id + '">Resolvido</button></div></div>';
      }).join('') : '<p class="empty">Nenhum aviso.</p>';
    } else if (R.tab === 'cad') {
      var q = R.q.trim().toLowerCase(), qd = q.replace(/\D/g, '');
      var l3 = q ? ps.filter(function (p) { return p.nome.toLowerCase().indexOf(q) >= 0 || (qd.length >= 4 && String(p.telefone || '').slice(-qd.length) === qd); }) : [];
      h = '<input class="srch" id="rq" type="search" placeholder="Buscar por nome ou final do telefone (CPF: digite os 11 números)" value="' + esc(R.q) + '" autocomplete="off">' +
        (q ? (l3.length ? cab + l3.map(linha).join('') : '<p class="empty">' + (qd.length === 11 ? 'Toque em Enter para buscar pelo CPF.' : 'Nenhum paciente de hoje encontrado.') + '</p>') : '');
    }
    $('#rl').innerHTML = h;
    renderSide();
    if (R.tab === 'cad' && R.focusQ) { var i = $('#rq'); if (i) { i.focus(); i.setSelectionRange(R.q.length, R.q.length); } }
  }

  function renderSide() {
    var s = $('#rs');
    var p = D && (D.pacientes || []).filter(function (x) { return x.chave === R.sel; })[0];
    if (!p) { s.classList.remove('on'); s.innerHTML = ''; return; }
    s.classList.add('on');
    var est = st(p);
    var h = '<button class="x" data-x="1" aria-label="Fechar">×</button><p class="tk" style="font-size:12px">' + esc(p.convenio || '') + ' · ' + rotulo(p)[0] + '</p>' +
      '<h3>' + esc(p.nome) + '</h3><p>' + p.consultas.map(function (c) { return hfmt(c.hora) + ' · ' + esc(c.especialidade || 'Consulta') + (c.profissional ? ' (' + esc(c.profissional) + ')' : ''); }).join('<br>') + '</p>' +
      '<p>Telefone: ' + esc(p.telefone || '—') + (p.checkin ? '<br>Check-in ' + (p.checkin.via === 'totem' ? 'no totem' : 'na recepção') + ' às ' + hm(p.checkin.feito_em) + (p.checkin.offline ? ' (sem internet)' : '') : '') + '</p>';
    if (R.modo === 'cad') {
      h += '<div class="f"><label for="fcpf">CPF</label><input id="fcpf" inputmode="numeric" placeholder="000.000.000-00" value="' + esc(R.cpfVisto ? cpfMask(R.cpfVisto) : '') + '"></div>' +
        '<div class="f"><label for="ftel">Telefone</label><input id="ftel" inputmode="tel" value="' + esc(p.telefone || '') + '"></div>' +
        (R.err ? '<div class="f"><div class="e">' + esc(R.err) + '</div></div>' : '') +
        '<button class="sb" data-salvar="1">Salvar</button><button class="sb gh" data-m="">Cancelar</button>';
    } else {
      if (est === 'nao') h += '<button class="sb" data-st="' + (/particular/i.test(p.convenio || '') ? 'liberado' : 'checkin') + '">Fazer check-in pela recepção</button>';
      if (est === 'checkin' || est === 'token_pendente') h += '<p>Token: abra o atendimento no portal do ' + esc(p.convenio || 'convênio') + ', peça o código que chegou no celular do paciente e valide lá.</p><button class="sb" data-st="liberado">Token validado: liberar</button>';
      if (est === 'liberado') h += '<button class="sb" data-st="em_consulta">Marcar em consulta</button>';
      h += '<button class="sb gh" data-m="cad">Ajustar cadastro</button>';
      h += p.tem_cpf ? (R.cpfVisto ? '<p>CPF: ' + cpfMask(R.cpfVisto) + '</p>' : '<button class="sb gh" data-vercpf="1">Ver CPF (fica registrado)</button>')
        : '<p style="color:var(--redk)">Sem CPF no cadastro: o paciente não consegue fazer check-in no totem.</p>';
    }
    if (R.err && R.modo !== 'cad') h += '<p style="color:var(--redk)">' + esc(R.err) + '</p>';
    s.innerHTML = h;
  }

  async function rpc(nome, args) {
    if (R.busy) return null; R.busy = true;
    try {
      var r = await sb.rpc(nome, args);
      if (r.error) { R.err = r.error.message && !/fetch/i.test(r.error.message) ? r.error.message : 'Sem conexão. Anote e tente de novo.'; renderSide(); return null; }
      R.err = ''; return r.data;
    } finally { R.busy = false; }
  }

  $('#rtabs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    R.tab = b.dataset.t; R.sel = null; R.modo = null; R.err = ''; R.cpfVisto = null; R.focusQ = R.tab === 'cad'; render();
  });
  $('#rl').addEventListener('input', function (e) { if (e.target.id === 'rq') { R.q = e.target.value; R.focusQ = true; render(); } });
  $('#rl').addEventListener('keydown', async function (e) {
    if (e.target.id !== 'rq' || e.key !== 'Enter') return;
    var d = R.q.replace(/\D/g, ''); if (d.length !== 11) return;
    var chave = await rpc('ic_totem_recepcao_buscar_cpf', { p_cpf: d });
    if (chave) { R.sel = chave; R.modo = null; R.cpfVisto = null; render(); } else { R.err = ''; $('#rl').insertAdjacentHTML('beforeend', '<p class="empty">Nenhum paciente de hoje com esse CPF.</p>'); }
  });
  $('#rl').addEventListener('click', async function (e) {
    var b = e.target.closest('button'); if (!b) return; var d = b.dataset; R.focusQ = false;
    if (d.p) { R.sel = d.p; R.modo = null; R.err = ''; R.cpfVisto = null; return render(); }
    if (d.ok) { await rpc('ic_totem_recepcao_aviso_resolver', { p_id: +d.ok }); return atualizar(); }
    if (d.aj) { R.tab = 'cheg'; R.sel = d.aj; R.modo = null; return render(); }
  });
  $('#rs').addEventListener('click', async function (e) {
    var b = e.target.closest('button'); if (!b) return; var d = b.dataset;
    if (d.x) { R.sel = null; R.modo = null; R.cpfVisto = null; return render(); }
    if (d.m !== undefined) { R.modo = d.m || null; R.err = ''; return renderSide(); }
    if (d.st) { var ok = await rpc('ic_totem_recepcao_status', { p_chave: R.sel, p_status: d.st }); if (ok) atualizar(); return; }
    if (d.vercpf) { var c = await rpc('ic_totem_recepcao_ver_cpf', { p_chave: R.sel, p_motivo: 'conferência na recepção' }); R.cpfVisto = c || null; return renderSide(); }
    if (d.salvar) {
      var cpf = ($('#fcpf').value || '').replace(/\D/g, ''), tel = ($('#ftel').value || '').replace(/\D/g, '');
      var r = await rpc('ic_totem_recepcao_ajustar', { p_chave: R.sel, p_cpf: cpf || null, p_telefone: tel || null });
      if (r) { R.modo = null; R.cpfVisto = null; atualizar(); }
    }
  });

  // Sair: tira o login salvo neste tablet e volta à tela de login.
  var btSair = $('#rsair');
  if (btSair) btSair.addEventListener('click', async function () {
    if (!window.confirm('Sair da recepção neste tablet? Vai ser preciso entrar de novo com e-mail e senha.')) return;
    await sb.auth.signOut({ scope: 'local' }).catch(function () {});
    try { localStorage.removeItem(CACHE); } catch (e) { /* sem acesso */ }
    location.reload();
  });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/totem-sw.js', { scope: '/totem-app' }).catch(function () {});
  sb.auth.getSession().then(function (r) {
    if (!r.data || !r.data.session) {
      try { D = JSON.parse(localStorage.getItem(CACHE) || 'null'); } catch (e) { D = null; }
      if (!navigator.onLine && D) { semRedeDesde = new Date().toISOString(); render(); return; }
      return telaLogin();
    }
    atualizar();
    setInterval(atualizar, 20000);
    // Tablet voltou da tela apagada: atualiza na hora, sem esperar o próximo ciclo.
    document.addEventListener('visibilitychange', function () { if (!document.hidden) atualizar(); });
  }).catch(function () { atualizar(); });
})();
