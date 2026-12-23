// Totem de check-in do IC (aplicativo instalado no aparelho, funciona sem internet).
//
// Como funciona:
//   - A agenda do dia vem da função ic-totem (acao 'agenda') e fica guardada no
//     aparelho (IndexedDB). O aparelho nunca recebe CPF: só o "código do dia" de
//     cada paciente (PBKDF2 do CPF com o sal do dia). O CPF digitado vira o mesmo
//     código aqui e é comparado com a agenda guardada.
//   - Check-in e avisos entram numa FILA no aparelho e sobem quando há conexão.
//     Cada check-in tem id próprio: reenviar não duplica.
//   - Sinal de vida a cada minuto (versão, fila, agenda, último erro).
//   - Recupera sozinho: erro repetido recarrega a página; às 3h recarrega todo dia;
//     no fim do dia a agenda guardada é apagada.
// Ativação (uma vez por aparelho, só a equipe de implantação, SQL 70): a tela
// "Ativar este totem" aparece sozinha enquanto o aparelho não tem senha, ou se o
// servidor recusar a senha (aparelho trocado/desligado). /totem-app#configurar reabre.
(function () {
  'use strict';

  var VERSAO = '1.0.1';
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var CK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var QR = window.IC_TOTEM_QR || {};
  var pad2 = function (n) { return String(n).padStart(2, '0'); };
  var agoraHM = function () { var d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  var hfmt = function (h) { var p = String(h || '').split(':'); return (+p[0]) + 'h' + (p[1] || '00'); };
  function hojeSP() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function cpfMask(d) { d = d || ''; var o = d.slice(0, 3); if (d.length > 3) o += '.' + d.slice(3, 6); if (d.length > 6) o += '.' + d.slice(6, 9); if (d.length > 9) o += '-' + d.slice(9, 11); return o; }
  function cpfOk(d) {
    if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
    for (var n = 9; n <= 10; n++) {
      var s = 0; for (var i = 0; i < n; i++) s += +d[i] * (n + 1 - i);
      var r = (s * 10) % 11; if (r === 10) r = 0; if (r !== +d[n]) return false;
    }
    return true;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  // ---------------- armazenamento no aparelho (IndexedDB) ----------------
  var DB = null;
  function abrirDB() {
    return new Promise(function (ok, erro) {
      var r = indexedDB.open('ic_totem', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { DB = r.result; ok(); };
      r.onerror = function () { erro(r.error); };
    });
  }
  function ler(k) {
    return new Promise(function (ok) {
      try {
        var t = DB.transaction('kv').objectStore('kv').get(k);
        t.onsuccess = function () { ok(t.result); }; t.onerror = function () { ok(undefined); };
      } catch (e) { ok(undefined); }
    });
  }
  function gravar(k, v) {
    return new Promise(function (ok) {
      try {
        var tx = DB.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k);
        tx.oncomplete = function () { ok(true); }; tx.onerror = function () { ok(false); };
      } catch (e) { ok(false); }
    });
  }

  // ---------------- configuração do aparelho ----------------
  var CFG_KEY = 'ic_totem_cfg';
  function cfgLer() { try { return JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); } catch (e) { return null; } }
  function urlFuncao() {
    var c = window.IC_CONFIG || {};
    return c.SUPABASE_URL ? c.SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/ic-totem' : null;
  }
  var CFG = cfgLer();

  // ---------------- conexão ----------------
  var online = false, offlineDesde = null, ultimoErro = null;
  function marcarRede(ok) {
    online = ok;
    if (ok) offlineDesde = null; else if (!offlineDesde) offlineDesde = new Date().toISOString();
    var n = $('#net'); if (n) n.classList.toggle('off', !ok);
  }
  function chamar(corpo, prazoMs) {
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, prazoMs || 15000);
    return fetch(CFG.url, {
      method: 'POST', signal: ctrl.signal, cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-totem-senha': CFG.senha },
      body: JSON.stringify(corpo)
    }).then(function (r) {
      clearTimeout(t);
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401) { marcarRede(true); desativado(); throw new Error('nao_autorizado'); }
        if (!r.ok) throw new Error(j.erro || ('http_' + r.status));
        marcarRede(true);
        return j;
      });
    }, function (e) { clearTimeout(t); marcarRede(false); throw e; });
  }

  // ---------------- agenda e fila ----------------
  var AG = null; // {dia, agenda_de, sal, iteracoes, pacientes:[...]}
  var feitosHoje = {}; // chave -> true (check-ins feitos neste aparelho hoje)
  async function carregarLocal() {
    AG = (await ler('agenda')) || null;
    var f = (await ler('feitos')) || {};
    if (!AG || AG.dia !== hojeSP()) { AG = null; await gravar('agenda', null); }
    feitosHoje = f.dia === hojeSP() ? f.chaves || {} : {};
  }
  async function baixarAgenda() {
    try {
      var r = await chamar({ acao: 'agenda' }, 30000);
      if (r && r.ok && r.dia && Array.isArray(r.pacientes)) {
        AG = { dia: r.dia, agenda_de: r.agenda_de, sal: r.sal, iteracoes: r.iteracoes, pacientes: r.pacientes, baixada_em: new Date().toISOString() };
        await gravar('agenda', AG);
      }
    } catch (e) { /* segue com a agenda guardada */ }
  }
  async function fila() { return (await ler('fila')) || []; }
  async function enfileirar(item) { var f = await fila(); f.push(item); await gravar('fila', f); }
  var enviando = false;
  async function enviarFila() {
    if (enviando) return; enviando = true;
    try {
      var f = await fila(); if (!f.length) return;
      var checkins = f.filter(function (x) { return x.tipo === 'checkin'; });
      var avisos = f.filter(function (x) { return x.tipo === 'aviso'; });
      var resolvidos = {};
      if (checkins.length) {
        var lote = checkins.slice(0, 200).map(function (c) { return c.dados; });
        var r = await chamar({ acao: 'checkin', lote: lote }, 30000);
        (r.itens || []).forEach(function (i) { resolvidos[i.id] = true; });
      }
      for (var i = 0; i < avisos.length && i < 20; i++) {
        await chamar({ acao: 'aviso', tipo: avisos[i].dados.tipo, texto: avisos[i].dados.texto, chave: avisos[i].dados.chave });
        resolvidos[avisos[i].id] = true;
      }
      var atual = await fila();
      await gravar('fila', atual.filter(function (x) { return !resolvidos[x.id]; }));
    } catch (e) { /* tenta de novo no próximo ciclo */ } finally { enviando = false; }
  }
  async function sinal() {
    try {
      var f = await fila();
      var corpo = { acao: 'sinal', versao: VERSAO, fila: f.length, agenda_de: AG && AG.agenda_de };
      if (ultimoErro) corpo.erro = ultimoErro;
      await chamar(corpo);
      ultimoErro = null;
    } catch (e) { /* sem internet: o servidor percebe pela falta do sinal */ }
  }

  // código do dia do CPF digitado (mesmo algoritmo da função ic-totem)
  async function codigoDoDia(cpf, sal, iter) {
    var enc = new TextEncoder();
    var k = await crypto.subtle.importKey('raw', enc.encode(cpf), 'PBKDF2', false, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(sal), iterations: iter }, k, 256);
    return Array.prototype.map.call(new Uint8Array(bits), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // ---------------- telas ----------------
  var ANDAR = (CFG && CFG.andar) || '2º andar';
  var S = { t: 'inicio', cpf: '', err: '', p: null, motivo: '', sem: false, buscando: false };
  var idle = 0;
  var V = {
    inicio: function () {
      return '<div class="mid ctr"><img class="logo" src="/totem-app/logo-instituto-castro.svg" alt="Instituto Castro"><h1>Bem-vindo(a)!</h1><p>Faça seu check-in em poucos toques.</p></div>' +
        '<div style="display:flex;flex-direction:column;gap:14px"><button class="bt" data-a="cpf">Fazer check-in</button><button class="bt gh" data-a="sem">Não tenho horário marcado</button></div>';
    },
    cpf: function () {
      var t = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button data-k="' + n + '">' + n + '</button>'; }).join('');
      return '<p class="tk">Check-in</p><h2>Digite seu CPF</h2>' +
        '<div class="fld">' + (S.cpf ? cpfMask(S.cpf) : '<span class="ph">000.000.000-00</span>') + '</div>' +
        (S.err ? '<div class="err">' + esc(S.err) + '</div>' : '') +
        '<div class="pad">' + t + '<button data-k="del" aria-label="Apagar">⌫</button><button data-k="0">0</button>' +
        '<button class="ok" data-k="ok" ' + (S.cpf.length === 11 && !S.buscando ? '' : 'disabled style="opacity:.45"') + '>' + (S.buscando ? 'Buscando…' : 'Continuar') + '</button></div>' +
        '<button class="bt gh" data-a="inicio">Voltar</button>';
    },
    nome: function () {
      return '<p class="tk">Check-in</p><h2>Esse é você?</h2><p>Mostramos só o começo do nome, para proteger seus dados.</p>' +
        '<div class="mid"><div class="nm">' + esc(S.p.nome_mascarado) + '</div></div>' +
        '<div style="display:flex;flex-direction:column;gap:14px"><button class="bt" data-a="consultas">Sim, sou eu</button><button class="bt gh" data-a="naosou">Não sou eu</button></div>';
    },
    consultas: function () {
      var cs = (S.p.consultas || []).map(function (c) {
        return '<div class="ap"><b>' + hfmt(c.hora) + ' · ' + esc(c.especialidade || 'Consulta') + '</b><i>' + esc(c.marca || 'Instituto Castro') +
          (S.p.convenio ? ' · ' + (/particular/i.test(S.p.convenio) ? 'particular' : 'convênio ' + esc(S.p.convenio)) : '') + '</i></div>';
      }).join('');
      return '<p class="tk">Olá, ' + esc(S.p.primeiro_nome) + '!</p><h2>Seus agendamentos de hoje</h2>' +
        '<div style="display:flex;flex-direction:column;gap:12px">' + cs + '</div><p>Está tudo certo?</p><div style="flex:1"></div>' +
        '<div style="display:flex;flex-direction:column;gap:14px"><button class="bt" data-a="confirma">Confirmar presença</button><button class="bt gh" data-a="naosou">Não sou eu</button></div>';
    },
    feito: function () {
      var tok = S.p.token;
      return '<div class="mid ctr"><div class="ck">' + CK + '</div><h2>Check-in feito</h2>' +
        '<p>Pode subir ao ' + esc(ANDAR) + '.' + (tok ? ' A recepção vai até você para validar o token do convênio.' : ' A equipe chama você pelo nome.') + '</p>' +
        (tok ? '<div class="note">Deixe o celular por perto: o código do ' + esc(S.p.convenio) + ' chega por SMS ou WhatsApp.</div>' : '') +
        '<div class="qrw"><div class="qr">' + (QR.docs || '') + '</div><p>Aponte a câmera e receba seus documentos no WhatsApp.</p></div></div>' +
        '<button class="bt gh" data-a="inicio">Concluir</button>';
    },
    rec: function () {
      return '<div class="mid ctr"><div class="al">!</div><h2>Procure a recepção</h2><p>' + esc(S.motivo) + '</p>' +
        (S.sem ? '<div class="qrw"><div class="qr">' + (QR.agendar || '') + '</div><p>Para marcar uma consulta, fale com a Jully pelo WhatsApp.</p></div>' : '') +
        '</div><button class="bt gh" data-a="inicio">Voltar ao início</button>';
    }
  };
  var AUTO = { feito: 15, rec: 20 };
  function rt() {
    try { $('#tv').innerHTML = V[S.t](); } catch (e) { registrarErro(e); S = novoS(); $('#tv').innerHTML = V.inicio(); }
    idle = 0; $('#idle').classList.remove('on');
  }
  function novoS() { return { t: 'inicio', cpf: '', err: '', p: null, motivo: '', sem: false, buscando: false }; }
  function tgo(t) { S.t = t; S.err = ''; rt(); }

  function aviso(tipo, texto, chave) {
    enfileirar({ id: uuid(), tipo: 'aviso', dados: { tipo: tipo, texto: texto, chave: chave || null } }).then(enviarFila);
  }

  async function buscar() {
    if (!cpfOk(S.cpf)) { S.err = 'CPF inválido. Confira os números.'; return rt(); }
    if (!AG || !AG.sal) {
      aviso('cpf', 'Totem sem agenda do dia: check-in pela recepção');
      S.motivo = 'A equipe vai fazer seu check-in. Já avisamos a recepção.'; S.sem = false; return tgo('rec');
    }
    S.buscando = true; rt();
    var cod;
    try { cod = await codigoDoDia(S.cpf, AG.sal, AG.iteracoes); } catch (e) { registrarErro(e); }
    S.buscando = false;
    var p = (AG.pacientes || []).filter(function (x) { return x.codigo && x.codigo === cod; })[0];
    if (!p) {
      aviso('cpf', 'CPF final ' + S.cpf.slice(-2) + ' não encontrado na agenda de hoje');
      S.motivo = 'Não encontramos consulta para hoje com esse CPF. A equipe já foi avisada.'; S.sem = false; return tgo('rec');
    }
    if (p.checkin || feitosHoje[p.chave]) {
      S.motivo = 'Seu check-in já foi feito hoje. Se precisar, fale com a equipe.'; S.sem = false; return tgo('rec');
    }
    S.p = p; tgo('nome');
  }

  async function confirmar() {
    var p = S.p;
    var dados = { id: uuid(), chave: p.chave, nome_curto: p.primeiro_nome, feito_em: new Date().toISOString(), offline: !online, token: !!p.token };
    await enfileirar({ id: dados.id, tipo: 'checkin', dados: dados });
    feitosHoje[p.chave] = true;
    await gravar('feitos', { dia: hojeSP(), chaves: feitosHoje });
    tgo('feito');
    enviarFila();
  }

  $('#tv').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return; idle = 0;
    var a = b.dataset.a, k = b.dataset.k;
    if (k) {
      if (S.buscando) return;
      if (k === 'del') S.cpf = S.cpf.slice(0, -1);
      else if (k === 'ok') return buscar();
      else if (S.cpf.length < 11) S.cpf += k;
      S.err = ''; return rt();
    }
    if (a === 'cpf') { S.cpf = ''; return tgo('cpf'); }
    if (a === 'inicio') { S = novoS(); return rt(); }
    if (a === 'consultas') return tgo('consultas');
    if (a === 'naosou') { aviso('naosou', '"Não sou eu" no CPF final ' + S.cpf.slice(-2), S.p && S.p.chave); S.motivo = 'Vamos conferir seu cadastro. A equipe já foi avisada.'; S.sem = false; return tgo('rec'); }
    if (a === 'sem') { aviso('sem', 'Paciente sem horário marcado'); S.motivo = 'A equipe confere se há um horário para você hoje.'; S.sem = true; return tgo('rec'); }
    if (a === 'confirma') return confirmar();
  });
  $('#idok').onclick = function () { idle = 0; $('#idle').classList.remove('on'); };
  ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { idle = 0; }); });
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // ---------------- erros e recuperação ----------------
  var errosRecentes = [];
  function registrarErro(e) {
    ultimoErro = String((e && (e.message || e.reason)) || e).slice(0, 300);
    var agora = Date.now();
    errosRecentes = errosRecentes.filter(function (t) { return agora - t < 10 * 60000; });
    errosRecentes.push(agora);
    if (errosRecentes.length >= 5) recarregar('erros repetidos');
  }
  function recarregar(motivo) {
    var ult = +(sessionStorage.getItem('ic_totem_reload') || 0);
    if (Date.now() - ult < 10 * 60000) return; // no máximo 1 recarga a cada 10 min
    sessionStorage.setItem('ic_totem_reload', String(Date.now()));
    localStorage.setItem('ic_totem_ultimo_reinicio', JSON.stringify({ em: new Date().toISOString(), motivo: motivo }));
    location.reload();
  }
  window.addEventListener('error', function (e) { registrarErro(e.error || e.message); });
  window.addEventListener('unhandledrejection', function (e) { registrarErro(e.reason); });

  // ---------------- relógio e ciclos ----------------
  var tick = 0, ultSinal = Date.now(), ultFila = Date.now(), ultAgenda = Date.now();
  function relogio() {
    var d = new Date();
    $('#thora').textContent = agoraHM();
    $('#tdata').textContent = d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    tick++;
    // virou o dia: apaga a agenda de ontem e baixa a nova
    if (AG && AG.dia !== hojeSP()) { AG = null; feitosHoje = {}; gravar('agenda', null); gravar('feitos', null); baixarAgenda(); }
    // reinício diário às 3h
    if (d.getHours() === 3 && d.getMinutes() === 0 && S.t === 'inicio') recarregar('reinício diário');
    // Ciclos pelo relógio real, não pela contagem de segundos: com a aba em segundo plano
    // ou a tela apagada o navegador atrasa o setInterval (até 1 vez por minuto) e o
    // sinal deixava de sair, e a recepção mostrava o totem como sem conexão.
    var agora = Date.now();
    if (agora - ultSinal >= 60000) { ultSinal = agora; sinal(); }
    if (agora - ultFila >= 15000) { ultFila = agora; enviarFila(); }
    if (agora - ultAgenda >= 180000) { ultAgenda = agora; baixarAgenda(); }
    if (S.t === 'inicio' || S.buscando) return;
    idle++;
    if (AUTO[S.t]) { if (idle >= AUTO[S.t]) { S = novoS(); rt(); } return; }
    if (idle >= 35) { $('#idle').classList.add('on'); $('#idn').textContent = Math.max(45 - idle, 0); }
    if (idle >= 45) { S = novoS(); rt(); }
  }

  // ---------------- ativação (uma vez por aparelho, só a nossa equipe) ----------------
  // Quem ativa entra com o usuário do CRM; o banco só aceita quem está em
  // public.ic_totem_equipe (SQL 70). O totem recebe a senha do aparelho, guarda só
  // ela e sai do login na hora: o login da pessoa nunca fica salvo no totem.
  // A tela só volta se o servidor recusar a senha do aparelho (trocada/desligada).
  var SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js';
  var ativando = false;
  function carregarSupabase() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise(function (ok, erro) {
      var s = document.createElement('script');
      s.src = SUPABASE_JS; s.onload = function () { ok(); }; s.onerror = function () { erro(new Error('sem_rede')); };
      document.head.appendChild(s);
    });
  }
  function desativado() {
    if (ativando) return;
    try { localStorage.removeItem(CFG_KEY); } catch (e) { /* segue */ }
    location.replace('/totem-app#desconectado');
    location.reload();
  }
  function telaConfig(msg) {
    ativando = true;
    var aviso = location.hash === '#desconectado' ? '<p class="e">Este totem foi desconectado. Peça para a equipe ativar de novo.</p>' : '';
    document.body.innerHTML = '<div class="cfg"><img class="logo-cfg" src="/totem-app/logo-instituto-castro.svg" alt="Instituto Castro"><h1>Ativar este totem</h1>' +
      '<p>Acesso restrito à equipe de implantação. Entre com o seu usuário do sistema; o login não fica salvo neste aparelho.</p>' + aviso +
      '<input id="ce" type="email" autocomplete="off" placeholder="E-mail">' +
      '<input id="cs" type="password" autocomplete="off" placeholder="Senha">' +
      '<input id="cn" type="text" autocomplete="off" maxlength="60" placeholder="Nome do totem (ex.: Totem 2º andar)" value="' + esc((CFG && CFG.nome) || '') + '">' +
      '<input id="ca" type="text" autocomplete="off" maxlength="30" placeholder="Andar (ex.: 2º andar)" value="' + esc((CFG && CFG.andar) || '2º andar') + '">' +
      (msg ? '<p class="e">' + esc(msg) + '</p>' : '') +
      '<button class="bt" id="cok">Ativar</button></div>';
    var bt = document.getElementById('cok');
    bt.onclick = async function () {
      var email = document.getElementById('ce').value.trim();
      var senhaUsuario = document.getElementById('cs').value;
      var nome = document.getElementById('cn').value.trim();
      var andar = document.getElementById('ca').value.trim() || '2º andar';
      if (!email || !senhaUsuario || !nome) return telaConfig('Preencha e-mail, senha e nome do totem.');
      var url = urlFuncao();
      var c = window.IC_CONFIG || {};
      if (!url || !c.SUPABASE_ANON_KEY) return telaConfig('A configuração do sistema não carregou. Conecte à internet e tente de novo.');
      bt.disabled = true; bt.textContent = 'Ativando…';
      var sb;
      try {
        await carregarSupabase();
        sb = window.supabase.createClient(c.SUPABASE_URL, c.SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
        var l = await sb.auth.signInWithPassword({ email: email, password: senhaUsuario });
        if (l.error) return telaConfig('Não foi possível entrar. Confira e-mail e senha.');
        var r = await sb.rpc('ic_totem_ativar', { p_nome: nome });
        if (r.error) {
          return telaConfig(r.error.code === '42501' ? 'Este usuário não tem permissão para ativar totens.' : 'Não foi possível ativar agora. Tente de novo.');
        }
        CFG = { url: url, senha: String(r.data || ''), andar: andar, nome: nome };
        await chamar({ acao: 'sinal', versao: VERSAO, fila: 0 });
        localStorage.setItem(CFG_KEY, JSON.stringify(CFG));
        ativando = false;
        location.replace('/totem-app');
      } catch (e) {
        telaConfig(String(e && e.message) === 'nao_autorizado' ? 'O servidor não aceitou a ativação. Tente de novo.' : 'Sem conexão com o servidor. Tente de novo.');
      } finally {
        if (sb) sb.auth.signOut({ scope: 'local' }).catch(function () {});
      }
    };
  }

  async function iniciar() {
    if (!CFG || !CFG.senha || location.hash === '#configurar' || location.hash === '#desconectado') return telaConfig();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/totem-sw.js', { scope: '/totem-app' }).catch(function () {});
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    await abrirDB();
    await carregarLocal();
    rt();
    setInterval(relogio, 1000);
    // Voltou para a frente (tela acendeu, aba reaberta): avisa na hora que está vivo.
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { ultSinal = Date.now(); sinal(); enviarFila(); }
    });
    relogio();
    await baixarAgenda();
    sinal();
    enviarFila();
  }
  iniciar().catch(function (e) { registrarErro(e); rt(); });
})();
