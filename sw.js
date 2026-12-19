// Service Worker（サービスワーカー）
// ブラウザの裏で動く小さなプログラム。一度開いたファイルを端末に保存（キャッシュ）しておき、
// 電波がないときはそこから表示することで、オフラインでも使えるようにする。

// アプリの部品を変えたときは、この番号を上げると古い保存分が入れ替わる
const CACHE = 'hanbetsu-v42';

// 最初に必ず保存しておくファイル
const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/bayes.js',
  'js/modes.js',
  'js/cloud.js',
  'js/firebase-config.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'machines/index.json'
];

// Firebase の部品（Google の CDN から読み込む）。オフラインでもログイン状態や記録を扱えるよう保存しておく
// ※ js/cloud.js の版の番号と合わせる
const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/';
const FIREBASE_FILES = ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js']
  .map(f => `${FIREBASE_SDK}13.4.0/${f}`);

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' = ブラウザの一時保存を使わず、必ず最新のファイルを取りに行く
    await cache.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
    await cache.addAll(FIREBASE_FILES).catch(() => {}); // 失敗しても判別は使えるので止めない
    await cacheAllMachines(cache, await cache.match('machines/index.json'));
    await self.skipWaiting();
  })());
});

// 機種一覧に載っている全機種のデータを保存しておく
// → ホールで電波がなくても、一度開いたことがなくてもどの台でも開ける
async function cacheAllMachines(cache, indexRes) {
  try {
    const { machines } = await indexRes.clone().json();
    const paths = machines.map(m => `machines/${m.id}.json`);
    const missing = [];
    for (const p of paths) if (!(await cache.match(p))) missing.push(p);
    await cache.addAll(missing);
  } catch {}
}

// 古い番号の保存分を消す
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;

  // Firebase の部品は版ごとに中身が変わらないので、保存分があればそれを使う
  if (req.url.startsWith(FIREBASE_SDK)) {
    e.respondWith(caches.open(CACHE).then(async cache =>
      (await cache.match(req)) ?? fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; })));
    return;
  }
  if (url.origin !== location.origin) return; // それ以外の外部への通信（ログイン・記録の送信など）は触らない

  // 画面の部品も機種データも「ネット優先」: 電波があれば常に最新版を使う。
  // （以前は画面の部品だけ保存分を先に出していたが、古い部品と新しい機種データが
  //   組み合わさってエラーになったため、すべて同じやり方にそろえた）
  // ホールで電波が弱いと待たされるため、3秒で諦めて保存分を出す
  e.respondWith(networkFirst(req, 3000));
});

async function networkFirst(req, timeout) {
  const cache = await caches.open(CACHE);
  try {
    // cache: 'no-cache' = ブラウザの一時保存（最大10分ほど残る）を使わず、サーバーに更新を確認する
    // （ページそのものの読み込みは、決まりで設定を付けられないので URL で取り直す）
    const fresh = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache' }) : fetch(req, { cache: 'no-cache' });
    const res = await Promise.race([
      fresh,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeout))
    ]);
    if (res.ok) {
      await cache.put(req, res.clone());
      // 機種一覧が新しくなったら、増えた台のデータも保存しておく
      if (new URL(req.url).pathname.endsWith('/machines/index.json')) cacheAllMachines(cache, res);
    }
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    // ページそのものを開こうとしたときは、保存してあるトップページを出す
    if (req.mode === 'navigate') {
      const index = await cache.match('index.html');
      if (index) return index;
    }
    return new Response(JSON.stringify({ error: 'offline' }), {
      status: 503, headers: { 'Content-Type': 'application/json' }
    });
  }
}
