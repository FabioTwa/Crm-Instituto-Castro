// IC · Dados reais no painel do administrador (IC_SITE=sistema).
//
// O painel (sites/sistema/painel-administrador.html) nasceu como prévia com dados fictícios.
// Este arquivo, depois do login (evento 'ic-sistema-entrou' de ic-sistema-login.js), busca
// o que já existe de real no banco e redesenha as telas que têm dado:
//   ic_gestao_dados()      (SQL 71) agenda do dia do Support Clinic, CRM, Jully, operação;
//   ic_sistema_painel()    (SQL 73) pendências, acontecimentos e logins da máquina;
//   ic_painel_dono(ini,fim)(SQL 65) Relatório do Dono (só para quem tem o Painel Geral);
//   ic_sistema_historico() (SQL 74) fotos diárias do Support Clinic, consultas de leads, quedas, uso da Jully.
// O painel chama window.icReal() no fim de cada renderAll(), então trocar marca ou período
// redesenha com os dados reais. Telas sem dado real ficam com a marca "Prévia".
// LGPD: o banco já devolve só o final do telefone e nunca o CPF; aqui nada é guardado.
(function () {
  'use strict';

  var TZ = 'America/Sao_Paulo';
  var ATUALIZA_MS = 2 * 60 * 1000;
  var D = null;        // ic_gestao_dados
  var P = null;        // ic_sistema_painel
  var H = null;        // ic_sistema_historico (SQL 74)
  var DONO = null;     // { dia, semana, mes } de ic_painel_dono, ou null sem acesso
  var carregando = false;
  var pTab = 'todas';
  var pacSel = null;

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var COL = { bad: 'var(--bad)', wa: 'var(--wa)', ac: 'var(--acc)', ok: 'var(--ok)', mu: 'var(--mu)' };
  var tag = function (t, c) { return '<span class="tag tg-' + c + '">' + esc(t) + '</span>'; };
  var item = function (c, t, m, dir) {
    return '<div class="it"><span class="ic" style="background:' + COL[c] + '"></span><div><b>' + esc(t) + '</b>' +
      (m ? '<div class="m">' + esc(m) + '</div>' : '') + '</div>' + (dir || '<span></span>') + '</div>';
  };
  var kpi = function (l, v, s, hot) {
    return '<div class="kpi' + (hot ? ' hot' : '') + '"><span class="l">' + esc(l) + '</span><b>' + esc(v) + '</b><small>' + esc(s) + '</small></div>';
  };
  var barra = function (l, v, tot, cor, txt) {
    var w = tot ? Math.min(100, v / tot * 100) : 0;
    return '<div class="r"><span>' + esc(l) + '</span><div class="bar"><i style="width:' + w + '%;background:' + cor + '"></i></div><b>' + esc(txt == null ? v : txt) + '</b></div>';
  };
  var vazio = function (t) { return '<p class="demo">' + esc(t) + '</p>'; };
  var num = function (v) { return Number(v || 0).toLocaleString('pt-BR'); };
  var pct = function (a, b) { return b ? Math.round(a / b * 100) + '%' : '0%'; };

  function agoraSP() { return new Date(new Date().toLocaleString('en-US', { timeZone: TZ })); }
  function hhmm(d) { return String(d.getHours()).padStart(2, '0') + 'h' + String(d.getMinutes()).padStart(2, '0'); }
  function dataISO(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function ddmm(iso) { var p = String(iso).split('-'); return p[2] + '/' + p[1]; }
  function haQuanto(min) {
    min = Math.max(0, min | 0);
    if (min < 60) return 'há ' + min + ' min';
    if (min < 1440) return 'há ' + Math.floor(min / 60) + ' h';
    var d = Math.floor(min / 1440); return 'há ' + d + (d > 1 ? ' dias' : ' dia');
  }
  function minDesde(ts) { return ts ? Math.round((Date.now() - new Date(ts).getTime()) / 60000) : null; }
  function primeiro(n) { return String(n || '').trim().split(/\s+/)[0] || 'Paciente'; }

  var ICP = function () { return window.ICP || { per: 'dia', marca: 'todas' }; };
  // Todos os dados de hoje são do Instituto Castro; a Mais Femi começa em 04/01/2027.
  var soMF = function () { return ICP().marca === 'MF'; };

  /* ---------- situação de cada agendamento (status do Support Clinic + check-in) ---------- */
  var SIT = {
    feito: ['Atendido', 'chk', 'ok'],
    atend: ['Em atendimento', 'chk', 'ok'],
    espera: ['Na sala de espera', 'conf', 'ac'],
    atraso: ['Atrasado (não chegou)', 'falta', 'bad'],
    falta: ['Faltou', 'falta', 'bad'],
    canc: ['Cancelado', 'bl', 'mu'],
    ag: ['Agendado', 'ag1', 'mu']
  };
  function sit(a) {
    var s = String(a.status || '').toLowerCase();
    var k;
    if (/atendid|finaliz|conclu/.test(s)) k = 'feito';
    else if (/em atendimento/.test(s)) k = 'atend';
    else if (/espera|chegou|recep/.test(s)) k = 'espera';
    else if (/atrasad/.test(s)) k = 'atraso';
    else if (/falt|não compareceu|nao compareceu/.test(s)) k = 'falta';
    else if (/cancel|desmarc/.test(s)) k = 'canc';
    else k = 'ag';
    if (a.checkin && (k === 'ag' || k === 'atraso')) k = 'espera';
    return k;
  }
  function itens() { return soMF() || !D ? [] : ((D.agenda && D.agenda.itens) || []); }
  function contar(L) {
    var c = { total: 0, feito: 0, atend: 0, espera: 0, atraso: 0, falta: 0, canc: 0, ag: 0 };
    L.forEach(function (a) { c[sit(a)]++; c.total++; });
    return c;
  }
  function exportacaoTxt() {
    var e = D && D.agenda && D.agenda.exportacao;
    if (!e) return 'sem exportação do Support Clinic para hoje';
    var d = new Date(e.criada_em);
    return 'Support Clinic, atualizado às ' + hhmm(new Date(d.toLocaleString('en-US', { timeZone: TZ })));
  }
  function exportacaoMin() {
    var e = D && D.agenda && D.agenda.exportacao;
    return e ? minDesde(e.criada_em) : null;
  }

  /* ---------- pendências ---------- */
  var PTR = {
    urgencia: ['Urgência', 'bad', 'A Jully passou para a equipe por possível urgência. Responder pelo CRM e dar baixa.'],
    reclamacao: ['Reclamação', 'bad', 'Paciente reclamou. O grupo do IC já foi avisado; acompanhar a resposta.'],
    manual: ['Pediu atendente', 'ac', 'O paciente pediu para falar com uma pessoa.'],
    erro_ia: ['Resposta a conferir', 'wa', 'A Jully não conseguiu responder e passou para a equipe.']
  };
  function ptr(t) { return PTR[t] || [String(t || 'Outro').replace(/_/g, ' '), 'mu', 'Passado para a equipe pela Jully.']; }
  function pendencias() {
    if (soMF() || !P) return [];
    var ordem = { urgencia: 0, reclamacao: 1 };
    return (P.pendencias || []).slice().sort(function (a, b) {
      var oa = a.tipo in ordem ? ordem[a.tipo] : 2, ob = b.tipo in ordem ? ordem[b.tipo] : 2;
      return oa - ob || a.min - b.min;
    });
  }
  function quem(p) { return (p.nome ? primeiro(p.nome) : 'Paciente') + (p.tel_final ? ' (final ' + p.tel_final + ')' : ''); }

  /* ---------- sistemas ---------- */
  function sistemas() {
    var L = [];
    if (!D) return L;
    var op = D.operacao || {};
    (op.whatsapp || []).forEach(function (w) {
      var ok = /conect|open|connected/i.test(w.estado || '') && !/desconect/i.test(w.estado || '');
      L.push([ok ? 'ok' : 'bad', 'WhatsApp da Jully', (ok ? 'Conectado' : 'Desconectado: ' + (w.estado || 'sem estado')) + (w.provedor ? ' · ' + w.provedor.toUpperCase() : '')]);
    });
    (op.maquinas || []).forEach(function (m) {
      var mn = minDesde(m.ultimo_sinal);
      L.push([mn != null && mn <= 15 ? 'ok' : 'bad', 'Máquina dedicada · ' + m.nome,
        mn == null ? 'Nunca deu sinal' : 'Último sinal ' + haQuanto(mn) + (m.versao ? ' · versão ' + m.versao : '')]);
    });
    var NOMES = { support_clinic: 'Login no Support Clinic', porto: 'Login no portal da Porto', amil: 'Login no portal da Amil' };
    // Resultado real do login vem da sessão que a máquina informa (SQL 75). ic_maquina_acessos
    // só registra a entrega da senha pelo cofre: serve apenas quando ainda não há sessão.
    var SES = (P && P.sessoes) || [], comSessao = {};
    SES.forEach(function (x) {
      var e = String(x.estado || '');
      var cor = e === 'logado' ? 'ok' : (/precisa|recus|bloque|erro/i.test(e) ? 'bad' : 'wa');
      var txt = e === 'logado' ? 'Logado' : (cor === 'bad' ? 'Login recusado pelo portal' : 'Situação: ' + e.replace(/_/g, ' '));
      if (x.detalhe && cor !== 'ok') txt += ' (' + x.detalhe + ')';
      comSessao[x.sistema] = true;
      L.push([cor, NOMES[x.sistema] || ('Login: ' + x.sistema), txt + (x.quando ? ' · conferido ' + x.quando : '')]);
    });
    ((P && P.acessos) || []).forEach(function (a) {
      if (comSessao[a.sistema]) return;
      L.push([a.ok ? 'wa' : 'bad', NOMES[a.sistema] || ('Login: ' + a.sistema),
        (a.ok ? 'Senha entregue pelo cofre, sem confirmação do portal' : 'Senha não entregue (' + String(a.motivo || '').replace(/_/g, ' ') + ')') + ' · ' + a.quando]);
    });
    var em = exportacaoMin(), agSP = agoraSP(), h = agSP.getHours();
    var dia = agSP.getDay() !== 0, janela = dia && h >= 6 && h < 19;
    // Depois das 19h: se a última atualização foi antes das 18h, a agenda parou durante o dia.
    var minAte19 = (h - 19) * 60 + agSP.getMinutes();
    var parou = dia && em != null && (janela ? em > 60 : (h >= 19 && em - minAte19 > 60));
    L.push([em == null ? 'bad' : (parou ? 'wa' : 'ok'), 'Agenda do Support Clinic',
      em == null ? 'Sem exportação para hoje' : 'Última atualização ' + haQuanto(em) + (parou ? ' · parou durante o dia (deveria atualizar a cada 20 min até 19h); os status de hoje estão congelados' : '')]);
    (op.totens || []).forEach(function (t) {
      var mn = minDesde(t.ultimo_sinal);
      L.push([mn != null && mn <= 10 ? 'ok' : 'wa', (t.tipo === 'tablet' ? 'Tablet · ' : 'Totem · ') + t.nome,
        (mn == null ? 'Nunca deu sinal' : 'Último sinal ' + haQuanto(mn)) + (t.fila ? ' · ' + t.fila + ' check-in(s) na fila' : '')]);
    });
    var SD = (H && H.sc_dias) || [];
    if (SD.length) {
      var u = SD[SD.length - 1], um = minDesde(u.em);
      L.push([um != null && um <= 26 * 60 ? 'ok' : 'wa', 'Robô diário do Support Clinic',
        'Última leitura da agenda inteira ' + haQuanto(um) + ' · ' + num(u.linhas) + ' agendamentos']);
    }
    var WQ = (H && H.whatsapp) || [];
    if (WQ.length) {
      var q = WQ[0], qd = new Date(q.desde);
      L.push([q.ate ? 'ok' : 'bad', 'Quedas do WhatsApp',
        q.ate ? 'Última queda em ' + qd.toLocaleDateString('pt-BR', { timeZone: TZ }) + (q.min != null ? ', durou ' + (q.min < 120 ? q.min + ' min' : Math.round(q.min / 60) + ' h') : '') + ' · ' + WQ.length + ' no total'
              : 'Desconectado desde ' + qd.toLocaleString('pt-BR', { timeZone: TZ })]);
    }
    if (op.eventos_abertos) L.push(['bad', 'Alertas abertos', op.eventos_abertos + ' alerta(s) de totem ou máquina sem fechar']);
    var j = D.jully || {};
    L.push([j.passagens_abertas ? 'wa' : 'ok', 'Jully: passagens para a equipe', j.passagens_abertas ? j.passagens_abertas + ' em aberto' : 'Nenhuma em aberto']);
    return L;
  }

  /* ---------- histórico do Support Clinic (fotos diárias do robô) ---------- */
  var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  var SEM = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  function st(o, k) { return Number((o && o[k]) || 0); }
  function pct1(a, b) { return b ? (a / b * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' : '—'; }
  // Um mês por período da foto (o robô exporta do 1º dia do mês até o fim do mês seguinte).
  // Vale a última foto de cada período: atendidos e faltas são quase todos do 1º mês.
  function scMeses() {
    var M = {};
    ((H && H.sc_dias) || []).forEach(function (d) { M[d.periodo_ini] = d; });
    return Object.keys(M).sort().map(function (k) {
      var d = M[k], s = d.status || {}, a = st(s, 'Atendido'), f = st(s, 'Faltou');
      var mes = parseInt(k.slice(5, 7), 10) - 1;
      return { ini: k, mes: MESES[mes], ate: d.dia, atendidos: a, faltas: f, cancel: st(s, 'Cancelado') + st(s, 'Desmarcado'), reag: st(s, 'Reagendado'), taxa: a + f ? f / (a + f) * 100 : null };
    });
  }
  // Diferença entre duas fotos seguidas do mesmo período = o que aconteceu no dia anterior à foto.
  function scDias() {
    var L = (H && H.sc_dias) || [], R = [];
    for (var i = 1; i < L.length; i++) {
      var a = L[i - 1], b = L[i];
      if (a.periodo_ini !== b.periodo_ini) continue;
      var dA = st(b.status, 'Atendido') - st(a.status, 'Atendido'), dF = st(b.status, 'Faltou') - st(a.status, 'Faltou');
      if (dA <= 0 && dF <= 0) continue; // fim de semana ou foto repetida
      var dia = new Date(b.dia + 'T12:00:00'); dia.setDate(dia.getDate() - 1);
      // o IC não atende no fim de semana: o que mudou entre sexta e segunda (baixas atrasadas) vai para o último dia útil
      if ((dia.getDay() === 0 || dia.getDay() === 6) && R.length) {
        R[R.length - 1].atendidos += Math.max(0, dA); R[R.length - 1].faltas += Math.max(0, dF); continue;
      }
      R.push({ dia: dia, atendidos: Math.max(0, dA), faltas: Math.max(0, dF) });
    }
    return R;
  }

  /* ---------- telas ---------- */
  function rTopo() {
    var t = $('header .t span');
    if (t) {
      var d = agoraSP();
      var dia = d.toLocaleDateString('pt-BR', { weekday: 'long' });
      t.textContent = dia.charAt(0).toUpperCase() + dia.slice(1).replace('-feira', '') + ', ' + d.toLocaleDateString('pt-BR') + ' · ' + hhmm(d);
    }
    var g = $('header .tag');
    if (g) {
      g.className = 'tag ' + (D ? 'tg-ok' : 'tg-bad');
      g.textContent = D ? 'Dados reais · ' + hhmm(agoraSP()) : 'Sem conexão com os dados reais';
    }
  }

  function rHoje() {
    var per = ICP().per;
    var L = itens(), c = contar(L), pend = pendencias(), crm = (D && D.crm) || {};
    $('#hojeT').textContent = 'Hoje na central';
    var leads = soMF() ? 0 : (per === 'dia' ? crm.leads_hoje : per === 'semana' ? crm.leads_7d : crm.leads_mes);
    var urg = pend.filter(function (p) { return p.tipo === 'urgencia'; });
    $('#kpis').innerHTML = [
      kpi('Agendados hoje', c.total, exportacaoTxt()),
      kpi('Atendidos', c.feito, c.total ? pct(c.feito, c.total) + ' da agenda de hoje' : 'até agora'),
      kpi('Em espera agora', c.espera, c.atend + ' em atendimento'),
      kpi('Atrasados', c.atraso + c.falta, c.falta ? c.falta + ' marcados como falta' : 'passou do horário e não chegou'),
      kpi('Novos contatos', leads || 0, per === 'dia' ? 'no WhatsApp hoje' : per === 'semana' ? 'no WhatsApp em 7 dias' : 'no WhatsApp no mês'),
      kpi('Urgências abertas', urg.length, urg.length ? 'mais antiga ' + haQuanto(Math.max.apply(null, urg.map(function (u) { return u.min; }))) : 'nenhuma', urg.length > 0)
    ].join('');
    var card = $('#taxas') && $('#taxas').closest('.card');
    if (card) {
      var h2 = card.querySelector('h2'), dm = card.querySelector('.demo');
      if (h2) h2.textContent = 'Situação da agenda de hoje';
      if (dm) dm.textContent = 'Status do ' + exportacaoTxt() + '. Faltas por período entram quando houver histórico.';
    }
    $('#taxas').innerHTML = c.total ? [
      ['Atendidos', c.feito, 'var(--ok)'], ['Em atendimento', c.atend, 'var(--ok)'], ['Na sala de espera', c.espera, 'var(--acc)'],
      ['Atrasados', c.atraso, 'var(--bad)'], ['Faltaram', c.falta, 'var(--bad)'], ['Cancelados', c.canc, 'var(--mu)'], ['Ainda vão chegar', c.ag, 'var(--acc2)']
    ].filter(function (x) { return x[1] || x[0] === 'Atendidos'; }).map(function (x) {
      return barra(x[0], x[1], c.total, x[2], x[1] + ' · ' + pct(x[1], c.total));
    }).join('') : vazio(soMF() ? 'A Mais Femi começa a agendar em 04/01/2027.' : 'Sem agenda de hoje exportada do Support Clinic.');
    if (!soMF()) scMeses().slice(-2).reverse().forEach(function (m) {
      if (m.taxa != null) $('#taxas').insertAdjacentHTML('beforeend', barra('Falta em ' + m.mes + ' (Support Clinic)', m.taxa, 25, 'var(--bad)', pct1(m.faltas, m.atendidos + m.faltas)));
    });

    var H = {};
    L.forEach(function (a) {
      var h = parseInt(String(a.hora).slice(0, 2), 10); if (isNaN(h)) return;
      var x = H[h] || (H[h] = { a: 0, c: 0, f: 0 }); x.a++;
      var k = sit(a);
      if (k === 'feito' || k === 'atend' || k === 'espera') x.c++;
      else if (k === 'atraso' || k === 'falta') x.f++;
    });
    var hs = Object.keys(H).map(Number).sort(function (a, b) { return a - b; });
    var mx = Math.max.apply(null, hs.map(function (h) { return H[h].a; }).concat([1]));
    var hAg = agoraSP().getHours();
    $('#horas').innerHTML = hs.length ? hs.map(function (h) {
      var x = H[h], rest = x.a - x.c - x.f;
      return '<span>' + h + 'h</span><div class="bar' + (h === hAg ? ' now' : '') + '" title="' + x.a + ' agendados, ' + x.c + ' chegaram, ' + x.f + ' atrasados ou faltaram">' +
        '<i style="width:' + (x.c / mx * 100) + '%;background:var(--ok)"></i><i style="width:' + (x.f / mx * 100) + '%;background:var(--bad)"></i>' +
        '<i style="width:' + (rest / mx * 100) + '%;background:var(--acc);opacity:.35"></i></div>';
    }).join('') + '<span></span><span class="demo">Verde chegou · vermelho atrasado ou faltou · claro ainda vai acontecer</span>' : vazio('Sem agenda de hoje.');

    $('#agora').innerHTML = pend.length ? pend.slice(0, 5).map(function (p) {
      var t = ptr(p.tipo);
      return item(t[1], t[0] + ' · ' + quem(p), 'aberta ' + haQuanto(p.min), '<a class="btn s" href="#pendencias">Abrir</a>');
    }).join('') : vazio('Nada precisa de você agora.');

    var F = soMF() ? [] : ((P && P.feed) || []);
    $('#feed').innerHTML = F.length ? F.map(function (e) {
      return '<div class="fe"><time>' + esc(e.hora) + '</time><span>' + esc(e.texto) + '</span></div>';
    }).join('') : vazio('Nada registrado ainda.');

    var S = sistemas(), ruins = S.filter(function (s) { return s[0] !== 'ok'; });
    $('#sis-mini').innerHTML = ruins.concat([['ok', 'Demais sistemas', (S.length - ruins.length) + ' de ' + S.length + ' sem alerta']])
      .map(function (s) { return item(s[0], s[1], s[2]); }).join('');
    $('#npend').textContent = pend.length || '';
  }

  function rPend() {
    var L = pendencias();
    var tipos = {};
    L.forEach(function (p) { tipos[p.tipo] = (tipos[p.tipo] || 0) + 1; });
    if (pTab !== 'todas' && !tipos[pTab]) pTab = 'todas';
    $('#ptabs').innerHTML = [['todas', 'Todas', L.length]].concat(Object.keys(tipos).map(function (k) { return [k, ptr(k)[0], tipos[k]]; }))
      .map(function (t) { return '<button data-t="' + esc(t[0]) + '" class="' + (pTab === t[0] ? 'on' : '') + '">' + esc(t[1]) + ' · ' + t[2] + '</button>'; }).join('');
    var V = L.filter(function (p) { return pTab === 'todas' || p.tipo === pTab; });
    $('#plist').innerHTML = V.length ? V.map(function (p) {
      var t = ptr(p.tipo);
      return '<div class="pd" style="border-left-color:' + COL[t[1]] + '"><div class="top">' + tag(t[0], t[1]) +
        '<b style="color:var(--ink)">' + esc(quem(p)) + '</b><span class="demo">desde ' + esc(p.quando) + '</span><span class="sp"></span>' +
        '<span class="tag ' + (p.min > 30 ? 'tg-bad' : 'tg-mu') + '">aberta ' + esc(haQuanto(p.min)) + '</span></div><p>' + esc(t[2]) + '</p>' +
        '<div class="top"><span class="demo">Origem: WhatsApp (Jully) · dar baixa no CRM</span><span class="sp"></span><div class="ac">' +
        '<a class="btn s g" href="https://crm.institutocastro.com.br/" target="_blank" rel="noopener">Abrir o CRM</a></div></div></div>';
    }).join('') : '<div class="card">Nada pendente aqui.</div>';

    var j = (D && D.jully) || {}, conf = 0;
    (j.passagens_30d || []).forEach(function (x) { if (x.motivo === 'agendamento_confirmado') conf = x.total; });
    var ex = ((P && P.feed) || []).filter(function (f) { return f.tipo === 'agenda' && /^\d\dh\d\d$/.test(f.hora); }).length;
    var A = [];
    if (!soMF()) {
      A.push(['ok', conf + ' agendamento(s) confirmados pela Jully em 30 dias', 'Passaram para o time só para lançar no Support Clinic']);
      A.push(['ok', ex + ' atualização(ões) da agenda hoje', 'Feitas sozinhas pela máquina dedicada']);
      A.push(['ok', num(j.jully_7d) + ' mensagens da Jully em 7 dias', num(j.conversas_7d) + ' conversa(s) com pacientes']);
    }
    $('#auto').innerHTML = A.length ? A.map(function (a) { return item(a[0], a[1], a[2]); }).join('') : vazio('Nada ainda.');
  }

  function pacientes() {
    var M = {};
    itens().forEach(function (a) {
      var p = M[a.chave] || (M[a.chave] = { id: a.chave, n: a.nome, tel: a.tel_final, cpf: a.tem_cpf, conv: a.convenio, cons: [] });
      p.cons.push(a);
    });
    return Object.keys(M).map(function (k) { return M[k]; }).sort(function (a, b) { return String(a.n).localeCompare(String(b.n), 'pt-BR'); });
  }
  function rPac() {
    var q = ($('#pq').value || '').trim().toLowerCase(), d = q.replace(/\D/g, '');
    $('#pq').placeholder = 'Nome ou final do telefone';
    var lbl = document.querySelector('label[for="pq"]'); if (lbl) lbl.textContent = 'Pacientes de hoje: buscar por nome ou final do telefone';
    var T = pacientes();
    var L = T.filter(function (p) { return !q || String(p.n || '').toLowerCase().indexOf(q) >= 0 || (d && String(p.tel || '').indexOf(d) >= 0); });
    if (!L.some(function (p) { return p.id === pacSel; })) pacSel = L[0] ? L[0].id : null;
    $('#plistp').innerHTML = L.length ? L.map(function (p) {
      var k = sit(p.cons[0]);
      return '<button class="it" data-id="' + esc(p.id) + '" style="text-align:left;width:100%;cursor:pointer;' + (p.id === pacSel ? 'border-color:var(--acc)' : '') + '">' +
        '<span class="ic" style="background:' + COL[SIT[k][2]] + '"></span><div><b>' + esc(p.n) + '</b><div class="m">' +
        esc(p.cons[0].hora) + ' · ' + esc(SIT[k][0]) + (p.tel ? ' · final ' + esc(p.tel) : '') + '</div></div><span></span></button>';
    }).join('') : vazio(T.length ? 'Ninguém encontrado entre os pacientes de hoje.' : 'Sem pacientes na agenda de hoje.');
    var p = L.filter(function (x) { return x.id === pacSel; })[0];
    if (!p) { $('#ficha').innerHTML = ''; return; }
    var cons = p.cons.map(function (a) {
      var k = sit(a);
      return item(SIT[k][2], a.hora + ' · ' + (a.profissional || 'Profissional'), SIT[k][0] + ' no Support Clinic' +
        (a.checkin ? ' · check-in ' + a.checkin.em + (a.checkin.via ? ' (' + a.checkin.via + ')' : '') : ''));
    }).join('');
    $('#ficha').innerHTML = '<div class="card"><div class="hd"><div><span class="eb">Instituto Castro</span><h2 style="font-size:24px">' + esc(p.n) + '</h2>' +
      '<p class="demo">' + (p.tel ? 'Celular final ' + esc(p.tel) + ' · ' : '') + (p.cpf ? 'CPF cadastrado' : 'Sem CPF no cadastro') + '</p></div></div>' +
      '<div class="chips" style="margin:6px 0 14px">' + tag(p.conv || 'Particular', 'ac') + (p.cpf ? '' : tag('Sem CPF: totem não acha', 'bad')) +
      (p.cons.length > 1 ? tag(p.cons.length + ' consultas hoje', 'wa') : '') + '</div>' +
      '<h3 style="margin-bottom:8px">Consultas de hoje</h3><div class="list">' + cons + '</div>' +
      '<p class="demo" style="margin-top:12px">Histórico, faltas, lembretes e conversas da Jully entram quando a exportação guardar mais de um dia. Fonte: ' + esc(exportacaoTxt()) + '.</p></div>';
  }

  function profissionais() {
    var M = {};
    itens().forEach(function (a) {
      var n = a.profissional || 'Sem profissional';
      var m = M[n] || (M[n] = { n: n, e: a.especialidade || '', L: [] });
      m.L.push(a);
    });
    return Object.keys(M).map(function (k) { return M[k]; }).sort(function (a, b) { return b.L.length - a.L.length; });
  }
  function rAg() {
    var dl = $('#dlabel'), d = agoraSP();
    if (dl) { var w = d.toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', ''); dl.textContent = w.charAt(0).toUpperCase() + w.slice(1) + ', ' + ddmm(dataISO(d)); }
    ['#dprev', '#dnext'].forEach(function (s) { var b = $(s); if (b) { b.disabled = true; b.title = 'Só a agenda de hoje está disponível'; } });
    var cols = profissionais(), g = $('#agrid');
    if (!cols.length) { g.style.gridTemplateColumns = '1fr'; g.innerHTML = vazio('Sem agenda de hoje exportada do Support Clinic.'); $('#adet').style.display = 'none'; return; }
    var horas = {};
    itens().forEach(function (a) { horas[a.hora] = 1; });
    var HS = Object.keys(horas).sort();
    g.style.gridTemplateColumns = '52px repeat(' + cols.length + ',minmax(130px,1fr))';
    var hAg = agoraSP().getHours(), h = '<span></span>' + cols.map(function (m) {
      return '<div class="h">' + esc(m.n) + '<small>' + m.L.length + ' hoje' + (m.e ? ' · ' + esc(m.e) : '') + '</small></div>';
    }).join('');
    HS.forEach(function (hr) {
      h += '<span class="hr">' + esc(hr.replace(':', 'h')) + '</span>';
      cols.forEach(function (m) {
        var A = m.L.filter(function (a) { return a.hora === hr; });
        if (!A.length) { h += '<span></span>'; return; }
        var a = A[0], k = sit(a), now = parseInt(hr, 10) === hAg ? ' nowrow' : '';
        var t = primeiro(a.nome) + ' · ' + SIT[k][0].toLowerCase() + (A.length > 1 ? ' (+' + (A.length - 1) + ')' : '');
        h += '<button class="sl ' + SIT[k][1] + now + '" data-k="' + esc(a.codigo) + '" title="' + esc(t) + '">' + esc(t) + '</button>';
      });
    });
    g.innerHTML = h; $('#adet').style.display = 'none';
  }
  function detAg(e) {
    var b = e.target.closest('.sl'); if (!b || !b.dataset.k) return;
    var a = itens().filter(function (x) { return String(x.codigo) === b.dataset.k; })[0]; if (!a) return;
    var k = sit(a), d = $('#adet');
    d.style.display = 'block';
    d.innerHTML = '<b>' + esc(a.hora) + ' às ' + esc(a.fim || '') + ' · ' + esc(a.profissional || '') + '</b><br>' + esc(a.nome) +
      (a.tel_final ? ' · final ' + esc(a.tel_final) : '') + ' · ' + esc(a.convenio || 'Particular') + '<br>' +
      esc(SIT[k][0]) + ' (Support Clinic: ' + esc(a.status || 'sem status') + ')' +
      (a.checkin ? ' · check-in ' + esc(a.checkin.em) : '') + (a.tem_cpf ? '' : ' · sem CPF no cadastro');
  }

  function rPM() {
    $('#pmSub').textContent = 'Agendados, atendidos e atrasos de cada profissional hoje, pelo status do Support Clinic. Espera, atraso do médico e ocupação entram quando a recepção marcar a chamada no tablet.';
    var P2 = profissionais();
    $('#pmtb').innerHTML = P2.length ? P2.map(function (m) {
      var c = contar(m.L), at = c.atraso + c.falta;
      return '<tr><td><b>' + esc(m.n) + '</b>' + (m.e ? '<br><span class="demo">' + esc(m.e) + '</span>' : '') + '</td><td>' + c.total + '</td><td>' + c.feito +
        '</td><td><b style="color:' + (at ? 'var(--bad)' : 'var(--ink)') + '">' + at + ' · ' + pct(at, c.total) + '</b></td><td>—</td><td>—</td><td>—</td><td>—</td></tr>';
    }).join('') : '<tr><td colspan="8">Sem agenda de hoje.</td></tr>';
    var tot = itens().length;
    var oc = $('#ocup'); if (oc) {
      var h2 = oc.closest('.card').querySelector('h2'); if (h2) h2.textContent = 'Consultas de hoje por profissional';
      oc.innerHTML = P2.length ? P2.map(function (m) { return barra(m.n, m.L.length, tot, 'var(--acc)', m.L.length + ' · ' + pct(m.L.length, tot)); }).join('') : vazio('Sem agenda de hoje.');
    }
    var sg = $('#sugest'); if (sg) sg.innerHTML = vazio('Precisa do histórico de faltas por faixa de horário. Entra quando a exportação guardar os dias anteriores.');
  }

  function rFun() {
    var per = ICP().per, crm = (D && D.crm) || {};
    $('#funSub').textContent = 'contatos dos últimos 30 dias no CRM';
    var O = soMF() ? [] : (crm.origens || []), tot = O.reduce(function (s, o) { return s + o.total; }, 0);
    var NOME = { whatsapp: 'WhatsApp', anuncio: 'Anúncio', site: 'Site', instagram: 'Instagram', indicacao: 'Indicação' };
    var SL = {};
    ((H && H.sc_leads) || []).forEach(function (x) {
      var k = String(x.origem).toLowerCase(), o = SL[k] || (SL[k] = { ag: 0, comp: 0 });
      o.ag += x.total; if (/atendid/i.test(x.status)) o.comp += x.total;
    });
    var desde = H && H.sc_leads_desde ? ddmm(H.sc_leads_desde) : '';
    $('#ftb').innerHTML = O.length ? O.map(function (o) {
      var n = NOME[String(o.origem).toLowerCase()] || o.origem, sl = SL[String(o.origem).toLowerCase()] || { ag: 0, comp: 0 };
      return '<tr><td><b>' + esc(n) + '</b></td><td>' + o.total + '</td><td>—</td><td>' + sl.ag + '</td><td>' + sl.comp + '</td><td><div class="row" style="flex-wrap:nowrap"><div class="bar" style="width:90px;flex:none"><i style="width:' +
        (tot ? o.total / tot * 100 : 0) + '%;background:var(--acc)"></i></div><b style="color:var(--ink)">' + pct(o.total, tot) + ' dos contatos</b></div></td></tr>';
    }).join('') + '<tr><td colspan="6"><span class="demo">Contatos: últimos 30 dias no CRM. Agendaram e compareceram: consultas no Support Clinic ligadas ao card' + (desde ? ' desde ' + desde : '') + '.</span></td></tr>' : '<tr><td colspan="6">Sem contatos no período.</td></tr>';
    var leads = per === 'dia' ? crm.leads_hoje : per === 'semana' ? crm.leads_7d : crm.leads_mes;
    $('#novret').innerHTML = [
      kpi('Novos contatos', soMF() ? 0 : (leads || 0), per === 'dia' ? 'hoje' : per === 'semana' ? 'últimos 7 dias' : 'no mês'),
      kpi('Aguardando agendamento', soMF() ? 0 : (crm.aguardando_agendamento || 0), 'cards em Agendamento pendente'),
      kpi('Primeira resposta da Jully', crm.primeira_resposta_mediana_seg != null ? crm.primeira_resposta_mediana_seg + ' s' : '—', 'mediana, 30 dias')
    ].join('');
    var C = {}, L = itens();
    L.forEach(function (a) { var k = (a.convenio || 'Particular').trim() || 'Particular'; C[k] = (C[k] || 0) + 1; });
    var CK = Object.keys(C).sort(function (a, b) { return C[b] - C[a]; });
    var h2 = $('#conv') && $('#conv').closest('.card').querySelector('h2'); if (h2) h2.textContent = 'Convênios na agenda de hoje';
    $('#conv').innerHTML = CK.length ? CK.slice(0, 8).map(function (k) {
      return barra(k, C[k], L.length, /particular/i.test(k) ? 'var(--acc2)' : 'var(--acc)', C[k] + ' · ' + pct(C[k], L.length));
    }).join('') : vazio('Sem agenda de hoje.');
    $('#convNeg').textContent = CK.length > 8 ? 'E mais ' + (CK.length - 8) + ' convênio(s) com menos consultas.' : '';
    $('#retv').innerHTML = vazio('Precisa do histórico de consultas por paciente. Entra quando a exportação guardar os dias anteriores.');
  }

  function rJully() {
    var crm = (D && D.crm) || {}, E = soMF() ? [] : (crm.etapas || []);
    var mx = Math.max.apply(null, E.map(function (e) { return e.total; }).concat([1]));
    var h2 = $('#funil') && $('#funil').closest('.card').querySelector('h2'); if (h2) h2.textContent = 'Cards por etapa no CRM agora';
    var j = (D && D.jully) || {};
    $('#funil').innerHTML = (E.length ? E.map(function (e) { return barra(e.etapa, e.total, mx, 'var(--acc)'); }).join('') : vazio('Sem cards.')) +
      '<p class="why">Últimos 7 dias: ' + num(j.recebidas_7d) + ' mensagens de pacientes, ' + num(j.jully_7d) + ' da Jully e ' + num(j.equipe_7d) + ' da equipe, em ' + num(j.conversas_7d) + ' conversa(s).' +
      (H && H.jully_ia && H.jully_ia.respostas_30d ? ' Em 30 dias a Jully gerou ' + num(H.jully_ia.respostas_30d) + ' respostas, em média em ' +
        (H.jully_ia.latencia_media_ms / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' s cada.' : '') + '</p>';
    var robo = $('#robo'); if (robo) robo.innerHTML = '<tr><td colspan="5"><span class="demo">O robô que grava o agendamento no Support Clinic ainda não está ligado. Hoje a Jully passa o pedido para o time lançar.</span></td></tr>';
    var lemb = $('#lemb'); if (lemb) lemb.innerHTML = '<div class="card" style="padding:14px;grid-column:1/-1">' + vazio('Os lembretes de 48h, 24h e 3h começam depois que os modelos forem aprovados pela Meta.') + '</div>';
  }

  function rRest() {
    var L = itens(), c = contar(L), ck = L.filter(function (a) { return a.checkin; }).length;
    var semCpf = L.filter(function (a) { return !a.tem_cpf; });
    $('#rkpi').innerHTML = [
      kpi('Ainda vão chegar', c.ag, 'agendados que não chegaram'),
      kpi('Check-in pelo totem', ck, 'feito hoje no totem ou tablet'),
      kpi('Na sala de espera', c.espera, exportacaoTxt()),
      kpi('Em atendimento', c.atend, 'agora'),
      kpi('Atendidos', c.feito, 'hoje'),
      kpi('Atrasados', c.atraso, 'passou do horário', c.atraso > 0)
    ].join('');
    var A = [];
    L.filter(function (a) { return sit(a) === 'atraso'; }).slice(0, 6).forEach(function (a) {
      A.push(['bad', 'Atrasado: ' + primeiro(a.nome) + (a.tel_final ? ' (final ' + a.tel_final + ')' : ''), a.hora + ' · ' + (a.profissional || '')]);
    });
    semCpf.slice(0, 4).forEach(function (a) {
      A.push(['wa', 'Sem CPF: ' + primeiro(a.nome), a.hora + ' · o totem não acha; a recepção faz o check-in pelo tablet']);
    });
    $('#ralert').innerHTML = A.length ? A.map(function (a) { return item(a[0], a[1], a[2]); }).join('') : vazio('Ninguém precisa da recepção agora.');
    var S = sistemas().filter(function (s) { return /^(Totem|Tablet|Máquina)/.test(s[1]); });
    $('#apar').innerHTML = S.length ? S.map(function (s) { return item(s[0], s[1], s[2]); }).join('') : vazio('Nenhum totem ativado.');
  }

  function rMed() {
    var P2 = profissionais();
    $('#mtb').innerHTML = P2.length ? P2.map(function (m) {
      var c = contar(m.L);
      return '<tr><td><b>' + esc(m.n) + '</b>' + (m.e ? '<br><span class="demo">' + esc(m.e) + '</span>' : '') + '</td><td>Instituto Castro</td><td><span class="demo">a definir</span></td>' +
        '<td>' + c.total + ' consulta(s) hoje<br><span class="demo">' + esc(m.L[0].hora) + ' às ' + esc(m.L[m.L.length - 1].fim || m.L[m.L.length - 1].hora) + '</span></td>' +
        '<td><span class="demo">a definir</span></td><td>' + tag('Atendendo hoje', 'ok') + '</td><td></td></tr>';
    }).join('') : '<tr><td colspan="7">Sem agenda de hoje.</td></tr>';
    var nb = $('#novoMed'); if (nb) nb.style.display = 'none';
    var dm = nb && nb.parentNode.querySelector('.demo');
    if (dm) dm.textContent = 'Lista dos profissionais com agenda hoje no Support Clinic. Recepção, turnos do mês e o que a Jully oferece entram com o cadastro do IC.';
  }

  function rSis() {
    var S = sistemas();
    $('#sis').innerHTML = S.length ? S.map(function (s) { return item(s[0], s[1], s[2], tag(s[0] === 'ok' ? 'OK' : s[0] === 'wa' ? 'Atenção' : 'Parado', s[0])); }).join('') : vazio('Sem dados.');
  }

  function rFaltas() {
    var sec = $('#v-faltas'); if (!sec) return;
    var M = scMeses(), Dd = scDias(), ult = M[M.length - 1], ant = M[M.length - 2];
    var g3 = sec.querySelector('.grid.g3');
    if (g3) {
      var c = function (l, v, w, cor) { return '<div class="card"><small class="demo">' + esc(l) + '</small><div class="big"' + (cor ? ' style="color:' + cor + '"' : '') + '>' + esc(v) + '</div><p class="why">' + esc(w) + '</p></div>'; };
      g3.innerHTML = soMF() || !ult ? c('Mais Femi', '—', 'Começa a agendar em 04/01/2027.') :
        (ant ? c('Falta em ' + ant.mes, pct1(ant.faltas, ant.atendidos + ant.faltas), ant.faltas + ' faltas e ' + num(ant.atendidos) + ' atendidos no Support Clinic.') : '') +
        c('Falta em ' + ult.mes + ' (até ' + ddmm(ult.ate) + ')', pct1(ult.faltas, ult.atendidos + ult.faltas), ult.faltas + ' faltas e ' + num(ult.atendidos) + ' atendidos até agora.', 'var(--acc)') +
        c('Cancelados e desmarcados', num(ult.cancel), 'em ' + ult.mes + ', mais ' + ult.reag + ' reagendados.');
    }
    var hm = $('#hm');
    if (hm) {
      var card = hm.closest('.card'), h2 = card.querySelector('h2'), dm = card.querySelector('.hd .demo'), why = card.querySelector('p.why');
      if (h2) h2.textContent = 'Faltas por dia (Support Clinic)';
      if (dm) dm.textContent = 'Desde ' + (Dd.length ? Dd[0].dia.toLocaleDateString('pt-BR').slice(0, 5) : '—') + ', pela leitura diária do robô';
      hm.className = 'flow'; hm.style.cssText = '';
      var mx = Math.max.apply(null, Dd.map(function (x) { return x.faltas; }).concat([1]));
      hm.innerHTML = soMF() ? vazio('Sem dados da Mais Femi.') : Dd.length ? Dd.slice(-15).reverse().map(function (x) {
        var t = x.atendidos + x.faltas;
        return barra(SEM[x.dia.getDay()] + ' ' + x.dia.toLocaleDateString('pt-BR').slice(0, 5), x.faltas, mx, 'var(--bad)', x.faltas + '/' + t + ' · ' + pct(x.faltas, t));
      }).join('') : vazio('Ainda sem leituras suficientes.');
      var W = {};
      Dd.forEach(function (x) { var k = x.dia.getDay(), o = W[k] || (W[k] = { a: 0, f: 0 }); o.a += x.atendidos; o.f += x.faltas; });
      var pior = Object.keys(W).sort(function (a, b) { return W[b].f / (W[b].a + W[b].f) - W[a].f / (W[a].a + W[a].f); })[0];
      if (why) why.textContent = pior != null ? 'Por dia da semana: ' + Object.keys(W).sort().map(function (k) { return SEM[k] + ' ' + pct(W[k].f, W[k].a + W[k].f); }).join(' · ') +
        '. Pior dia: ' + SEM[pior] + '. Falta por faixa de horário precisa da exportação detalhada (próximo passo do robô).' : '';
    }
    var mo = $('#motivos'); if (mo) mo.innerHTML = vazio('O Support Clinic não guarda o motivo da falta. A Jully passa a perguntar e registrar quando os lembretes entrarem.');
    var base = ant || ult;
    if (base && base.taxa != null) {
      var vol = base.atendidos + base.faltas, tx = base.taxa, mf = $('#mf'), vm = $('#vm');
      var conta = function () {
        var v = +vm.value || 0, m = Math.min(tx, Math.max(0, +mf.value || 0)), cc = Math.round(vol * (tx - m) / 100);
        $('#ganho').textContent = (cc * v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }) + ' por mês';
        $('#ganho2').textContent = cc + ' consultas recuperadas por mês, de ' + pct1(base.faltas, vol) + ' para ' + String(m).replace('.', ',') + '% de falta.';
      };
      mf.max = tx.toFixed(1); if (+mf.value > tx) mf.value = Math.floor(tx);
      mf.oninput = conta; vm.oninput = conta; conta();
      var nota = $('#ganho2') && $('#ganho2').nextElementSibling;
      if (nota) nota.textContent = 'Base real: ' + num(vol) + ' consultas (atendidas + faltas) em ' + base.mes + ' no Support Clinic. O valor da consulta é exemplo; troque pelo valor médio do IC.';
    }
    var re = $('#reinc');
    if (re) {
      var h2r = re.closest('.card').querySelector('h2'), wr = re.closest('.card').querySelector('p.why');
      if (h2r) h2r.textContent = 'Pacientes que vieram pelo WhatsApp';
      if (wr) wr.textContent = 'Consultas no Support Clinic de quem conversou com a Jully' + (H && H.sc_leads_desde ? ', desde ' + ddmm(H.sc_leads_desde) : '') + '.';
      var S = {}, tot = 0;
      ((H && H.sc_leads) || []).forEach(function (x) { S[x.status] = (S[x.status] || 0) + x.total; tot += x.total; });
      var cor = function (k) { return /falt/i.test(k) ? 'bad' : /atend/i.test(k) ? 'ok' : 'mu'; };
      re.innerHTML = soMF() || !tot ? vazio('Nenhuma consulta ligada ao CRM ainda.') : Object.keys(S).sort(function (a, b) { return S[b] - S[a]; }).map(function (k) {
        return item(cor(k), k + ': ' + S[k], pct(S[k], tot) + ' das ' + tot + ' consultas');
      }).join('');
    }
    var ef = $('#eflem'); if (ef) ef.innerHTML = vazio('Os lembretes ainda não estão ligados (modelos aguardando a Meta). Quando entrarem, a falta antes e depois aparece aqui.');
    var pm = $('#porMed'); if (pm) pm.innerHTML = '<tr><td colspan="5"><span class="demo">Falta por médico precisa da exportação detalhada do Support Clinic (próximo passo do robô). Hoje o robô guarda só o total por status.</span></td></tr>';
    var pv = sec.querySelector('.ic-previa'); if (pv) pv.remove();
  }

  function aplicaDono() {
    var w = ICP(), T = window.ICP && window.ICP.DONO;
    var tg = $('#v-dono .vh .tag');
    if (!T || !DONO) { if (tg && DONO === false) { tg.className = 'tag tg-wa'; tg.textContent = 'Prévia: sem acesso ao Painel Geral'; } return false; }
    var R = DONO[w.per] || DONO.mes, G = DONO.d30 || R; // gráficos: sempre os últimos 30 dias (semanas completas)
    if (!R || !R.atual) return false;
    var a = R.atual, cfg = R.config || {}, crm = (D && D.crm) || {}, j = (D && D.jully) || {};
    T.valor = cfg.valor_consulta || 500; T.min = cfg.minutos_conversa || 10;
    T.metaCons = cfg.meta_consultas_mes || 20; T.metaConv = cfg.meta_conversao_pct || 20;
    T.leads = Math.max(1, a.leads || 0); T.leadsReal = a.leads || 0; T.resp = a.respondidos || 0; T.fora = a.fora_horario || 0;
    T.conf = a.confirmadas || 0; T.ped = a.pedidos || 0; T.abertos = R.abertos_agora || 0;
    T.msgs = a.mensagens_jully || 0; T.conv = a.conversas_jully || 0; T.respSeg = a.primeira_resposta_seg == null ? null : Math.round(Number(a.primeira_resposta_seg));
    T.esp = crm.aguardando_agendamento || 0; T.espDias = 0;
    T.agenda = Math.max(1, a.agenda_total || 0); T.faltas = a.faltas || 0; T.canc = a.cancelamentos || 0;
    T.recl = a.reclamacoes || 0; T.urg = a.urgencias || 0; T.abertasEq = j.passagens_abertas || 0;
    var S = (G.serie || []).map(function (s) { return [ddmm(s.dia), s.leads || 0, s.fora_horario || 0, s.pedidos || 0, s.mensagens_jully || 0]; });
    while (S.length < 2) S.unshift(['', 0, 0, 0, 0]);
    T.serie = S;
    if (tg) {
      tg.className = 'tag tg-ac';
      tg.textContent = 'Números reais do IC · ' + ddmm(R.periodo.inicio) + ' a ' + ddmm(R.periodo.fim);
    }
    return true;
  }
  function posDono() {
    var e = $('#dn-espt'); if (e) e.textContent = 'aguardando o time agendar';
    var s = $('#dn-sem'); if (s) { var d = s.querySelector('.demo'); if (d) d.textContent = 'Semanas de 7 dias, últimos 30 dias'; }
  }

  function marcarPrevia() {
    ['#v-guardiao', '#v-pos', '#v-telefone'].forEach(function (s) {
      var vh = $(s + ' .vh');
      if (vh && !vh.querySelector('.ic-previa')) {
        vh.insertAdjacentHTML('beforeend', '<span class="tag tg-wa ic-previa" style="align-self:flex-start">Prévia com dados fictícios</span>');
      }
    });
    var ag = $('#espc') && $('#espc').closest('.card');
    if (ag && !ag.querySelector('.ic-previa')) ag.querySelector('h2').insertAdjacentHTML('afterend', '<span class="tag tg-wa ic-previa">Prévia: depende dos horários livres do Support Clinic</span>');
  }

  var desenhando = false;
  window.icReal = function () {
    if (!D || desenhando) return;
    desenhando = true;
    try {
      rTopo(); rHoje(); rPend(); rPac(); rAg(); rPM(); rFun(); rJully(); rRest(); rMed(); rSis(); rFaltas(); marcarPrevia();
      if (aplicaDono() && window.ICP && window.ICP.rDono) window.ICP.rDono();
      posDono();
    } catch (e) {
      if (window.console) console.error('[ic-sistema-real]', e);
    } finally { desenhando = false; }
  };

  function ligarEventos() {
    $('#ptabs').onclick = function (e) { var b = e.target.closest('button'); if (b) { pTab = b.dataset.t; rPend(); } };
    $('#plist').onclick = null;
    $('#pq').oninput = function () { rPac(); };
    $('#plistp').onclick = function (e) { var b = e.target.closest('[data-id]'); if (b) { pacSel = b.dataset.id; rPac(); } };
    $('#agrid').onclick = detAg;
    $('#dprev').onclick = null; $('#dnext').onclick = null;
    $('#mtb').onclick = null;
    var re = $('#reinc'); if (re) re.onclick = null;
  }

  async function carregar() {
    if (carregando || !window.IC_SB) return;
    carregando = true;
    var sb = window.IC_SB, hoje = agoraSP(), iso = dataISO(hoje);
    var d7 = new Date(hoje); d7.setDate(d7.getDate() - 6);
    var d30 = new Date(hoje); d30.setDate(d30.getDate() - 29);
    try {
      var r = await Promise.all([
        sb.rpc('ic_gestao_dados'),
        sb.rpc('ic_sistema_painel'),
        sb.rpc('ic_painel_dono', { p_inicio: iso, p_fim: iso }),
        sb.rpc('ic_painel_dono', { p_inicio: dataISO(d7), p_fim: iso }),
        sb.rpc('ic_painel_dono', {}),
        sb.rpc('ic_painel_dono', { p_inicio: dataISO(d30), p_fim: iso }),
        sb.rpc('ic_sistema_historico')
      ]);
      if (r[0].error) throw r[0].error;
      D = r[0].data;
      P = r[1].error ? null : r[1].data;
      H = r[6].error ? null : r[6].data;
      DONO = (r[2].error || r[3].error || r[4].error || r[5].error) ? false : { dia: r[2].data, semana: r[3].data, mes: r[4].data, d30: r[5].data };
      ligarEventos();
      if (window.ICP && window.ICP.renderAll) window.ICP.renderAll(); else window.icReal();
    } catch (e) {
      if (window.console) console.error('[ic-sistema-real]', e);
      if (!D) rTopo();
    } finally { carregando = false; }
  }

  var timer = null;
  document.addEventListener('ic-sistema-entrou', function () {
    carregar();
    if (!timer) timer = setInterval(function () { if (!document.hidden) carregar(); }, ATUALIZA_MS);
  });
  // Se o login terminou antes deste arquivo carregar, começa já.
  if (window.IC_SB && !document.documentElement.classList.contains('ic-trava')) {
    carregar();
    timer = setInterval(function () { if (!document.hidden) carregar(); }, ATUALIZA_MS);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && D) carregar(); });
})();
