// IC: Mesa do Diretor e Guardião semanal (SQL 77).
//
// Um só módulo, usado nas duas telas que mostram o relatório do diretor:
//   - Central (sites/sistema/painel-administrador.html, aba "Mesa do Diretor", id dono);
//   - CRM, Painel Geral (ic-painel.js).
// Quem chama:  ICMesa.montar(elemento, { sb, ini, fim, unidade, titulo })   (todas as datas AAAA-MM-DD)
//   sb       cliente do Supabase já logado (a Central usa window.IC_SB; o CRM, supabaseClient);
//   unidade  'IC' ou 'MF' (Mais Femi mostra "sem dados até 04/01/2027").
//
// Dados: ic_mesa(inicio, fim, unidade), ic_guardiao_relatorio(), ic_guardiao_lista(), ic_guardiao_marcar()
// e a função ic-guardiao ("Gerar agora"). Tudo agregado; nenhum nome, telefone ou CPF passa por aqui.
//
// PRINCÍPIOS DA TELA
//   - A moeda é a CONSULTA (realizadas, ao alcance, que escaparam). Nenhum valor em R$: mais de 90% do
//     atendimento é por convênio e o repasse por consulta não é conhecido.
//   - Onde o banco não tem o dado, a tela diz "contando desde DD/MM" ou "aguardando dado". Nunca
//     mostra zero como se fosse número, nunca inventa causa.
//   - Tom de dono: "espaço para crescer", "consultas ao alcance".
(function () {
    'use strict';
    if (window.ICMesa) return;

    var CACHE_MS = 60 * 1000;
    var _estado = new WeakMap(); // elemento -> { chave, em, dados, guardiao, lista, aberto }

    // ------------------------------------------------------------------ utilidades
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
    function tem(v) { return v !== null && v !== undefined && v !== '' && isFinite(Number(v)); }
    function n0(v) { return Math.round(num(v)).toLocaleString('pt-BR'); }
    function n1(v) { return num(v).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 0 }); }
    function pc(v) { return tem(v) ? n1(v) + '%' : '—'; }
    function ddmm(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] : ''; }
    function ddmmaa(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '/' + m[2] + '/' + m[1].slice(2) : ''; }
    var MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    function mesRot(ym) { var m = /^(\d{4})-(\d{2})$/.exec(String(ym || '')); return m ? MESES[Number(m[2]) - 1] + '/' + m[1].slice(2) : ''; }
    function seg(v) {
        if (!tem(v)) return '—';
        v = Math.round(num(v));
        if (v < 60) return v + ' s';
        var m = Math.floor(v / 60), s = v % 60;
        if (m < 60) return m + ' min' + (s ? ' ' + s + ' s' : '');
        return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
    }
    function dataHora(iso) {
        var d = new Date(iso);
        if (isNaN(d)) return '';
        try {
            return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d).replace(',', ' às');
        } catch (e) { return ''; }
    }
    // Setas de variação. menorMelhor: tempos (cair é bom). pp: variação em pontos percentuais.
    function selo(v, rot, menorMelhor, sufixo) {
        if (v === null || v === undefined || !isFinite(Number(v))) return '<span class="mz-selo mz-flat" title="Sem base para comparar">' + esc(rot) + ': sem comparação</span>';
        v = Number(v);
        var igual = Math.abs(v) < 0.5, sobe = v > 0, bom = menorMelhor ? !sobe : sobe;
        return '<span class="mz-selo ' + (igual ? 'mz-flat' : bom ? 'mz-up' : 'mz-down') + '">' + esc(rot) + ' '
            + (igual ? 'igual' : (sobe ? '▲ ' : '▼ ') + n1(Math.abs(v)) + (sufixo || '%')) + '</span>';
    }

    // ------------------------------------------------------------------ estilos (tokens com reserva: servem à Central e ao CRM)
    var CSS = ''
        + '.mz{--mz-acc:var(--ic-accent,var(--acc,#0294AD));--mz-acc2:var(--ic-secondary,var(--acc2,#2D6298));--mz-ink:var(--ic-ink,var(--ink,#0E0E25));'
        + '--mz-mu:var(--ic-muted,var(--mu,#727586));--mz-line:#E8EAF2;--mz-card:#fff;--mz-ok:var(--ok,#4F8A2B);--mz-bad:var(--ic-danger,var(--bad,#C02B0A));--mz-wa:var(--wa,#A86A12);'
        + 'color:var(--mz-ink);font-family:Inter,system-ui,sans-serif;position:relative}'
        + '.mz *{box-sizing:border-box}.mz h2,.mz h3,.mz h4,.mz p{margin:0}'
        + '.mz .mz-sec{margin:28px 0 12px;font:800 15px/1.2 Manrope,Inter,sans-serif;display:flex;align-items:center;gap:8px}'
        + '.mz-sec small{font:500 12px Inter,sans-serif;color:var(--mz-mu)}'
        + '.mz-card{background:var(--mz-card);border:1px solid var(--mz-line);border-radius:12px;padding:18px;min-width:0}'
        + '.mz-grid{display:grid;gap:14px}.mz-g2{grid-template-columns:repeat(2,minmax(0,1fr))}.mz-g3{grid-template-columns:repeat(3,minmax(0,1fr))}'
        + '.mz-lbl{font:600 12px Inter,sans-serif;color:var(--mz-mu);text-transform:uppercase;letter-spacing:.04em}'
        + '.mz-big{font:800 44px/1.05 Manrope,Inter,sans-serif;letter-spacing:-.02em;margin:6px 0 8px}.mz-big small{font:600 14px Inter,sans-serif;color:var(--mz-mu);margin-left:6px;letter-spacing:0}'
        + '.mz-selos{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 10px}'
        + '.mz-selo{font:600 12px Inter,sans-serif;padding:3px 9px;border-radius:999px;background:#EEF0F6;color:var(--mz-mu)}'
        + '.mz-up{background:#A3CC8340;color:#2F5F14}.mz-down{background:#C02B0A14;color:#9B2208}.mz-flat{background:#EEF0F6;color:var(--mz-mu)}'
        + '.mz-nota{font-size:12.5px;color:var(--mz-mu);line-height:1.5}.mz-nota b{color:var(--mz-ink)}'
        + '.mz-desde{display:inline-block;font:600 12px Inter,sans-serif;color:var(--mz-wa);background:#B7791F1C;border-radius:999px;padding:3px 10px}'
        + '.mz-aguarda{display:inline-block;font:600 12px Inter,sans-serif;color:var(--mz-mu);background:#EEF0F6;border-radius:999px;padding:3px 10px}'
        + '.mz-ganho{background:linear-gradient(135deg,#F3FBFF,#EAF7F2);border-color:#BFE4EA}'
        + '.mz-ganho .mz-big{color:var(--mz-acc);font-size:40px}.mz-ganho .mz-fr{font:700 17px/1.45 Manrope,Inter,sans-serif}'
        + '.mz-svg{width:100%;height:auto;display:block;overflow:visible}.mz-svg text{font:11px Inter,sans-serif;fill:var(--mz-mu)}'
        + '.mz-ponto{cursor:pointer}'
        + '.mz-funil{display:flex;align-items:stretch;gap:0;padding-bottom:4px}'
        + '.mz-et{flex:1 1 0;min-width:0;border:1px solid var(--mz-line);border-radius:10px;padding:12px;background:#fff}'
        + '.mz-et b{display:block;font:800 22px/1.1 Manrope,Inter,sans-serif;margin:4px 0}.mz-et span{font-size:12px;color:var(--mz-mu)}'
        + '.mz-aresta{flex:0 0 66px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;font-size:11.5px;color:var(--mz-mu);padding:0 2px}'
        + '.mz-aresta b{font:800 15px Manrope,Inter,sans-serif;color:var(--mz-ink)}.mz-aresta i{font-style:normal;color:var(--mz-acc);font-size:18px;line-height:1}'
        + '.mz-alav{border-left:4px solid var(--mz-acc);display:flex;flex-direction:column;gap:8px}'
        + '.mz-alav h3{font:800 15px Manrope,Inter,sans-serif}.mz-alav .mz-ganhoc{font:800 22px Manrope,Inter,sans-serif;color:var(--mz-acc)}'
        + '.mz-alav .mz-ganhoc small{font:600 12px Inter,sans-serif;color:var(--mz-mu)}'
        + '.mz-barra{height:10px;border-radius:99px;background:#EEF0F6;position:relative;overflow:visible}.mz-barra i{display:block;height:100%;border-radius:99px;background:var(--mz-acc)}'
        + '.mz-barra u{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--mz-ink);text-decoration:none}'
        + '.mz-acao{font-size:13px;line-height:1.5;color:var(--mz-ink)}'
        + '.mz-ref{font:600 11px Inter,sans-serif;color:var(--mz-wa);background:#B7791F1C;border-radius:999px;padding:1px 7px;margin-left:4px;white-space:nowrap}'
        + '.mz-tab{width:100%;border-collapse:collapse;font-size:13px}.mz-tab th{font:600 11.5px Inter,sans-serif;color:var(--mz-mu);text-align:left;text-transform:uppercase;letter-spacing:.03em;padding:6px 8px;border-bottom:1px solid var(--mz-line)}'
        + '.mz-tab td{padding:8px;border-bottom:1px solid #F0F1F6}.mz-tab td.r,.mz-tab th.r{text-align:right}'
        + '.mz-lista{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}.mz-lista li{display:flex;justify-content:space-between;gap:12px;align-items:baseline;font-size:13.5px}'
        + '.mz-lista li b{font:800 17px Manrope,Inter,sans-serif;white-space:nowrap}'
        + '.mz-leitura{background:#F3FBFF;border:1px solid #CFEAF0;border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.55;margin-top:12px}'
        + '.mz-btn{font:600 13px Inter,sans-serif;border:1px solid var(--mz-line);background:#fff;color:var(--mz-ink);border-radius:8px;padding:8px 12px;cursor:pointer}'
        + '.mz-btn:hover{border-color:var(--mz-acc)}.mz-btn[disabled]{opacity:.55;cursor:default}'
        + '.mz-btn.mz-pri{background:var(--mz-acc);border-color:var(--mz-acc);color:#fff}'
        + '.mz-btn.mz-on{background:var(--mz-acc2);border-color:var(--mz-acc2);color:#fff}'
        + '.mz-g-topo{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px}'
        + '.mz-sug{border:1px solid var(--mz-line);border-radius:10px;padding:14px;margin-top:10px;background:#fff}'
        + '.mz-sug h4{font:800 15px Manrope,Inter,sans-serif;margin-bottom:4px}.mz-sug p{font-size:13.5px;line-height:1.5;margin:4px 0}'
        + '.mz-sug .mz-imp{font:800 16px Manrope,Inter,sans-serif;color:var(--mz-acc)}'
        + '.mz-meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12.5px;color:var(--mz-mu);margin-top:6px}.mz-meta b{color:var(--mz-ink)}'
        + '.mz-bts{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center}.mz-quem{font-size:12px;color:var(--mz-mu)}'
        + '.mz-sv{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin:10px 0}'
        + '.mz-sv>div{border:1px solid var(--mz-line);border-radius:10px;padding:10px 12px}.mz-sv b{display:block;font:800 20px Manrope,Inter,sans-serif}.mz-sv span{font-size:12px;color:var(--mz-mu)}'
        + '.mz-hist{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}'
        + '.mz-aviso{border:1px dashed #E3C78B;background:#FFF9EC;border-radius:10px;padding:12px 14px;font-size:13.5px;line-height:1.5}'
        + '.mz-erro{border:1px solid #F0C4BA;background:#FFF4F1;border-radius:10px;padding:14px;font-size:14px}'
        + '.mz-vazio{padding:28px;text-align:center;color:var(--mz-mu)}'
        + '.mz-tip{position:fixed;z-index:9999;pointer-events:none;background:#0E0E25;color:#fff;border-radius:8px;padding:7px 10px;font:12px/1.4 Inter,sans-serif;opacity:0;transition:opacity .08s;max-width:240px;box-shadow:0 4px 14px rgba(0,0,0,.25)}'
        + '@media(max-width:900px){.mz-g2,.mz-g3{grid-template-columns:1fr}.mz-big{font-size:36px}'
        + '.mz-funil{flex-direction:column;overflow:visible}.mz-aresta{flex:0 0 auto;flex-direction:row;gap:8px;padding:6px 0}.mz-aresta i{transform:rotate(90deg)}}';

    function injetaCss() {
        if (document.getElementById('mz-css')) return;
        var st = document.createElement('style');
        st.id = 'mz-css';
        st.textContent = CSS;
        document.head.appendChild(st);
    }

    // ------------------------------------------------------------------ dica flutuante (mouse e toque)
    var _tip = null;
    function tip() {
        if (_tip && document.body.contains(_tip)) return _tip;
        _tip = document.createElement('div');
        _tip.className = 'mz-tip';
        _tip.setAttribute('role', 'tooltip');
        document.body.appendChild(_tip);
        return _tip;
    }
    function mostraTip(ev, html) {
        var t = tip();
        t.innerHTML = html;
        t.style.opacity = 1;
        var p = ev.touches && ev.touches[0] ? ev.touches[0] : ev;
        var x = Math.min(window.innerWidth - t.offsetWidth - 8, Math.max(8, p.clientX + 12));
        var y = Math.max(8, p.clientY - t.offsetHeight - 12);
        t.style.left = x + 'px';
        t.style.top = y + 'px';
    }
    function somaTip() { if (_tip) _tip.style.opacity = 0; }
    function ligaTips(raiz) {
        raiz.addEventListener('mousemove', function (ev) {
            var el = ev.target.closest && ev.target.closest('[data-mz-tip]');
            if (el) mostraTip(ev, el.getAttribute('data-mz-tip')); else somaTip();
        });
        raiz.addEventListener('mouseleave', somaTip);
        raiz.addEventListener('touchstart', function (ev) {
            var el = ev.target.closest && ev.target.closest('[data-mz-tip]');
            if (el) { mostraTip(ev, el.getAttribute('data-mz-tip')); setTimeout(somaTip, 2500); }
        }, { passive: true });
    }

    // ------------------------------------------------------------------ gráficos (SVG)
    // Linha diária com buracos onde não há leitura (null): "sem dado" não vira zero.
    function grafLinha(serie, campo, rotulo, cor) {
        var W = 640, H = 150, P = { l: 30, r: 8, t: 10, b: 22 };
        var iw = W - P.l - P.r, ih = H - P.t - P.b, n = serie.length;
        if (!n) return '';
        var vals = serie.map(function (s) { return tem(s[campo]) ? num(s[campo]) : null; });
        var mx = Math.max.apply(null, vals.map(function (v) { return v == null ? 0 : v; }).concat([1]));
        var X = function (i) { return P.l + (n === 1 ? iw / 2 : i * iw / (n - 1)); };
        var Y = function (v) { return P.t + ih - v / mx * ih; };
        var d = '', anterior = false;
        vals.forEach(function (v, i) {
            if (v == null) { anterior = false; return; }
            d += (anterior ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1) + ' ';
            anterior = true;
        });
        var pts = vals.map(function (v, i) {
            var rot = ddmm(serie[i].dia);
            var txt = v == null ? '<b>' + rot + '</b><br>sem leitura da agenda neste dia' : '<b>' + rot + '</b><br>' + n0(v) + ' ' + rotulo;
            return '<circle class="mz-ponto" cx="' + X(i).toFixed(1) + '" cy="' + (v == null ? P.t + ih : Y(v)).toFixed(1) + '" r="' + (v == null ? 3 : 5) + '" fill="' + (v == null ? '#fff' : cor)
                + '" stroke="' + (v == null ? '#C9CCD8' : '#fff') + '" stroke-width="1.5" data-mz-tip="' + esc(txt) + '"/>';
        }).join('');
        var marc = [0, Math.floor((n - 1) / 2), n - 1].filter(function (v, i, a) { return a.indexOf(v) === i; }).map(function (i) {
            return '<text x="' + X(i).toFixed(1) + '" y="' + (H - 4) + '" text-anchor="' + (i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle') + '">' + ddmm(serie[i].dia) + '</text>';
        }).join('');
        return '<svg class="mz-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Consultas realizadas por dia, últimos 30 dias">'
            + '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + (P.t + ih) + '" y2="' + (P.t + ih) + '" stroke="#E8EAF2"/>'
            + '<text x="2" y="' + (P.t + 8) + '">' + n0(mx) + '</text><text x="2" y="' + (P.t + ih) + '">0</text>'
            + (d ? '<path d="' + d + '" fill="none" stroke="' + cor + '" stroke-width="2.2" stroke-linejoin="round"/>' : '') + pts + marc + '</svg>';
    }
    function grafBarras(itens, cor) { // itens: [{rot, v, tip}]
        var W = 640, H = 150, P = { l: 30, r: 8, t: 10, b: 22 };
        var n = itens.length;
        if (!n) return '';
        var iw = W - P.l - P.r, ih = H - P.t - P.b;
        var mx = Math.max.apply(null, itens.map(function (i) { return tem(i.v) ? num(i.v) : 0; }).concat([1]));
        var bw = Math.min(46, iw / n * 0.62);
        var barras = itens.map(function (it, i) {
            var cx = P.l + (i + 0.5) * iw / n, v = tem(it.v) ? num(it.v) : null, h = v == null ? 0 : v / mx * ih;
            return '<g class="mz-ponto" data-mz-tip="' + esc(it.tip) + '">'
                + (v == null ? '<rect x="' + (cx - bw / 2) + '" y="' + (P.t + ih - 3) + '" width="' + bw + '" height="3" fill="#D9DCE6"/>'
                    : '<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + (P.t + ih - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + Math.max(h, 1).toFixed(1) + '" rx="4" fill="' + cor + '"/>')
                + '<rect x="' + (cx - iw / n / 2).toFixed(1) + '" y="' + P.t + '" width="' + (iw / n).toFixed(1) + '" height="' + (ih + P.b) + '" fill="transparent"/>'
                + '<text x="' + cx.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle">' + esc(it.rot) + '</text></g>';
        }).join('');
        return '<svg class="mz-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img">'
            + '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + (P.t + ih) + '" y2="' + (P.t + ih) + '" stroke="#E8EAF2"/>'
            + '<text x="2" y="' + (P.t + 8) + '">' + n0(mx) + '</text>' + barras + '</svg>';
    }

    // ------------------------------------------------------------------ blocos
    function blocoNorte(m) {
        var no = m.norte || {}, desde = no.desde;
        var semDado = !tem(no.realizadas_semana);
        var h = '<div class="mz-card"><div class="mz-lbl">Consultas realizadas por semana</div>';
        if (semDado) {
            h += '<div class="mz-big">—</div><p class="mz-nota">' + (desde ? '<span class="mz-desde">contando desde ' + ddmm(desde) + '</span> ' : '<span class="mz-aguarda">aguardando a leitura da agenda</span> ')
                + 'Este número vem da agenda inteira do Support Clinic, lida todos os dias pelo robô. Ele aparece a partir da segunda leitura.</p>';
        } else {
            h += '<div class="mz-big">' + n0(no.realizadas_semana) + '<small>nos últimos 7 dias</small></div>'
                + '<div class="mz-selos">' + selo(no.var_semana_pct, 'vs semana anterior' + (tem(no.semana_anterior) ? ' (' + n0(no.semana_anterior) + ')' : ''))
                + selo(no.var_media_pct, 'vs média das 4 semanas' + (tem(no.media_4_semanas) ? ' (' + n1(no.media_4_semanas) + ')' : '')) + '</div>';
            if (desde) h += '<p class="mz-nota"><span class="mz-desde">contando desde ' + ddmm(desde) + '</span> Antes disso o robô ainda não lia a agenda; os dias sem leitura aparecem vazios nos gráficos, nunca como zero.</p>';
        }
        h += '</div>';
        var dia = no.serie_dia || [], mes = no.serie_mes || [];
        var gMes = mes.length ? grafBarras(mes.map(function (x) {
            return { rot: mesRot(x.mes), v: x.dias_com_leitura > 0 ? x.realizadas : null, tip: '<b>' + mesRot(x.mes) + '</b><br>' + (x.dias_com_leitura > 0 ? n0(x.realizadas) + ' consultas realizadas<br>' + n0(x.dias_com_leitura) + ' dias com leitura' : 'sem leitura da agenda neste mês') };
        }), 'var(--mz-acc2)') : '';
        h += '<div class="mz-card"><div class="mz-lbl">Últimos 30 dias, dia a dia</div>' + grafLinha(dia, 'realizadas', 'consultas realizadas', '#0294AD')
            + '<div class="mz-lbl" style="margin-top:14px">Mês a mês, desde o início dos dados</div>' + (gMes || '<p class="mz-nota">Ainda sem meses completos.</p>') + '</div>';
        return '<div class="mz-grid mz-g2">' + h + '</div>';
    }

    function blocoGanho(m) {
        var r = m.resumo_ganho || {};
        if (!tem(r.extras_mes)) {
            return '<div class="mz-card mz-ganho"><div class="mz-lbl">Espaço para crescer</div><p class="mz-fr" style="margin-top:8px">Ainda não há dados suficientes para calcular as consultas ao alcance.</p>'
                + '<p class="mz-nota" style="margin-top:6px">O cálculo usa as consultas realizadas dos últimos 30 dias e as taxas de cada etapa do atendimento. Aparece assim que a agenda tiver duas leituras e os contatos do período.</p></div>';
        }
        return '<div class="mz-card mz-ganho"><div class="mz-lbl">Espaço para crescer</div>'
            + '<p class="mz-fr" style="margin-top:8px">Somando as 3 maiores alavancas, o Instituto pode realizar <span class="mz-big" style="display:inline;margin:0">+' + n0(r.extras_mes) + '</span> consultas por mês'
            + (tem(r.crescimento_pct) ? ' <b>(+' + n1(r.crescimento_pct) + '%)</b>' : '') + ' com a mesma estrutura.</p>'
            + '<p class="mz-nota" style="margin-top:8px">Conta: cada alavanca age só sobre as consultas que passam por ela (resposta e conversão: as que vêm do WhatsApp; comparecimento: a agenda inteira) × (meta ÷ taxa atual − 1). O percentual é sobre as ' + n0(r.base_mes) + ' consultas realizadas nos últimos 30 dias. Uma alavanca por vez, e depois a soma das três maiores.</p></div>';
    }

    function arestaFunil(i, m) {
        var f = m.funil || [], e = f[i], a = f[i - 1];
        var taxa = null, ant = null, rot = '';
        if (i === 1) { taxa = e.taxa; ant = e.taxa_anterior; rot = 'responderam'; }
        else if (i === 2) { taxa = num(a.valor) > 0 ? num(e.valor) / num(a.valor) * 100 : null; rot = 'pediram horário'; }
        else if (i === 3) { taxa = num(a.valor) > 0 ? num(e.valor) / num(a.valor) * 100 : null; rot = 'agendaram'; }
        else if (i === 4) { taxa = e.taxa; ant = e.taxa_anterior; rot = 'compareceram'; }
        else if (i === 5) { taxa = e.taxa; ant = e.taxa_anterior; rot = 'voltaram'; }
        if (tem(taxa) && num(taxa) > 100.05) taxa = null; // etapas de fontes diferentes: não mostra taxa acima de 100%
        var tend = tem(taxa) && tem(ant) ? num(taxa) - num(ant) : null;
        var seta = tend == null ? '' : '<span class="mz-selo ' + (Math.abs(tend) < 0.5 ? 'mz-flat' : tend > 0 ? 'mz-up' : 'mz-down') + '" style="margin-top:3px" title="Variação em pontos percentuais, comparada ao período anterior">' + (Math.abs(tend) < 0.5 ? 'igual' : (tend > 0 ? '▲ ' : '▼ ') + n1(Math.abs(tend)) + ' pp') + '</span>';
        return '<div class="mz-aresta"><i aria-hidden="true">→</i><b>' + pc(taxa) + '</b><span>' + rot + '</span>' + seta + '</div>';
    }

    function blocoArvore(m) {
        var f = m.funil || [], desdeReal = (m.historico || {}).realizadas_desde;
        var h = '<h2 class="mz-sec">Árvore de crescimento <small>do primeiro contato à consulta, com a taxa de cada passo</small></h2><div class="mz-card"><div class="mz-funil">';
        f.forEach(function (e, i) {
            if (i > 0) h += arestaFunil(i, m);
            var semDado = e.id === 'compareceram' && !tem(e.valor);
            h += '<div class="mz-et"><span>' + esc(e.nome) + '</span><b>' + (semDado ? '—' : n0(e.valor)) + '</b>'
                + (semDado ? '<span class="mz-desde">' + (desdeReal ? 'contando desde ' + ddmm(desdeReal) : 'aguardando dado') + '</span>'
                    : '<span>antes: ' + (tem(e.anterior) ? n0(e.anterior) : '—') + '</span>')
                + (e.meta != null && tem(e.taxa) ? '<span style="display:block;margin-top:4px">meta ' + n1(e.meta) + '%' + (e.meta_referencia ? ' <em class="mz-ref">referência</em>' : '') + '</span>' : '') + '</div>';
        });
        h += '</div><p class="mz-nota" style="margin-top:10px">Cada seta mostra quantos passam de uma etapa para a seguinte. “Compareceram” usa a agenda inteira da clínica; as etapas antes dela contam só quem passou pelo WhatsApp, por isso a taxa de uma para outra só aparece quando faz sentido (até 100%).</p></div>';
        // tempo de resposta
        var rp = m.resposta || {};
        h += '<div class="mz-grid mz-g2" style="margin-top:14px"><div class="mz-card"><div class="mz-lbl">Tempo até a primeira resposta</div>'
            + '<div class="mz-big">' + seg(rp.mediana_seg) + '<small>mediana</small></div>'
            + '<ul class="mz-lista"><li><span>Horário comercial</span><b>' + seg(rp.mediana_comercial_seg) + '</b></li>'
            + '<li><span>Fora do horário (noite e fim de semana)</span><b>' + seg(rp.mediana_fora_seg) + '</b></li>'
            + '<li><span>Respondidos em até 1 min, comercial</span><b>' + pc(rp.pct_60s_comercial) + '</b></li>'
            + '<li><span>Respondidos em até 1 min, fora do horário</span><b>' + pc(rp.pct_60s_fora) + '</b></li></ul>'
            + '<p class="mz-nota" style="margin-top:8px">Meta de ' + (rp.meta_seg || 60) + ' s <em class="mz-ref">referência</em>' + (tem(rp.mediana_anterior_seg) ? ' · período anterior: ' + seg(rp.mediana_anterior_seg) : '') + '</p></div>';
        h += '<div class="mz-card"><div class="mz-lbl">Como ler esta árvore</div><p class="mz-nota" style="margin-top:8px;font-size:13.5px">Cada alavanca abaixo é um passo da árvore. O ganho em consultas por mês mostra o quanto o Instituto realizaria a mais se aquele passo chegasse à meta, sem mexer nos outros. As metas marcadas <em class="mz-ref">referência</em> são um ponto de partida; a clínica define as dela em Ajustes.</p></div></div>';
        return h;
    }

    function blocoAlavancas(m) {
        var l = m.alavancas || [];
        if (!l.length) return '';
        var h = '<h2 class="mz-sec">Espaço para crescer <small>alavancas em ordem de ganho, em consultas por mês</small></h2><div class="mz-grid mz-g3">';
        l.forEach(function (a) {
            var tm = tem(a.taxa_atual), tmeta = tem(a.meta);
            var largura = tm && tmeta ? Math.min(100, num(a.taxa_atual) / num(a.meta) * 100) : (tm ? Math.min(100, num(a.taxa_atual)) : 0);
            h += '<div class="mz-card mz-alav"><h3>' + esc(a.nome) + '</h3>'
                + '<div class="mz-barra" aria-hidden="true"><i style="width:' + largura.toFixed(1) + '%"></i></div>'
                + '<div class="mz-nota">Hoje <b>' + pc(a.taxa_atual) + '</b>' + (tmeta ? ' · meta <b>' + n1(a.meta) + '%</b>' + (a.meta_referencia ? '<em class="mz-ref">referência</em>' : '') : ' · meta ainda não definida')
                + (tem(a.distancia_pp) && num(a.distancia_pp) > 0 ? ' · faltam <b>' + n1(a.distancia_pp) + ' pontos</b>' : '') + '</div>';
            if (tem(a.extras_mes)) {
                h += '<div class="mz-ganhoc">+' + n0(a.extras_mes) + ' <small>consultas por mês' + (tem(a.crescimento_pct) ? ' (+' + n1(a.crescimento_pct) + '%)' : '') + '</small></div>'
                    + (a.base_descricao && tem(a.base_mes) ? '<div class="mz-nota">sobre ' + n0(a.base_mes) + ' ' + esc(a.base_descricao) + '</div>' : '');
            } else if (tm && tmeta && num(a.taxa_atual) >= num(a.meta)) {
                h += '<div class="mz-selo mz-up" style="align-self:flex-start">Meta batida</div>';
            } else {
                h += '<div class="mz-aguarda" style="align-self:flex-start">aguardando dado</div>';
            }
            h += '<p class="mz-acao">' + esc(a.acao) + '</p></div>';
        });
        return h + '</div>';
    }

    function blocoConvenio(m) {
        var c = m.convenio || {};
        var h = '<h2 class="mz-sec">Convênio × particular <small>em consultas, sem valores</small></h2><div class="mz-card">';
        if (!c.desde || !num(c.total_agendados)) {
            h += '<p><span class="mz-desde">contando desde a primeira exportação do totem</span></p><p class="mz-nota" style="margin-top:8px">A agenda por convênio vem da exportação do totem, que começou a guardar histórico há pouco. Os números aparecem aqui assim que houver dias com exportação dentro do período escolhido.</p>';
        } else {
            var g = c.grupos || [], tot = num(c.total_agendados);
            h += '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px"><span class="mz-desde">contando desde ' + ddmm(c.desde) + '</span><span class="mz-nota">' + n0(tot) + ' consultas agendadas no período</span></div>';
            h += '<table class="mz-tab"><thead><tr><th>Grupo</th><th class="r">Consultas</th><th class="r">% do volume</th><th class="r">Taxa de falta</th></tr></thead><tbody>'
                + g.map(function (x) { return '<tr><td>' + esc(x.grupo) + '</td><td class="r">' + n0(x.agendados) + '</td><td class="r">' + pc(x.pct_volume) + '</td><td class="r">' + pc(x.pct_falta) + '</td></tr>'; }).join('') + '</tbody></table>';
            var top = c.top || [];
            if (top.length) {
                h += '<div class="mz-lbl" style="margin:14px 0 4px">Os 5 convênios com mais consultas</div><table class="mz-tab"><thead><tr><th>Convênio</th><th class="r">Consultas</th><th class="r">% do volume</th><th class="r">Taxa de falta</th></tr></thead><tbody>'
                    + top.map(function (x) { return '<tr><td>' + esc(x.convenio) + '</td><td class="r">' + n0(x.agendados) + '</td><td class="r">' + pc(x.pct_volume) + '</td><td class="r">' + pc(x.pct_falta) + '</td></tr>'; }).join('') + '</tbody></table>';
            }
            h += '<div class="mz-leitura"><b>Leitura do dono.</b> ' + esc(leituraConvenio(g, top, tot)) + '</div>';
        }
        var fal = c.faltam || [];
        if (fal.length) h += '<div style="margin-top:14px"><div class="mz-lbl">Aguardando dado</div><ul class="mz-lista" style="margin-top:6px">' + fal.map(function (t) { return '<li><span class="mz-nota">' + esc(t) + '</span></li>'; }).join('') + '</ul></div>';
        return h + '</div>';
    }
    // Texto gerado só dos números do bloco; sem causa afirmada.
    function leituraConvenio(g, top, tot) {
        var part = g.filter(function (x) { return x.grupo === 'Particular'; })[0], conv = g.filter(function (x) { return x.grupo === 'Convênios'; })[0];
        var t = [];
        if (conv && tem(conv.pct_volume)) t.push('Convênios são ' + n1(conv.pct_volume) + '% das consultas do período' + (part && tem(part.pct_volume) ? ' e o particular, ' + n1(part.pct_volume) + '%.' : '.'));
        if (part && conv && tem(part.pct_falta) && tem(conv.pct_falta)) {
            var d = num(part.pct_falta) - num(conv.pct_falta);
            t.push('A falta é de ' + n1(part.pct_falta) + '% no particular e ' + n1(conv.pct_falta) + '% nos convênios' + (Math.abs(d) >= 1 ? ' (' + n1(Math.abs(d)) + ' pontos ' + (d > 0 ? 'a mais no particular' : 'a mais nos convênios') + ').' : ', praticamente igual.'));
        }
        if (top.length && tem(top[0].pct_volume)) t.push(top[0].convenio + ' é o convênio com mais consultas (' + n1(top[0].pct_volume) + '% do total).');
        if (tot < 30) t.push('A base ainda é pequena (' + n0(tot) + ' consultas): leia como indício, não como regra.');
        t.push('Esta leitura descreve os números; ela não afirma a causa.');
        return t.join(' ');
    }

    function blocoCapacidade(m) {
        var e = m.escaparam_semana || {}, al = m.alertas || {}, cap = m.capacidade || {};
        var h = '<h2 class="mz-sec">Capacidade e controle</h2><div class="mz-grid mz-g3">';
        h += '<div class="mz-card"><div class="mz-lbl">Ocupação da agenda</div>'
            + (tem(cap.ocupacao_pct) ? '<div class="mz-big">' + n0(cap.ocupacao_pct) + '%</div>'
                : '<div class="mz-big">—</div><p class="mz-nota">Começa a contar quando os horários livres estiverem ligados no Support Clinic.</p><p style="margin-top:8px"><span class="mz-aguarda">aguardando dado</span></p>') + '</div>';
        var linhas = [['Faltas na semana', e.faltas, 'consultas que não aconteceram'], ['Cancelamentos na semana', e.cancelamentos, 'cancelados ou desmarcados'],
            ['Contatos sem resposta', e.sem_resposta, 'chegaram na semana e ninguém respondeu'], ['Pedidos de horário parados há mais de 24 h', e.pedidos_parados_24h, 'agora'],
            ['Retornos vencidos sem marcar', e.retornos_vencidos, 'passaram de 32 dias da última consulta']];
        h += '<div class="mz-card" style="grid-column:span 1"><div class="mz-lbl">Consultas que escaparam na semana</div><ul class="mz-lista" style="margin-top:10px">'
            + linhas.map(function (x) { return '<li><span>' + esc(x[0]) + '<br><span class="mz-nota">' + esc(x[2]) + '</span></span><b>' + (tem(x[1]) ? n0(x[1]) : '—') + '</b></li>'; }).join('') + '</ul></div>';
        h += '<div class="mz-card"><div class="mz-lbl">Alertas</div><ul class="mz-lista" style="margin-top:10px">'
            + [['Reclamações de pacientes', al.reclamacoes], ['Urgências passadas à equipe', al.urgencias], ['Passagens para a equipe em aberto', al.passagens_abertas]].map(function (x) {
                return '<li><span>' + esc(x[0]) + '</span><b>' + (tem(x[1]) ? n0(x[1]) : '—') + '</b></li>';
            }).join('') + '</ul><p class="mz-nota" style="margin-top:10px">Reclamações e urgências do período escolhido; passagens em aberto, agora.</p></div></div>';
        return h;
    }

    // ------------------------------------------------------------------ Guardião
    var STATUS_ROT = { vamos_fazer: 'Vamos fazer', ja_fazemos: 'Já fazemos', agora_nao: 'Agora não' };

    function htmlSugestao(s, i, marc, podeMarcar) {
        var mk = marc && marc[String(i)];
        var h = '<div class="mz-sug"><h4>' + (i + 1) + '. ' + esc(s.titulo) + '</h4>'
            + '<div class="mz-imp">+' + n1(s.impacto_consultas_mes) + ' consultas por mês <span class="mz-nota">(+' + n1(s.impacto_pct) + '%)</span></div>'
            + '<p>' + esc(s.acao) + '</p><p class="mz-nota"><b>Por quê:</b> ' + esc(s.porque) + '</p><p class="mz-nota"><b>A conta:</b> ' + esc(s.conta) + '</p>'
            + '<div class="mz-meta"><span>Quem faz: <b>' + esc(s.responsavel) + '</b></span><span>Prazo: <b>' + esc(s.prazo) + '</b></span><span>Como medir: <b>' + esc(s.como_medir) + '</b></span></div>'
            + '<div class="mz-bts" data-mz-sug="' + i + '">';
        ['vamos_fazer', 'ja_fazemos', 'agora_nao'].forEach(function (k) {
            h += '<button type="button" class="mz-btn' + (mk && mk.status === k ? ' mz-on' : '') + '" data-mz-marcar="' + k + '"' + (podeMarcar ? '' : ' disabled') + '>' + STATUS_ROT[k] + '</button>';
        });
        if (mk) h += '<span class="mz-quem">' + esc(STATUS_ROT[mk.status] || '') + (mk.por ? ' · ' + esc(mk.por) : '') + (mk.em ? ' · ' + esc(dataHora(mk.em)) : '') + '</span>';
        return h + '</div></div>';
    }

    function htmlRelatorio(rel, podeMarcar) {
        var c = rel.conteudo || {};
        var h = '<p style="font-size:15px;line-height:1.6;margin:8px 0 12px">' + esc(c.resumo) + '</p>';
        if ((c.sinais_vitais || []).length) h += '<div class="mz-lbl">Sinais vitais</div><div class="mz-sv">' + c.sinais_vitais.map(function (v) {
            return '<div><span>' + esc(v.indicador) + '</span><b>' + esc(v.valor) + '</b>' + (v.variacao ? '<span>' + esc(v.variacao) + '</span><br>' : '') + '<span>' + esc(v.leitura) + '</span></div>';
        }).join('') + '</div>';
        if ((c.o_que_melhorou || []).length) h += '<div class="mz-lbl" style="margin-top:6px">O que melhorou</div><ul class="mz-lista" style="margin:6px 0 10px">' + c.o_que_melhorou.map(function (t) { return '<li><span>✓ ' + esc(t) + '</span></li>'; }).join('') + '</ul>';
        if ((c.sugestoes || []).length) h += '<div class="mz-lbl" style="margin-top:10px">Sugestões, em ordem de impacto</div>' + c.sugestoes.map(function (s, i) { return htmlSugestao(s, i, rel.marcacoes, podeMarcar); }).join('');
        else h += '<p class="mz-nota" style="margin-top:10px">Nesta semana o Guardião não encontrou sugestão que os números sustentem.</p>';
        if ((c.acompanhamento_semana_anterior || []).length) h += '<div class="mz-lbl" style="margin-top:14px">O que combinamos na semana anterior</div><ul class="mz-lista" style="margin-top:6px">'
            + c.acompanhamento_semana_anterior.map(function (a) { return '<li><span>' + esc(a.sugestao) + (a.efeito ? '<br><span class="mz-nota">' + esc(a.efeito) + '</span>' : '') + '</span><b style="font-size:13px">' + esc(a.status) + '</b></li>'; }).join('') + '</ul>';
        if ((c.dados_que_faltam || []).length) h += '<div class="mz-lbl" style="margin-top:14px">Dados que ainda faltam</div><ul class="mz-lista" style="margin-top:6px">' + c.dados_que_faltam.map(function (t) { return '<li><span class="mz-nota">' + esc(t) + '</span></li>'; }).join('') + '</ul>';
        return h;
    }

    function blocoGuardiao(st) {
        var g = st.guardiao, lista = st.lista || [], pode = st.podeGerar && st.temPainel;
        var h = '<h2 class="mz-sec">Guardião da semana <small>conselheiro automático, toda segunda-feira às 7 h</small></h2><div class="mz-card" id="mz-guardiao">';
        if (!g) {
            return h + '<p class="mz-nota">O Guardião não está disponível agora. Confira se o SQL 77 foi aplicado.</p></div>';
        }
        h += '<div class="mz-g-topo"><div>';
        if (g.relatorio) h += '<div class="mz-lbl">Semana de ' + ddmm(g.relatorio.semana_inicio) + ' a ' + ddmm(g.relatorio.semana_fim) + '</div><div class="mz-nota">Gerado em ' + esc(dataHora(g.relatorio.gerado_em)) + '</div>';
        else h += '<div class="mz-lbl">Nenhum relatório ainda</div>';
        h += '</div><div class="mz-bts">'
            + (g.relatorio ? '<button type="button" class="mz-btn" data-mz-pdf>Baixar em PDF</button>' : '')
            + (pode ? '<button type="button" class="mz-btn mz-pri" data-mz-gerar' + (st.gerando ? ' disabled' : '') + '>' + (st.gerando ? 'Gerando… (até 2 min)' : 'Gerar agora') + '</button>' : '') + '</div></div>';
        if (st.msgGuardiao) h += '<div class="mz-aviso" role="status" style="margin-bottom:10px">' + esc(st.msgGuardiao) + '</div>';
        if (g.falhou && !g.semana_gerada) h += '<div class="mz-aviso" style="margin-bottom:10px">O relatório desta semana não foi gerado.' + (pode ? ' Use “Gerar agora” para tentar de novo.' : '') + '</div>';
        if (g.relatorio) h += htmlRelatorio(g.relatorio, true);
        else h += '<p class="mz-nota">O primeiro relatório sai na próxima segunda-feira, ou agora, em “Gerar agora”. Ele só lê números agregados: nenhum nome, telefone ou conversa.</p>';
        if (lista.length > 1) {
            h += '<div class="mz-lbl" style="margin-top:16px">Histórico por semana</div><div class="mz-hist">' + lista.map(function (x) {
                var ativo = g.relatorio && g.relatorio.id === x.id;
                return '<button type="button" class="mz-btn' + (ativo ? ' mz-on' : '') + '" data-mz-hist="' + esc(x.id) + '" title="' + esc(x.resumo || '') + '">' + ddmm(x.semana_inicio) + ' a ' + ddmm(x.semana_fim) + '</button>';
            }).join('') + '</div>';
        }
        return h + '</div>';
    }

    // ------------------------------------------------------------------ montagem
    function htmlMesa(st) {
        var m = st.dados, h = '';
        if (st.unidade === 'MF' || (m && m.sem_dados)) {
            var d = (m && m.desde) || '2027-01-04';
            return '<div class="mz-card"><h3 style="font:800 17px Manrope,Inter,sans-serif">Mais Femi ainda sem dados</h3><p class="mz-nota" style="margin-top:6px;font-size:14px">A Mais Femi começa a agendar em ' + ddmmaa(d).slice(0, 5) + '/' + d.slice(0, 4) + '. Os números aparecem aqui a partir daí.</p></div>';
        }
        if (!m) return '<div class="mz-erro">' + (st.erro === 'sem_acesso' ? 'Você não tem acesso à Mesa do Diretor. Peça a liberação a um administrador.' : 'Não foi possível carregar a Mesa do Diretor agora. Tente de novo em instantes.') + '</div>';
        var p = m.periodo || {};
        h += '<p class="mz-nota" style="margin-bottom:12px">Período: ' + ddmm(p.inicio) + ' a ' + ddmm(p.fim) + ' · comparado a ' + ddmm((m.periodo_anterior || {}).inicio) + ' a ' + ddmm((m.periodo_anterior || {}).fim)
            + ' · histórico da Mesa desde ' + (ddmm((m.historico || {}).inicio_dados) || '—') + '</p>';
        if (st.nota) h += '<p class="mz-nota" style="margin:-6px 0 12px">' + esc(st.nota) + '</p>';
        h += blocoNorte(m) + '<div style="height:14px"></div>' + blocoGanho(m) + blocoArvore(m) + blocoAlavancas(m) + blocoConvenio(m) + blocoCapacidade(m) + blocoGuardiao(st);
        return h;
    }

    function pinta(el) {
        var st = _estado.get(el);
        if (!st) return;
        var y = window.scrollY;
        el.innerHTML = '<div class="mz">' + htmlMesa(st) + '</div>';
        if (st.preservaScroll) window.scrollTo(0, y);
    }

    async function carregar(el, st) {
        var sb = st.sb;
        if (st.unidade === 'MF') { st.dados = { sem_dados: true, desde: '2027-01-04' }; st.guardiao = null; st.lista = []; return; }
        var r = await Promise.all([
            sb.rpc('ic_mesa', { p_inicio: st.ini, p_fim: st.fim, p_unidade: 'IC' }),
            sb.rpc('ic_guardiao_relatorio'),
            sb.rpc('ic_guardiao_lista', { p_limite: 12 }),
            // "Gerar agora" custa uma chamada à IA: só para quem tem o Painel Geral (a função ic-guardiao confere de novo).
            sb.rpc('ic_painel_tem_acesso')
        ]);
        st.temPainel = !r[3].error && r[3].data === true;
        if (r[0].error) { console.warn('[mesa] ic_mesa:', r[0].error.message); st.dados = null; st.erro = /sem acesso|42501|permission/i.test(String(r[0].error.message) + String(r[0].error.code)) ? 'sem_acesso' : 'falha'; } else { st.dados = r[0].data; st.erro = null; }
        if (r[1].error) console.warn('[mesa] guardião:', r[1].error.message);
        st.guardiao = r[1].error ? null : r[1].data;
        st.lista = r[2].error ? [] : (r[2].data || []);
    }

    // Abre (ou atualiza) a Mesa dentro de `el`. Repetir a chamada com o mesmo período, dentro de 1 minuto,
    // não refaz nada (a Central redesenha a tela várias vezes).
    async function montar(el, opts) {
        if (!el || !opts || !opts.sb) return;
        injetaCss();
        var chave = [opts.ini, opts.fim, opts.unidade || 'IC', opts.nota || ''].join('|');
        var st = _estado.get(el);
        if (st && st.chave === chave && Date.now() - st.em < CACHE_MS && el.firstChild) return;
        if (st && st.carregando && st.chave === chave) return;
        if (!st) { st = { aberto: false }; _estado.set(el, st); ligar(el); }
        st.sb = opts.sb; st.ini = opts.ini; st.fim = opts.fim; st.unidade = opts.unidade || 'IC'; st.chave = chave;
        st.nota = opts.nota || ''; st.podeGerar = opts.podeGerar !== false; st.titulo = opts.titulo || 'Mesa do Diretor';
        if (!el.firstChild) el.innerHTML = '<div class="mz"><div class="mz-vazio">Carregando a Mesa do Diretor…</div></div>';
        st.carregando = true;
        try { await carregar(el, st); } catch (e) { console.error('[mesa]', e); st.dados = null; }
        st.carregando = false; st.em = Date.now();
        pinta(el);
    }

    // ------------------------------------------------------------------ cliques (delegados, uma vez por elemento)
    function ligar(el) {
        ligaTips(el);
        el.addEventListener('click', async function (ev) {
            var st = _estado.get(el);
            if (!st) return;
            var b;
            if ((b = ev.target.closest('[data-mz-marcar]'))) {
                var cx = b.closest('[data-mz-sug]'), idx = cx ? Number(cx.getAttribute('data-mz-sug')) : -1;
                if (!st.guardiao || !st.guardiao.relatorio || idx < 0) return;
                var rid = st.guardiao.relatorio.id, status = b.getAttribute('data-mz-marcar');
                b.disabled = true;
                var r = await st.sb.rpc('ic_guardiao_marcar', { p_relatorio: rid, p_indice: idx, p_status: status });
                if (r.error) { st.msgGuardiao = 'Não foi possível salvar a marcação agora.'; console.warn('[mesa] marcar:', r.error.message); }
                else { st.msgGuardiao = ''; st.guardiao.relatorio.marcacoes = st.guardiao.relatorio.marcacoes || {}; st.guardiao.relatorio.marcacoes[String(idx)] = { status: status, por: r.data && r.data.por, em: new Date().toISOString() }; }
                st.preservaScroll = true; pinta(el); st.preservaScroll = false;
                return;
            }
            if ((b = ev.target.closest('[data-mz-hist]'))) {
                var rr = await st.sb.rpc('ic_guardiao_relatorio', { p_id: b.getAttribute('data-mz-hist') });
                if (!rr.error && rr.data) { st.guardiao = rr.data; st.msgGuardiao = ''; st.preservaScroll = true; pinta(el); st.preservaScroll = false; }
                return;
            }
            if (ev.target.closest('[data-mz-pdf]')) { imprimir(st); return; }
            if (ev.target.closest('[data-mz-gerar]')) { gerar(el, st); }
        });
    }

    async function gerar(el, st) {
        if (st.gerando) return;
        st.gerando = true; st.msgGuardiao = 'Gerando o relatório. Pode levar até 2 minutos; a tela atualiza sozinha.';
        st.preservaScroll = true; pinta(el);
        try {
            var r = await st.sb.functions.invoke('ic-guardiao', { body: { acao: 'gerar', origem: 'manual' } });
            var d = r.data || {};
            if (r.error || d.ok === false) {
                st.msgGuardiao = 'Não foi possível gerar o relatório agora' + (d.erro ? ' (' + String(d.erro).slice(0, 60) + ')' : '') + '. Tente de novo em alguns minutos.';
            } else if (d.ignorado === 'em_andamento') {
                st.msgGuardiao = 'Já existe um relatório sendo gerado. Aguarde alguns minutos.';
            } else {
                st.msgGuardiao = 'Relatório gerado.';
            }
            var g = await st.sb.rpc('ic_guardiao_relatorio'), l = await st.sb.rpc('ic_guardiao_lista', { p_limite: 12 });
            if (!g.error) st.guardiao = g.data;
            if (!l.error) st.lista = l.data || [];
        } catch (e) {
            console.error('[mesa] gerar:', e);
            st.msgGuardiao = 'Não foi possível gerar o relatório agora. Tente de novo em alguns minutos.';
        }
        st.gerando = false;
        pinta(el); st.preservaScroll = false;
    }

    // "Baixar em PDF": abre só o relatório numa janela e chama a impressão do navegador (Salvar como PDF).
    function imprimir(st) {
        var g = st.guardiao && st.guardiao.relatorio;
        if (!g) return;
        var w = window.open('', '_blank');
        if (!w) { st.msgGuardiao = 'O navegador bloqueou a janela. Libere pop-ups para esta página e tente de novo.'; return; }
        var css = CSS + 'body{margin:24px;font-family:Inter,system-ui,sans-serif}.mz-bts button{display:none}.mz-bts .mz-quem{display:inline}@media print{.mz-sug{break-inside:avoid}}';
        w.document.write('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Guardião · semana de ' + esc(ddmm(g.semana_inicio)) + ' a ' + esc(ddmm(g.semana_fim)) + '</title><style>' + css + '</style></head><body><div class="mz">'
            + '<h1 style="font:800 22px Manrope,Inter,sans-serif;margin:0 0 4px">Guardião do Instituto Castro</h1><p class="mz-nota">Semana de ' + esc(ddmm(g.semana_inicio)) + ' a ' + esc(ddmm(g.semana_fim)) + ' · gerado em ' + esc(dataHora(g.gerado_em)) + '</p>'
            + htmlRelatorio(g, false).replace(/<button[^>]*data-mz-marcar[^>]*>[^<]*<\/button>/g, '') + '</div></body></html>');
        w.document.close();
        w.focus();
        setTimeout(function () { try { w.print(); } catch (e) { /* o usuário imprime pelo menu */ } }, 400);
    }

    window.ICMesa = { montar: montar };
})();
