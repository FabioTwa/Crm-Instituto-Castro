// Monta a pasta publicada na Vercel (site/) só com o que o navegador precisa.
// Roda no build da Vercel (vercel.json -> buildCommand). Também roda local:
//   IC_SITE=crm|totem|sistema|recepcao SUPABASE_URL=... SUPABASE_ANON_KEY=... node ferramentas/montar-site.mjs
//
// Por que existe:
//   1. config.js não vai para o git. Aqui ele é gerado a partir das variáveis de
//      ambiente do projeto na Vercel (SUPABASE_URL e SUPABASE_ANON_KEY).
//   2. Só os arquivos do front são publicados. SQL, Edge Functions, docs, testes e
//      demonstração ficam fora do site.
//
// Aborta o build (sem publicar nada) se faltar variável ou se a chave não for a anon.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const destino = path.join(raiz, 'site');

// Quatro sites saem deste mesmo repositório, cada um num projeto próprio da Vercel,
// escolhido pela variável IC_SITE do projeto:
//   crm      (padrão) crm.institutocastro.com.br: entrada única (Central + CRM) e as prévias de sempre;
//   totem    só o aplicativo do totem (ativação só pela nossa equipe, SQL 70);
//   sistema  sistema interno: painel do administrador da Central, com login salvo;
//   recepcao tablet da recepção (check-in, token do convênio, avisos);
//   completo demonstração do sistema completo (sistema interno + CRM num menu só), SÓ com dados
//            fictícios: o CRM roda no modo demonstração (banco no navegador, demo/demo-local.js) e o
//            sistema interno com os dados de exemplo do painel. Não usa Supabase nem config.js real.
const SITES = {
    crm: {
        // A raiz é a entrada única (sites/crm/index.html): um login e um menu para a Central (/central)
        // e o CRM (/crm). Os dois são montados em montarEntradaUnica(), mais abaixo.
        arquivos: ['favicon.ico', 'encaixes.js', 'encaixes-depois.js', 'ic-extensoes.js', 'ic-validacao.js', 'ic-menu.js', 'ic-barra.js', 'ic-painel.js', 'ic-previas.js',
            // Prévias do novo sistema (dados fictícios), páginas próprias: /gestao (e /gestao/<tela>) e /totem.
            'gestao.html', 'totem.html', 'ic-guarda.js', 'ic-gestao-real.js',
            // Totem e tablet da recepção de verdade (SQL 65 + função ic-totem): /totem-app e /totem-app/recepcao.
            'totem-sw.js',
            // Central de atendimento dentro da entrada única: as mesmas telas reais do ic-sistema.
            'ic-sistema-usuarios.js', 'ic-sistema-real.js',
            // Mesa do Diretor e Guardião (SQL 77): o mesmo módulo na Central e no Painel Geral.
            'ic-mesa.js'],
        pastas: ['assets', 'totem-app'],
        indice: 'sites/crm/index.html',
        entradaUnica: true,
    },
    totem: {
        arquivos: ['favicon.ico', 'totem-sw.js',
            'totem-app/index.html', 'totem-app/estilo.css', 'totem-app/totem.js', 'totem-app/qr.js', 'totem-app/manifest.webmanifest', 'totem-app/logo-instituto-castro.svg'],
        pastas: [],
        // A raiz só leva ao aplicativo (o service worker cobre /totem-app).
        indice: 'sites/totem/index.html',
    },
    sistema: {
        // Igual ao painel do administrador (ic-painel-admin.vercel.app), com login salvo no aparelho.
        arquivos: ['favicon.ico', 'ic-sistema-login.js', 'ic-sistema-usuarios.js', 'ic-sistema-real.js', 'ic-mesa.js'],
        pastas: [],
        indice: 'sites/sistema/painel-administrador.html',
    },
    recepcao: {
        // Tablet da recepção: chegadas do dia, check-in, token do convênio e avisos (login do CRM).
        arquivos: ['favicon.ico', 'totem-sw.js',
            'totem-app/recepcao.html', 'totem-app/recepcao.js', 'totem-app/estilo.css', 'totem-app/manifest.webmanifest', 'totem-app/logo-instituto-castro.svg'],
        pastas: [],
        // A raiz só leva à tela da recepção.
        indice: 'sites/recepcao/index.html',
    },
};
const SITE = String(process.env.IC_SITE || 'crm').trim().toLowerCase();
const ESCOLHIDO = SITE === 'completo' ? { arquivos: [], pastas: [] } : SITES[SITE];

function falhar(msg) {
    console.error('[montar-site] ' + msg);
    process.exit(1);
}

if (!ESCOLHIDO) falhar('IC_SITE desconhecido: "' + SITE + '". Use crm, totem, sistema, recepcao ou completo.');
if (SITE === 'completo') { montarCompleto(); process.exit(0); }

const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const anon = String(process.env.SUPABASE_ANON_KEY || '').trim();

if (!url) falhar('variável SUPABASE_URL não definida.');
if (!anon) falhar('variável SUPABASE_ANON_KEY não definida.');
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) {
    falhar('SUPABASE_URL fora do formato https://<projeto>.supabase.co');
}

// A chave vai para o navegador: só a anon (ou a publishable) é aceita.
if (/^sb_secret_/.test(anon)) falhar('SUPABASE_ANON_KEY é uma chave secreta. Use a chave anon/publishable.');
const partes = anon.split('.');
if (partes.length === 3) {
    let role = '';
    try {
        role = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8')).role || '';
    } catch (e) {
        falhar('SUPABASE_ANON_KEY não é um JWT válido.');
    }
    if (role !== 'anon') falhar('SUPABASE_ANON_KEY tem role "' + role + '". Use a chave anon.');
} else if (!/^sb_publishable_/.test(anon)) {
    falhar('SUPABASE_ANON_KEY em formato desconhecido. Use a chave anon (JWT) ou sb_publishable_.');
}

fs.rmSync(destino, { recursive: true, force: true });
fs.mkdirSync(destino, { recursive: true });

for (const a of ESCOLHIDO.arquivos) {
    const origem = path.join(raiz, a);
    if (!fs.existsSync(origem)) falhar('arquivo do front não encontrado: ' + a);
    fs.mkdirSync(path.dirname(path.join(destino, a)), { recursive: true });
    fs.copyFileSync(origem, path.join(destino, a));
}
for (const p of ESCOLHIDO.pastas) {
    fs.cpSync(path.join(raiz, p), path.join(destino, p), { recursive: true });
}
if (ESCOLHIDO.indice) {
    const origem = path.join(raiz, ESCOLHIDO.indice);
    if (!fs.existsSync(origem)) falhar('página inicial do site não encontrada: ' + ESCOLHIDO.indice);
    fs.copyFileSync(origem, path.join(destino, 'index.html'));
}

// Entrada única do crm.institutocastro.com.br:
//   /crm      o CRM de sempre (index.html), com um aviso no <head> que leva para "/" quando aberto
//             fora da entrada única, e a ponte (sites/crm/ponte-crm.js) no fim do <body>;
//   /central  o painel do ic-sistema (sites/sistema/painel-administrador.html) com o login trocado
//             por sites/crm/central-login.js (usa a sessão do CRM). O ic-sistema não muda.
function trocarUmaVez(texto, antes, depois, onde) {
    const i = texto.indexOf(antes);
    if (i < 0 || texto.indexOf(antes, i + antes.length) >= 0) falhar('ponto de troca não encontrado (ou repetido) em ' + onde + ': ' + antes);
    return texto.slice(0, i) + depois + texto.slice(i + antes.length);
}
function montarEntradaUnica() {
    let crm = fs.readFileSync(path.join(raiz, 'index.html'), 'utf8');
    crm = trocarUmaVez(crm, '<head>', '<head>\n<script>if (window.top === window.self) location.replace(\'/\' + location.hash);</script>', 'index.html');
    const fim = crm.lastIndexOf('</body>');
    if (fim < 0) falhar('</body> não encontrado em index.html');
    crm = crm.slice(0, fim) + '<script src="/ic-moldura-crm.js"></script>\n' + crm.slice(fim);
    fs.writeFileSync(path.join(destino, 'crm.html'), crm);

    let central = fs.readFileSync(path.join(raiz, 'sites/sistema/painel-administrador.html'), 'utf8');
    central = trocarUmaVez(central, '<script src="/ic-sistema-login.js"></script>', '<script src="/ic-central-login.js"></script>', 'painel-administrador.html');
    fs.writeFileSync(path.join(destino, 'central.html'), central);

    fs.copyFileSync(path.join(raiz, 'sites/crm/ponte-crm.js'), path.join(destino, 'ic-moldura-crm.js'));
    fs.copyFileSync(path.join(raiz, 'sites/crm/central-login.js'), path.join(destino, 'ic-central-login.js'));
}
if (ESCOLHIDO.entradaUnica) montarEntradaUnica();

// Sem DEMO_LOCAL: o modo demonstração nunca vai para o site publicado.
const config = '// Gerado no build (ferramentas/montar-site.mjs). Não editar.\n' +
    'window.IC_CONFIG = ' + JSON.stringify({ SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SITE: SITE }, null, 4) + ';\n';
fs.writeFileSync(path.join(destino, 'config.js'), config);

console.log('[montar-site] site "' + SITE + '" pronto em site/: ' + ESCOLHIDO.arquivos.length + ' arquivos' + (ESCOLHIDO.pastas.length ? ', ' + ESCOLHIDO.pastas.join(', ') : '') + (ESCOLHIDO.indice ? ', ' + ESCOLHIDO.indice : '') + ' e config.js (' + url + ').');

// ---------- IC_SITE=completo: demonstração do sistema completo (dados fictícios) ----------
// Saída:
//   site/index.html            moldura única (login e menu de sites/completo/index.html)
//   site/completo/crm/         o CRM de sempre, no modo demonstração (banco Postgres no navegador)
//   site/completo/sistema/     o painel do sistema interno, com os dados de exemplo
// As páginas ficam em /completo/ porque o vercel.json dá a essa pasta cabeçalhos próprios
// (moldura do mesmo site e WebAssembly do banco de demonstração). Nada aqui fala com o Supabase.
function montarCompleto() {
    const ler = (a) => { const p = path.join(raiz, a); if (!fs.existsSync(p)) falhar('arquivo não encontrado: ' + a); return fs.readFileSync(p, 'utf8'); };
    const gravar = (a, txt) => { const p = path.join(destino, a); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, txt); };
    const copiar = (de, para) => { const o = path.join(raiz, de); if (!fs.existsSync(o)) falhar('arquivo não encontrado: ' + de); const p = path.join(destino, para); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.copyFileSync(o, p); };
    const trocar = (txt, de, para, nome) => { if (!txt.includes(de)) falhar('não achei o trecho a trocar em ' + nome + ': ' + de.slice(0, 60)); return txt.split(de).join(para); };

    fs.rmSync(destino, { recursive: true, force: true });
    fs.mkdirSync(destino, { recursive: true });

    // Moldura
    copiar('sites/completo/index.html', 'index.html');
    copiar('assets/logo-instituto-castro.svg', 'completo/logo.svg');
    copiar('favicon.ico', 'favicon.ico');

    // CRM em modo demonstração
    const C = 'completo/crm/';
    for (const a of SITES.crm.arquivos) if (/\.js$|favicon/.test(a) && !/^(ic-guarda|ic-gestao-real|totem-sw)/.test(a)) copiar(a, C + a);
    fs.cpSync(path.join(raiz, 'assets'), path.join(destino, C + 'assets'), { recursive: true });
    copiar('sites/completo/ponte-crm.js', C + 'ic-completo.js');
    let crm = ler('index.html');
    crm = trocar(crm, '<head>', '<head>\n<base href="/completo/crm/">', 'index.html');
    crm = trocar(crm, '</body>', '<script src="ic-completo.js"></script>\n</body>', 'index.html');
    gravar(C + 'index.html', crm);
    let demo = ler('demo/demo-local.js');
    demo = trocar(demo, 'var local = /^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname);',
        "var local = location.pathname.indexOf('/completo/crm') === 0; // só a demonstração do sistema completo", 'demo-local.js');
    gravar(C + 'demo/demo-local.js', demo);
    copiar('demo/bootstrap.sql', C + 'demo/bootstrap.sql');
    copiar('demo/seed-demo.sql', C + 'demo/seed-demo.sql');
    const sqls = (demo.match(/var ARQUIVOS_SQL = \[([^\]]*)\]/) || [])[1];
    if (!sqls) falhar('lista ARQUIVOS_SQL não encontrada em demo-local.js');
    for (const n of sqls.match(/'[^']+'/g).map((x) => x.slice(1, -1))) copiar('supabase/sql/' + n + '.sql', C + 'supabase/sql/' + n + '.sql');
    const demoUsuarios = {
        admin: { nome: 'Fábio', email: 'fabio@demo.invalid', senha: 'demo-sistema-completo' },
        atendente: { nome: 'Ana Paula', email: 'ana@demo.invalid', senha: 'demo-atendente' }
    };
    gravar(C + 'config.js', '// Gerado no build (IC_SITE=completo). Só demonstração: dados fictícios, sem Supabase.\n' +
        'window.IC_CONFIG = ' + JSON.stringify({ SUPABASE_URL: 'https://demo-local.supabase.co', SUPABASE_ANON_KEY: 'demo', SITE: 'completo', DEMO_LOCAL: demoUsuarios }, null, 4) + ';\n' +
        "document.write('<script src=\"demo/demo-local.js\"><\\/script>');\n");

    // Sistema interno com os dados de exemplo
    const S = 'completo/sistema/';
    let sis = ler('sites/sistema/painel-administrador.html');
    sis = trocar(sis, '<link rel="icon" href="/favicon.ico">', '<link rel="icon" href="/favicon.ico">\n<base href="/completo/sistema/">', 'painel-administrador.html');
    sis = trocar(sis, '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js"></script>\n', '', 'painel-administrador.html');
    sis = trocar(sis, '<script src="/config.js"></script>\n', '', 'painel-administrador.html');
    sis = trocar(sis, '<script src="/ic-sistema-login.js"></script>', '<script src="ponte-sistema.js"></script>', 'painel-administrador.html');
    sis = trocar(sis, '<script defer src="/ic-sistema-usuarios.js"></script>', '<script defer src="ic-sistema-usuarios.js"></script>', 'painel-administrador.html');
    sis = trocar(sis, '<script defer src="/ic-sistema-real.js"></script>\n', '', 'painel-administrador.html');
    gravar(S + 'index.html', sis);
    copiar('ic-sistema-usuarios.js', S + 'ic-sistema-usuarios.js');
    copiar('sites/completo/ponte-sistema.js', S + 'ponte-sistema.js');

    console.log('[montar-site] site "completo" (demonstração, dados fictícios) pronto em site/.');
}
