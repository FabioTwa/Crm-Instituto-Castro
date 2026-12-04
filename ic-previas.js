// IC CRM: prévias do novo sistema dentro do CRM.
//
// Duas telas, cada uma com rota própria:
//   #/gestao (view-gestao): protótipo navegável do sistema de gestão no estilo Support Clinic
//                           (agenda, recepção e sala de espera, pacientes, painel do gestor...).
//   #/totem  (view-totem):  simulação do totem de check-in da recepção.
//
// O conteúdo de cada tela é um HTML independente em previas/ (gestao.html e totem.html), com DADOS
// 100% FICTÍCIOS e sem nenhuma ligação com o banco: nada é lido nem gravado. Ele é aberto num iframe
// isolado (sandbox sem allow-same-origin), então não enxerga a sessão do CRM nem o Supabase.
//
// Acesso: o mesmo do Painel Geral, pessoa a pessoa (ic-menu.js, TELAS_PAINEL; podeAcao no index.html).
//
// Carregado depois de ic-painel.js e antes de ic-barra.js. Sem dependências além de showView.
(function () {
    'use strict';

    var TELAS = {
        'view-gestao': {
            arquivo: 'previas/gestao.html',
            titulo: 'Gestão (prévia)',
            nota: 'Protótipo do novo sistema de gestão, com as funções do Support Clinic e a identidade do Instituto. Dados fictícios: nada aqui é salvo nem vem do CRM.'
        },
        'view-totem': {
            arquivo: 'previas/totem.html',
            titulo: 'Totem de check-in (prévia)',
            nota: 'Simulação da tela do totem da recepção. Paciente fictício; os QR Codes são reais (WhatsApp da Jully, Instagram e site).'
        }
    };

    var CSS = ''
        + '.ic-previa{display:flex;flex-direction:column;gap:12px;height:calc(100vh - 64px);min-height:520px}'
        + '.ic-previa-topo{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}'
        + '.ic-previa-topo h1{margin:0;font-size:22px}'
        + '.ic-previa-nota{margin:4px 0 0;font-size:13px;color:var(--ic-muted)}'
        + '.ic-previa-selo{display:inline-block;font-family:Manrope,sans-serif;font-weight:700;font-size:11px;letter-spacing:1px;text-transform:uppercase;border-radius:30px;padding:3px 10px;background:var(--ic-star-soft);color:var(--ic-primary);margin-left:8px;vertical-align:middle}'
        + '.ic-previa-acoes{display:flex;gap:8px}'
        + '.ic-previa-btn{display:inline-flex;align-items:center;gap:6px;min-height:40px;border-radius:30px;border:2px solid var(--ic-border-strong);background:var(--ic-white);color:var(--ic-primary);font-family:Manrope,sans-serif;font-weight:700;font-size:13px;padding:6px 16px;cursor:pointer;text-decoration:none}'
        + '.ic-previa-btn:hover{border-color:var(--ic-secondary);color:var(--ic-secondary)}'
        + '.ic-previa-btn:focus-visible{outline:3px solid var(--ic-accent-soft);outline-offset:2px}'
        + '.ic-previa-quadro{flex:1;min-height:0;border:2px solid var(--ic-border);border-radius:10px;overflow:hidden;background:var(--ic-white)}'
        + '.ic-previa-quadro iframe{display:block;width:100%;height:100%;border:0}'
        + '.ic-previa-erro{background:var(--ic-danger-soft);color:var(--ic-danger);border-radius:10px;padding:14px 16px;font-size:14px}'
        + '@media (max-width:1023px){.ic-previa{height:calc(100vh - 140px)}.ic-previa-topo h1{font-size:19px}}';

    function injetarCss() {
        if (document.getElementById('ic-previas-css')) return;
        var st = document.createElement('style');
        st.id = 'ic-previas-css';
        st.textContent = CSS;
        document.head.appendChild(st);
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // Monta a tela uma vez; depois só mostra (o iframe mantém onde a pessoa parou).
    function montar(viewId) {
        var cfg = TELAS[viewId];
        var v = document.getElementById(viewId);
        if (!cfg || !v) return;
        if (!(typeof podeVisualizar === 'function' && podeVisualizar(viewId))) {
            v.innerHTML = '<div class="ic-previa-erro">Você não tem acesso a esta tela.</div>';
            v.removeAttribute('data-montada');
            return;
        }
        if (v.getAttribute('data-montada') === '1') return;
        injetarCss();
        v.innerHTML = '<div class="ic-previa">'
            + '<div class="ic-previa-topo"><div>'
            + '<h1>' + esc(cfg.titulo) + '<span class="ic-previa-selo">Demonstração</span></h1>'
            + '<p class="ic-previa-nota">' + esc(cfg.nota) + '</p></div>'
            + '<div class="ic-previa-acoes">'
            + '<button type="button" class="ic-previa-btn" data-previa-recarregar>Recomeçar</button>'
            + '<a class="ic-previa-btn" href="' + esc(cfg.arquivo) + '" target="_blank" rel="noopener">Abrir em tela cheia</a>'
            + '</div></div>'
            + '<div class="ic-previa-quadro"><iframe title="' + esc(cfg.titulo) + '" src="' + esc(cfg.arquivo) + '"'
            + ' sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"'
            + ' referrerpolicy="no-referrer" loading="lazy"></iframe></div>'
            + '</div>';
        v.setAttribute('data-montada', '1');
    }

    document.addEventListener('click', function (ev) {
        var b = ev.target.closest && ev.target.closest('[data-previa-recarregar]');
        if (!b) return;
        var v = b.closest('.view');
        var f = v && v.querySelector('iframe');
        if (f) f.src = f.getAttribute('src');
    });

    // Entrar na tela monta e acende o item do menu lateral.
    (function () {
        var orig = window.showView;
        if (typeof orig !== 'function') return;
        window.showView = function (viewId) {
            var r = orig.apply(this, arguments);
            try {
                Object.keys(TELAS).forEach(function (id) {
                    var nav = document.getElementById('nav-' + id.replace('view-', ''));
                    if (nav) nav.classList.toggle('active', viewId === id);
                });
                if (TELAS[viewId]) {
                    var v = document.getElementById(viewId);
                    if (v) v.classList.add('active');
                    montar(viewId);
                }
            } catch (e) { console.error('[previas] showView:', e); }
            return r;
        };
    })();
})();
