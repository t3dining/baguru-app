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
 *  ・速くする（2026-11-30 ko-dai さんの指示「チャットの反映時間、読み込み時間も長いので最短にしてください」。予約ボードのセッションから。受け口の版 2026-11-30e から）：
 *    - チャットの画面では CHAT.peekEvery ごとに chatPeek（シートを読まない軽い口。答えの rev はやりとりが変わると変わる）を聞き、
 *      rev が変わったときだけ chatList を呼ぶ。ほかの画面でも、まず chatPeek（★CHAT.peek が false のあいだは呼ばない。受け口に無いと合言葉の失敗に数えられる）
 *    - 送るときは、返事を待たずに吹き出しを出す（「送信中」→ 届いたら本物に入れかえ、だめなら「もう一度」）
 *    - sw.js が push を受けたら { type: 'baguru-app', kind: 'chat' } が届くので、すぐ読む
 *  ・一斉送信（2026-11-30 ko-dai さんの指示「肉の日や期間限定商品の案内をアプリ会員全員に一斉送信できるように」。決めごとの7節。受け口の版 2026-11-30f から）：
 *    - chatList が、お店のお知らせ（kind: 'news'）を混ぜて返す。トークでは「📣 お知らせ」の札を付けて出す
 *    - 通知は「お得なお知らせを受け取る」を選んだ人だけ（chatPromo。マイページで切り替え）。はじめて「通知を受け取る」を押すときに、
 *      「お得なお知らせも通知で受け取る」を選べる（はじめからチェックを入れておく。ko-dai さんの答え「入れておく」）
 *    - ★CHAT.promo が false のあいだは chatPromo を呼ばない・選ぶ欄も出さない
 * ===================================================================== */

const CHAT_ON = (!!CHAT.online || LOCAL_TEST) && !window.ORDER_ONLY;
const CHAT_PEEK = !!CHAT.peek || LOCAL_TEST;
const CHAT_PROMO = !!CHAT.promo || LOCAL_TEST;   // お得なお知らせの通知を選べるか（受け口 2026-11-30f から）   // chatPeek を使うか（受け口 2026-11-30e から。この Mac の ?test では、にせの受け口にあるので使う）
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
let chatAt = 0, chatSyncing = false, chatAgain = false, chatPeeking = false;
let chatRev = DB.get('chatRev', null);   // 前に読んだときの rev（chatPeek・chatList の答え。変わったら読み直す）
let chatPending = [];                     // 送っている途中・送れなかった吹き出し { tmp, text, rid, at, state: 'sending'｜'failed', err }。端末には残さない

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
  if (r.rev !== undefined) { chatRev = r.rev; DB.set('chatRev', chatRev); }
  const add = (r.messages || []).filter(m => m && m.id && typeof m.text === 'string' && !chatState.messages.some(x => x.id === m.id));
  let unread = Math.max(0, Number(r.unread) || 0);
  const messages = [...chatState.messages, ...add].sort((a, b) => chatTime(a.at) - chatTime(b.at)).slice(-300);
  // チャットの画面で出したら、お店のいちばん新しい返事まで読んだことにする（同じ id は2度送らない。お客さまが自分で送っただけのときは送らない）
  const top = [...messages].reverse().find(m => m.from === 'shop')?.id || '';
  if (seen && top && (unread > 0 || DB.get('chatSeenId', '') !== top)) {
    await chatPost('chatSeen', { id: top }).then(() => { DB.set('chatSeenId', top); unread = 0; }).catch(() => {});
  }
  const changed = add.length > 0 || unread !== chatState.unread;
  chatState = { messages, unread, promo: typeof r.promo === 'boolean' ? r.promo : !!chatState.promo };
  DB.set('chat', chatState);
  return changed;
}

/** 読みに行く（chatList）。チャットの画面ではいつも、ほかの画面では CHAT.gap に1回まで。読んでいる途中に頼まれたら、終わってからもう1回 */
function chatPull(force = false) {
  if (!chatReady() || document.visibilityState !== 'visible') return;
  if (chatSyncing) { chatAgain = true; return; }
  const on = routeName() === 'chat';
  if (!force && !on && Date.now() - chatAt < CHAT.gap) return;
  chatAt = Date.now();
  chatSyncing = true;
  chatSync(on).then(changed => {
    chatBadge();
    if (!changed) return;
    if (routeName() === 'chat') chatDrawLog();
    else if (!NO_LIVE.includes(routeName()) && !sheet.classList.contains('show')) render(true);
  }).catch(() => {})   // つながらないときは、次の回に
    .finally(() => { chatSyncing = false; if (chatAgain) { chatAgain = false; chatPull(true); } });
}
/** 変わったかだけ聞く（chatPeek。軽い）。rev が前と違えば読む。CHAT.peek が false のあいだは、今までどおり chatPull だけ */
function chatCheck(force = false) {
  if (!CHAT_PEEK) return chatPull(force);
  if (!chatReady() || document.visibilityState !== 'visible' || chatPeeking) return;
  if (!force && routeName() !== 'chat' && Date.now() - chatAt < CHAT.gap) return;
  chatPeeking = true;
  chatPost('chatPeek').then(r => { if (r.rev !== chatRev || chatRev === null) chatPull(true); else chatAt = Date.now(); })
    .catch(() => {}).finally(() => { chatPeeking = false; });
}

/** マイページのボタンに、お店からの新しい返事の印 */
function chatBadge() {
  $('#meBtn')?.classList.toggle('has-new', CHAT_ON && !!ME.registeredAt && chatState.unread > 0);
  chatFabDraw();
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
  // お店からのお知らせ（一斉送信。kind: 'news'）：いつもアイコンとお名前を出し、「📣 お知らせ」の札を付ける
  const news = m.kind === 'news', head = first || news;
  return `<div class="chat-row is-shop${head ? ' is-first' : ''}${news ? ' is-news' : ''}">${head ? CHAT_AVATAR : '<span class="chat-ava"></span>'}<div class="chat-col">${head ? `<small class="chat-who">バグる${news ? '<span class="chat-news-tag">📣 お知らせ</span>' : ''}</small>` : ''}<div class="chat-line">${body}${t}</div></div></div>`;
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
  // 送っている途中・送れなかった吹き出し（右・緑。時刻の代わりに「送信中」、送れなかったら「もう一度」）
  const wait = chatPending.map((p, i) => `<div class="chat-row is-mine is-pending${p.state === 'failed' ? ' is-failed' : ''}${i === 0 && prev?.from === 'shop' ? ' is-first' : ''}">
      ${p.state === 'failed'
    ? `<span class="chat-fail"><b>送れませんでした</b><button class="mini" data-act="chatRetry" data-arg="${p.tmp}">もう一度</button><button class="mini" data-act="chatDrop" data-arg="${p.tmp}">消す</button></span>`
    : '<time class="chat-sending">送信中</time>'}
      <p class="chat-b" data-raw>${esc(p.text).replace(/\n/g, '<br>')}</p></div>`).join('');
  return `${chatBubble(hello, true)}${rows}${wait}<div id="chatPushBox">${chatPushHtml()}</div>`;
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
const PROMO_LABEL = 'お得なお知らせ（肉の日・期間限定など）も通知で受け取る';
function chatPushHtml(all = false) {
  if (!all && !chatState.messages.some(m => m.from !== 'shop')) return '';
  const st = chatPushState(), note = t => (all ? `<p class="hint">${t}</p>` : `<p class="chat-note">${t}</p>`);
  // マイページ：通知を受け取っているときは、お得なお知らせの通知のオン・オフ（chatPromo）
  if (st === 'on') return all ? `<p class="hint chat-push-on">${ICON.check}お店から返事が来たら、通知でお知らせします<button class="mini" data-act="chatPushOff">止める</button></p>
      ${CHAT_PROMO ? `<label class="chat-promo in-me"><input type="checkbox" id="promo-me" ${chatState.promo ? 'checked' : ''}><span>${PROMO_LABEL}<small>お知らせは、通知を止めてもチャットには届きます</small></span></label>` : ''}` : '';
  // はじめて「通知を受け取る」を押すとき：お得なお知らせも選べる（はじめからチェック。ko-dai さんの答え「入れておく」）
  if (st === 'off') return `<div class="chat-push${all ? ' in-me' : ''}"><p><b>お店から返事が来たら、通知でお知らせします</b><small>通知を受け取らないときは、ご登録のメールアドレスにお知らせします</small></p>
      ${CHAT_PROMO ? `<label class="chat-promo"><input type="checkbox" id="promo-first" checked><span>${PROMO_LABEL}</span></label>` : ''}
      <button class="btn btn-sub" data-act="chatPushOn">通知を受け取る</button></div>`;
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
function chatDrawLog(toEnd = false) {
  const log = $('#chatLog');
  if (!log) return;
  const nearEnd = toEnd || window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  log.innerHTML = chatLogHtml();
  if (nearEnd) chatScrollEnd();
}
/** 入力欄：書いた行の数だけ広げる（5行まで）・空のときは送るボタンを押せない */
function chatInputFit() {
  const el = $('#chat-text'), go = $('.chat-go');
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  if (go) go.disabled = !el.value.trim();
}

/* ---------- 送る・通知 ---------- */

/** 「送る」：返事を待たずに吹き出しを出して、裏で送る（続けて送ってもよい。1つずつ受付の印 rid を付けるので、送り直しても1件） */
function chatSend() {
  const el = $('#chat-text'), text = (el?.value || '').trim();
  if (!text) { el?.focus(); return toast(CHAT_MSG.need_text, 'warn'); }
  if (text.length > CHAT.max) return toast(CHAT_MSG.too_long, 'warn');
  const p = { tmp: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, rid: randomRid('c'), at: Date.now(), state: 'sending' };
  chatPending.push(p);
  el.value = '';
  chatInputFit();
  el.focus();
  chatDrawLog(true);
  chatSendOne(p);
}
async function chatSendOne(p) {
  p.state = 'sending';
  try {
    const r = await chatPost('chatSend', { text: p.text, rid: p.rid, via: 'アプリ' });
    const m = r.message && r.message.id ? r.message : { id: `local-${p.at}`, at: p.at, from: 'guest', text: p.text };   // 送り直しの答え（again）も同じ message
    chatPending = chatPending.filter(x => x !== p);
    if (!chatState.messages.some(x => x.id === m.id)) chatState.messages = [...chatState.messages, m].sort((a, b) => chatTime(a.at) - chatTime(b.at));
    DB.set('chat', chatState);
  } catch (e) {
    p.state = 'failed';
    p.err = chatMessage(e);
    toast(p.err, 'warn');
  }
  chatDrawLog();
}
/** 送れなかった吹き出しの「もう一度」（同じ印で送るので、お店に届いていても1件）・「消す」 */
function chatRetry(tmp) {
  const p = chatPending.find(x => x.tmp === tmp);
  if (!p) return;
  p.state = 'sending';
  chatDrawLog();
  chatSendOne(p);
}
function chatDrop(tmp) {
  chatPending = chatPending.filter(x => x.tmp !== tmp);
  chatDrawLog();
}

const keyBytes = b64 => { const s = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '=')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
const sameKey = (buf, bytes) => { if (!buf) return false; const a = new Uint8Array(buf); return a.length === bytes.length && a.every((v, i) => v === bytes[i]); };

/** 「通知を受け取る」。★許可は、押したその場（await の前）で聞く（iPhone の決まり） */
async function chatPushOn(btn) {
  if (!PUSH_OK || IN_FRAME) return chatPushRedraw();
  btn.disabled = true;
  const promoWant = CHAT_PROMO && !!$('#promo-first')?.checked;   // 描き直す前に読む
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
    // 「お得なお知らせも通知で受け取る」（チェックを外さなかったとき）。送れなくても、返事の通知はもう届く
    if (promoWant) await chatPromoPost(true).catch(() => {});
    toast(promoWant && chatState.promo ? 'お店からの返事と、お得なお知らせを、通知でお届けします' : 'お店からの返事を、通知でお知らせします', 'good');
  } catch (e) {
    toast(e.code ? chatMessage(e) : '通知を設定できませんでした。お店からの返事は、メールでお知らせします', 'warn');
  } finally {
    btn.disabled = false;
    chatPushRedraw();
  }
}
/** お得なお知らせの通知を受け取るか（受け口の chatPromo） */
async function chatPromoPost(on) {
  const r = await chatPost('chatPromo', { on: !!on });
  chatState = { ...chatState, promo: !!r.promo };
  DB.set('chat', chatState);
  return chatState.promo;
}
/** マイページのオン・オフ（#promo-me を切りかえたとき） */
function chatPromoSet(el) {
  const on = el.checked;
  el.disabled = true;
  chatPromoPost(on)
    .then(p => toast(p ? 'お得なお知らせを、通知でお届けします' : 'お得なお知らせの通知を止めました（お知らせは、チャットには届きます）', p ? 'good' : undefined))
    .catch(e => { el.checked = !on; toast(chatMessage(e), 'warn'); })
    .finally(() => { el.disabled = false; });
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

/* ---- 入口を目立たせる（2026-11-30 ko-dai さんの指示「チャットで問い合わせができるということをも少し目立つようにしてください」。予約ボードのセッションから） ----
 *  ・ホームとお店の情報：「お店に電話する」のすぐ下に、緑の大きなボタン（chatBtn）。お店から新しい返事があれば赤い札
 *  ・右下に丸いチャットのボタンを浮かべる（chatFab）：ホーム・メニュー・スタンプ・お店の情報だけ。入力の画面（注文・予約など）とチャット・カートでは出さない。
 *    メニューで「カートを見る」の帯が出ているときは、その上に上げる。新しい返事があれば赤い点
 *  ・アレルギーの案内（「お電話でお問い合わせください」）に、チャットの入口を添える（chatAsk）
 *  ・★会員登録の前は、アプリの画面は登録の画面だけ（app.js の needJoin）なので、入口は会員だけに出す（今までどおり） */
const chatShown = () => CHAT_ON && !!ME.registeredAt && !PREVIEW;
const chatBtn = () => (chatShown() ? `<a class="chat-cta" href="#chat">
        <span class="chat-cta-ic">${ICON.chat}</span>
        <span class="chat-cta-tx"><b>チャットでお問い合わせ</b><small>${chatState.unread ? `お店から新しい返事が ${chatState.unread}件 あります` : 'ご予約・テイクアウト・アレルギーのことなど、気軽にどうぞ'}</small></span>
        ${chatState.unread ? `<em class="chat-cta-new">${chatState.unread}</em>` : '<i class="chat-cta-go" aria-hidden="true">›</i>'}
      </a>` : '');
const chatAsk = () => (chatShown() ? `<a class="chat-ask" href="#chat">${ICON.chat}チャットで聞く</a>` : '');
const FAB_ROUTES = ['home', 'menu', 'stamp', 'shop'];
/** 右下の丸いボタン。画面を描くたび・カートの帯が変わるたび（app.js の drawCart）と、新しい返事の数が変わったとき（chatBadge）に合わせる */
function chatFabDraw() {
  let fab = $('#chatFab');
  const show = chatShown() && !window.ORDER_ONLY && FAB_ROUTES.includes(routeName()) && !document.body.classList.contains('joining');
  if (!fab) {
    if (!show) return;
    fab = document.createElement('a');
    fab.id = 'chatFab';
    fab.className = 'chat-fab';
    fab.href = '#chat';
    fab.setAttribute('aria-label', 'お店とチャット');
    fab.innerHTML = `${ICON.chat}<span>チャット</span><i class="chat-fab-dot" hidden></i>`;
    document.querySelector('.app')?.append(fab);
  }
  fab.hidden = !show;
  document.body.classList.toggle('has-fab', show);
  fab.classList.toggle('is-up', show && !$('#cartbar')?.hidden);
  const dot = $('.chat-fab-dot', fab);
  if (dot) dot.hidden = !(chatState.unread > 0);
}

/** マイページの「お店とのチャット」 */
const chatMeHtml = () => (CHAT_ON && ME.registeredAt ? `<h2 class="sec">お店とのチャット</h2>
      ${chatCard()}
      <div id="mePushBox">${chatPushHtml(true)}</div>` : '');

/* ---------- 動かす（app.js の最後で chatStart を呼ぶ） ---------- */
function chatStart() {
  if (!CHAT_ON || PREVIEW) return;
  chatBadge();
  // チャットの画面：CHAT.peek なら peekEvery ごとに変わったかを聞く（変わったときだけ読む）。念のため1分ごとに読む。peek を使わないあいだは every ごとに読む
  if (CHAT_PEEK) {
    setInterval(() => { if (routeName() === 'chat') chatCheck(); }, CHAT.peekEvery);
    setInterval(() => { if (routeName() === 'chat') chatPull(); }, 60000);
  } else {
    setInterval(() => { if (routeName() === 'chat') chatPull(); }, CHAT.every);
  }
  document.addEventListener('visibilitychange', () => chatCheck(routeName() === 'chat'));
  window.addEventListener('hashchange', () => {
    if (routeName() !== 'chat') return chatCheck();   // チャットの画面は、開いたときに viewChat の after で読む
    if (!sheet.hidden) closeSheet();   // アレルギーの一覧（下から出る紙）の「チャットで聞く」から来たとき、紙を閉じる
  });
  document.addEventListener('input', e => { if (e.target.id === 'chat-text') chatInputFit(); });
  document.addEventListener('change', e => { if (e.target.id === 'promo-me' && CHAT_PROMO) chatPromoSet(e.target); });
  // sw.js から：push が届いた（kind: 'chat'）→ すぐ読む。通知を押した（kind: 'open'）→ チャットの画面へ
  navigator.serviceWorker?.addEventListener('message', e => {
    const d = e.data;
    if (!d || d.type !== 'baguru-app') return;
    if (d.kind === 'chat') chatPull(true);
    if (d.kind === 'open' && d.hash === '#chat') {
      if (location.hash === '#chat') chatPull(true); else location.hash = '#chat';
    }
  });
  setTimeout(() => chatCheck(true), 1500);   // 開いたとき（ほかの読み込みのあとで）
}
