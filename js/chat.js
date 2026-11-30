/* =====================================================================
 *  お店とのチャット（2026-11-30 ko-dai さんの指示「公式アプリにお客さんとのチャット機能を付けられますか？」→「アプリ内に作る」）
 *  決めごとは ../チャットの決めごと.md（公式アプリ・予約ボード（受け口）・Owner／Staff で同じものを見る）
 *
 *  ・会員だけ。鍵は bg.memberAuth（stamp-api.js の memberReady）。受け口には member・key で送る（スタンプと同じ）
 *  ・お客さま1人につき、お店とのやりとりは1本。字だけ（CHAT.max 字まで）。送るときは受付の印（rid）を付ける（送り直しても1件）
 *  ・チャットの画面を開いているあいだは CHAT.every ごとに読む。やりとりを出したら chatSeen（いちばん新しい id）で「お客さまが読んだ」にする
 *    （受け口は、読むだけ（chatList）では読んだことにしない）。ほかの画面では、開いたとき・戻ったときに CHAT.gap に1回まで、
 *    お店からの新しい返事を確かめて、マイページのボタンとホームに印を出す
 *  ・id は「ミリ秒-4字」、at はミリ秒（受け口の版 2026-11-30d。決めごとの4節）
 *  ・返事の知らせ（ko-dai さんの「通知＋メールで作る」）：はじめて送れたあとに「通知を受け取る」を出す。押したその場で許可を聞き、
 *    許せば受け口（pushKey の公開の鍵）で登録する（chatPushSub）。許可しない人・通知が使えない端末の人には、受け口がメールで知らせる
 *  ・push を受けて通知を出すのは sw.js。押したら #chat を開く（開いている画面があれば、そこへ { type: 'baguru-app', kind: 'open', hash } を送る）
 *  ・★CHAT.online が false のあいだは何も出さない・何も呼ばない（受け口に無い action を呼ぶと、合言葉の失敗に数えられる）
 *  ・受け口の口の名前と形は、決めごとの4節（予約ボードのセッションが決めた。受け口の版 2026-11-30d から）
 * ===================================================================== */

const CHAT_ON = (!!CHAT.online || LOCAL_TEST) && !window.ORDER_ONLY;
const CHAT_MSG = {
  bad_member: 'この端末の会員の情報が使えなくなりました。もう一度お試しください',
  need_text: 'メッセージを入れてください',
  too_long: `メッセージは${CHAT.max}字までにしてください`,
  busy: '続けて送れる数をこえました。少し時間を置いて、もう一度お試しください',
  not_ready: 'チャットはただいま準備中です。お急ぎのときは、お電話でどうぞ',
  unknown_action: 'チャットはただいま準備中です。お急ぎのときは、お電話でどうぞ',
  bad_endpoint: '通知を設定できませんでした。お店からの返事は、メールでお知らせします',
  not_supported: '通知を設定できませんでした。お店からの返事は、メールでお知らせします',
};
const chatMessage = e => CHAT_MSG[e.code] || ORDER_MSG[e.code] || ORDER_MSG.no_answer;

// 端末の写し（受け口の答えを写して見せるだけ。決めるのは受け口）。messages：{ id, at, from: 'guest'｜'shop', text }、unread：まだ読んでいないお店の返事の数
let chatState = (() => { const c = DB.get('chat', null); return c && Array.isArray(c.messages) ? c : { messages: [], unread: 0 }; })();
let chatAt = 0, chatRid = '', chatBusy = false;

/** at（受け口はミリ秒の数。端末の写しの古い形の字にも合わせる）を日時に */
const chatTime = at => new Date(typeof at === 'number' || /^\d+$/.test(String(at)) ? Number(at) : at);
const chatReady = () => CHAT_ON && !PREVIEW && !!ME.registeredAt && !!memberAuth();
/** 会員の鍵を付けて受け口に送る。鍵が合わないときは、スタンプと同じく会員をやり直す */
const chatPost = (action, extra = {}) => memberReady()
  .then(a => orderPost({ action, member: a.no, key: a.key, ...extra }))
  .catch(e => { if (e.code === 'bad_member') memberLost(); throw e; });

/** 受け口から読んで、写しに足す。変わったら true。seen … チャットの画面を開いている（出したやりとりを読んだことにする：chatSeen） */
async function chatSync(seen = false) {
  const last = chatState.messages.length ? chatState.messages[chatState.messages.length - 1].id : '';
  const r = await chatPost('chatList', last ? { since: last } : {});
  const add = (r.messages || []).filter(m => m && m.id && typeof m.text === 'string' && !chatState.messages.some(x => x.id === m.id));
  let unread = Math.max(0, Number(r.unread) || 0);
  const messages = [...chatState.messages, ...add].sort((a, b) => chatTime(a.at) - chatTime(b.at)).slice(-300);
  // チャットの画面で出したら、いちばん新しいところまで読んだことにする（同じ id は2度送らない）
  const top = messages.length ? messages[messages.length - 1].id : '';
  if (seen && top && (unread > 0 || DB.get('chatSeenId', '') !== top) && !String(top).startsWith('local-')) {
    await chatPost('chatSeen', { id: top }).then(() => { DB.set('chatSeenId', top); unread = 0; }).catch(() => {});
  }
  const changed = add.length > 0 || unread !== chatState.unread;
  chatState = { messages, unread };
  DB.set('chat', chatState);
  return changed;
}

/** 読みに行く。チャットの画面ではいつも（CHAT.every ごと）、ほかの画面では CHAT.gap に1回まで */
function chatPull(force = false) {
  if (!chatReady() || document.visibilityState !== 'visible') return;
  const on = routeName() === 'chat';
  if (!force && !on && Date.now() - chatAt < CHAT.gap) return;
  chatAt = Date.now();
  chatSync(on).then(changed => {
    chatBadge();
    if (!changed) return;
    if (routeName() === 'chat') chatDrawLog();
    else if (!NO_LIVE.includes(routeName()) && !sheet.classList.contains('show')) render(true);
  }).catch(() => {});   // つながらないときは、次の回に
}

/** マイページのボタンに、お店からの新しい返事の印 */
function chatBadge() {
  $('#meBtn')?.classList.toggle('has-new', CHAT_ON && !!ME.registeredAt && chatState.unread > 0);
}

/* ---------- 画面 ---------- */

/** ホーム・マイページのカード */
const chatCard = () => (CHAT_ON && ME.registeredAt
  ? `<a class="link-card chat-card${chatState.unread ? ' is-new' : ''}" href="#chat">${ICON.chat}<span><b>お店とチャット${chatState.unread ? `<em>新しい返事 ${chatState.unread}件</em>` : ''}</b><small>ご質問・ご相談を、メッセージで送れます。返事は営業時間内にお店からいたします</small></span><i class="req-go" aria-hidden="true">›</i></a>`
  : '');

const chatDay = at => { const d = chatTime(at); return isNaN(d) ? '' : `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）`; };
const CHAT_AVATAR = '<img class="chat-ava" src="img/logo.png" alt="">';
/* トークの形（2026-11-30 ko-dai さんの指示「LINEのようなチャット画面にできますか？／問い合わせページ感が出ているので、もう少し気軽に使ってもらえるよう
 *  馴染みのあるデザインに」。予約ボードのセッションから）。★LINE のロゴ・名前・絵は使わず、見慣れたトークの形だけにする：
 *  ・お店は左（白い吹き出し・横に丸いお店のアイコン・つづきの吹き出しにはアイコンを出さない）、お客さまは右（緑の吹き出し）。時刻は吹き出しの横に小さく
 *  ・日付は真ん中の丸い札。いちばん上に、お店のあいさつ（受け口には無い。この画面だけ）
 *  ・やりとりの字には data-raw を付ける（書いた字のまま見せる。content.js の置きかえ・文節の区切りを入れない） */
function chatBubble(m, first) {
  const d = chatTime(m.at), mine = m.from !== 'shop', t = m.at && !isNaN(d) ? `<time>${hhmm(d)}</time>` : '';
  // お客さま・お店が書いた字は data-raw（書いたまま）。お店のあいさつ（m.html。アプリの文）は、ほかの文と同じく文節で折る
  const body = m.html ? `<p class="chat-b">${m.html}</p>` : `<p class="chat-b" data-raw>${esc(m.text).replace(/\n/g, '<br>')}</p>`;
  if (mine) return `<div class="chat-row is-mine${first ? ' is-first' : ''}">${t}${body}</div>`;
  return `<div class="chat-row is-shop${first ? ' is-first' : ''}">${first ? CHAT_AVATAR : '<span class="chat-ava"></span>'}<div class="chat-col">${first ? '<small class="chat-who">バグる</small>' : ''}<div class="chat-line">${body}${t}</div></div></div>`;
}
function chatLogHtml() {
  const tel = SHOP.tel.replace(/-/g, '');
  const hello = { from: 'shop', html: `こんにちは。${esc(SHOP.fullName)}です。<br>ご質問やご相談を、お気軽にお送りください。お返事は、営業時間内にお店からいたします。<br>お急ぎのときや、ご予約・ご注文の取り消しは、<a href="tel:${tel}">お電話（${esc(SHOP.tel)}）</a>でお願いします。` };
  let day = '', prev = null;
  const rows = chatState.messages.map(m => {
    const dk = chatDay(m.at), sep = dk && dk !== day ? `<p class="chat-day"><span>${esc(dk)}</span></p>` : '';
    // つづき：同じ人が、同じ日に、10分以内に続けて送ったもの（アイコンとお名前は、はじめの1つだけ）
    const first = !!sep || !prev || prev.from !== m.from || chatTime(m.at) - chatTime(prev.at) > 600000;
    day = dk || day;
    prev = m;
    return sep + chatBubble(m, first);
  }).join('');
  return `${chatBubble(hello, true)}${rows}<div id="chatPushBox">${chatPushHtml()}</div>`;
}

/* 通知（push）。iPhone はホーム画面に入れたアプリだけ（公式アプリはホーム画面に入れてもらう形）。許可は、ボタンを押したその場で聞く。
 *  ★ほかの画面の中（枠・iframe。バグる Owner・Staff の app.html の中など）では、iPhone は許可を聞けずにすぐ断る（denied）ので、
 *    「通知を受け取る」を出さずに、ホーム画面の公式アプリから開くよう案内する（2026-11-30 予約ボードのセッションから。ko-dai さんの iPhone で
 *    Owner の中から押して「許可されませんでした」と出た。お客さまが断ったように見えるため） */
const PUSH_OK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const IN_FRAME = window.top !== window;
function chatPushState() {
  if (IN_FRAME) return 'frame';
  if (!PUSH_OK) return 'none';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && DB.get('chatPush', null) ? 'on' : 'off';
}
/** 通知の案内。トークでは、お客さまが一度でも送ったあとだけ、真ん中の札で出す（マイページでは、いつも出す：all） */
function chatPushHtml(all = false) {
  if (!all && !chatState.messages.some(m => m.from !== 'shop')) return '';
  const st = chatPushState(), note = t => (all ? `<p class="hint">${t}</p>` : `<p class="chat-note">${t}</p>`);
  if (st === 'on') return all ? `<p class="hint chat-push-on">${ICON.check}お店から返事が来たら、通知でお知らせします<button class="mini" data-act="chatPushOff">止める</button></p>` : '';
  if (st === 'off') return `<div class="chat-push${all ? ' in-me' : ''}"><p><b>お店から返事が来たら、通知でお知らせします</b><small>通知を受け取らないときは、ご登録のメールアドレスにお知らせします</small></p><button class="btn btn-sub" data-act="chatPushOn">通知を受け取る</button></div>`;
  if (st === 'frame') return note('通知は、ホーム画面に追加した公式アプリのアイコンから開くと受け取れます。ここから開いたときは、お店からの返事をご登録のメールアドレスにお知らせします。');
  if (st === 'denied') return note('通知が止められているので、お店からの返事は、ご登録のメールアドレスにお知らせします（通知は、端末の設定から許可できます）。');
  return note('この端末では通知を使えないので、お店からの返事は、ご登録のメールアドレスにお知らせします。');
}

function viewChat() {
  return {
    tab: 'me', title: '', back: '#me',   // title が空：上の帯は、お店の丸いアイコンと「炭焼ハンバーグ バグる」（app.js の render）
    html: `
      <div class="chat-room">
        <div class="chat-log" id="chatLog">${chatLogHtml()}</div>
        <div class="chat-bar">
          <textarea id="chat-text" rows="1" maxlength="${CHAT.max}" placeholder="メッセージを入力" aria-label="メッセージ"></textarea>
          <button class="chat-go" data-act="chatSend" aria-label="送る" disabled>${ICON.send}</button>
        </div>
      </div>`,
    after: () => { chatScrollEnd(); chatPull(true); },
  };
}
function chatScrollEnd() {
  if ($('#chatLog')) window.scrollTo(0, document.documentElement.scrollHeight);
}
/** やりとりだけ書きかえる（書きかけのメッセージを消さないため。画面ごとは描き直さない）。いちばん下を見ていたら、新しいものまで下げる */
function chatDrawLog() {
  const log = $('#chatLog');
  if (!log) return;
  const nearEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  log.innerHTML = chatLogHtml();
  if (nearEnd) chatScrollEnd();
}
/** 入力欄：書いた行の数だけ広げる（5行まで）・空のときは送るボタンを押せない */
function chatInputFit() {
  const el = $('#chat-text'), go = $('.chat-go');
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  if (go && !chatBusy) go.disabled = !el.value.trim();
}

/* ---------- 送る・通知 ---------- */

async function chatSend(btn) {
  const el = $('#chat-text'), text = (el?.value || '').trim();
  if (!text) { el?.focus(); return toast(CHAT_MSG.need_text, 'warn'); }
  if (text.length > CHAT.max) return toast(CHAT_MSG.too_long, 'warn');
  if (chatBusy) return;
  chatBusy = true;
  btn.disabled = true;
  btn.classList.add('is-busy');
  try {
    chatRid = chatRid || randomRid('c');
    const r = await chatPost('chatSend', { text, rid: chatRid, via: 'アプリ' });
    chatRid = '';
    el.value = '';
    chatInputFit();
    const m = r.message && r.message.id ? r.message : { id: `local-${Date.now()}`, at: Date.now(), from: 'guest', text };   // 送り直しの答え（again）も同じ message
    if (!chatState.messages.some(x => x.id === m.id)) chatState.messages.push(m);
    DB.set('chat', chatState);
    chatDrawLog();
    chatScrollEnd();
  } catch (e) {
    toast(chatMessage(e), 'warn');
  } finally {
    chatBusy = false;
    btn.classList.remove('is-busy');
    chatInputFit();
  }
}

const keyBytes = b64 => { const s = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '=')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
const sameKey = (buf, bytes) => { if (!buf) return false; const a = new Uint8Array(buf); return a.length === bytes.length && a.every((v, i) => v === bytes[i]); };

/** 「通知を受け取る」。★許可は、押したその場（await の前）で聞く（iPhone の決まり） */
async function chatPushOn(btn) {
  if (!PUSH_OK || IN_FRAME) return chatPushRedraw();
  btn.disabled = true;
  const asked = Promise.resolve(Notification.requestPermission());   // 古い Safari は Promise を返さないことがある
  try {
    if (await asked !== 'granted') { toast('通知は許可されませんでした。お店からの返事は、メールでお知らせします', 'warn'); return; }
    const k = await orderPost({ action: 'pushKey' });
    const key = keyBytes(k.key);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }   // 受け口の鍵が替わった
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON();
    await chatPost('chatPushSub', { sub: { endpoint: j.endpoint, keys: j.keys } });
    DB.set('chatPush', { endpoint: j.endpoint, at: new Date().toISOString() });
    toast('お店からの返事を、通知でお知らせします', 'good');
  } catch (e) {
    toast(e.code ? chatMessage(e) : '通知を設定できませんでした。お店からの返事は、メールでお知らせします', 'warn');
  } finally {
    btn.disabled = false;
    chatPushRedraw();
  }
}
/** マイページの「止める」 */
async function chatPushOff(btn) {
  btn.disabled = true;
  const p = DB.get('chatPush', null);
  try {
    const reg = PUSH_OK ? await navigator.serviceWorker.ready : null;
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    if (p?.endpoint) await chatPost('chatPushUnsub', { endpoint: p.endpoint }).catch(() => {});   // 受け口が外せなくても、端末の登録は消えたので届かない
    DB.set('chatPush', null);
    toast('通知を止めました。お店からの返事は、メールでお知らせします');
  } catch (e) {
    toast('通知を止められませんでした。端末の設定から止められます', 'warn');
  } finally {
    btn.disabled = false;
    chatPushRedraw();
  }
}
function chatPushRedraw() {
  if ($('#chatPushBox')) $('#chatPushBox').innerHTML = chatPushHtml();
  if ($('#mePushBox')) $('#mePushBox').innerHTML = chatPushHtml(true);
}

/** マイページの「お店とのチャット」 */
const chatMeHtml = () => (CHAT_ON && ME.registeredAt ? `<h2 class="sec">お店とのチャット</h2>
      ${chatCard()}
      <div id="mePushBox">${chatPushHtml(true)}</div>` : '');

/* ---------- 動かす（app.js の最後で chatStart を呼ぶ） ---------- */
function chatStart() {
  if (!CHAT_ON || PREVIEW) return;
  chatBadge();
  setInterval(() => { if (routeName() === 'chat') chatPull(); }, CHAT.every);
  document.addEventListener('visibilitychange', () => chatPull());
  window.addEventListener('hashchange', () => { if (routeName() !== 'chat') chatPull(); });   // チャットの画面は、開いたときに viewChat の after で読む
  // 書きかえたら、新しい印で送る（同じ文の送り直しだけを1件にまとめる）
  document.addEventListener('input', e => { if (e.target.id === 'chat-text') { chatRid = ''; chatInputFit(); } });
  // 通知を押したとき、開いている画面へ（sw.js が送る）
  navigator.serviceWorker?.addEventListener('message', e => {
    const d = e.data;
    if (d && d.type === 'baguru-app' && d.kind === 'open' && d.hash === '#chat') {
      if (location.hash === '#chat') chatPull(true); else location.hash = '#chat';
    }
  });
  setTimeout(() => chatPull(true), 1500);   // 開いたとき（ほかの読み込みのあとで）
}
