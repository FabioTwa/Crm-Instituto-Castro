// E2E das prévias de Gestão (#/gestao) e Totem (#/totem) (Playwright, Chromium), no MODO
// DEMONSTRAÇÃO LOCAL (demo/demo-local.js). O acesso é o mesmo do Painel Geral (por pessoa), então
// ic_painel_tem_acesso é simulada aqui. O servidor local aplica os MESMOS cabeçalhos do vercel.json
// (X-Frame-Options e CSP), para provar que o iframe abre só dentro do próprio CRM.
//
// Preparação: a mesma de teste/e2e-barra-celular.mjs (pasta IC_E2E_VENDOR com playwright, pglite,
// supabase-js e lucide nas versões fixadas). Execução, na raiz do repositório:
//   IC_E2E_VENDOR=/caminho/vendor node teste/e2e-previas.mjs
//   IC_E2E_PRINTS=/pasta  (opcional) grava prints.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = process.env.IC_E2E_VENDOR;
const PRINTS = process.env.IC_E2E_PRINTS || '';
if (!VENDOR) { console.log('uso: IC_E2E_VENDOR=<pasta> node teste/e2e-previas.mjs'); process.exit(2); }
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

// Cabeçalhos do vercel.json para o caminho pedido (a última regra que casa vence, como na Vercel).
const VERCEL = JSON.parse(fs.readFileSync(path.join(RAIZ, 'vercel.json'), 'utf8'));
function cabecalhos(p) {
    const h = {};
    for (const regra of VERCEL.headers) {
        const re = new RegExp('^' + regra.source + '$');
        if (re.test(p)) regra.headers.forEach((x) => { h[x.key] = x.value; });
    }
    return h;
}

function servir() {
    return new Promise((ok) => {
        const srv = http.createServer((req, res) => {
            let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
            if (p === '/') p = '/index.html';
            if (p === '/config.js') { res.writeHead(200, { 'content-type': TIPOS['.js'] }); return res.end(CONFIG_JS); }
            const arq = path.join(RAIZ, path.normalize(p));
            if (!arq.startsWith(RAIZ) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) { res.writeHead(404); return res.end(); }
            // O modo demonstração local precisa de scripts/wasm de fora do padrão do site publicado:
            // os cabeçalhos de segurança só são aplicados ao index.html e às prévias, que é o que se testa.
            const h = (p === '/index.html' || p.startsWith('/previas/')) ? cabecalhos(p) : {};
            if (p === '/index.html') delete h['Content-Security-Policy'];
            res.writeHead(200, Object.assign(h, { 'content-type': TIPOS[path.extname(arq)] || 'application/octet-stream' }));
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
    await page.screenshot({ path: path.join(PRINTS, nome + '.png') });
}

async function entrar(page, base, quem, temPainel, hash) {
    await page.goto(base + '/' + (hash || ''));
    await page.waitForFunction(() => document.getElementById('login-email') && typeof supabaseClient !== 'undefined', null, { timeout: 60000 });
    await page.evaluate((tem) => {
        const orig = supabaseClient.rpc.bind(supabaseClient);
        supabaseClient.rpc = function (nome, args) {
            if (nome === 'ic_painel_tem_acesso') return Promise.resolve({ data: tem, error: null });
            if (nome === 'ic_painel_geral') return Promise.resolve({ data: null, error: { message: 'fora deste teste' } });
            return orig(nome, args);
        };
    }, temPainel);
    await page.fill('#login-email', DEMO[quem].email);
    await page.fill('#login-senha', DEMO[quem].senha);
    await page.click('#btn-login');
    await page.waitForFunction(() => document.getElementById('app-authenticated').style.display === 'flex'
        && document.querySelector('.main-content .view.active'), null, { timeout: 90000 });
    await page.waitForTimeout(800);
}
const visivel = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0; }).catch(() => false);
async function quadro(page, viewId) {
    const el = await page.waitForSelector('#' + viewId + ' iframe', { timeout: 15000 });
    const f = await el.contentFrame();
    await f.waitForLoadState('domcontentloaded');
    return f;
}

async function computadorComAcesso(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: PRINTS ? 2 : 1 });
    await rotear(ctx);
    const page = await ctx.newPage();
    const erros = [];
    page.on('pageerror', (e) => erros.push(String(e)));
    await entrar(page, base, 'admin', true);
    check('menu lateral mostra "Gestão (prévia)"', await visivel(page, '#nav-gestao'));
    check('menu lateral mostra "Totem (prévia)"', await visivel(page, '#nav-totem'));

    await page.click('#nav-gestao');
    await page.waitForSelector('#view-gestao.active');
    check('rota #/gestao', (await page.evaluate(() => location.hash)) === '#/gestao');
    check('Gestão marcada no menu', await page.$eval('#nav-gestao', (b) => b.classList.contains('active')));
    const fg = await quadro(page, 'view-gestao');
    await fg.waitForSelector('#view h1, #view h2', { timeout: 15000 });
    const tg = await fg.evaluate(() => document.body.innerText);
    check('protótipo da gestão abre dentro do CRM', /Agenda|Recepção/.test(tg), tg.slice(0, 200));
    check('aviso de dados fictícios', /fictícios/.test(tg));
    const isolado = await fg.evaluate(() => { try { return !window.parent.supabaseClient; } catch (e) { return true; } });
    check('iframe isolado: não enxerga a sessão do CRM', isolado);
    await fg.evaluate(() => { location.hash = '#/recepcao'; });
    await page.waitForTimeout(600);
    check('navegar dentro da prévia não muda a rota do CRM', (await page.evaluate(() => location.hash)) === '#/gestao');
    await fg.evaluate(() => { location.hash = '#/inicio'; });
    await page.waitForTimeout(800);
    await print(page, 'gestao-computador');

    await page.click('#nav-totem');
    await page.waitForSelector('#view-totem.active');
    check('rota #/totem', (await page.evaluate(() => location.hash)) === '#/totem');
    const ft = await quadro(page, 'view-totem');
    await page.waitForTimeout(800);
    const tt = await ft.evaluate(() => document.body.innerText);
    check('totem abre dentro do CRM', /bem-vindo/i.test(tt), tt.slice(0, 200));
    await print(page, 'totem-computador');
    check('nenhum erro de JavaScript', erros.length === 0, erros);

    // (Link direto com login, como no F5, é testado no celular abaixo: entrar já em #/totem.)

    // O arquivo da prévia também abre sozinho (botão "Abrir em tela cheia")
    const sozinho = await ctx.newPage();
    const r = await sozinho.goto(base + '/previas/totem.html');
    check('tela cheia: previas/totem.html abre direto', r.ok());
    const hs = r.headers();
    check('previas/ só pode ser emoldurada pelo próprio site', hs['x-frame-options'] === 'SAMEORIGIN' && /frame-ancestors 'self'/.test(hs['content-security-policy'] || ''), hs);
    const ri = await sozinho.goto(base + '/index.html');
    check('o CRM continua sem poder ser emoldurado (DENY)', ri.headers()['x-frame-options'] === 'DENY');
    await ctx.close();
}

async function semAcesso(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await rotear(ctx);
    const page = await ctx.newPage();
    await entrar(page, base, 'admin', false);
    check('admin SEM liberação não vê Gestão no menu', !(await visivel(page, '#nav-gestao')));
    check('admin SEM liberação não vê Totem no menu', !(await visivel(page, '#nav-totem')));
    await page.evaluate(() => { location.hash = '#/gestao'; });
    await page.waitForTimeout(800);
    check('link direto #/gestao sem acesso volta ao Pipeline', await visivel(page, '#view-crm.active'));
    check('sem acesso, nenhum iframe é criado', (await page.$$('#view-gestao iframe, #view-totem iframe')).length === 0);
    await ctx.close();

    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await rotear(ctx2);
    const p2 = await ctx2.newPage();
    await entrar(p2, base, 'atendente', false, '#/totem');
    check('atendente sem liberação: link direto #/totem não abre', !(await visivel(p2, '#view-totem.active')));
    await ctx2.close();
}

async function celular(browser, base) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: PRINTS ? 3 : 1, hasTouch: true, isMobile: true });
    await rotear(ctx);
    const page = await ctx.newPage();
    await entrar(page, base, 'atendente', true, '#/totem');
    check('celular: #/totem abre', await visivel(page, '#view-totem.active'));
    await quadro(page, 'view-totem');
    await page.waitForTimeout(800);
    const larg = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check('celular: sem rolagem lateral', larg);
    await print(page, 'totem-celular');
    await ctx.close();
}

const srv = await servir();
const base = 'http://127.0.0.1:' + srv.address().port;
const browser = await chromium.launch();
try {
    await computadorComAcesso(browser, base);
    await semAcesso(browser, base);
    await celular(browser, base);
} catch (e) {
    falhas++;
    console.log('FALHOU erro inesperado: ' + (e && e.stack || e));
} finally {
    await browser.close();
    srv.close();
}
console.log('\n' + (total - falhas) + ' de ' + total + ' verificações passaram' + (falhas ? ' (' + falhas + ' falha(s))' : ''));
process.exit(falhas ? 1 : 0);
