// E2E da prévia das mensagens nos cards do Kanban: não pode sumir e voltar (piscar) quando o
// Kanban é redesenhado (Playwright, Chromium). 30/11/2026.
//
// Roda o sistema no MODO DEMONSTRAÇÃO LOCAL (demo/demo-local.js): banco Postgres no navegador,
// dados fictícios, sem Supabase e sem rede. Nada aqui vai para o site publicado.
//
// Preparação (uma vez, numa pasta fora do repositório):
//   mkdir vendor && cd vendor && npm init -y
//   npm i playwright @electric-sql/pglite@0.5.8 @supabase/supabase-js@2.117.2 lucide@1.52.0
// Execução (na raiz do repositório):
//   IC_E2E_VENDOR=/caminho/vendor node teste/testar-previa-cards.mjs
//
// As bibliotecas que o index.html busca em CDN (supabase-js, lucide, pglite) são servidas a partir
// do IC_E2E_VENDOR, nas MESMAS versões fixadas no index.html e no demo-local.js. O config.js é
// gerado só na memória do teste (com DEMO_LOCAL e credenciais fictícias); o arquivo nunca é criado.
// Sai com código 1 se qualquer verificação falhar.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = process.env.IC_E2E_VENDOR;
const MODO = 'pipeline';
if (!VENDOR) { console.log('uso: IC_E2E_VENDOR=<pasta> node teste/testar-previa-cards.mjs'); process.exit(2); }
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

// ---------- servidor estático local ----------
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

// CDN -> pasta vendor (mesmas versões)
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
        // xlsx (só usado em exportar planilha), fontes e qualquer outro host: fora do teste.
        if (/\.js$/.test(url)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
        return route.abort();
    });
}

// ---------- verificações ----------
let falhas = 0, total = 0;
function check(nome, cond, extra) {
    total++;
    if (!cond) falhas++;
    console.log((cond ? 'ok     ' : 'FALHOU ') + '[' + MODO + '] ' + nome + (extra !== undefined && !cond ? '  -> ' + JSON.stringify(extra) : ''));
}

async function entrar(page, base, quem) {
    await page.goto(base + '/');
    await page.waitForFunction(() => document.getElementById('view-login') && document.getElementById('login-email'), null, { timeout: 60000 });
    await page.fill('#login-email', DEMO[quem].email);
    await page.fill('#login-senha', DEMO[quem].senha);
    await page.click('#btn-login');
    await page.waitForFunction(() => document.getElementById('app-authenticated').style.display === 'flex'
        && document.querySelector('#view-crm.active, #view-leads.active, #view-acoes-dia.active'), null, { timeout: 90000 });
    await page.waitForTimeout(500);
}

// Ajudante único: abre "o menu" certo para o tamanho da tela.

// Faz as próximas consultas a uma tabela nunca voltarem (simula a requisição presa
// quando a aba acorda de segundo plano). vezes = quantas consultas prender.
async function prender(page, tabela, vezes) {
    await page.evaluate(([tabela, vezes]) => {
        if (!window._icFromOriginal) window._icFromOriginal = supabaseClient.from.bind(supabaseClient);
        window._icPresas = window._icPresas || {};
        window._icPresas[tabela] = vezes;
        supabaseClient.from = function (t) {
            if (window._icPresas[t] > 0) {
                window._icPresas[t]--;
                const presa = new Proxy(function () {}, {
                    get(_, k) { return k === 'then' ? function () {} : function () { return presa; }; },
                    apply() { return presa; }
                });
                return presa;
            }
            return window._icFromOriginal(t);
        };
    }, [tabela, vezes]);
}
const temKanban = (page) => page.evaluate(() => !!document.querySelector('#crm-pipeline-content .crm-col-body'));
const temSpinner = (page) => page.evaluate(() => !!document.querySelector('#crm-pipeline-content .loading-spinner'));
const temErro = (page) => page.evaluate(() => /Erro ao carregar CRM/.test(document.getElementById('crm-pipeline-content').textContent));

async function main() {
    const srv = await servir();
    const base = 'http://127.0.0.1:' + srv.address().port;
    const browser = await chromium.launch();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await rotear(ctx);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror:', e.message));
    await entrar(page, base, 'admin');
    await page.waitForFunction(() => document.querySelector('#crm-pipeline-content .crm-col-body'), null, { timeout: 60000 });
    const contar = () => page.evaluate(() => document.querySelectorAll('#crm-pipeline-content .crm-card-pro .ic-card-previa').length);
    await page.waitForFunction(() => document.querySelectorAll('#crm-pipeline-content .ic-card-previa').length > 0, null, { timeout: 20000 }).catch(() => {});
    const antes = await contar();
    check('Kanban abre com prévias', antes > 0, 'previas=' + antes);

    // Consulta das prévias lenta (3 s), como numa rede ruim: o redesenho não pode apagar as prévias.
    await page.evaluate(() => {
        const orig = supabaseClient.rpc.bind(supabaseClient);
        supabaseClient.rpc = function (nome, args) {
            if (nome === 'ic_ultimas_mensagens') return new Promise((ok) => setTimeout(() => ok(orig(nome, args)), 3000));
            return orig(nome, args);
        };
    });
    await page.evaluate(() => { window._icMarcaAntiga = document.querySelector('#crm-pipeline-content .crm-card-pro'); loadCRM({ silencioso: true }); });
    await page.waitForFunction(() => !document.body.contains(window._icMarcaAntiga), null, { timeout: 15000 }).catch(() => {});
    const redesenhou = await page.evaluate(() => !document.body.contains(window._icMarcaAntiga));
    const durante = await contar();
    check('Kanban foi redesenhado', redesenhou);
    check('prévias continuam logo após o redesenho (não piscam)', durante >= antes, 'antes=' + antes + ' durante=' + durante);
    await page.waitForTimeout(3800);
    const depois = await contar();
    check('prévias continuam depois da consulta', depois >= antes, 'depois=' + depois);

    // Mensagem nova pelo tempo real: a prévia do card muda na hora.
    const ok = await page.evaluate(() => {
        const c = document.querySelector('#crm-pipeline-content .crm-card-pro[data-id]');
        const id = c.getAttribute('data-id');
        crmHandleConversaInsert({ cliente_crm_id: id, exibicao: 'Mensagem nova de teste' });
        const atual = document.querySelector('.crm-card-pro[data-id="' + id + '"] .ic-card-previa');
        return !!atual && atual.textContent === 'Mensagem nova de teste';
    });
    check('mensagem nova atualiza a prévia na hora', ok);

    await browser.close();
    srv.close();
    console.log('\n' + (total - falhas) + ' de ' + total + ' verificações passaram');
    process.exit(falhas ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
