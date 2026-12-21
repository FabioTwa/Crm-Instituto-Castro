// IC CRM: Painel Geral (visão do presidente do Instituto).
//
// Tela #/painel (view-painel). Só abre para quem foi liberado, pessoa a pessoa, na tela Usuários
// (coluna "Painel Geral"). Ser Admin não libera sozinho. Quem tem o acesso entra direto nesta tela
// ao fazer login (ic-extensoes.js, icRotear) e usa o menu lateral para ir ao CRM.
//
// Dados: uma única chamada ao banco, ic_painel_geral(inicio, fim) (SQL 60), que confere o acesso
// do lado do servidor e devolve só números e, quando precisa citar alguém, primeiro nome + final
// do telefone (LGPD: nada de nome completo, telefone, e-mail ou texto de conversa).
//
// Mesa do Diretor (SQL 77): no topo, o relatório do diretor em CONSULTAS (nenhum valor em R$), montado por
// ic-mesa.js via ic_mesa(inicio, fim); as metas de consulta e de conversão vêm de ic_painel_config
// (SQL 65, ic_painel_config_salvar). Sem o ic-mesa.js a tela mostra o painel de antes, inteiro. Nada do
// painel antigo foi tirado: os blocos continuam em "Detalhes".
//
// Carregado depois de ic-extensoes.js e antes de ic-barra.js. Sem dependências além de
// supabaseClient, escapeHtml, showToast e openCRMDetalhe (index.html / ic-extensoes.js).
(function () {
    'use strict';

    var ATUALIZA_MS = 5 * 60 * 1000;   // atualiza sozinho a cada 5 min enquanto a tela está aberta
    var _periodo = 'mes';
    var _timer = null;
    var _carregando = false;

    // ------------------------------------------------------------------ estilos (só tokens --ic-*)
    var CSS = ''
        + '#view-painel .pg-topo{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:20px}'
        + '#view-painel .pg-topo h1{margin:2px 0 0}'
        + '#view-painel .pg-sub{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:6px}'
        + '#view-painel .pg-acoes{display:flex;flex-wrap:wrap;gap:8px;align-items:center}'
        + '#view-painel .pg-chip{border-radius:30px;border:2px solid var(--ic-border-strong);background:var(--ic-white);color:var(--ic-muted);font-family:Manrope,sans-serif;font-weight:600;font-size:13px;padding:6px 14px;cursor:pointer}'
        + '#view-painel .pg-chip[aria-pressed="true"]{border-color:var(--ic-secondary);color:var(--ic-secondary);background:var(--ic-secondary-soft)}'
        + '#view-painel .pg-chip:focus-visible,#view-painel .pg-linha:focus-visible{outline:3px solid var(--ic-accent-soft);outline-offset:2px}'
        + '#view-painel .pg-wa{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-family:Manrope,sans-serif;font-weight:600;border-radius:30px;padding:3px 10px}'
        + '#view-painel .pg-wa.ok{background:var(--ic-green-soft);color:var(--ic-primary)}'
        + '#view-painel .pg-wa.erro{background:var(--ic-danger-soft);color:var(--ic-danger)}'
        + '#view-painel .pg-wa i{width:8px;height:8px;border-radius:50%;display:inline-block;background:currentColor}'
        + '#view-painel .pg-wa.ok i{background:var(--ic-accent-dark)}'
        + '#view-painel .pg-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:16px}'
        + '#view-painel .pg-kpi{background:var(--ic-white);border:2px solid var(--ic-border);border-radius:10px;padding:14px 16px;min-width:0}'
        + '#view-painel .pg-kpi.alerta{border-color:var(--ic-danger)}'
        + '#view-painel .pg-kpi-rot{font-family:Manrope,sans-serif;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:var(--ic-muted)}'
        + '#view-painel .pg-kpi-val{font-family:Inter,sans-serif;font-weight:600;font-size:30px;line-height:1.2;color:var(--ic-primary);margin-top:4px}'
        + '#view-painel .pg-kpi-det{font-size:12px;color:var(--ic-muted);margin-top:2px}'
        + '#view-painel .pg-kpi.alerta .pg-kpi-val{color:var(--ic-danger)}'
        + '#view-painel .pg-grade{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}'
        + '#view-painel .pg-bloco{background:var(--ic-white);border:2px solid var(--ic-border);border-radius:10px;padding:16px 18px;min-width:0}'
        + '#view-painel .pg-bloco.largo{grid-column:1/-1}'
        + '#view-painel .pg-bloco h2{font-size:16px;margin:0 0 2px}'
        + '#view-painel .pg-bloco .pg-nota{font-size:12px;color:var(--ic-muted);margin:0 0 12px}'
        + '#view-painel .pg-vazio{font-size:13px;color:var(--ic-muted);padding:12px 0}'
        + '#view-painel .pg-lista{list-style:none;margin:0;padding:0}'
        + '#view-painel .pg-linha{display:flex;align-items:center;gap:10px;padding:9px 4px;border-bottom:1px solid var(--ic-border);font-size:13px;width:100%;background:none;border-left:none;border-right:none;border-top:none;text-align:left;font-family:Inter,sans-serif;color:var(--ic-text)}'
        + '#view-painel button.pg-linha{cursor:pointer}'
        + '#view-painel button.pg-linha:hover{background:var(--ic-bg-card)}'
        + '#view-painel .pg-linha .pg-quem{flex:1;min-width:0;color:var(--ic-primary);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
        + '#view-painel .pg-linha .pg-quando{color:var(--ic-muted);font-size:12px;white-space:nowrap}'
        + '#view-painel .pg-selo{font-family:Manrope,sans-serif;font-weight:700;font-size:11px;border-radius:30px;padding:2px 9px;white-space:nowrap}'
        + '#view-painel .pg-selo.ok{background:var(--ic-green-soft);color:var(--ic-primary)}'
        + '#view-painel .pg-selo.atencao{background:var(--ic-star-soft);color:var(--ic-primary)}'
        + '#view-painel .pg-selo.critico{background:var(--ic-danger-soft);color:var(--ic-danger)}'
        + '#view-painel .pg-barras{display:flex;align-items:flex-end;gap:6px;height:160px;padding-top:18px;border-bottom:1px solid var(--ic-border-strong)}'
        + '#view-painel .pg-col{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;position:relative}'
        + '#view-painel .pg-col b{font-family:Inter,sans-serif;font-weight:600;font-size:12px;color:var(--ic-primary);margin-bottom:3px}'
        + '#view-painel .pg-col span{display:block;width:70%;max-width:44px;background:var(--ic-secondary);border-radius:4px 4px 0 0;min-height:2px}'
        + '#view-painel .pg-col:hover span{background:var(--ic-accent-dark)}'
        + '#view-painel .pg-eixo{display:flex;gap:6px;margin-top:6px}'
        + '#view-painel .pg-eixo div{flex:1;min-width:0;text-align:center;font-size:11px;color:var(--ic-muted);overflow:hidden;white-space:nowrap}'
        + '#view-painel .pg-hbar{display:grid;grid-template-columns:minmax(90px,38%) 1fr auto;align-items:center;gap:10px;padding:5px 0;font-size:13px}'
        + '#view-painel .pg-hbar .pg-hrot{color:var(--ic-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
        + '#view-painel .pg-hbar .pg-htrilho{height:12px;background:var(--ic-bg-ice);border-radius:4px;overflow:hidden}'
        + '#view-painel .pg-hbar .pg-htrilho span{display:block;height:100%;background:var(--ic-secondary);border-radius:0 4px 4px 0;min-width:2px}'
        + '#view-painel .pg-hbar b{font-family:Inter,sans-serif;font-weight:600;color:var(--ic-primary);min-width:28px;text-align:right}'
        + '#view-painel .pg-mini{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}'
        + '#view-painel .pg-mini div{background:var(--ic-bg-ice);border-radius:10px;padding:10px 12px}'
        + '#view-painel .pg-mini small{display:block;font-size:12px;color:var(--ic-muted)}'
        + '#view-painel .pg-mini strong{display:block;font-family:Inter,sans-serif;font-weight:600;font-size:20px;color:var(--ic-primary)}'
        + '#view-painel .pg-erro{background:var(--ic-danger-soft);color:var(--ic-danger);border-radius:10px;padding:14px 16px;font-size:14px}'
        + '@media (max-width:1023px){#view-painel .pg-grade{grid-template-columns:minmax(0,1fr)}#view-painel .pg-kpi-val{font-size:24px}}'
        + '@media (max-width:767px){#view-painel .pg-linha{flex-wrap:wrap;row-gap:2px}#view-painel .pg-linha .pg-quem{flex-basis:100%;white-space:normal}#view-painel .pg-hbar{grid-template-columns:minmax(80px,45%) 1fr auto}}'
        // Relatório do dono (SQL 65): visual de painel de analista
        + '#view-painel .pd-h2{font-family:Manrope,sans-serif;font-size:15px;font-weight:700;margin:26px 0 12px;display:flex;align-items:center;gap:8px;color:var(--ic-primary)}'
        + '#view-painel .pd-ic{width:22px;height:22px;border-radius:6px;display:grid;place-items:center;font-size:11px;color:#fff;font-weight:700}'
        + '#view-painel .pd-g4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}'
        + '#view-painel .pd-g3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}'
        + '#view-painel .pd-g2{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:16px;margin-top:16px}'
        + '#view-painel .pd-card{background:var(--ic-white);border:1px solid #E8EAF2;border-radius:10px;padding:18px 18px 16px;box-shadow:0 1px 2px rgba(14,14,37,.04);min-width:0;position:relative}'
        + '#view-painel .pd-lbl{font-size:13px;color:var(--ic-muted);font-weight:500;display:flex;align-items:center;gap:4px;flex-wrap:wrap}'
        + '#view-painel .pd-row{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;margin-top:6px}'
        + '#view-painel .pd-val{font-family:Manrope,sans-serif;font-size:30px;font-weight:700;letter-spacing:-.02em;line-height:1.1;color:var(--ic-primary);white-space:nowrap}'
        + '#view-painel .pd-val small{font-size:15px;color:var(--ic-muted);font-weight:600;margin-left:4px}'
        + '#view-painel .pd-val.pd-alerta{color:var(--ic-danger)}'
        + '#view-painel .pd-sp{width:96px;height:38px;flex:none}'
        + '#view-painel .pd-foot{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12.5px;color:var(--ic-muted);flex-wrap:wrap}'
        + '#view-painel .pd-badge{display:inline-flex;align-items:center;gap:3px;border-radius:6px;padding:2px 7px;font-size:12px;font-weight:600;white-space:nowrap}'
        + '#view-painel .pd-badge.up{background:#E7F6EF;color:#0F8A5F}'
        + '#view-painel .pd-badge.down{background:#FCEDE8;color:#B4290D}'
        + '#view-painel .pd-badge.flat{background:#F1F3F9;color:var(--ic-muted)}'
        + '#view-painel .pd-tag{display:inline-block;font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;background:#FFF1C2;color:#7A5B00;border-radius:4px;padding:1px 6px;margin-left:6px;vertical-align:middle}'
        + '#view-painel .pd-hero{grid-column:span 2;background:linear-gradient(135deg,#0E0E25 0%,#16305A 60%,#0A6F82 100%);border:none;color:#fff}'
        + '#view-painel .pd-hero .pd-lbl{color:#B9D9E2}'
        + '#view-painel .pd-hero .pd-val{color:#fff;font-size:44px}'
        + '#view-painel .pd-hero .pd-foot{color:#C9E3EA}'
        + '#view-painel .pd-hero .pd-tag{background:rgba(254,196,45,.2);color:#FEC42D}'
        + '#view-painel .pd-badge.pd-agora{background:rgba(255,255,255,.14);color:#fff}'
        + '#view-painel .pd-why{margin-top:12px;font-size:13px;color:#DDEFF3;max-width:520px}'
        + '#view-painel .pd-nota{background:#FFF9E6;border:1px solid #F6E3A6;color:#6A5410;border-radius:8px;padding:9px 14px;font-size:12.5px;margin-bottom:4px}'
        + '#view-painel .pd-link{background:none;border:0;padding:0;font:inherit;color:var(--ic-secondary);font-weight:600;text-decoration:underline;cursor:pointer}'
        + '#view-painel .pd-mnome{font-weight:600;font-size:13.5px;color:var(--ic-primary)}'
        + '#view-painel .pd-mtop{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-top:6px}'
        + '#view-painel .pd-mnum{font-family:Manrope,sans-serif;font-weight:700;font-size:20px;color:var(--ic-primary)}'
        + '#view-painel .pd-mtop small{color:var(--ic-muted);font-size:12px}'
        + '#view-painel .pd-barra{height:8px;background:#F1F3F9;border-radius:99px;overflow:hidden;margin:10px 0 8px}'
        + '#view-painel .pd-barra i{display:block;height:100%;border-radius:99px}'
        + '#view-painel .pd-mdica{font-size:12px;color:var(--ic-muted)}'
        + '#view-painel .pd-ch{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:6px}'
        + '#view-painel .pd-ch h3{font-family:Manrope,sans-serif;font-size:15px;font-weight:700;margin:0;color:var(--ic-primary)}'
        + '#view-painel .pd-ch p{font-size:12.5px;color:var(--ic-muted);margin:2px 0 0}'
        + '#view-painel .pd-seg{display:inline-flex;border:1px solid #E8EAF2;border-radius:8px;padding:2px;background:#F1F3F9}'
        + '#view-painel .pd-seg button{border:0;background:transparent;font:inherit;font-size:12.5px;font-weight:600;color:var(--ic-muted);padding:4px 10px;border-radius:6px;cursor:pointer;font-family:Inter,sans-serif}'
        + '#view-painel .pd-seg button[aria-pressed="true"]{background:#fff;color:var(--ic-primary);box-shadow:0 1px 2px rgba(0,0,0,.08)}'
        + '#view-painel .pd-big{font-family:Manrope,sans-serif;font-size:24px;font-weight:700;margin:2px 0 4px;color:var(--ic-primary);display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
        + '#view-painel .pd-big small{font-size:13px;color:var(--ic-muted);font-weight:500}'
        + '#view-painel .pd-leg{display:flex;gap:14px;font-size:12.5px;color:var(--ic-muted)}'
        + '#view-painel .pd-leg i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}'
        + '#view-painel .pd-svg{display:block}'
        + '#view-painel .pd-gl{stroke:#EEF0F6;stroke-width:1}'
        + '#view-painel .pd-eixo{fill:#8A8EA3;font-size:11px;font-family:Inter,sans-serif}'
        + '#view-painel .pd-valor{fill:#4B4F66;font-size:11px;font-weight:600;font-family:Inter,sans-serif}'
        + '#view-painel .pd-guia{stroke:#C9CDDB;stroke-width:1}'
        + '#view-painel .pd-ponto{stroke:#fff;stroke-width:2}'
        + '#view-painel .pd-passo{margin:12px 0}'
        + '#view-painel .pd-pt{display:flex;justify-content:space-between;font-size:13px;margin-bottom:6px;color:var(--ic-text)}'
        + '#view-painel .pd-pt b{font-family:Manrope,sans-serif;color:var(--ic-primary)}'
        + '#view-painel .pd-trilho{height:10px;border-radius:99px;background:#F1F3F9;overflow:hidden}'
        + '#view-painel .pd-trilho i{display:block;height:100%;border-radius:99px}'
        + '#view-painel .pd-conv{display:flex;gap:10px;align-items:center;background:#EEF8FA;border-radius:8px;padding:10px 12px;margin-top:14px;font-size:13px;color:#0A5E6B}'
        + '#view-painel .pd-conv b{font-family:Manrope,sans-serif;font-size:18px}'
        + '#view-painel .pd-alertas{list-style:none;margin:10px 0 0;padding:0}'
        + '#view-painel .pd-alertas li{display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-top:1px solid #F1F3F9;font-size:13px;color:var(--ic-text)}'
        + '#view-painel .pd-alertas li:first-child{border-top:0}'
        + '#view-painel .pd-alertas i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px}'
        + '#view-painel .pd-alertas b{font-family:Manrope,sans-serif;font-size:16px;color:var(--ic-primary)}'
        + '#view-painel .pd-ajustes{margin-bottom:16px;border:2px solid var(--ic-accent-soft)}'
        + '#view-painel .pd-ajustes h3{font-family:Manrope,sans-serif;font-size:16px;margin:0 0 4px}'
        + '#view-painel .pd-ajustes p{font-size:12.5px;color:var(--ic-muted);margin:0 0 12px}'
        + '#view-painel .pd-campos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}'
        + '#view-painel .pd-campo span{display:block;font-size:12.5px;font-weight:600;color:var(--ic-primary);margin-bottom:6px}'
        + '#view-painel .pd-campo div{display:flex;align-items:center;gap:6px}'
        + '#view-painel .pd-campo input{width:100%;min-width:0;border:1px solid var(--ic-border-strong);border-radius:8px;padding:9px 10px;font:inherit;font-size:16px}'
        + '#view-painel .pd-campo em{font-style:normal;font-size:12px;color:var(--ic-muted)}'
        + '#view-painel .pd-quem{margin-top:10px!important}'
        + '#view-painel .pd-botoes{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}'
        + '#view-painel .pd-salvar{border-color:var(--ic-secondary);background:var(--ic-secondary);color:#fff}'
        + '#view-painel .pg-grade{margin-top:0}'
        + '.pd-dica{position:absolute;z-index:9999;pointer-events:none;opacity:0;transition:opacity .12s;background:#fff;border:1px solid #E8EAF2;border-radius:8px;box-shadow:0 8px 24px rgba(14,14,37,.12);padding:8px 10px;font-size:12px;min-width:150px;font-family:Inter,sans-serif;color:#1B1C33}'
        + '.pd-dica b{display:block;margin-bottom:4px}'
        + '.pd-dica div{display:flex;align-items:center;gap:6px;color:#6B6F85}'
        + '.pd-dica div span{margin-left:auto;color:#1B1C33;font-weight:600;padding-left:12px}'
        + '.pd-dica i{width:8px;height:8px;border-radius:2px;display:inline-block}'
        + '@media (max-width:1100px){#view-painel .pd-g4{grid-template-columns:repeat(2,minmax(0,1fr))}#view-painel .pd-g3{grid-template-columns:repeat(2,minmax(0,1fr))}#view-painel .pd-g2{grid-template-columns:minmax(0,1fr)}#view-painel .pd-campos{grid-template-columns:repeat(2,minmax(0,1fr))}}'
        + '@media (max-width:640px){#view-painel .pd-g4,#view-painel .pd-g3,#view-painel .pd-campos{grid-template-columns:minmax(0,1fr)}#view-painel .pd-hero{grid-column:auto}#view-painel .pd-hero .pd-val{font-size:36px}#view-painel .pd-val{font-size:28px}}'
        // Tela Usuários: coluna Painel Geral
        + '.pg-acesso{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ic-muted);cursor:pointer}'
        + '.pg-acesso input{width:18px;height:18px;accent-color:var(--ic-secondary);cursor:pointer}'
        + '.pg-acesso input:disabled{cursor:not-allowed}';

    function instalarCss() {
        if (document.getElementById('pg-estilo')) return;
        var st = document.createElement('style');
        st.id = 'pg-estilo';
        st.textContent = CSS;
        document.head.appendChild(st);
    }

    // ------------------------------------------------------------------ utilitários
    function esc(v) { return typeof escapeHtml === 'function' ? escapeHtml(v == null ? '' : String(v)) : String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
    function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
    function fmtInt(v) { return num(v).toLocaleString('pt-BR'); }
    function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function dataBR(s) { if (!s) return ''; var p = String(s).slice(0, 10).split('-'); return p[2] + '/' + p[1]; }
    function dataHoraBR(s) {
        if (!s) return '';
        var d = new Date(s);
        if (isNaN(d)) return '';
        return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
    // Segundos para texto curto: "43 s", "5 min", "1 h 20 min".
    function duracaoSeg(seg) {
        if (seg == null || !isFinite(seg)) return '—';
        seg = Math.round(seg);
        if (seg < 60) return seg + ' s';
        var min = Math.round(seg / 60);
        if (min < 60) return min + ' min';
        var h = Math.floor(min / 60), m = min % 60;
        return h + ' h' + (m ? ' ' + m + ' min' : '');
    }
    // Horas para texto de espera: "45 min", "6 h", "3 dias e 4 h".
    function espera(horas) {
        horas = num(horas);
        if (horas < 1) return Math.max(1, Math.round(horas * 60)) + ' min';
        if (horas < 24) return Math.round(horas) + ' h';
        var d = Math.floor(horas / 24), h = Math.round(horas - d * 24);
        if (h === 24) { d++; h = 0; }
        return d + (d === 1 ? ' dia' : ' dias') + (h ? ' e ' + h + ' h' : '');
    }
    function nivelEspera(horas) {
        horas = num(horas);
        if (horas >= 24) return { cls: 'critico', txt: 'Atrasado' };
        if (horas >= 4) return { cls: 'atencao', txt: 'Atenção' };
        return { cls: 'ok', txt: 'Em dia' };
    }
    var MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    function rotuloMes(ym) { var p = String(ym || '').split('-'); return (MESES[num(p[1]) - 1] || '') + '/' + String(p[0] || '').slice(2); }

    var ROTULO_ORIGEM = {
        whatsapp: 'WhatsApp direto', anuncio: 'Anúncio (Facebook/Instagram)', numero_antigo: 'Veio pelo número antigo',
        nao_informada: 'Não informada', google: 'Google', indicacao: 'Indicação', site: 'Site', instagram: 'Instagram'
    };
    var ROTULO_HANDOFF = {
        manual: 'Equipe assumiu a conversa', erro_ia: 'Falha técnica da Jully', agendamento_confirmado: 'Agendamento confirmado',
        duvida_clinica: 'Dúvida clínica', urgencia: 'Urgência', reclamacao: 'Reclamação', pedido_humano: 'Paciente pediu atendente'
    };
    var ROTULO_RECLAMACAO = { sem_retorno: 'Sem retorno', demora: 'Demora', atendimento: 'Atendimento', agendamento: 'Agendamento', outro: 'Outro' };
    function rotulo(mapa, chave) {
        if (mapa[chave]) return mapa[chave];
        var t = String(chave || 'Outro').replace(/_/g, ' ');
        return t.charAt(0).toUpperCase() + t.slice(1);
    }

    // ------------------------------------------------------------------ período
    var PERIODOS = [
        { id: 'mes', rot: 'Este mês' },
        { id: 'mes_passado', rot: 'Mês passado' },
        { id: '7d', rot: 'Últimos 7 dias' },
        { id: '30d', rot: 'Últimos 30 dias' }
    ];
    function intervalo(id) {
        var hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        if (id === 'mes_passado') {
            var ini = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1);
            var fim = new Date(hoje.getFullYear(), hoje.getMonth(), 0);
            return { ini: iso(ini), fim: iso(fim) };
        }
        if (id === '7d') { var a = new Date(hoje); a.setDate(a.getDate() - 6); return { ini: iso(a), fim: iso(hoje) }; }
        if (id === '30d') { var b = new Date(hoje); b.setDate(b.getDate() - 29); return { ini: iso(b), fim: iso(hoje) }; }
        return { ini: iso(new Date(hoje.getFullYear(), hoje.getMonth(), 1)), fim: iso(hoje) };
    }

    // ------------------------------------------------------------------ peças visuais
    function kpi(rot, val, det, alerta) {
        return '<div class="pg-kpi' + (alerta ? ' alerta' : '') + '"><div class="pg-kpi-rot">' + esc(rot) + '</div>'
            + '<div class="pg-kpi-val">' + esc(val) + '</div>' + (det ? '<div class="pg-kpi-det">' + esc(det) + '</div>' : '') + '</div>';
    }
    function bloco(titulo, nota, corpo, largo) {
        return '<section class="pg-bloco' + (largo ? ' largo' : '') + '" aria-label="' + esc(titulo) + '"><h2>' + esc(titulo) + '</h2>'
            + (nota ? '<p class="pg-nota">' + esc(nota) + '</p>' : '') + corpo + '</section>';
    }
    // Barras verticais de uma série (uma cor; valor escrito em cima, rótulo embaixo).
    function barrasVerticais(itens) {
        if (!itens.length) return '<div class="pg-vazio">Sem dados no período.</div>';
        var max = Math.max.apply(null, itens.map(function (i) { return num(i.valor); }).concat([1]));
        var poucos = itens.length <= 12;
        var h = '<div class="pg-barras" role="img" aria-label="' + esc(itens.map(function (i) { return i.rotulo + ': ' + num(i.valor); }).join('; ')) + '">';
        itens.forEach(function (i) {
            var pct = Math.round(num(i.valor) / max * 100);
            h += '<div class="pg-col" title="' + esc((i.dica || i.rotulo) + ': ' + fmtInt(i.valor)) + '">'
               + (poucos || num(i.valor) === max ? '<b>' + fmtInt(i.valor) + '</b>' : '')
               + '<span style="height:' + pct + '%"></span></div>';
        });
        h += '</div><div class="pg-eixo" aria-hidden="true">';
        var passo = Math.ceil(itens.length / 10);
        itens.forEach(function (i, k) { h += '<div>' + (k % passo === 0 ? esc(i.rotulo) : '') + '</div>'; });
        return h + '</div>';
    }
    // Barras horizontais (rótulo, trilho, valor).
    function barrasHorizontais(itens) {
        if (!itens.length) return '<div class="pg-vazio">Sem dados no período.</div>';
        var max = Math.max.apply(null, itens.map(function (i) { return num(i.valor); }).concat([1]));
        return itens.map(function (i) {
            var pct = Math.round(num(i.valor) / max * 100);
            var txt = i.texto != null ? i.texto : fmtInt(i.valor);
            return '<div class="pg-hbar" title="' + esc(i.rotulo + ': ' + txt) + '"><span class="pg-hrot">' + esc(i.rotulo) + '</span>'
                + '<span class="pg-htrilho"><span style="width:' + pct + '%"></span></span><b>' + esc(txt) + '</b></div>';
        }).join('');
    }
    function mini(rot, val) { return '<div><small>' + esc(rot) + '</small><strong>' + esc(val) + '</strong></div>'; }

    // ------------------------------------------------------------------ montagem
    function htmlTopo(dados) {
        var wa = dados && dados.whatsapp;
        var waHtml = '';
        if (wa && wa.estado) {
            var ok = wa.estado === 'conectado';
            waHtml = '<span class="pg-wa ' + (ok ? 'ok' : 'erro') + '"><i aria-hidden="true"></i>WhatsApp ' + (ok ? 'conectado' : 'desconectado') + '</span>';
        }
        var atual = dados && dados.gerado_em ? 'Atualizado ' + dataHoraBR(dados.gerado_em) : '';
        var chips = PERIODOS.map(function (p) {
            return '<button type="button" class="pg-chip" data-periodo="' + p.id + '" aria-pressed="' + (p.id === _periodo) + '">' + esc(p.rot) + '</button>';
        }).join('');
        return '<div class="pg-topo"><div><div class="ic-eyebrow">Mesa do Diretor · tudo o que move o Instituto</div><h1>Painel Geral</h1>'
            + '<div class="pg-sub">' + waHtml + '<span class="ic-meta">' + esc(atual) + '</span></div></div>'
            + '<div class="pg-acoes" role="group" aria-label="Período">' + chips
            + '<button type="button" class="ic-texto-icone" data-pd-ajustes title="Metas de consultas e de conversão">⚙ Ajustes</button>'
            + '<button type="button" class="ic-texto-icone" data-pg-atualizar title="Atualizar agora">↻ Atualizar</button></div></div>';
    }

    function kpisAntigos(d) {
        var r = d.resumo || {};
        var at = d.atendimento || {};
        var ag = d.agenda_clinica || {};
        var per = d.periodo || {};
        var mesAnt = num(r.leads_mes_anterior);
        var varMes = mesAnt ? Math.round((num(r.leads_mes_atual) - mesAnt) / mesAnt * 100) : null;

        var h = '';

        // Indicadores principais
        h += '<div class="pg-kpis">'
            + kpi('Leads no período', fmtInt(r.leads_periodo), dataBR(per.inicio) + ' a ' + dataBR(per.fim))
            + kpi('Leads neste mês', fmtInt(r.leads_mes_atual), varMes == null ? 'mês passado: ' + fmtInt(mesAnt) : (varMes >= 0 ? '+' : '') + varMes + '% sobre o mês passado')
            + kpi('Em atendimento', fmtInt(r.em_atendimento), 'cards abertos no CRM')
            + kpi('Aguardando agendamento', fmtInt(r.aguardando_agendamento),
                  num(r.aguardando_mais_24h) ? fmtInt(r.aguardando_mais_24h) + ' há mais de 24 h' : 'nenhum atrasado', num(r.aguardando_mais_24h) > 0)
            + kpi('Consultas confirmadas', fmtInt(r.consultas_confirmadas), 'aguardando o dia da consulta')
            + kpi('Consultas realizadas', fmtInt(r.consultas_realizadas_periodo), 'no período')
            + kpi('Reclamações', fmtInt(r.reclamacoes_periodo), 'no período', num(r.reclamacoes_periodo) > 0)
            + '</div>';

        return h;
    }

    function renderDetalhes(d, novo) {
        var r = d.resumo || {};
        var at = d.atendimento || {};
        var ag = d.agenda_clinica || {};
        var h = '';
        h += '<div class="pg-grade">';

        // Fila do time de agendamento
        var fila = d.aguardando || [];
        var filaHtml = !fila.length ? '<div class="pg-vazio">Ninguém aguardando. Tudo em dia.</div>'
            : '<ul class="pg-lista">' + fila.map(function (a) {
                var n = nivelEspera(a.horas);
                return '<li><button type="button" class="pg-linha" data-pg-card="' + esc(a.id) + '" title="Abrir o card no CRM">'
                    + '<span class="pg-quem">' + esc(a.pessoa) + '</span>'
                    + '<span class="pg-quando">desde ' + esc(dataHoraBR(a.desde)) + '</span>'
                    + '<span class="pg-quando"><strong>' + esc(espera(a.horas)) + '</strong></span>'
                    + '<span class="pg-selo ' + n.cls + '">' + n.txt + '</span></button></li>';
            }).join('') + '</ul>';
        h += bloco('Aguardando retorno do time de agendamento',
            'Pacientes que já pediram para agendar e esperam o contato da central. Em dia: até 4 h. Atenção: até 24 h. Atrasado: mais de 24 h. Clique para abrir o card.',
            filaHtml, true);

        // Leads por mês (na versão nova vira a opção "Por mês" do gráfico de chegada)
        if (!novo) h += bloco('Leads por mês', 'Novos contatos nos últimos 6 meses.',
            barrasVerticais((d.leads_por_mes || []).map(function (m) { return { rotulo: rotuloMes(m.mes), valor: m.total }; })));

        // Leads por dia no período
        var dias = d.leads_por_dia || [];
        // (na versão nova vira o gráfico de área "Pacientes que chegaram")
        if (!novo) h += bloco('Leads por dia', 'Novos contatos em cada dia do período escolhido.',
            barrasVerticais(dias.map(function (x) { return { rotulo: String(Number(String(x.dia).slice(8, 10))), dica: dataBR(x.dia), valor: x.total }; })));

        // Funil
        var funis = {};
        (d.funil || []).forEach(function (e) { (funis[e.funil] = funis[e.funil] || []).push(e); });
        var funilHtml = Object.keys(funis).map(function (nome) {
            return (Object.keys(funis).length > 1 ? '<div class="ic-eyebrow" style="margin:8px 0 4px">' + esc(nome) + '</div>' : '')
                + barrasHorizontais(funis[nome].map(function (e) { return { rotulo: e.rotulo, valor: e.total }; }));
        }).join('') || '<div class="pg-vazio">Sem cards no CRM.</div>';
        h += bloco('Funil de atendimento', 'Quantos pacientes estão hoje em cada etapa do CRM.', funilHtml);

        // Atendimento (Jully + equipe)
        h += bloco('Atendimento pelo WhatsApp', 'Conversas no período. Tempo de resposta = da mensagem do paciente até a resposta.',
            '<div class="pg-mini">'
            + mini('Mensagens de pacientes', fmtInt(at.mensagens_recebidas))
            + mini('Respostas da Jully', fmtInt(at.respostas_jully))
            + mini('Respostas da equipe', fmtInt(at.respostas_equipe))
            + mini('Conversas no período', fmtInt(at.conversas_ativas))
            + mini('Tempo típico de resposta', duracaoSeg(at.resposta_mediana_seg))
            + mini('9 em cada 10 respondidas em até', duracaoSeg(at.resposta_p90_seg))
            + mini('1ª resposta a lead novo', duracaoSeg(at.primeira_resposta_mediana_seg))
            + mini('Áudios recebidos', fmtInt(at.audios_recebidos))
            + mini('Sem resposta há mais de 1 h', fmtInt(at.sem_resposta))
            + '</div>');

        // Origem
        h += bloco('De onde vieram os leads', 'Leads novos no período, por origem.',
            barrasHorizontais((d.origem || []).map(function (o) { return { rotulo: rotulo(ROTULO_ORIGEM, o.origem), valor: o.total }; })));

        // Agenda da clínica (Support Clinic)
        var porStatus = ag.por_status || {};
        var statusItens = Object.keys(porStatus).map(function (k) { return { rotulo: k, valor: porStatus[k] }; })
            .sort(function (a, b) { return num(b.valor) - num(a.valor); });
        h += bloco('Agenda da clínica', 'Consultas do período na agenda do Support Clinic'
                + (ag.ultima_importacao ? ' (última leitura ' + dataHoraBR(ag.ultima_importacao) + ')' : '') + '.',
            '<div class="pg-mini" style="margin-bottom:10px">' + mini('Consultas na agenda', fmtInt(ag.total)) + mini('Vindas do CRM', fmtInt(ag.vieram_do_crm)) + mini('Consultas realizadas (CRM)', fmtInt(r.consultas_realizadas_periodo)) + '</div>'
            + barrasHorizontais(statusItens));

        // Faltas por faixa de horário (SQL 66, pedido da reunião de 14/12/2026)
        if (Array.isArray(d._faltas_faixa)) {
            var ff = d._faltas_faixa.filter(function (x) { return num(x.consultas) > 0; });
            var piores = ff.filter(function (x) { return num(x.faltas) > 0; })
                .sort(function (a, b) { return num(b.pct_falta) - num(a.pct_falta); }).slice(0, 2);
            h += bloco('Faltas por faixa de horário',
                'Percentual de faltas em cada faixa, com as consultas já passadas da agenda do Support Clinic no período. Ajuda a decidir quantos pacientes marcar a mais em cada faixa (meta: 4 atendimentos por hora).',
                !ff.length ? '<div class="pg-vazio">Sem consultas atendidas ou faltas no período.</div>'
                : (piores.length ? '<div class="pg-mini" style="margin-bottom:10px">' + piores.map(function (x) {
                    return mini('Mais faltas', x.faixa + ' · ' + pct(x.pct_falta, 1));
                }).join('') + '</div>' : '')
                + barrasHorizontais(ff.map(function (x) {
                    return { rotulo: x.faixa + ' (' + fmtInt(x.faltas) + ' de ' + fmtInt(x.consultas) + ')', valor: num(x.pct_falta), texto: pct(x.pct_falta, 1) };
                })));
        }

        // Passagens para a equipe
        var hof = d.handoffs || [];
        h += bloco('Passagens da Jully para a equipe', 'Quando a Jully encaminhou o paciente para uma pessoa, no período. Entre parênteses, quantas ainda estão em aberto.',
            barrasHorizontais(hof.map(function (x) {
                return { rotulo: rotulo(ROTULO_HANDOFF, x.motivo) + ' (' + fmtInt(x.pendentes) + ' em aberto)', valor: x.total };
            })));

        // Reclamações
        var rec = d.reclamacoes || [];
        h += bloco('Reclamações', 'Reclamações identificadas nas conversas do período (também avisadas no grupo do Instituto).',
            !rec.length ? '<div class="pg-vazio">Nenhuma reclamação no período.</div>'
            : '<ul class="pg-lista">' + rec.map(function (x) {
                return '<li class="pg-linha"><span class="pg-quem">' + esc(x.pessoa) + '</span><span class="pg-selo critico">' + esc(rotulo(ROTULO_RECLAMACAO, x.motivo)) + '</span>'
                    + '<span class="pg-quando">' + esc(dataHoraBR(x.quando)) + '</span></li>';
            }).join('') + '</ul>');

        h += '</div>';
        return h;
    }

    // ------------------------------------------------------------------ Metas e Mesa do Diretor (SQL 65 e 77)
    // Referências iniciais, usadas enquanto a clínica não informa as metas dela (botão "Ajustes").
    var EXEMPLO = { meta_consultas_mes: 20, meta_conversao_pct: 30 };
    var _dados = null;      // última carga { g: ic_painel_geral, d: ic_painel_dono }
    var _ajustes = false;   // formulário de ajustes aberto


    function pct(v, casas) { return num(v).toLocaleString('pt-BR', { maximumFractionDigits: casas == null ? 0 : casas }) + '%'; }
    function titulo(icone, cor, txt) {
        return '<h2 class="pd-h2"><span class="pd-ic" style="background:' + cor + '" aria-hidden="true">' + icone + '</span>' + esc(txt) + '</h2>';
    }

    function htmlAjustes(d) {
        var c = (d && d.config) || {};
        function campo(id, rot, valor, ex, unid, passo, min, max) {
            return '<label class="pd-campo"><span>' + esc(rot) + '</span><div><input type="number" inputmode="decimal" id="' + id + '" min="' + min + '" max="' + max + '" step="' + passo + '"'
                + ' value="' + (valor == null ? '' : esc(valor)) + '" placeholder="' + esc(ex) + ' (referência)"><em>' + esc(unid) + '</em></div></label>';
        }
        return '<div class="pd-card pd-ajustes" id="pd-ajustes">'
            + '<h3>Metas da clínica</h3><p>Estes números definem as metas da Mesa do Diretor. Deixe em branco para usar a referência inicial (marcada como “referência” na tela).</p>'
            + '<div class="pd-campos">'
            + campo('pd-c-meta', 'Meta de consultas no mês', c.meta_consultas_mes, EXEMPLO.meta_consultas_mes, 'consultas', '1', '1', '100000')
            + campo('pd-c-conv', 'Meta de conversão em consulta', c.meta_conversao_pct, EXEMPLO.meta_conversao_pct, '%', '0.1', '0.1', '100')
            + '</div>'
            + (c.atualizado_em ? '<p class="pd-quem">Última alteração por ' + esc(c.atualizado_por) + ' em ' + esc(dataHoraBR(c.atualizado_em)) + '.</p>' : '')
            + '<div class="pd-botoes"><button type="button" class="pg-chip" data-pd-ajustes-cancelar>Cancelar</button>'
            + '<button type="button" class="pg-chip pd-salvar" data-pd-ajustes-salvar>Salvar ajustes</button></div></div>';
    }





    async function salvarAjustes() {
        function lerNum(id) { var el = document.getElementById(id); var t = el ? String(el.value).trim().replace(',', '.') : ''; return t === '' ? null : Number(t); }
        var cfgAtual = (_dados && _dados.d && _dados.d.config) || {};
        var p = { p_valor_consulta: cfgAtual.valor_consulta == null ? null : Number(cfgAtual.valor_consulta), p_minutos_conversa: cfgAtual.minutos_conversa == null ? null : Number(cfgAtual.minutos_conversa), p_meta_consultas_mes: lerNum('pd-c-meta'), p_meta_conversao_pct: lerNum('pd-c-conv') };
        var invalido = (p.p_meta_consultas_mes != null && !(Number.isInteger(p.p_meta_consultas_mes) && p.p_meta_consultas_mes >= 1 && p.p_meta_consultas_mes <= 100000))
            || (p.p_meta_conversao_pct != null && !(p.p_meta_conversao_pct > 0 && p.p_meta_conversao_pct <= 100));
        if (invalido) { if (typeof showToast === 'function') showToast('Confira os campos: use números positivos (meta de consultas sem vírgula; conversão até 100%).', 'error'); return; }
        var r = await supabaseClient.rpc('ic_painel_config_salvar', p);
        if (r.error) { if (typeof showToast === 'function') showToast(r.error.message || 'Não foi possível salvar os ajustes.', 'error'); return; }
        _ajustes = false;
        if (typeof showToast === 'function') showToast('Ajustes salvos.', 'success');
        carregar(false);
    }

    function render(g, d) {
        var h = htmlTopo(g);
        if (_ajustes) h += htmlAjustes(d);
        // Mesa do Diretor (SQL 77, ic-mesa.js): montada depois, dentro deste contêiner. Sem o módulo, mostra o painel de antes.
        if (window.ICMesa) h += '<div id="pd-mesa"></div>' + titulo('☰', 'var(--ic-primary)', 'Detalhes');
        else h += kpisAntigos(g);
        h += renderDetalhes(g, !!window.ICMesa);
        return h;
    }

    // Monta a Mesa do Diretor dentro da tela já desenhada.
    function montarMesa() {
        var el = document.getElementById('pd-mesa');
        if (!el || !window.ICMesa) return;
        var per = intervalo(_periodo);
        window.ICMesa.montar(el, { sb: supabaseClient, ini: per.ini, fim: per.fim, unidade: 'IC' });
    }

    async function carregar(silencioso) {
        var alvo = document.getElementById('painel-content');
        if (!alvo || _carregando) return;
        if (!(typeof podeVisualizar === 'function' && podeVisualizar('view-painel'))) {
            alvo.innerHTML = '<div class="pg-erro">Você não tem acesso ao Painel Geral.</div>';
            return;
        }
        _carregando = true;
        if (!silencioso) alvo.innerHTML = htmlTopo(null) + '<div class="loading-container"><div class="loading-spinner"></div></div>';
        try {
            var per = intervalo(_periodo);
            var res = await Promise.all([
                supabaseClient.rpc('ic_painel_geral', { p_inicio: per.ini, p_fim: per.fim }),
                supabaseClient.rpc('ic_painel_dono', { p_inicio: per.ini, p_fim: per.fim }),
                // Faltas por faixa de horário (SQL 66). Opcional: sem ela, o bloco não aparece.
                supabaseClient.rpc('ic_faltas_por_faixa', { p_inicio: per.ini, p_fim: per.fim })
            ]);
            var r = res[0];
            if (r.error) throw r.error;
            if (!r.data) throw new Error('resposta vazia');
            // A parte nova (SQL 65) é opcional: se falhar, o painel antigo aparece inteiro.
            if (res[1].error) console.warn('[painel] relatório do dono indisponível:', res[1].error.message);
            if (res[2].error) console.warn('[painel] faltas por faixa indisponíveis:', res[2].error.message);
            r.data._faltas_faixa = res[2].error ? null : (res[2].data || []);
            _dados = { g: r.data, d: res[1].error ? null : res[1].data };
            alvo.innerHTML = render(_dados.g, _dados.d);
        } catch (e) {
            console.error('[painel] ', e);
            if (!silencioso) alvo.innerHTML = htmlTopo(null) + '<div class="pg-erro">Não foi possível carregar o painel agora. Tente de novo em instantes.</div>';
        } finally {
            _carregando = false;
        }
    }
    window.loadPainel = function () { return carregar(false); };

    function ligarAutoAtualizacao(ativo) {
        if (_timer) { clearInterval(_timer); _timer = null; }
        if (!ativo) return;
        _timer = setInterval(function () {
            var v = document.getElementById('view-painel');
            if (!v || !v.classList.contains('active') || document.hidden || _ajustes) return;
            carregar(true);
        }, ATUALIZA_MS);
    }

    // Cliques da tela (delegados: o conteúdo é remontado a cada carga).
    document.addEventListener('click', function (ev) {
        var v = document.getElementById('view-painel');
        if (!v || !v.contains(ev.target)) return;
        var chip = ev.target.closest('[data-periodo]');
        if (chip) { _periodo = chip.getAttribute('data-periodo'); carregar(false); return; }
        if (ev.target.closest('[data-pg-atualizar]')) { carregar(false); return; }
        if (ev.target.closest('[data-pd-ajustes-salvar]')) { salvarAjustes(); return; }
        if (ev.target.closest('[data-pd-ajustes-cancelar]')) { _ajustes = false; if (_dados) { v.querySelector('#painel-content').innerHTML = render(_dados.g, _dados.d); montarMesa(); } return; }
        if (ev.target.closest('[data-pd-ajustes]')) {
            _ajustes = !_ajustes;
            if (_dados) { v.querySelector('#painel-content').innerHTML = render(_dados.g, _dados.d); montarMesa(); }
            var f = document.getElementById('pd-ajustes'); if (f) { f.scrollIntoView({ behavior: 'smooth', block: 'start' }); var c = f.querySelector('input'); if (c) c.focus({ preventScroll: true }); }
            return;
        }
        var card = ev.target.closest('[data-pg-card]');
        if (card && typeof window.openCRMDetalhe === 'function') window.openCRMDetalhe(card.getAttribute('data-pg-card'));
    });

    // Entrar na tela carrega; sair desliga a atualização automática.
    (function () {
        var orig = window.showView;
        if (typeof orig !== 'function') return;
        window.showView = function (viewId) {
            var r = orig.apply(this, arguments);
            try {
                var nav = document.getElementById('nav-painel');
                if (nav) nav.classList.toggle('active', viewId === 'view-painel');
                if (viewId === 'view-painel') { carregar(false); ligarAutoAtualizacao(true); }
                else ligarAutoAtualizacao(false);
            } catch (e) { console.error('[painel] showView:', e); }
            return r;
        };
    })();

    // ------------------------------------------------------------------ tela Usuários: quem tem o painel
    // Coluna "Painel Geral" só para quem já tem o acesso. Só Admin com acesso consegue mudar (o banco confere).
    async function colunaPainelUsuarios(container) {
        if (window._icPainelAcesso !== true || !container) return;
        var tabela = container.querySelector('table');
        if (!tabela || tabela.querySelector('[data-pg-col]')) return;
        var r = await supabaseClient.rpc('ic_painel_usuarios');
        if (r.error) { console.warn('[painel] lista de acesso:', r.error.message); return; }
        var liberados = new Set((r.data || []).map(function (x) { return String(typeof x === 'object' && x ? (x.ic_painel_usuarios || Object.values(x)[0]) : x); }));
        var podeMudar = !!(window._perfilAtualCache && window._perfilAtualCache.is_admin);

        var thAcoes = tabela.querySelector('thead tr th:last-child');
        var th = document.createElement('th');
        th.setAttribute('data-pg-col', '1');
        th.style.textAlign = 'center';
        th.textContent = 'Painel Geral';
        th.title = 'Quem pode ver o Painel Geral (visão geral do atendimento). Quem tem o acesso entra direto nele ao fazer login.';
        thAcoes.parentNode.insertBefore(th, thAcoes);

        tabela.querySelectorAll('tbody tr[data-user-row]').forEach(function (tr) {
            var id = tr.getAttribute('data-user-row');
            var ehEu = !!tr.querySelector('td:last-child') && /Você/.test(tr.querySelector('td:last-child').textContent || '');
            var marcado = liberados.has(String(id));
            var td = document.createElement('td');
            td.style.textAlign = 'center';
            var desab = !podeMudar || ehEu;
            var dica = ehEu ? 'Você não pode retirar o seu próprio acesso.' : (!podeMudar ? 'Só um Administrador com acesso ao painel pode mudar.' : (marcado ? 'Retirar o acesso ao Painel Geral' : 'Liberar o acesso ao Painel Geral'));
            td.innerHTML = '<label class="pg-acesso" title="' + esc(dica) + '"><input type="checkbox" data-pg-usuario="' + esc(id) + '"'
                + (marcado ? ' checked' : '') + (desab ? ' disabled' : '') + ' aria-label="Acesso ao Painel Geral"><span>' + (marcado ? 'Liberado' : 'Sem acesso') + '</span></label>';
            tr.insertBefore(td, tr.lastElementChild);
        });
    }

    document.addEventListener('change', async function (ev) {
        var cb = ev.target;
        if (!cb || !cb.matches || !cb.matches('input[data-pg-usuario]')) return;
        var id = cb.getAttribute('data-pg-usuario');
        var liberar = cb.checked;
        cb.disabled = true;
        var r = await supabaseClient.rpc('ic_painel_definir_acesso', { p_user_id: id, p_liberar: liberar });
        cb.disabled = false;
        var txt = cb.parentNode && cb.parentNode.querySelector('span');
        if (r.error) {
            cb.checked = !liberar;
            if (typeof showToast === 'function') showToast(r.error.message || 'Não foi possível alterar o acesso.', 'error');
            return;
        }
        if (txt) txt.textContent = liberar ? 'Liberado' : 'Sem acesso';
        if (typeof showToast === 'function') showToast(liberar ? 'Acesso ao Painel Geral liberado.' : 'Acesso ao Painel Geral retirado.', 'success');
    });

    (function () {
        var orig = window.loadUsuariosAtivos;
        if (typeof orig !== 'function') return;
        window.loadUsuariosAtivos = async function (container) {
            var r = await orig.apply(this, arguments);
            try { await colunaPainelUsuarios(container); } catch (e) { console.error('[painel] coluna usuários:', e); }
            return r;
        };
    })();

    instalarCss();
})();
