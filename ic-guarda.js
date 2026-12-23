// IC CRM: porteiro das páginas de prévia (/gestao e /totem).
//
// As páginas ficam escondidas (classe ic-guarda no <html>) até este script confirmar o acesso:
//   data-acesso="login":  basta estar logado no CRM nesta aba;
//   data-acesso="painel": logado E liberado no Painel Geral (ic_painel_tem_acesso, SQL 60), a mesma
//                         regra por pessoa do Painel Geral. Ser Admin não libera sozinho.
// Sem acesso, volta para o CRM (tela de login ou Pipeline). Não lê nem grava nenhum dado: as prévias
// só têm dados fictícios.
//
// A sessão é a mesma do CRM: sessionStorage desta aba (index.html, _icAuthStorage). Por isso a página
// abre logada quando se chega a ela pelo menu do CRM, na mesma aba.
(function () {
    'use strict';

    var eu = document.currentScript;
    var modo = (eu && eu.getAttribute('data-acesso')) || 'painel';
    // Site do sistema interno (IC_SITE=sistema): login salvo no aparelho (localStorage, mesma
    // chave da recepção) e entra qualquer usuário ativo (ic_sistema_tem_acesso, SQL 70).
    var SISTEMA = (window.IC_CONFIG || {}).SITE === 'sistema';
    if (SISTEMA) modo = 'sistema';
    var PRAZO_MS = 15000;

    function liberar() { document.documentElement.classList.remove('ic-guarda'); }
    function voltarAoCrm() { location.replace('/'); }

    function falhar(msg) {
        if (!document.body) { document.addEventListener('DOMContentLoaded', function () { falhar(msg); }); return; }
        // Erro de rede ou do banco: não mostra a prévia, explica e oferece o caminho de volta.
        document.documentElement.classList.remove('ic-guarda');
        document.body.innerHTML = '<div style="font:16px/1.5 Inter,system-ui,sans-serif;max-width:480px;margin:80px auto;padding:0 16px;color:#0E0E25">'
            + '<h1 style="font:800 22px Manrope,sans-serif;margin:0 0 8px">Não foi possível abrir esta tela</h1>'
            + '<p style="margin:0 0 16px">' + msg + '</p>'
            + '<a href="/" style="color:#2D6298;font-weight:700">' + (SISTEMA ? 'Voltar ao início' : 'Voltar ao CRM') + '</a></div>';
    }

    var cfg = window.IC_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase || !window.supabase.createClient) {
        return falhar('A configuração do sistema não carregou. Atualize a página.');
    }

    var storage;
    try { window.sessionStorage.setItem('ic_teste_storage', '1'); window.sessionStorage.removeItem('ic_teste_storage'); storage = window.sessionStorage; } catch (e) { storage = undefined; }

    var opcoes = SISTEMA
        ? { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storageKey: 'ic_recepcao_auth' }
        : { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, storage: storage };
    var cliente = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: opcoes });

    var prazo = setTimeout(function () { falhar('A conferência do acesso demorou demais. Verifique a internet e atualize a página.'); prazo = null; }, PRAZO_MS);
    function fim() { if (prazo) { clearTimeout(prazo); prazo = null; return true; } return false; }

    cliente.auth.getSession().then(function (r) {
        var sessao = r && r.data && r.data.session;
        if (!sessao) { if (fim()) voltarAoCrm(); return; }
        if (modo === 'login') { if (fim()) liberar(); return; }
        return cliente.rpc(modo === 'sistema' ? 'ic_sistema_tem_acesso' : 'ic_painel_tem_acesso').then(function (rp) {
            if (!fim()) return;
            if (rp.error) return falhar('Não foi possível conferir o seu acesso agora. Atualize a página.');
            if (rp.data === true) liberar(); else voltarAoCrm();
        });
    }).catch(function () {
        if (fim()) falhar('Não foi possível conferir o seu acesso agora. Atualize a página.');
    });
})();
