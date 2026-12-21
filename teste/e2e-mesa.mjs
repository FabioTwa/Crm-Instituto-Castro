// E2E da Mesa do Diretor e do Guardião (Playwright, Chromium), com DADOS FICTÍCIOS.
//
// O JSON que a tela recebe é o que o SQL 77 devolve de verdade num Postgres em memória
// (teste/testar-mesa-sql.mjs grava em IC_MESA_FIXTURE). O banco é simulado por um cliente falso:
// nada de rede, nada de dado real.
//
// Preparação:  IC_E2E_VENDOR=<pasta com playwright>  IC_MESA_FIXTURE=<json gerado por testar-mesa-sql.mjs>
// Execução, na raiz do repositório:
//   IC_E2E_VENDOR=... IC_MESA_FIXTURE=... node teste/e2e-mesa.mjs
//   IC_E2E_PRINTS=/pasta  (opcional) grava os prints desktop e celular.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = process.env.IC_E2E_VENDOR;
const FIXTURE = process.env.IC_MESA_FIXTURE;
const PRINTS = process.env.IC_E2E_PRINTS || '';
if (!VENDOR || !FIXTURE) { console.log('uso: IC_E2E_VENDOR=<pasta> IC_MESA_FIXTURE=<json> node teste/e2e-mesa.mjs'); process.exit(2); }
const require = createRequire(path.join(VENDOR, 'package.json'));
const { chromium } = require('playwright');
const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
// um relatório do Guardião fictício, com o formato que a função grava
fx.guardiao.relatorio.relatorio = fx.guardiao.relatorio.relatorio || {};
const REL = {
    resumo: 'Semana de crescimento: as consultas realizadas subiram e a resposta ficou abaixo de 1 minuto no horário comercial. O comparecimento é a maior folga para crescer.',
    sinais_vitais: [
        { indicador: 'Consultas realizadas', valor: '28', variacao: '+4 vs semana anterior', leitura: 'acima da média das 4 semanas' },
        { indicador: 'Comparecimento', valor: '83%', variacao: '+2 pontos', leitura: 'ainda abaixo da referência de 90%' }],
    o_que_melhorou: ['Resposta em até 1 minuto no horário comercial', 'Mais pedidos de horário virando agendamento'],
    sugestoes: [
        { titulo: 'Lembrete na véspera para quem agendou', acao: 'Mandar lembrete na véspera e confirmar presença.', porque: 'Comparecimento em 83%, meta de referência 90%.', impacto_consultas_mes: 5, impacto_pct: 8.8, conta: '57 × (90/83 − 1) ≈ 5', responsavel: 'Recepção', prazo: '2 semanas', como_medir: 'Taxa de falta da semana' },
        { titulo: 'Chamar quem pediu horário e não agendou', acao: 'Revisar a lista no mesmo dia.', porque: 'Pedidos parados há mais de 24 horas.', impacto_consultas_mes: 3, impacto_pct: 5.3, conta: '3 pedidos por mês', responsavel: 'Time de agendamento', prazo: '1 semana', como_medir: 'Pedidos parados' }],
    acompanhamento_semana_anterior: [{ sugestao: 'Revisar pedidos parados', status: 'andou', efeito: 'de 4 para 1 pedido parado' }],
    dados_que_faltam: ['Horários livres da agenda (ocupação)', 'Convênio no cartão do contato']
};
const GUARDIAO = {
    relatorio: { id: 'r1', semana_inicio: '2026-12-14', semana_fim: '2026-12-20', gerado_em: new Date().toISOString(), modelo: 'modelo-teste', conteudo: REL, marcacoes: {} },
    semana_esperada: { inicio: '2026-12-14', fim: '2026-12-20' }, semana_gerada: true, falhou: false
};
const LISTA = [{ id: 'r1', semana_inicio: '2026-12-14', semana_fim: '2026-12-20', gerado_em: new Date().toISOString(), resumo: 'a' },
    { id: 'r0', semana_inicio: '2026-12-07', semana_fim: '2026-12-13', gerado_em: new Date().toISOString(), resumo: 'b' }];

let falhas = 0;
const ok = (c, m) => { if (c) console.log('  ok   ' + m); else { falhas++; console.log('  FALHOU ' + m); } };

// cliente falso do Supabase, injetado antes da página carregar
const INIT = `
window.__chamadas = [];
const FX = ${JSON.stringify({ mesa: fx.mesa, guardiao: GUARDIAO, lista: LISTA })};
window.IC_SB = window.__SB = {
  rpc(nome, args) {
    window.__chamadas.push({ nome, args });
    if (nome === 'ic_mesa') return Promise.resolve(window.__SEM_ACESSO ? { data: null, error: { message: 'sem acesso à Mesa do Diretor', code: '42501' } } : { data: (args && args.p_unidade === 'MF') ? { sem_dados: true, desde: '2027-01-04' } : FX.mesa, error: null });
    if (nome === 'ic_guardiao_relatorio') return Promise.resolve({ data: FX.guardiao, error: null });
    if (nome === 'ic_guardiao_lista') return Promise.resolve({ data: FX.lista, error: null });
    if (nome === 'ic_painel_tem_acesso') return Promise.resolve({ data: !window.__SEM_PAINEL, error: null });
    if (nome === 'ic_guardiao_marcar') return Promise.resolve({ data: { indice: args.p_indice, status: args.p_status, por: 'dono' }, error: null });
    return Promise.resolve({ data: null, error: { message: 'simulado: ' + nome } });
  },
  functions: { invoke(nome, opt) { window.__chamadas.push({ nome: 'fn:' + nome, args: opt && opt.body }); return Promise.resolve({ data: { ok: true, id: 'novo' }, error: null }); } }
};`;

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function servir() {
    return new Promise((res) => {
        const srv = http.createServer((req, rsp) => {
            const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
            if (p === '/__mesa.html') { rsp.writeHead(200, { 'content-type': TIPOS['.html'] }); return rsp.end('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;padding:20px;background:#F9F9FE;font-family:Inter,sans-serif"><div id="raiz"></div><script src="/ic-mesa.js"></script>'); }
            if (p === '/config.js' || p === '/ic-sistema-login.js' || p === '/ic-sistema-usuarios.js' || p === '/ic-sistema-real.js') { rsp.writeHead(200, { 'content-type': TIPOS['.js'] }); return rsp.end(''); }
            const rel = p === '/central' ? '/sites/sistema/painel-administrador.html' : p;
            const arq = path.join(RAIZ, path.normalize(rel));
            if (!arq.startsWith(RAIZ) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
            rsp.writeHead(200, { 'content-type': TIPOS[path.extname(arq)] || 'application/octet-stream' });
            fs.createReadStream(arq).pipe(rsp);
        }).listen(0, '127.0.0.1', () => res({ srv, url: 'http://127.0.0.1:' + srv.address().port }));
    });
}

const { srv, url } = await servir();
let browser;
try { browser = await chromium.launch(); } catch { browser = await chromium.launch({ channel: 'chrome' }); }
const erros = [];
async function pagina(largura, altura) {
    const ctx = await browser.newContext({ viewport: { width: largura, height: altura }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
    await ctx.addInitScript(INIT);
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => erros.push(e.message));
    pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|fonts\.g|net::ERR/.test(m.text())) erros.push(m.text()); });
    await pg.route(/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net/, (r) => r.abort());
    return { ctx, pg };
}
const print = async (pg, nome) => { if (PRINTS) await pg.screenshot({ path: path.join(PRINTS, nome), fullPage: true }); };
const hoje = fx.hoje;

// ---------------------------------------------------------------------------- módulo (desktop)
console.log('Módulo ICMesa, desktop');
{
    const { ctx, pg } = await pagina(1280, 900);
    await pg.goto(url + '/__mesa.html');
    await pg.evaluate(([i, f]) => ICMesa.montar(document.getElementById('raiz'), { sb: window.__SB, ini: i, fim: f, unidade: 'IC' }), [fx.mesa.periodo.inicio, fx.mesa.periodo.fim]);
    await pg.waitForSelector('.mz-card');
    const txt = await pg.locator('#raiz').innerText();
    ok(!/R\$/.test(txt), 'nenhum "R$" na tela');
    ok(/Consultas realizadas por semana/i.test(txt), 'métrica norte');
    ok(/Somando as 3 maiores alavancas, o Instituto pode realizar \+\d+ consultas por mês/.test(txt), 'frase de ganho com as 3 maiores alavancas');
    ok(/Árvore de crescimento/.test(txt) && /Contatos que chegaram/.test(txt) && /Voltaram/.test(txt), 'árvore com as etapas');
    ok((await pg.locator('.mz-alav').count()) === 4, 'quatro alavancas');
    ok(/consultas por mês \(\+/.test(txt), 'alavanca com ganho em consultas e %');
    ok(/referência/.test(txt), 'metas marcadas como referência');
    ok(/Convênio × particular/.test(txt) && /contando desde/.test(txt), 'convênio × particular com "contando desde"');
    ok(/Leitura do dono/.test(txt) && /não afirma a causa/.test(txt), 'leitura do dono sem afirmar causa');
    ok(/Ocupação da agenda/i.test(txt) && /começa a contar quando os horários livres estiverem ligados/i.test(txt), 'ocupação aguardando horários livres');
    ok(/Consultas que escaparam na semana/i.test(txt) && /Reclamações de pacientes/i.test(txt), 'escaparam e alertas');
    ok(/Guardião da semana/.test(txt) && /Lembrete na véspera/.test(txt) && /\+5 consultas por mês/.test(txt), 'Guardião com sugestões e impacto em consultas');
    ok(/Já fazemos/.test(txt) && /Vamos fazer/.test(txt) && /Agora não/.test(txt) && /Baixar em PDF/.test(txt) && /Gerar agora/.test(txt), 'botões do Guardião');
    // tooltip do gráfico
    const ponto = pg.locator('.mz-ponto').first();
    await ponto.scrollIntoViewIfNeeded();
    await ponto.hover({ force: true });
    await pg.waitForTimeout(150);
    ok((await pg.locator('.mz-tip').evaluate((e) => e.style.opacity)) === '1', 'dica do gráfico aparece no passar do mouse');
    // marcar uma sugestão
    await pg.locator('[data-mz-sug="0"] [data-mz-marcar="vamos_fazer"]').click();
    await pg.waitForSelector('[data-mz-sug="0"] .mz-on');
    ok((await pg.evaluate(() => __chamadas.some((c) => c.nome === 'ic_guardiao_marcar' && c.args.p_indice === 0 && c.args.p_status === 'vamos_fazer'))), '"Vamos fazer" chama ic_guardiao_marcar');
    ok(/Vamos fazer · dono/.test(await pg.locator('[data-mz-sug="0"]').innerText()), 'mostra quem marcou');
    // gerar agora
    await pg.locator('[data-mz-gerar]').click();
    await pg.waitForFunction(() => __chamadas.some((c) => c.nome === 'fn:ic-guardiao'));
    ok(true, '"Gerar agora" chama a função ic-guardiao');
    // cache: montar de novo com o mesmo período não refaz
    const antes = await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').length);
    await pg.evaluate(([i, f]) => ICMesa.montar(document.getElementById('raiz'), { sb: window.__SB, ini: i, fim: f, unidade: 'IC' }), [fx.mesa.periodo.inicio, fx.mesa.periodo.fim]);
    ok((await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').length)) === antes, 'mesmo período em menos de 1 min não recarrega');
    await print(pg, 'mesa-desktop.png');
    // Mais Femi
    await pg.evaluate(([i, f]) => ICMesa.montar(document.getElementById('raiz'), { sb: window.__SB, ini: i, fim: f, unidade: 'MF' }), [fx.mesa.periodo.inicio, fx.mesa.periodo.fim]);
    await pg.waitForFunction(() => /Mais Femi ainda sem dados/.test(document.getElementById('raiz').innerText));
    ok(/04\/01\/2027/.test(await pg.locator('#raiz').innerText()), 'Mais Femi: sem dados até 04/01/2027');
    // sem acesso
    await pg.evaluate(() => { window.__SEM_ACESSO = true; });
    await pg.evaluate(([i, f]) => ICMesa.montar(document.getElementById('raiz'), { sb: window.__SB, ini: i, fim: f, unidade: 'IC' }), ['2026-01-01', '2026-01-02']);
    await pg.waitForFunction(() => /não tem acesso/.test(document.getElementById('raiz').innerText));
    ok(true, 'sem acesso: mensagem clara');
    await ctx.close();
}

// ---------------------------------------------------------------------------- módulo (celular)
console.log('Módulo ICMesa, celular (390 px)');
{
    const { ctx, pg } = await pagina(390, 844);
    await pg.goto(url + '/__mesa.html');
    await pg.evaluate(([i, f]) => ICMesa.montar(document.getElementById('raiz'), { sb: window.__SB, ini: i, fim: f, unidade: 'IC' }), [fx.mesa.periodo.inicio, fx.mesa.periodo.fim]);
    await pg.waitForSelector('.mz-card');
    const rolagem = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    ok(rolagem.sw <= rolagem.cw + 1, `sem rolagem horizontal (${rolagem.sw} ≤ ${rolagem.cw})`);
    ok(await pg.evaluate(() => getComputedStyle(document.querySelector('.mz-funil')).flexDirection) === 'column', 'árvore vira coluna no celular');
    await print(pg, 'mesa-celular.png');
    await ctx.close();
}

// ---------------------------------------------------------------------------- Central de verdade (a página alterada)
console.log('Central: aba Mesa do Diretor');
{
    const { ctx, pg } = await pagina(1280, 900);
    await pg.goto(url + '/central#dono');
    await pg.waitForSelector('#v-dono.on .mz-card', { timeout: 8000 });
    const t = await pg.locator('#v-dono').innerText();
    ok(/Mesa do Diretor/.test(t) && /Tudo o que move o Instituto, da primeira mensagem à consulta realizada/.test(t), 'título e subtítulo novos');
    ok(!/Relatório do Dono|mesmo relatório que já está no ar/.test(await pg.locator('body').innerText()), 'nome antigo e frase antiga saíram');
    ok(!/R\$/.test(t), 'nenhum "R$" na aba');
    ok(await pg.locator('nav a[data-v="dono"]').first().textContent().then((x) => /Mesa do Diretor/.test(x)), 'menu lateral com o nome novo');
    // seletor Hoje / 7 dias / Mês continua funcionando
    const antes = await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').length);
    await pg.locator('#perSeg button[data-p="semana"]').click();
    await pg.waitForFunction((n) => __chamadas.filter((c) => c.nome === 'ic_mesa').length > n, antes);
    const ult = await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').pop().args);
    ok(ult.p_fim === hoje && ult.p_inicio < hoje, `"7 dias" pede o período de 7 dias (${ult.p_inicio} a ${ult.p_fim})`);
    // "Hoje": o dia só fecha às 23h50, então a Mesa usa os últimos 7 dias e avisa (antes ficava toda zerada)
    const antes2 = await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').length);
    await pg.locator('#perSeg button[data-p="dia"]').click();
    await pg.waitForFunction((n) => __chamadas.filter((c) => c.nome === 'ic_mesa').length > n, antes2);
    const ult2 = await pg.evaluate(() => __chamadas.filter((c) => c.nome === 'ic_mesa').pop().args);
    ok(ult2.p_fim === hoje && ult2.p_inicio < hoje, `"Hoje" pede os últimos 7 dias (${ult2.p_inicio} a ${ult2.p_fim})`);
    await pg.waitForFunction(() => /a Mesa mostra os últimos 7 dias/.test(document.querySelector('#v-dono').innerText));
    ok(true, '"Hoje" avisa que mostra os últimos 7 dias');
    await pg.locator('#perSeg button[data-p="semana"]').click();
    await print(pg, 'central-mesa-desktop.png');
    await pg.locator('#v-dono').evaluate((e) => e.scrollIntoView());
    await ctx.close();
}
{
    const { ctx, pg } = await pagina(390, 844);
    await pg.goto(url + '/central#dono');
    await pg.waitForSelector('#v-dono.on .mz-card', { timeout: 8000 });
    await print(pg, 'central-mesa-celular.png');
    await ctx.close();
}

ok(erros.length === 0, 'sem erro de JavaScript no console' + (erros.length ? ': ' + erros.slice(0, 3).join(' | ') : ''));
await browser.close();
srv.close();
console.log(falhas ? '\n' + falhas + ' FALHA(S)' : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
