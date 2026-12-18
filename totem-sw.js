// Service worker do totem e do tablet da recepção (/totem-app).
// Guarda as telas no aparelho para abrirem SEM internet. Chamadas ao servidor
// (Supabase) nunca passam pelo cache: os dados ficam no IndexedDB do app.
// Fica na raiz do site para cobrir /totem-app (o site usa URLs sem barra no fim).
const VERSAO = 'ic-totem-v4';
const TELAS = [
  '/totem-app',
  '/totem-app/recepcao',
  '/totem-app/estilo.css',
  '/totem-app/totem.js',
  '/totem-app/recepcao.js',
  '/totem-app/qr.js',
  '/totem-app/logo-instituto-castro.svg',
  '/totem-app/manifest.webmanifest',
  '/config.js',
];
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js';

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSAO);
    // Um por um: cada site publicado (CRM, totem, sistema) tem só parte destas telas.
    await Promise.all(TELAS.map((t) => c.add(t).catch(() => {})));
    try { await c.add(new Request(SUPABASE_JS, { mode: 'cors' })); } catch (_) { /* o tablet tenta de novo depois */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSAO) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname.endsWith('.supabase.co')) return; // dados: sempre rede
  const nosso = url.origin === self.location.origin && (url.pathname.startsWith('/totem-app') || url.pathname === '/config.js');
  const lib = req.url === SUPABASE_JS || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!nosso && !lib) return;
  // Rede primeiro (pega versão nova), cache se a rede falhar (funciona offline).
  e.respondWith((async () => {
    const c = await caches.open(VERSAO);
    try {
      const r = await fetch(req);
      if (r && (r.ok || r.type === 'opaque')) c.put(req, r.clone());
      return r;
    } catch (_) {
      const salvo = await c.match(req, { ignoreSearch: true });
      if (salvo) return salvo;
      throw _;
    }
  })());
});
