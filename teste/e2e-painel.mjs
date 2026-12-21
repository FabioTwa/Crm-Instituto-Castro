// E2E do Painel Geral (Playwright, Chromium), no MODO DEMONSTRAÇÃO LOCAL (demo/demo-local.js).
//
// O banco da demonstração não tem as tabelas mais novas (Support Clinic, reclamações etc.), então as
// três funções do painel (ic_painel_tem_acesso, ic_painel_geral, ic_painel_usuarios) são simuladas
// aqui com dados FICTÍCIOS. O SQL de verdade (supabase/sql/60_ic_painel_geral.sql) é testado no banco.
//
// Preparação: a mesma de teste/e2e-barra-celular.mjs (pasta IC_E2E_VENDOR com playwright, pglite,
// supabase-js e lucide nas versões fixadas). Execução, na raiz do repositório:
//   IC_E2E_VENDOR=/caminho/vendor node teste/e2e-painel.mjs
//   IC_E2E_PRINTS=/pasta  (opcional) grava prints.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = process.env.IC_E2E_VENDOR;
const PRINTS = process.env.IC_E2E_PRINTS || '';
// (opcional) JSON de ic_mesa gravado por teste/testar-mesa-sql.mjs: com ele a Mesa do Diretor aparece preenchida.
const MESA = process.env.IC_MESA_FIXTURE ? JSON.parse(fs.readFileSync(process.env.IC_MESA_FIXTURE, 'utf8')) : null;
if (!VENDOR) { console.log('uso: IC_E2E_VENDOR=<pasta> node teste/e2e-painel.mjs'); process.exit(2); }
const require = createRequire(path.join(VENDOR, 'package.json'));
const { chromium } = require('playwright');
const NM = path.join(VENDOR, 'node_modules');

const DEMO = {
    admin: { nome: 'Admin Teste', email: 'admin@exemplo.invalid', senha: 'senha-de-teste-admin' },
    atendente: { nome: 'Atendente Teste', email: 'atendente@exemplo.invalid', senha: 'senha-de-teste-atendente' }
};
const CONFIG_JS = 'window.IC_CONFIG = { SUPABASE_URL: "https://demo-local.supabase.co", SUPABASE_ANON_KEY: "demo", DEMO_LOCAL: '
    + JSON.stringify(DEMO) + ' };\nif (window.IC_CONFIG.DEMO_LOCAL) document.write(\'<script src="demo/demo-local.js"><\\/script>\');\n';
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.sql': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.gz': 'application/gzip' };

function servir() {
    return new Promise((ok) => {
        const srv = http.createServer((req, res) => {
            let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
            if (p === '/') p = '/index.html';
            if (p === '/config.js') { res.writeHead(200, { 'content-type': TIPOS['.js'] }); return res.end(CONFIG_JS); }
            const arq = path.join(RAIZ, path.normalize(p));
            if (!arq.startsWith(RAIZ) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) { res.writeHead(404); return res.end(); }
            res.writeHead(200, { 'content-type': TIPOS[path.extname(arq)] || 'application/octet-stream' });
            fs.createReadStream(arq).pipe(res);
        });
        srv.listen(0, '127.0.0.1', () => ok(srv));
    });
}
const CDN = [
    [/^https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\.117\.2\/(.*)$/, path.join(NM, '@supabase', 'supabase-js')],
    [/^https:\/\/unpkg\.com\/lucide@1\.52\.0\/(.*)$/, path.join(NM, 'lucide')],
    [/^https:\/\/cdn\.jsdelivr\.net\/npm\/@electric-sql\/pglite@0\.5\.8\/(.*)$/, path.join(NM, '@electric-sql', 'pglite')]
];
async function rotear(context) {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
        const url = route.request().url().split('?')[0];
        for (const [re, base] of CDN) {
            const m = re.exec(url);
            if (m) {
                const arq = path.join(base, m[1]);
                if (fs.existsSync(arq)) return route.fulfill({ status: 200, path: arq, headers: { 'content-type': TIPOS[path.extname(arq)] || 'application/octet-stream', 'access-control-allow-origin': '*' } });
                return route.fulfill({ status: 404, body: '' });
            }
        }
        if (/\.js$/.test(url)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
        return route.abort();
    });
}

let falhas = 0, total = 0;
function check(nome, cond, extra) {
    total++;
    if (!cond) falhas++;
    console.log((cond ? 'ok     ' : 'FALHOU ') + nome + (extra !== undefined && !cond ? '  -> ' + JSON.stringify(extra) : ''));
}
async function print(page, nome) {
    if (!PRINTS) return;
    fs.mkdirSync(PRINTS, { recursive: true });
    await page.screenshot({ path: path.join(PRINTS, nome + '.png'), fullPage: true });
}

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

async function entrar(page, base, quem, temPainel) {
    await page.goto(base + '/');
    await page.waitForFunction(() => document.getElementById('login-email') && typeof supabaseClient !== 'undefined', null, { timeout: 60000 });
    await page.evaluate(([tem, dados, mesa]) => {
        const orig = supabaseClient.rpc.bind(supabaseClient);
        window._pgChamadas = [];
        supabaseClient.rpc = function (nome, args) {
            if (nome === 'ic_painel_tem_acesso') return Promise.resolve({ data: tem, error: null });
            if (nome === 'ic_painel_geral') { window._pgChamadas.push(args); return Promise.resolve(tem ? { data: dados, error: null } : { data: null, error: { message: 'sem acesso ao Painel Geral' } }); }
            if (nome === 'ic_painel_usuarios') return Promise.resolve({ data: tem ? [String(window._pgMeuId || '')] : null, error: tem ? null : { message: 'sem acesso' } });
            if (nome === 'ic_painel_definir_acesso') return Promise.resolve({ data: args.p_liberar, error: null });
            if (nome === 'ic_mesa') return Promise.resolve(mesa ? { data: mesa, error: null } : { data: null, error: { message: 'ic_mesa indisponível no modo demonstração' } });
            if (nome === 'ic_guardiao_relatorio') return Promise.resolve({ data: { relatorio: null }, error: null });
            if (nome === 'ic_guardiao_lista') return Promise.resolve({ data: [], error: null });
            return orig(nome, args);
        };
    }, [temPainel, dadosFicticios(), MESA]);
    await page.fill('#login-email', DEMO[quem].email);
    await page.fill('#login-senha', DEMO[quem].senha);
    await page.click('#btn-login');
    await page.waitForFunction(() => document.getElementById('app-authenticated').style.display === 'flex'
        && document.querySelector('#view-painel.active, #view-crm.active, #view-leads.active, #view-acoes-dia.active'), null, { timeout: 90000 });
    await page.waitForTimeout(600);
}
const visivel = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0; }).catch(() => false);

async function computadorComPainel(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: PRINTS ? 2 : 1 });
    await rotear(ctx);
    const page = await ctx.newPage();
    const erros = [];
    page.on('pageerror', (e) => erros.push(String(e)));
    await entrar(page, base, 'admin', true);
    check('quem tem o painel entra direto nele', await visivel(page, '#view-painel.active'));
    check('URL da tela inicial é #/painel', (await page.evaluate(() => location.hash)) === '#/painel');
    await page.waitForSelector('#view-painel #pd-mesa .mz');
    check('menu lateral mostra "Painel Geral"', await visivel(page, '#nav-painel'));
    check('Painel Geral marcado no menu', await page.$eval('#nav-painel', (b) => b.classList.contains('active')));
    check('menu lateral tem o CRM', await visivel(page, '#nav-crm'));
    // A Mesa do Diretor (SQL 77) ocupa o topo no lugar dos 7 indicadores antigos.
    check('Mesa do Diretor desenhada no topo', await visivel(page, '#view-painel #pd-mesa .mz'));
    if (MESA) check('Mesa preenchida (consultas realizadas)', /consultas realizadas/i.test(await page.$eval('#pd-mesa', (e) => e.innerText)));
    check('sem "R$" no Painel Geral', !(await page.$eval('#view-painel', (e) => e.innerText)).includes('R$'));
    const fila = await page.$$eval('#view-painel [data-pg-card]', (bs) => bs.map((b) => b.textContent));
    check('fila do agendamento com 4 pacientes', fila.length === 4, fila);
    check('selos de espera com texto (não só cor)', /Atrasado/.test(fila[0]) && /Atenção/.test(fila[2]) && /Em dia/.test(fila[3]), fila);
    const texto = await page.$eval('#view-painel', (e) => e.textContent);
    check('mostra origem "Veio pelo número antigo"', texto.includes('Veio pelo número antigo'));
    check('mostra a Jully', texto.includes('Respostas da Jully'));
    check('mostra a agenda da clínica', texto.includes('Agenda da clínica'));
    check('WhatsApp conectado no topo', texto.includes('WhatsApp conectado'));
    const larg = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check('sem rolagem lateral no computador', larg);
    await print(page, 'painel-computador');

    // período
    await page.click('#view-painel [data-periodo="mes_passado"]');
    await page.waitForFunction(() => window._pgChamadas.length >= 2);
    const ult = await page.evaluate(() => window._pgChamadas[window._pgChamadas.length - 1]);
    check('trocar o período pede o mês passado ao banco', /^\d{4}-\d{2}-01$/.test(ult.p_inicio) && ult.p_inicio < ult.p_fim, ult);

    // clique na fila abre o card (rota #/card/<id>)
    await page.waitForSelector('#view-painel [data-pg-card]');
    await page.click('#view-painel [data-pg-card]');
    await page.waitForTimeout(500);
    check('clique na fila abre o card no CRM', (await page.evaluate(() => location.hash)).indexOf('#/card/00000000-0000-4000-8000-000000000001') === 0);

    // tela Usuários: coluna Painel Geral
    await page.evaluate(() => showView('view-usuarios'));
    await page.waitForSelector('#view-usuarios th[data-pg-col]', { timeout: 15000 });
    const caixas = await page.$$eval('#view-usuarios input[data-pg-usuario]', (cs) => cs.map((c) => ({ marcado: c.checked, desab: c.disabled })));
    check('coluna Painel Geral na tela Usuários, uma caixa por pessoa', caixas.length >= 2, caixas);
    check('a própria linha não pode ser desmarcada', caixas.some((c) => c.desab), caixas);
    const outra = page.locator('#view-usuarios input[data-pg-usuario]:not([disabled])').first();
    await outra.check();
    await page.waitForTimeout(300);
    check('liberar outra pessoa mostra "Liberado"', (await outra.locator('xpath=..').textContent()).includes('Liberado'));
    await print(page, 'usuarios-coluna-painel');

    // voltar ao painel pelo menu
    await page.click('#nav-painel');
    await page.waitForSelector('#view-painel.active #pd-mesa .mz');
    check('menu lateral volta ao painel', (await page.evaluate(() => location.hash)) === '#/painel');
    check('nenhum erro de JavaScript', erros.length === 0, erros);
    await ctx.close();
}

async function computadorSemPainel(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await rotear(ctx);
    const page = await ctx.newPage();
    await entrar(page, base, 'admin', false);
    check('admin SEM liberação entra no Pipeline', await visivel(page, '#view-crm.active'));
    check('admin SEM liberação não vê "Painel Geral" no menu', !(await visivel(page, '#nav-painel')));
    check('nem o título "Visão geral"', !(await page.$eval('#sg-visao', (g) => g.previousElementSibling.offsetParent !== null)));
    await page.evaluate(() => { location.hash = '#/painel'; });
    await page.waitForTimeout(800);
    check('link direto #/painel sem acesso volta ao Pipeline', await visivel(page, '#view-crm.active'));
    await page.evaluate(() => showView('view-usuarios'));
    await page.waitForTimeout(1500);
    check('sem acesso, a tela Usuários não ganha a coluna', (await page.$$('#view-usuarios th[data-pg-col]')).length === 0);
    await ctx.close();

    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await rotear(ctx2);
    const p2 = await ctx2.newPage();
    await entrar(p2, base, 'atendente', false);
    check('atendente sem liberação não vê o painel', !(await visivel(p2, '#nav-painel')));
    await ctx2.close();
}

async function celularComPainel(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: PRINTS ? 3 : 1, hasTouch: true, isMobile: true });
    await rotear(ctx);
    const page = await ctx.newPage();
    await entrar(page, base, 'atendente', true);
    await page.waitForSelector('#view-painel.active #pd-mesa .mz');
    const barra = await page.$$eval('#ic-barra-lista .ic-barra-item', (bs) => bs.map((b) => b.textContent.trim()));
    check('celular: Painel é o 1º item da barra', barra[0] === 'Painel', barra);
    const larg = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check('celular: sem rolagem lateral', larg);
    await print(page, 'painel-celular');
    await ctx.close();
}

const srv = await servir();
const base = 'http://127.0.0.1:' + srv.address().port;
const browser = await chromium.launch();
try {
    await computadorComPainel(browser, base);
    await computadorSemPainel(browser, base);
    await celularComPainel(browser, base);
} catch (e) {
    falhas++;
    console.log('FALHOU erro inesperado: ' + (e && e.stack || e));
} finally {
    await browser.close();
    srv.close();
}
console.log('\n' + (total - falhas) + ' de ' + total + ' verificações passaram' + (falhas ? ' (' + falhas + ' falha(s))' : ''));
process.exit(falhas ? 1 : 0);
