// E2E das prévias do novo sistema (Playwright, Chromium), no MODO DEMONSTRAÇÃO LOCAL (demo/demo-local.js):
//   /gestao (uma rota por tela, /gestao/<tela>) e /totem: páginas próprias, iguais aos protótipos.
// O servidor local imita o vercel.json (rewrites e cabeçalhos). O acesso usa a mesma sessão do CRM;
// ic_painel_tem_acesso (SQL 60) é simulada aqui, em todas as páginas.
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
// Caminho ABSOLUTO do demo-local.js: as prévias ficam em /gestao/<tela>.
const CONFIG_JS = 'window.IC_CONFIG = { SUPABASE_URL: "https://demo-local.supabase.co", SUPABASE_ANON_KEY: "demo", DEMO_LOCAL: '
    + JSON.stringify(DEMO) + ' };\nif (window.IC_CONFIG.DEMO_LOCAL) document.write(\'<script src="/demo/demo-local.js"><\\/script>\');\n';
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.sql': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.gz': 'application/gzip' };

// Imita a Vercel: cleanUrls (/gestao -> gestao.html, /totem -> totem.html) e os rewrites do vercel.json.
const VERCEL = JSON.parse(fs.readFileSync(path.join(RAIZ, 'vercel.json'), 'utf8'));
function reescrever(p) {
    for (const r of VERCEL.rewrites || []) {
        const re = new RegExp('^' + r.source.replace(/:[a-z]+\*/g, '.*') + '$');
        // Com cleanUrls, o destino "/gestao" é o arquivo gestao.html.
        if (re.test(p)) return /\.[a-z]+$/.test(r.destination) ? r.destination : r.destination + '.html';
    }
    if (p === '/gestao' || p === '/totem') return p + '.html';
    return p;
}
const CABECALHOS = {};
(VERCEL.headers.find((h) => h.source === '/(.*)') || { headers: [] }).headers.forEach((x) => { CABECALHOS[x.key] = x.value; });

function servir() {
    return new Promise((ok) => {
        const srv = http.createServer((req, res) => {
            let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
            if (p === '/') p = '/index.html';
            if (p === '/config.js') { res.writeHead(200, { 'content-type': TIPOS['.js'] }); return res.end(CONFIG_JS); }
            // Só no modo demonstração: o demo-local.js busca os SQL por caminho relativo (supabase/sql/...,
            // demo/...), que a partir de /gestao/<tela>/ vira /gestao/.../supabase/... Serve o arquivo da raiz.
            const m = /^\/gestao\/(?:[^/]+\/)*?((?:supabase\/sql|demo)\/[^/]+\.sql)$/.exec(p);
            if (m) p = '/' + m[1];
            p = reescrever(p);
            const arq = path.join(RAIZ, path.normalize(p));
            if (!arq.startsWith(RAIZ) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) { res.writeHead(404); return res.end(); }
            // X-Frame-Options e afins como na Vercel. A CSP fica de fora: o modo demonstração usa wasm/eval.
            const h = Object.assign({}, CABECALHOS); delete h['Content-Security-Policy'];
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

// Simula ic_painel_tem_acesso em TODAS as páginas (CRM e prévias), embrulhando o cliente Supabase.
async function simularAcesso(context, tem) {
    await context.addInitScript((tem) => {
        let sb;
        const embrulhar = (obj) => {
            let cc = obj.createClient;
            Object.defineProperty(obj, 'createClient', {
                configurable: true,
                get() {
                    return cc && function () {
                        const c = cc.apply(this, arguments);
                        if (c && !c.__icSimulado) {
                            const orig = c.rpc.bind(c);
                            c.rpc = (n, a) => n === 'ic_painel_tem_acesso' ? Promise.resolve({ data: tem, error: null })
                                : n === 'ic_painel_geral' ? Promise.resolve({ data: null, error: { message: 'fora deste teste' } }) : orig(n, a);
                            c.__icSimulado = true;
                        }
                        return c;
                    };
                },
                set(v) { cc = v; }
            });
        };
        Object.defineProperty(window, 'supabase', {
            configurable: true,
            get() { return sb; },
            set(v) { sb = v; if (v && typeof v === 'object' && !v.__icEmbrulhado) { v.__icEmbrulhado = true; embrulhar(v); } }
        });
    }, tem);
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
async function novoContexto(browser, tem, opts) {
    const ctx = await browser.newContext(opts || { viewport: { width: 1440, height: 900 }, deviceScaleFactor: PRINTS ? 2 : 1 });
    await rotear(ctx);
    await simularAcesso(ctx, tem);
    return ctx;
}
async function entrar(page, base, quem) {
    await page.goto(base + '/');
    await page.waitForFunction(() => document.getElementById('login-email') && typeof supabaseClient !== 'undefined', null, { timeout: 60000 });
    await page.fill('#login-email', DEMO[quem].email);
    await page.fill('#login-senha', DEMO[quem].senha);
    await page.click('#btn-login');
    await page.waitForFunction(() => document.getElementById('app-authenticated').style.display === 'flex'
        && document.querySelector('.main-content .view.active'), null, { timeout: 90000 });
    await page.waitForTimeout(800);
}
const visivel = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && r.width > 0 && r.height > 0; }).catch(() => false);
const liberada = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('ic-guarda'), null, { timeout: 60000 }).then(() => true).catch(() => false);
const caminho = (page) => page.evaluate(() => location.pathname + location.hash);

async function comAcesso(browser, base) {
    const ctx = await novoContexto(browser, true);
    const page = await ctx.newPage();
    const erros = [];
    page.on('pageerror', (e) => erros.push(String(e)));
    await entrar(page, base, 'admin');
    check('menu do CRM mostra "Gestão (prévia)"', await visivel(page, '#nav-gestao'));
    check('menu do CRM mostra "Totem (prévia)"', await visivel(page, '#nav-totem'));

    // Gestão: página própria, sem o layout do CRM
    await Promise.all([page.waitForURL(/\/gestao$/), page.click('#nav-gestao')]);
    check('menu leva a /gestao, na mesma aba', await liberada(page));
    await page.waitForSelector('#view h1');
    check('sem o menu do CRM em volta', (await page.$$('.sidebar, #app-authenticated')).length === 0);
    check('menu do protótipo marca Início', (await page.$eval('#nav a.on', (a) => a.textContent)).includes('Início'));
    await print(page, 'gestao-inicio');

    // Cada tela tem endereço próprio; clicar não recarrega a página
    await page.evaluate(() => { window.__mesmaPagina = true; });
    await page.click('#nav a[href="/gestao/agenda"]');
    await page.waitForTimeout(400);
    check('Agenda: endereço /gestao/agenda', (await caminho(page)) === '/gestao/agenda');
    check('troca de tela sem recarregar', await page.evaluate(() => window.__mesmaPagina === true));
    check('Agenda aberta', /Agenda/.test(await page.$eval('#view h1', (e) => e.textContent)));
    await print(page, 'gestao-agenda');
    await page.click('#nav a[href="/gestao/recepcao"]');
    await page.waitForTimeout(400);
    check('Recepção: endereço /gestao/recepcao', (await caminho(page)) === '/gestao/recepcao');
    await print(page, 'gestao-recepcao');
    await page.click('#nav a[href="/gestao/painel"]');
    await page.waitForTimeout(400);
    check('Painel do gestor: /gestao/painel', (await caminho(page)) === '/gestao/painel');
    await print(page, 'gestao-painel');

    // Voltar do navegador volta para a tela anterior
    await page.goBack();
    await page.waitForTimeout(400);
    check('Voltar do navegador volta para Recepção', (await caminho(page)) === '/gestao/recepcao' && /Recepção/.test(await page.$eval('#view h1', (e) => e.textContent)));

    // Link de paciente: /gestao/pacientes/<id>
    await page.click('#nav a[href="/gestao/pacientes"]');
    await page.waitForTimeout(300);
    await page.click('#view a[href^="/gestao/pacientes/"]');
    await page.waitForTimeout(400);
    check('ficha do paciente com endereço próprio', /^\/gestao\/pacientes\/\d+$/.test(await caminho(page)), await caminho(page));

    // F5 numa tela mantém a tela (sessão da aba)
    await page.reload();
    await page.waitForSelector('#view h1');
    check('F5 em /gestao/pacientes/<id> mantém a tela', (await liberada(page)) && /^\/gestao\/pacientes\/\d+$/.test(await caminho(page)));
    await page.goto(base + '/gestao/agenda');
    await page.waitForSelector('#view h1');
    check('link direto /gestao/agenda abre a Agenda', (await liberada(page)) && /Agenda/.test(await page.$eval('#view h1', (e) => e.textContent)));
    check('item Agenda marcado no menu', (await page.$eval('#nav a.on', (a) => a.getAttribute('href'))) === '/gestao/agenda');

    // Volta ao CRM pelo protótipo
    await page.click('#nav a[href="/gestao/crm"]');
    await page.waitForTimeout(300);
    await Promise.all([page.waitForURL((u) => new URL(u).pathname === '/'), page.click('#view a[href="/"]')]);
    await page.waitForFunction(() => document.getElementById('app-authenticated') && document.getElementById('app-authenticated').style.display === 'flex', null, { timeout: 90000 });
    check('"Abrir CRM atual" volta ao CRM, ainda logado', true);

    // Totem: tela cheia
    await Promise.all([page.waitForURL(/\/totem$/), page.click('#nav-totem')]);
    check('menu leva a /totem', await liberada(page));
    check('totem em tela cheia, sem o CRM', (await page.$$('.sidebar')).length === 0 && /bem-vindo/i.test(await page.evaluate(() => document.body.innerText)));
    await print(page, 'totem');
    check('nenhum erro de JavaScript', erros.length === 0, erros);
    await ctx.close();
}

async function semAcesso(browser, base) {
    // Sem login: as duas páginas voltam ao CRM (tela de login)
    const ctx = await novoContexto(browser, false);
    const page = await ctx.newPage();
    await page.goto(base + '/gestao/agenda');
    await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 60000 }).catch(() => {});
    check('sem login, /gestao/agenda volta ao CRM', new URL(page.url()).pathname === '/');
    await page.goto(base + '/totem');
    await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 60000 }).catch(() => {});
    check('sem login, /totem volta ao CRM', new URL(page.url()).pathname === '/');

    // Logado, mas sem a liberação do Painel Geral (mesmo sendo Admin)
    await entrar(page, base, 'admin');
    check('admin sem liberação não vê os itens no menu', !(await visivel(page, '#nav-gestao')) && !(await visivel(page, '#nav-totem')));
    await page.goto(base + '/gestao');
    await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 60000 }).catch(() => {});
    check('admin sem liberação: /gestao volta ao CRM', new URL(page.url()).pathname === '/');
    await ctx.close();
}

async function celular(browser, base) {
    const ctx = await novoContexto(browser, true, { viewport: { width: 390, height: 844 }, deviceScaleFactor: PRINTS ? 3 : 1, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await entrar(page, base, 'atendente');
    await page.goto(base + '/gestao/agenda');
    check('celular: /gestao/agenda abre', await liberada(page));
    await page.waitForTimeout(500);
    await print(page, 'gestao-celular');
    await page.goto(base + '/totem');
    check('celular: /totem abre', await liberada(page));
    await page.waitForTimeout(500);
    check('celular: totem sem rolagem lateral', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await print(page, 'totem-celular');
    await ctx.close();
}

const srv = await servir();
const base = 'http://127.0.0.1:' + srv.address().port;
const browser = await chromium.launch();
try {
    await comAcesso(browser, base);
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
