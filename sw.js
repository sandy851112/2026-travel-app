/* Service Worker — 德國奧地利之旅 · 行程與記帳
 * 目標：首次連線載入後，將 App 本體與所有 CDN 依賴快取起來，
 *       之後即使「完全離線」也能開啟網頁查看行程與記帳。
 * 注意：Service Worker 僅能在 https 或 http://localhost 下運作（file:// 不支援）。
 */
const CACHE = 'travel-planner-v5';

// 首次安裝時預先快取的核心資源（含所有 CDN 函式庫，React 鎖定明確版本）
const PRECACHE = [
  './',
  './index.html',
  'https://cdn.tailwindcss.com',
  'https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js',
  'https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js',
  'https://cdn.jsdelivr.net/npm/@babel/standalone/babel.min.js',
  'https://cdn.jsdelivr.net/npm/lucide@latest/dist/umd/lucide.js',
  'https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@300;400;500;700&display=swap',
];

// 安裝：逐一預快取，一律以 'cors' 模式抓取（jsdelivr／tailwind／googleapis 皆支援 CORS）。
// 絕不退回 no-cors：帶 crossorigin 的 <script>（React／ReactDOM）若拿到 opaque 快取，
// 會被瀏覽器判定 net::ERR_FAILED → 「React is not defined」白屏。抓不到就不快取，
// 等正式載入時再由 fetch handler 以正確的 CORS 回應補快取；個別資源失敗不影響安裝。
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(PRECACHE.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res.clone());
      } catch (e) { /* 忽略個別資源失敗（上線後 fetch handler 會補快取） */ }
    }));
    self.skipWaiting();
  })());
});

// 啟用：清除舊版快取並立即接管頁面
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// 取用策略：Cache First，未命中則連線並在成功後動態快取；離線導覽回退到快取的首頁
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // Firebase 即時資料庫／驗證等連線一律走網路，不快取（避免即時同步被舊快取干擾）
  let host = '';
  try { host = new URL(req.url).hostname; } catch (e) {}
  if (/firebaseio\.com$/.test(host) || /firebasedatabase\.app$/.test(host) ||
      /(^|\.)googleapis\.com$/.test(host) || /firebaseinstallations/.test(host)) {
    return; // 交給瀏覽器預設網路行為
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req);

    // 關鍵修正：不要把 opaque(no-cors) 的快取回應，拿去回應一個需要 CORS 的請求
    //（例如帶 crossorigin 的 React <script>），否則會 net::ERR_FAILED 白屏。
    // 這種情況直接略過快取、改走網路，取得正確 CORS 回應並重新快取（可自我修復舊壞快取）。
    const cachedUsable = cached && !(cached.type === 'opaque' && req.mode !== 'no-cors');
    if (cachedUsable) return cached;

    try {
      const res = await fetch(req);
      // 只快取「正常 CORS/同源回應」或「本來就是 no-cors 請求的 opaque 回應」
      if (res && (res.ok || (res.type === 'opaque' && req.mode === 'no-cors'))) {
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    } catch (err) {
      // 離線時的最後手段：有任何快取就用（含 opaque），導覽請求再回退到首頁
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const fallback = (await cache.match('./index.html')) || (await cache.match('./'));
        if (fallback) return fallback;
      }
      throw err;
    }
  })());
});
