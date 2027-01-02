const CACHE_NAME = 'novel-editor-v22';
const ASSETS = [
  '/',
  '/index.html',
  '/src/data/idb.js',
  '/src/cloud/auth.js',
  '/src/cloud/codeUi.js',
  '/src/cloud/sync.js',
  '/src/cloud/syncCode.js',
  '/src/data/backup.js',
  '/src/data/migration.js',
  '/src/data/storage.js',
  '/src/editor/cursor.js',
  '/src/editor/editor.js',
  '/src/editor/grid.js',
  '/src/main.js',
  '/src/management/documents.js',
  '/src/management/trash.js',
  '/src/ui/dialogs.js',
  '/src/ui/itemMemos.js',
  '/src/ui/plots.js',
  '/src/ui/settings.js',
  '/src/utils/dom.js',
  '/src/utils/text.js',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/icon.svg'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // 1つの取得失敗で install 全体が失敗しないよう個別に追加する
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(ASSETS.map((url) => cache.add(url).catch((err) => console.warn('SW precache skip:', url, err))))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;               // POST 等はキャッシュしない
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // CDN・Supabase 等の外部通信には介入しない
  if (url.pathname.startsWith('/api/')) return;

  const isNavOrHtml = req.mode === 'navigate' ||
                      url.pathname === '/' ||
                      url.pathname === '/index.html' ||
                      (req.headers.get('accept') || '').includes('text/html');
  // アプリ本体のJS(/src/)も Network-First にして、更新後に古いモジュールが残らないようにする
  const isAppScript = url.pathname.startsWith('/src/') && url.pathname.endsWith('.js');

  if (isNavOrHtml || isAppScript) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || (isNavOrHtml ? caches.match('/index.html') : Response.error()))
        )
    );
    return;
  }

  // 静的ファイル（アイコン等）は「キャッシュを即返しつつ、裏で最新を取り直す」方式。
  // 以前の Cache-First だと、画像を差し替えても CACHE_NAME を手で上げない限り古いまま残っていた。
  // この方式なら、差し替え後に1〜2回開き直せば自動で新しいものに入れ替わる。
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => null);
      if (cached) {
        event.waitUntil(network);   // 返したあとも、更新の取得を最後まで続ける
        return cached;
      }
      return network.then((res) => res || Response.error());
    })
  );
});
