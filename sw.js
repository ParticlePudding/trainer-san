/* トレーナーさん：つくよみちゃんの声の部品とモデルを、端末に保存して使うためのサービスワーカー。
 * 利用者が「声のモデルを読みこむ」を押したときに保存したもの（キャッシュ trainer-san-voice-*）だけを返す。
 * vendor/ と tts/ 以外のリクエストには関わらない。ほかのサイトとは通信しない。 */
const PREFIX = 'trainer-san-voice-';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url), base = new URL('./', self.registration.scope);
  if (u.origin !== base.origin) return;
  const p = u.pathname;
  if (!(p.startsWith(base.pathname + 'vendor/') || p.startsWith(base.pathname + 'tts/'))) return;
  e.respondWith((async () => {
    for (const k of await caches.keys()) {
      if (!k.startsWith(PREFIX)) continue;
      const hit = await (await caches.open(k)).match(u.origin + u.pathname);
      if (hit) return hit;
    }
    return fetch(req);
  })());
});
