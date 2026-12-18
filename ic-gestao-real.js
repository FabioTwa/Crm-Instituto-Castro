// IC · Gestão com dados reais.
//
// Carrega depois do script da página /gestao (que monta o protótipo com dados fictícios) e
// troca o que já existe de verdade no banco pela informação real, vinda de
// public.ic_gestao_dados() (SQL 71):
//   - agenda do dia do Support Clinic (máquina dedicada), com o check-in do totem/recepção;
//   - CRM, Jully e operação (máquina, totens, WhatsApp).
// Telas que ainda não têm dado real continuam como prévia e ganham uma faixa avisando.
// Nunca recebe CPF nem telefone inteiro (LGPD): só "CPF cadastrado" e o final do telefone.
(function () {
  'use strict';

  var cfg = window.IC_CONFIG || {};
  if (!window.supabase || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;

  // Mesma sessão que o porteiro (ic-guarda.js) usa em cada site.
  var opcoes;
  if (cfg.SITE === 'sistema') {
    opcoes = { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storageKey: 'ic_recepcao_auth' };
  } else {
    var st; try { window.sessionStorage.setItem('ic_t', '1'); window.sessionStorage.removeItem('ic_t'); st = window.sessionStorage; } catch (e) { st = undefined; }
    opcoes = { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storage: st };
  }
  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: opcoes });

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var fmt = function (n) { return Number(n || 0).toLocaleString('pt-BR'); };
  var pad2 = function (n) { return String(n).padStart(2, '0'); };
  function hm(iso) { if (!iso) return '—'; var d = new Date(iso); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function diaHora(iso) { if (!iso) return '—'; var d = new Date(iso); return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + ' ' + hm(iso); }
  function haQuanto(iso) {
    if (!iso) return 'sem sinal';
    var m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return 'agora'; if (m < 60) return 'há ' + m + ' min';
    var h = Math.round(m / 60); if (h < 48) return 'há ' + h + ' h';
    return 'há ' + Math.round(h / 24) + ' dias';
  }
  function duracao(seg) {
    if (seg == null) return '—';
    if (seg < 60) return seg + ' s';
    if (seg < 3600) return Math.round(seg / 60) + ' min';
    return (seg / 3600).toFixed(1).replace('.', ',') + ' h';
  }
  function dataLonga(d) {
    var s = d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  // Status do Support Clinic -> status da tela.
  var MAPA_ST = {
    'agendado': 'agendado', 'confirmado': 'confirmado', 'atrasado': 'atrasado', 'sala de espera': 'sala',
    'em atendimento': 'atend', 'atendido': 'atendido', 'cancelado': 'cancelado', 'faltou': 'faltou',
    'desmarcado': 'desmarcado', 'reagendado': 'reagendado', 'não atendido': 'naoatend', 'nao atendido': 'naoatend'
  };
  var CORES = ['#2D6298', '#0294AD', '#6B2FAF', '#1E8E5A', '#B7791F', '#C0567A', '#9B3D8C', '#027487', '#5A6B8C', '#A0522D', '#3B7A57', '#8C5A9B'];
  var TELAS_REAIS = { inicio: 1, dashboard: 1, painel: 1, agenda: 1, recepcao: 1, 'sala-de-espera': 1, pacientes: 1, 'dados-reais': 1 };

  var D = null; // resposta do banco
  var recOrig = null;
  var erro = null;

  function minutos(h) { var p = String(h || '').split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
  function slot(h) { var m = minutos(h); m = m - (m % 30); return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); }

  function aplicarAgenda() {
    var itens = (D.agenda && D.agenda.itens) || [];
    // Profissionais do dia
    var profs = [];
    itens.forEach(function (a) {
      var nome = a.profissional || 'Sem profissional';
      if (!profs.some(function (p) { return p.nome === nome; })) profs.push({ nome: nome, esp: a.especialidade || '' });
    });
    PROF.length = 0;
    profs.forEach(function (p, i) { PROF.push({ id: i + 1, nome: p.nome, esp: p.esp || 'Agenda do Support Clinic', cor: CORES[i % CORES.length] }); });

    // Pacientes do dia
    var pacs = {};
    PAC.length = 0;
    itens.forEach(function (a) {
      if (pacs[a.chave]) return;
      var id = PAC.length + 1;
      pacs[a.chave] = id;
      PAC.push({
        id: id, nome: a.nome || 'Paciente', cpf: a.tem_cpf ? 'cadastrado' : 'não cadastrado',
        tel: a.tel_final ? '(••) •••••-' + a.tel_final : '—', conv: a.convenio || '—', cart: '—', nasc: '—',
        origem: 'Support Clinic', cadastro: a.tem_cpf ? 'completo' : 'incompleto'
      });
    });

    // Horários: grade de 30 min cobrindo o dia real
    var ini = 8 * 60, fim = 19 * 60;
    itens.forEach(function (a) { ini = Math.min(ini, minutos(slot(a.hora))); fim = Math.max(fim, minutos(a.fim || a.hora) + 1); });
    HORAS.length = 0;
    for (var m = ini; m < fim; m += 30) HORAS.push(pad2(Math.floor(m / 60)) + ':' + pad2(m % 60));
    BLOQ.length = 0;

    AG = itens.map(function (a, i) {
      var st = MAPA_ST[String(a.status || '').toLowerCase()] || 'agendado';
      if (a.checkin && (st === 'agendado' || st === 'confirmado')) st = 'sala';
      var dur = Math.max(1, Math.round((minutos(a.fim || a.hora) - minutos(a.hora)) / 30));
      return {
        id: i + 1, prof: (PROF.find(function (p) { return p.nome === (a.profissional || 'Sem profissional'); }) || {}).id,
        hora: slot(a.hora), dur: dur, pac: pacs[a.chave], proc: a.hora + (a.fim ? '–' + a.fim : '') + (a.marca ? ' · ' + a.marca : ''),
        st: st, conv: a.convenio || '—', sala: '—', chegada: a.checkin ? a.checkin.em : '', real: a
      };
    });
  }

  // ---------- telas com dado real ----------
  function kpi(lbl, val, sub, href) {
    var tag = href ? 'a' : 'div';
    return '<' + tag + ' class="card kpi"' + (href ? ' href="' + href + '"' : '') + '><div class="lbl">' + lbl + '</div><div class="val">' + val + '</div><div class="sub">' + (sub || '') + '</div></' + tag + '>';
  }
  function barras(lista, rot, val) {
    var max = Math.max.apply(null, lista.map(function (x) { return +x[val] || 0; }).concat([1]));
    return lista.map(function (x) {
      return '<div class="small">' + esc(x[rot]) + ' · ' + fmt(x[val]) + '<div class="bar"><i style="width:' + Math.round((+x[val] || 0) / max * 100) + '%"></i></div></div>';
    }).join('') || '<p class="small muted">Sem dados no período.</p>';
  }
  function resumoAgenda() {
    var c = { total: AG.length, atendidos: 0, sala: 0, atend: 0, faltas: 0, checkins: 0 };
    AG.forEach(function (a) {
      if (a.st === 'atendido') c.atendidos++;
      if (a.st === 'sala' || a.st === 'atrasado') c.sala++;
      if (a.st === 'atend') c.atend++;
      if (a.st === 'faltou' || a.st === 'naoatend') c.faltas++;
      if (a.real && a.real.checkin) c.checkins++;
    });
    return c;
  }
  function textoExportacao() {
    var e = D.agenda && D.agenda.exportacao;
    return e ? 'Agenda do Support Clinic atualizada às ' + hm(e.criada_em) + ' (' + (e.motivo === 'noite' ? 'exportação da madrugada' : 'atualização de encaixes') + ')' : 'Ainda não há agenda de hoje exportada do Support Clinic';
  }

  function telaInicio() {
    var c = resumoAgenda(), crm = D.crm || {}, j = D.jully || {};
    var hoje = new Date();
    var prox = AG.filter(function (a) { return ['agendado', 'confirmado', 'sala', 'atrasado'].indexOf(a.st) >= 0; }).slice(0, 8);
    $('#view').innerHTML = head(dataLonga(hoje), 'Início', '<a class="btn" href="/gestao/agenda">Agenda do dia</a><a class="btn" href="/gestao/dados-reais">De onde vêm os dados</a>') +
      '<div class="grid g4">' +
      kpi('Agendados hoje', fmt(c.total), PROF.length + ' agendas no Support Clinic', '/gestao/agenda') +
      kpi('Atendidos', fmt(c.atendidos), c.total ? Math.round(c.atendidos / c.total * 100) + '% do dia' : '—') +
      kpi('Na sala de espera', fmt(c.sala + c.atend), c.atend + ' em atendimento', '/gestao/recepcao') +
      kpi('Check-ins pelo totem', fmt(c.checkins), 'recepção e totem', '/gestao/recepcao') +
      '</div><div class="grid g2" style="margin-top:14px">' +
      '<div class="card"><h2>Próximos atendimentos</h2>' + (prox.length ? tabela(['Hora', 'Paciente', 'Profissional', 'Status'], prox.map(function (a) {
        return [esc(a.real.hora), '<a href="/gestao/pacientes/' + a.pac + '">' + esc(pac(a.pac).nome) + '</a>', esc(prof(a.prof).nome), pill(a.st)];
      })) : '<p class="small muted">Nenhum atendimento pendente agora.</p>') + '</div>' +
      '<div class="card"><h2>Pendências agora</h2>' + pendencias() + '</div></div>' +
      '<div class="grid g3" style="margin-top:14px">' +
      '<div class="card"><h3>CRM e Jully</h3><p class="small">' + fmt(crm.leads_mes) + ' leads no mês · ' + fmt(crm.aguardando_agendamento) + ' aguardando agendamento · ' + fmt(crm.consultas_confirmadas) + ' consultas confirmadas.</p><p class="small muted">Primeira resposta (mediana, 30 dias): ' + duracao(crm.primeira_resposta_mediana_seg) + '.</p><a class="btn sm" href="/gestao/painel">Ver painel</a></div>' +
      '<div class="card"><h3>Passagens para a equipe</h3><p class="small">' + fmt(j.passagens_abertas) + ' em aberto · ' + fmt(j.reclamacoes_30d) + ' reclamações em 30 dias.</p><p class="small muted">Urgência, dúvida clínica, reclamação ou pedido de humano.</p></div>' +
      '<div class="card"><h3>Operação</h3>' + operacaoHtml(true) + '</div></div>';
  }

  function pendencias() {
    var crm = D.crm || {}, j = D.jully || {}, op = D.operacao || {}, l = [];
    var semCpf = PAC.filter(function (p) { return p.cadastro !== 'completo'; }).length;
    if (semCpf) l.push([semCpf + ' paciente(s) de hoje sem CPF no cadastro (não conseguem fazer check-in no totem)', '/gestao/pacientes']);
    if (crm.aguardando_agendamento) l.push([crm.aguardando_agendamento + ' lead(s) aguardando agendamento no CRM', '/gestao/painel']);
    if (j.passagens_abertas) l.push([j.passagens_abertas + ' passagem(ns) da Jully para a equipe sem baixa', '/gestao/painel']);
    if (op.eventos_abertos) l.push([op.eventos_abertos + ' alerta(s) de operação em aberto (máquina/totem)', '/gestao/dados-reais']);
    var exp = D.agenda && D.agenda.exportacao;
    if (!exp) l.push(['Agenda de hoje ainda não chegou do Support Clinic', '/gestao/dados-reais']);
    else if (Date.now() - new Date(exp.criada_em).getTime() > 90 * 60000) l.push(['Agenda sem atualização desde ' + hm(exp.criada_em) + ' (encaixes podem faltar)', '/gestao/dados-reais']);
    return l.length ? l.map(function (x) { return '<div class="small" style="padding:6px 0;border-bottom:1px solid var(--line, #E5E8EF)"><a href="' + x[1] + '">' + esc(x[0]) + '</a></div>'; }).join('') : '<p class="small muted">Nada pendente.</p>';
  }

  function operacaoHtml(curto) {
    var op = D.operacao || {}, h = '';
    (op.maquinas || []).forEach(function (m) { h += '<div class="small">Máquina "' + esc(m.nome) + '": sinal ' + haQuanto(m.ultimo_sinal) + (curto ? '' : ' · versão ' + esc(m.versao || '—')) + '</div>'; });
    (op.totens || []).forEach(function (t) { h += '<div class="small">' + (t.tipo === 'tablet' ? 'Tablet' : 'Totem') + ' "' + esc(t.nome) + '": sinal ' + haQuanto(t.ultimo_sinal) + (t.fila ? ' · ' + t.fila + ' na fila' : '') + '</div>'; });
    (op.whatsapp || []).forEach(function (w) { h += '<div class="small">WhatsApp da Jully: ' + esc(w.estado || '—') + (w.desde ? ' desde ' + diaHora(w.desde) : '') + '</div>'; });
    return h || '<p class="small muted">Sem aparelhos cadastrados.</p>';
  }

  function telaPainel() {
    var c = resumoAgenda(), crm = D.crm || {}, j = D.jully || {};
    var porProf = PROF.map(function (p) {
      var dele = AG.filter(function (a) { return a.prof === p.id; });
      return [esc(p.nome), dele.length, dele.filter(function (a) { return a.st === 'atendido'; }).length,
        dele.filter(function (a) { return a.st === 'sala' || a.st === 'atrasado' || a.st === 'atend'; }).length,
        dele.filter(function (a) { return a.st === 'faltou' || a.st === 'naoatend'; }).length];
    });
    var porHora = {};
    AG.forEach(function (a) { var h = a.real.hora.slice(0, 2) + 'h'; porHora[h] = (porHora[h] || 0) + 1; });
    var horas = Object.keys(porHora).sort().map(function (h) { return { h: h, n: porHora[h] }; });
    var conv = {};
    AG.forEach(function (a) { var k = a.conv || '—'; conv[k] = (conv[k] || 0) + 1; });
    var convs = Object.keys(conv).map(function (k) { return { c: k, n: conv[k] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 8);
    var dias = (crm.leads_por_dia || []);
    var maxDia = Math.max.apply(null, dias.map(function (d) { return d.total; }).concat([1]));
    $('#view').innerHTML = head('Visão do diretor', 'Painel do gestor', '<span class="muted small">' + esc(textoExportacao()) + '</span>') +
      '<div class="grid g4">' +
      kpi('Agendados hoje', fmt(c.total), fmt(c.atendidos) + ' atendidos até agora') +
      kpi('Leads no mês', fmt(crm.leads_mes), fmt(crm.leads_7d) + ' nos últimos 7 dias') +
      kpi('Primeira resposta', duracao(crm.primeira_resposta_mediana_seg), 'mediana dos últimos 30 dias') +
      kpi('Aguardando agendamento', fmt(crm.aguardando_agendamento), fmt(crm.consultas_confirmadas) + ' consultas confirmadas') +
      '</div><div class="grid g2" style="margin-top:14px">' +
      '<div class="card"><h2>Por profissional (hoje)</h2>' + (porProf.length ? tabela(['Profissional', 'Agend.', 'Atendidos', 'Na casa', 'Faltas'], porProf) : '<p class="small muted">Sem agenda hoje.</p>') + '</div>' +
      '<div class="card"><h2>Leads por dia (14 dias)</h2><div class="chart">' + dias.map(function (d) {
        return '<div class="b" style="height:' + Math.max(2, Math.round(d.total / maxDia * 100)) + '%" title="' + fmt(d.total) + '"><span>' + String(d.dia).slice(8, 10) + '</span></div>';
      }).join('') + '</div><div class="small muted" style="margin-top:22px">Leads que entraram no CRM (WhatsApp da Jully e anúncios).</div></div></div>' +
      '<div class="grid g3" style="margin-top:14px">' +
      '<div class="card"><h3>Agendamentos por hora (hoje)</h3>' + barras(horas, 'h', 'n') + '</div>' +
      '<div class="card"><h3>Convênios do dia</h3>' + barras(convs, 'c', 'n') + '</div>' +
      '<div class="card"><h3>Etapas do CRM</h3>' + barras(crm.etapas || [], 'etapa', 'total') + '</div></div>' +
      '<div class="grid g3" style="margin-top:14px">' +
      '<div class="card"><h3>Origem dos leads (30 dias)</h3>' + barras(crm.origens || [], 'origem', 'total') + '</div>' +
      '<div class="card"><h3>WhatsApp da Jully (7 dias)</h3><div class="small">' + fmt(j.recebidas_7d) + ' mensagens de pacientes · ' + fmt(j.jully_7d) + ' respostas da Jully · ' + fmt(j.equipe_7d) + ' da equipe · ' + fmt(j.audios_7d) + ' áudios · ' + fmt(j.conversas_7d) + ' conversas</div></div>' +
      '<div class="card"><h3>Passagens para a equipe (30 dias)</h3>' + ((j.passagens_30d || []).length ? tabela(['Motivo', 'Total', 'Em aberto'], j.passagens_30d.map(function (p) {
        return [esc(String(p.motivo).replace(/_/g, ' ')), p.total, p.abertas];
      })) : '<p class="small muted">Nenhuma.</p>') + '</div></div>' +
      '<div class="note" style="margin-top:14px">Ainda sem histórico para taxa de falta do mês, espera média e atraso de médico: a agenda real começou a ser exportada em 18/12. Esses números aparecem aqui conforme os dias forem sendo guardados.</div>';
  }

  function telaRecepcao() {
    var c = resumoAgenda();
    var lista = AG.filter(function (a) { return ['sala', 'atrasado', 'atend', 'agendado', 'confirmado'].indexOf(a.st) >= 0; });
    var urlRecepcao = '/totem-app/recepcao';
    $('#view').innerHTML = head('Atendimento', 'Recepção e sala de espera', '<a class="btn folha" href="' + urlRecepcao + '">Abrir Recepção (check-in e token)</a>') +
      '<div class="grid g4">' +
      kpi('Na sala de espera', fmt(AG.filter(function (a) { return a.st === 'sala'; }).length), 'status do Support Clinic ou check-in feito') +
      kpi('Em atendimento', fmt(c.atend), '') +
      kpi('Atrasados', fmt(AG.filter(function (a) { return a.st === 'atrasado'; }).length), 'marcados no Support Clinic') +
      kpi('Check-ins (totem e recepção)', fmt(c.checkins), 'feitos hoje') +
      '</div><div class="card" style="margin-top:14px"><h2>Pacientes que ainda vão ser atendidos</h2>' +
      (lista.length ? tabela(['Hora', 'Check-in', 'Paciente', 'Profissional', 'Convênio', 'Status', 'CPF no cadastro'], lista.map(function (a) {
        var ck = a.real.checkin;
        return [esc(a.real.hora), ck ? esc(ck.em) + ' · ' + (ck.via === 'recepcao' ? 'recepção' : 'totem') : '—',
          '<a href="/gestao/pacientes/' + a.pac + '">' + esc(pac(a.pac).nome) + '</a>', esc(prof(a.prof).nome), esc(a.conv),
          pill(a.st), a.real.tem_cpf ? '✔' : '<span style="color:var(--danger)">falta</span>'];
      })) : '<p class="small muted">Ninguém aguardando.</p>') + '</div>' +
      '<div class="note small" style="margin-top:14px">Chamar, liberar e validar token ficam na tela Recepção (tablet). Paciente sem CPF no cadastro não consegue fazer check-in no totem: a recepção faz por ele.</div>';
  }

  function telaDados() {
    var exp = D.agenda && D.agenda.exportacao;
    var linhas = [
      ['Início, Painel do gestor', '<b>Real</b>', 'Agenda de hoje do Support Clinic, CRM, Jully e operação'],
      ['Agenda (visão Dia)', '<b>Real</b>', 'Agenda de hoje exportada pela máquina dedicada. Semana e mês ainda são prévia.'],
      ['Recepção e sala de espera', '<b>Real</b>', 'Status do Support Clinic + check-in do totem e da recepção'],
      ['Pacientes (lista)', '<b>Real</b>', 'Pacientes com consulta hoje. CPF só aparece como "cadastrado"; telefone só o final.'],
      ['Ficha do paciente', 'Parcial', 'Nome, convênio e telefone reais; histórico, orçamentos e planos ainda fictícios'],
      ['Totem, Recepção (tablet)', '<b>Real</b>', 'Funcionam fora da Gestão: ic-totem e "Recepção" na entrada do sistema'],
      ['Prontuário, Orçamentos, Financeiro, Estoque, Laboratório, Compras', 'Prévia', 'Não existem no banco ainda (seguem no Support Clinic)'],
      ['Convênios e elegibilidade', 'Prévia', 'Robôs da Porto e Amil em teste na máquina; sem dado consolidado'],
      ['Relatórios de faltas e atrasos', 'Prévia', 'Precisa acumular dias de agenda real (começou em 18/12)']
    ];
    $('#view').innerHTML = head('Sistema', 'De onde vêm os dados', '') +
      '<div class="grid g3"><div class="card"><h3>Agenda</h3><div class="small">' + esc(textoExportacao()) + '</div>' +
      (exp ? '<div class="small muted">' + fmt(exp.agendamentos) + ' agendamentos e ' + fmt(exp.pacientes) + ' pacientes nesta exportação</div>' : '') + '</div>' +
      '<div class="card"><h3>Operação</h3>' + operacaoHtml(false) + '</div>' +
      '<div class="card"><h3>Atualização</h3><div class="small">Dados lidos às ' + hm(D.gerado_em) + '. A tela atualiza sozinha a cada 2 minutos.</div></div></div>' +
      '<div class="card" style="margin-top:14px"><h2>Mapa das telas</h2>' + tabela(['Tela', 'Situação', 'Fonte'], linhas) + '</div>';
  }

  // ---------- faixa em cada tela ----------
  function faixa() {
    var v = document.getElementById('view');
    if (!v || v.querySelector('.ic-real-faixa')) return;
    var tela = caminho().split('/')[0];
    var real = !!TELAS_REAIS[tela] && D;
    var parcial = tela === 'pacientes' && caminho().split('/')[1];
    var div = document.createElement('div');
    div.className = 'note ic-real-faixa';
    div.style.marginBottom = '12px';
    if (erro) {
      div.className += ' warn';
      div.textContent = 'Não foi possível carregar os dados reais agora (' + erro + '). Esta tela mostra a prévia com dados fictícios.';
    } else if (!D) {
      div.textContent = 'Carregando dados reais…';
    } else if (parcial) {
      div.innerHTML = 'Dados do paciente reais (agenda de hoje). Histórico, orçamentos e planos ainda são <b>prévia com dados fictícios</b>.';
    } else if (real) {
      div.innerHTML = '<b>Dados reais.</b> ' + esc(textoExportacao()) + '. <a href="/gestao/dados-reais">De onde vêm os dados</a>';
    } else {
      div.className += ' warn';
      div.innerHTML = '<b>Prévia com dados fictícios.</b> Esta tela ainda não está ligada ao banco. <a href="/gestao/dados-reais">Ver o que já é real</a>';
    }
    v.insertBefore(div, v.firstChild);
  }

  // ---------- liga tudo ----------
  function instalar() {
    var iniOrig = V.inicio, painOrig = V.painel, recOrig0 = V.recepcao;
    recOrig = recOrig0;
    V.inicio = function () { return D ? telaInicio() : iniOrig(); };
    V.dashboard = function () { return D ? telaPainel() : painOrig(); };
    V.painel = V.dashboard;
    V.recepcao = function () { return D ? telaRecepcao() : recOrig(); };
    V['sala-de-espera'] = function () { V.recepcao(); };
    V['dados-reais'] = function () {
      if (D) return telaDados();
      $('#view').innerHTML = head('Sistema', 'De onde vêm os dados', '') + '<p class="small muted">' + (erro ? 'Não foi possível carregar os dados reais agora.' : 'Carregando…') + '</p>';
    };
    var agOrig = V.agenda;
    V.agenda = function () {
      agOrig();
      var s = Array.prototype.find.call(document.querySelectorAll('#view span.muted.small'), function (x) { return /clique num horário/.test(x.textContent); });
      if (s) s.textContent = dataLonga(new Date()) + ' · ' + textoExportacao();
    };
    var home = MENU.find(function (m) { return m[0] === 'Home'; }) || MENU[0];
    if (!home[1].some(function (i) { return i[0] === 'dados-reais'; })) home[1].push(['dados-reais', '✓', 'De onde vêm os dados']);
  }

  var obs = new MutationObserver(function () { faixa(); });
  var view = document.getElementById('view');
  if (view) obs.observe(view, { childList: true });

  async function carregar() {
    try {
      var r = await sb.rpc('ic_gestao_dados');
      if (r.error) throw new Error(r.error.code === '42501' ? 'sem acesso' : 'erro do servidor');
      D = r.data; erro = null;
      aplicarAgenda();
    } catch (e) {
      erro = String(e && e.message || 'sem conexão');
    }
    var aberto = document.getElementById('ov');
    if (!(aberto && aberto.classList.contains('open'))) rota();
    faixa();
  }

  instalar();
  faixa();
  carregar();
  setInterval(function () { if (!document.hidden) carregar(); }, 120000);
})();
