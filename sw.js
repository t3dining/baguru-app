/* =====================================================================
 *  サービスワーカー（2026-11-02 ko-dai さんの報告：Android でホーム画面に追加すると、アイコンに Chrome のマークが付く）
 *  Chrome は、fetch を受けるサービスワーカーがないと「インストールしますか」（beforeinstallprompt）を出さない。
 *  出ないと、メニューからの追加がショートカット（Chrome のマーク付き）になりやすい。js/install.js で登録する。
 *  ★何も保存しない（いつも新しいファイルを読む。公開した直しがすぐ届くように）。下に、お店とのチャットの通知（push）を受ける所がある（2026-11-30）。
 *    公式アプリの画面（index.html・takeout.html）を開くときだけ受けて、電波がないときに一言出す。
 *    同じ場所に公開している Order受付 などの画面や、受け口・写真の読み込みには手を出さない
 * ===================================================================== */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

const BASE = new URL(self.registration.scope).pathname;
const PAGES = [BASE, BASE + 'index.html', BASE + 'takeout.html'];

const OFFLINE = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>炭焼ハンバーグ バグる</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:#faf6f0;color:#221c18;font-family:'Hiragino Sans',sans-serif;text-align:center">
<div><p style="font-size:18px;font-weight:700;margin:0 0 8px">電波がつながっていません</p><p style="margin:0 0 20px;color:#675d55">電波の良いところで、もう一度開いてください。</p>
<button onclick="location.reload()" style="padding:12px 28px;border:0;border-radius:999px;background:#c7361d;color:#fff;font-size:16px;font-weight:700">開き直す</button></div></body></html>`;

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.mode !== 'navigate' || !PAGES.includes(new URL(r.url).pathname)) return;
  e.respondWith(fetch(r).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

/* ---- お店とのチャットの通知（2026-11-30。決めごとは ../チャットの決めごと.md。js/chat.js が登録する） ----
 *  ・受け口が送る push を受けて、通知を出す。中身は暗号を解いた JSON { title, body, tag, at }（受け口が作る）
 *  ・★iPhone（Safari）は、push を受けたら必ず通知を出す決まり。中身が読めないときも「お店から返事が届きました」を出す
 *  ・押したら公式アプリの「お店とチャット」（#chat）を開く。開いている画面があれば、そこへ移って { type: 'baguru-app', kind: 'open', hash: '#chat' } を送る
 *    （開く先は、いつもこのアプリの中だけ。push の中身のアドレスは使わない）
 *  ・この下も何も保存しない */
const CHAT_URL = new URL('index.html#chat', self.registration.scope).href;
const CHAT_ICON = new URL('img/icon-192.png', self.registration.scope).href;
const pushText = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }   // 読めなくても、下で通知は出す
  if (!d || typeof d !== 'object') d = {};
  const title = pushText(d.title, 80) || 'バグる：お店から返事が届きました';
  const body = pushText(d.body, 200) || 'アプリを開いて、お店とのチャットをご覧ください';
  const opts = { body, icon: CHAT_ICON, badge: CHAT_ICON, tag: pushText(d.tag, 60) || 'chat', renotify: true, data: { url: CHAT_URL } };
  if (typeof d.at === 'number' && isFinite(d.at)) opts.timestamp = d.at;
  // 開いている公式アプリの画面に「チャットが変わった」と知らせる（すぐ読み直す。2026-11-30 ko-dai さんの「反映時間…最短に」）
  const tell = self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(list => list.forEach(c => { try { if (new URL(c.url).pathname.startsWith(BASE)) c.postMessage({ type: 'baguru-app', kind: 'chat' }); } catch (x) { /* 読めない画面は飛ばす */ } }));
  e.waitUntil(Promise.all([self.registration.showNotification(title, opts), tell]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const app = list.find(c => { try { const p = new URL(c.url).pathname; return p === BASE || p === BASE + 'index.html'; } catch (x) { return false; } });
    if (app) {
      app.postMessage({ type: 'baguru-app', kind: 'open', hash: '#chat' });
      return app.focus();
    }
    return self.clients.openWindow(CHAT_URL);
  }));
});
