/**
 * sw.js — Service Worker（オフライン対応）
 *
 * ・すべてのパスを Service Worker 自身の URL から相対解決するので、
 *   GitHub Pages のサブディレクトリ（/<repo>/）配置でもそのまま動く。
 * ・戦闘中に更新が挟まって壊れないよう、ナビゲーション以外は
 *   「キャッシュ優先 + 裏で更新」（stale-while-revalidate）にしている。
 */

const VERSION = 'brp-v1';
const CACHE = `${VERSION}`;

/* Service Worker の場所を基準にした相対パス */
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/main.js',
  './js/game.js',
  './js/battle.js',
  './js/boss.js',
  './js/player.js',
  './js/character.js',
  './js/ai.js',
  './js/effects.js',
  './js/audio.js',
  './js/ui.js',
  './js/storage.js',
  './js/input.js',
  './js/scene.js',
  './js/sprites.js',
  './js/data.js',
  './js/util.js',
  './vendor/three.module.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
].map((p) => new URL(p, self.registration.scope).toString());

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 1 つでも失敗すると addAll 全体が落ちるので、個別に入れて堅牢にする
    await Promise.all(ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok) await cache.put(url, res);
      } catch {
        /* オフラインで install された場合など。次回 fetch 時に補完される。 */
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // 外部リソースは扱わない（そもそも無い）

  /* ページ遷移：ネット優先、ダメならキャッシュの index.html */
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put(req, fresh.clone());
        return fresh;
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match(req))
          || (await cache.match(new URL('./index.html', self.registration.scope).toString()))
          || Response.error();
      }
    })());
    return;
  }

  /* それ以外：キャッシュ優先 + 裏で更新 */
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req);
    const network = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    return cached || (await network) || Response.error();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});
