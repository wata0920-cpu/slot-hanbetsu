// クラウド（Firebase）とのやりとりをまとめたファイル
// - Google アカウントでのログイン
// - 実戦記録の保存・一覧・削除（Cloud Firestore）
// Firestore は「端末内の保存（キャッシュ）」を有効にしているので、
// 電波がないときの保存は端末にためておき、つながったときに自動でクラウドへ送られる。

// Firebase の部品をネット（CDN）から読み込む。版を変えるときは3か所とも同じ番号にする
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider,
  signInWithPopup, signInWithRedirect, getRedirectResult, signOut
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, deleteDoc, getDocs, query, orderBy, limit, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

// ───────── ログイン ─────────
let user = null;
const listeners = new Set();

// ログイン状態が分かったら（ログイン中／未ログイン）解決する
export const ready = new Promise(resolve => {
  onAuthStateChanged(auth, u => {
    user = u;
    listeners.forEach(f => f(u));
    resolve();
  });
});

export const currentUser = () => user;

// ログイン状態が変わったときに呼んでほしい処理を登録する
export function onUser(f) { listeners.add(f); return () => listeners.delete(f); }

// 別画面に移動してログインした場合（リダイレクト方式）の結果を受け取る
getRedirectResult(auth).catch(() => {});

// まず小窓（ポップアップ）でログインを試し、だめなら画面ごと移動する方式に切り替える
export async function login() {
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-closed-by-user') return; // 自分で閉じた
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment',
         'auth/cancelled-popup-request'].includes(e.code)) {
      return signInWithRedirect(auth, provider);
    }
    throw e;
  }
}

export const logout = () => signOut(auth);

// ───────── 記録 ─────────
// 保存場所: users/{自分のID}/records/{記録ID}
const records = () => collection(db, 'users', user.uid, 'records');

// 記録を保存する。端末への保存はすぐ終わり、クラウドへの送信は裏で行われる。
// synced は「クラウドに届いたら」解決する（オフライン中は電波が戻るまで待つ）
// id を渡すと、その記録を上書きする（途中保存の2回目以降）。渡さなければ新しい記録になる
export function saveRecord(rec, id = null) {
  if (!user) throw new Error('ログインしていません');
  const ref = id ? doc(records(), id) : doc(records());
  const data = { ...rec, schema: 1, updatedAt: serverTimestamp() };
  if (!id) data.createdAt = serverTimestamp();
  // merge: true = 書いた項目だけ上書きし、最初に保存した日時（createdAt）などは残す
  const synced = setDoc(ref, data, { merge: true });
  return { id: ref.id, synced };
}

// 新しい順に記録を取り出す（オフライン中は端末に保存されている分を返す）
export async function listRecords(n = 100) {
  if (!user) return [];
  const snap = await getDocs(query(records(), orderBy('clientAt', 'desc'), limit(n)));
  return snap.docs.map(d => ({ id: d.id, ...d.data(), pending: d.metadata.hasPendingWrites }));
}

export function deleteRecord(id) {
  if (!user) throw new Error('ログインしていません');
  return deleteDoc(doc(records(), id));
}
