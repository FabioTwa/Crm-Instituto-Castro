// IC CRM: atalhos do menu para as prévias do novo sistema.
//
// As prévias são páginas próprias, fora do layout do CRM, iguais aos protótipos (dados fictícios):
//   /gestao (e /gestao/<tela>, uma rota por tela): sistema de gestão no estilo Support Clinic;
//   /totem: totem de check-in em tela cheia.
// Os itens "Gestão (prévia)" e "Totem (prévia)" do menu (ic-menu.js, views view-gestao e view-totem,
// rotas #/gestao e #/totem) só levam a essas páginas, na MESMA aba: a sessão do CRM fica no
// sessionStorage da aba, e as páginas conferem o acesso com ela (ic-guarda.js).
//
// Acesso: o mesmo do Painel Geral, pessoa a pessoa (ic-menu.js, TELAS_PAINEL; podeAcao no index.html).
// A página /gestao confere de novo no banco (ic_painel_tem_acesso).
//
// Carregado depois de ic-painel.js e antes de ic-barra.js. Sem dependências além de showView.
(function () {
    'use strict';

    var DESTINO = { 'view-gestao': '/gestao', 'view-totem': '/totem' };

    (function () {
        var orig = window.showView;
        if (typeof orig !== 'function') return;
        window.showView = function (viewId) {
            if (DESTINO[viewId] && typeof podeVisualizar === 'function' && podeVisualizar(viewId)) {
                // Link direto #/gestao ou #/totem: troca o endereço (o Voltar não cai de novo aqui).
                if (/^#\/(gestao|totem)\b/.test(location.hash)) location.replace(DESTINO[viewId]);
                else location.assign(DESTINO[viewId]);
                return;
            }
            return orig.apply(this, arguments);
        };
    })();
})();
