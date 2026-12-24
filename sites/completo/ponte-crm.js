// IC · Sistema completo (IC_SITE=completo): liga o CRM, no modo demonstração (dados fictícios,
// banco no navegador), à moldura única de sites/completo/index.html.
// Esconde o menu próprio do CRM (o menu é o da moldura), entra sozinho com o usuário de demonstração
// e avisa a moldura quando a tela muda.
(function () {
  'use strict';
  var st = document.createElement('style');
  st.textContent = '#ic-sidebar,#ic-barra,#ic-demo-faixa{display:none!important}.main-content{margin-left:0!important}' +
    '@media (max-width:768px){.main-content{padding-top:20px!important}}';
  document.head.appendChild(st);

  // Dados fictícios no formato de ic_painel_geral.
  function dadosFicticios() {
      const agora = Date.now();
      const h = (n) => new Date(agora - n * 3600e3).toISOString();
      return {
          periodo: { inicio: '2026-11-01', fim: '2026-11-30' }, gerado_em: new Date().toISOString(),
          resumo: { leads_periodo: 46, leads_mes_atual: 46, leads_mes_anterior: 31, em_atendimento: 46, aguardando_agendamento: 4,
                    aguardando_mais_24h: 2, maior_espera_horas: 50, consultas_confirmadas: 3, consultas_realizadas_periodo: 2, reclamacoes_periodo: 1, handoffs_pendentes: 3 },
          leads_por_mes: [['2026-06', 0], ['2026-07', 0], ['2026-08', 0], ['2026-09', 12], ['2026-10', 31], ['2026-11', 46]].map(([mes, total]) => ({ mes, total })),
          leads_por_dia: Array.from({ length: 30 }, (_, i) => ({ dia: '2026-11-' + String(i + 1).padStart(2, '0'), total: (i * 7) % 5 })),
          funil: [['Lead Novo', 4], ['Em Conversa', 13], ['Negociação', 15], ['Agendamento Pendente', 9], ['Visita Confirmada', 3], ['Consulta Realizada', 2], ['Lead Antigo', 0], ['Fechado', 0]]
              .map(([rotulo, total], i) => ({ funil: 'Atendimento Geral', etapa: 'e' + i, rotulo, ordem: i, total })),
          aguardando: [
              { id: '00000000-0000-4000-8000-000000000001', pessoa: 'Paciente A (final 0001)', funil: 'Atendimento Geral', desde: h(50), horas: 50 },
              { id: '00000000-0000-4000-8000-000000000002', pessoa: 'Paciente B (final 0002)', funil: 'Atendimento Geral', desde: h(26), horas: 26 },
              { id: '00000000-0000-4000-8000-000000000003', pessoa: 'Paciente C (final 0003)', funil: 'Atendimento Geral', desde: h(6), horas: 6 },
              { id: '00000000-0000-4000-8000-000000000004', pessoa: 'Paciente D (final 0004)', funil: 'Atendimento Geral', desde: h(0.5), horas: 0.5 }
          ],
          atendimento: { mensagens_recebidas: 371, respostas_jully: 896, respostas_equipe: 12, audios_recebidos: 7, conversas_ativas: 48,
                         resposta_mediana_seg: 43, resposta_p90_seg: 65, primeira_resposta_mediana_seg: 43, sem_resposta: 0 },
          handoffs: [{ motivo: 'agendamento_confirmado', total: 12, pendentes: 12 }, { motivo: 'erro_ia', total: 2, pendentes: 2 }, { motivo: 'manual', total: 1, pendentes: 1 }],
          reclamacoes: [{ pessoa: 'Paciente E (final 0005)', motivo: 'sem_retorno', quando: h(140) }],
          agenda_clinica: { por_status: { Agendado: 4, Atendido: 2, Cancelado: 1 }, vieram_do_crm: 3, total: 7, ultima_importacao: h(7) },
          origem: [{ origem: 'whatsapp', total: 39 }, { origem: 'numero_antigo', total: 7 }],
          whatsapp: { estado: 'conectado', desde: h(70) }
      };
  }

  var DEMO = (window.IC_CONFIG && window.IC_CONFIG.DEMO_LOCAL && window.IC_CONFIG.DEMO_LOCAL.admin) || {};
  var avisar = function (m) { try { parent.postMessage(m, location.origin === 'null' ? '*' : location.origin); } catch (e) {} };

  if (typeof supabaseClient !== 'undefined' && supabaseClient) {
    var orig = supabaseClient.rpc.bind(supabaseClient);
    var dados = dadosFicticios();
    supabaseClient.rpc = function (nome, args) {
      if (nome === 'ic_painel_tem_acesso') return Promise.resolve({ data: true, error: null });
      if (nome === 'ic_painel_geral') return Promise.resolve({ data: dados, error: null });
      if (nome === 'ic_painel_usuarios') return Promise.resolve({ data: [], error: null });
      if (nome === 'ic_painel_definir_acesso') return Promise.resolve({ data: args && args.p_liberar, error: null });
      return orig(nome, args);
    };
  }

  if (typeof window.showView === 'function') {
    var sv = window.showView;
    window.showView = function (v) { var r = sv.apply(this, arguments); avisar({ ic: 'crm-view', view: v }); return r; };
  }

  var tentou = false;
  var t = setInterval(function () {
    var app = document.getElementById('app-authenticated');
    if (app && app.style.display === 'flex') {
      clearInterval(t);
      setTimeout(function () { avisar({ ic: 'crm-pronto' }); }, 400);
      return;
    }
    var em = document.getElementById('login-email'), se = document.getElementById('login-senha'), bt = document.getElementById('btn-login');
    if (!tentou && em && se && bt && em.offsetParent !== null) {
      tentou = true;
      em.value = DEMO.email; se.value = DEMO.senha;
      em.dispatchEvent(new Event('input', { bubbles: true })); se.dispatchEvent(new Event('input', { bubbles: true }));
      bt.click();
      setTimeout(function () { tentou = false; }, 8000);
    }
  }, 300);
})();
