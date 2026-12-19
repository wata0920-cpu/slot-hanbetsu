// 機種データ（machines/<id>.json）の点検
// 使い方（リポジトリの一番上で）: node .claude/skills/add-slot-machine/scripts/check-machine.mjs <機種id>
//
// 1. 形のチェック: 画面プログラム（js/app.js・js/bayes.js・js/modes.js）が読める形か
// 2. 理想値テスト: 各設定の確率どおりに回した回数を入れて、設定1の台なら低設定、設定6の台なら高設定が有力になるか
// 3. 示唆テスト: 「濃厚」「否定」を1回押したとき、ありえない設定が0%になるか
// エラーがあれば終了コード 1。警告は直さなくても動くが、確認したほうがよいもの
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execSync } from 'node:child_process';

const id = process.argv[2];
if (!id) { console.error('使い方: node check-machine.mjs <機種id>'); process.exit(2); }
const root = process.cwd();
const rel = p => path.join(root, p);
const errors = [], warns = [];
const err = m => errors.push(m), warn = m => warns.push(m);

const readJSON = p => {
  try { return JSON.parse(fs.readFileSync(rel(p), 'utf8')); }
  catch (e) { err(`${p} が読めません: ${e.message}`); return null; }
};

const mc = readJSON(`machines/${id}.json`);
const index = readJSON('machines/index.json');
if (!mc) report();

const bayes = await import(pathToFileURL(rel('js/bayes.js')).href);
const modesLib = await import(pathToFileURL(rel('js/modes.js')).href);
const { itemProbs, isHint, isHardHint, isSoftHint, softWeights, SOFT_PRESETS, estimate } = bayes;

const six = (a, name, test = x => typeof x === 'number' && isFinite(x)) => {
  if (!Array.isArray(a) || a.length !== 6) return err(`${name}: 設定1〜6の6個の数字が必要です`), false;
  if (!a.every(test)) return err(`${name}: 値がおかしいです（${JSON.stringify(a)}）`), false;
  return true;
};

// ── 1. 形のチェック ──
if (mc.id !== id) err(`id "${mc.id}" がファイル名 "${id}" と違います`);
for (const k of ['name', 'maker', 'updated', 'gamesLabel', 'gamesNote']) if (!mc[k]) err(`"${k}" がありません`);
if (mc.updated && !/^\d{4}-\d{2}-\d{2}$/.test(mc.updated)) err(`updated は YYYY-MM-DD の形にしてください（${mc.updated}）`);
if (!mc.sources?.length) err('sources（出典）がありません');
mc.sources?.forEach((s, i) => { if (!s.name || !/^https?:\/\//.test(s.url ?? '')) err(`sources[${i}] に name と url が必要です`); });
if (!mc.items?.length) err('items（判別項目）がありません');

const entry = index?.machines?.find(m => m.id === id);
if (!entry) err('machines/index.json に登録されていません');
else {
  if (entry.name !== mc.name) warn(`index.json の name（${entry.name}）が機種データ（${mc.name}）と違います`);
  if (entry.updated !== mc.updated) warn(`index.json の updated（${entry.updated}）が機種データ（${mc.updated}）と違います`);
}

const ids = new Set();
for (const it of mc.items ?? []) {
  const name = `項目 ${it.id ?? '(idなし)'}`;
  if (!it.id) err(`${name}: id がありません`);
  if (ids.has(it.id)) err(`${name}: id が重複しています`);
  ids.add(it.id);
  if (!it.label || !it.group) err(`${name}: label と group が必要です`);
  if (isHint(it)) {
    if (!it.effect) warn(`${name}: effect（何の示唆か）がありません`);
    if (it.allow) {
      if (six(it.allow, `${name} の allow`, x => x === 0 || x === 1) && !it.allow.includes(1)) err(`${name}: allow が全部0です`);
    } else if (it.weights) six(it.weights, `${name} の weights`, x => typeof x === 'number' && x > 0);
    else if (it.soft) { if (!SOFT_PRESETS[it.soft]) err(`${name}: soft "${it.soft}" は js/bayes.js の SOFT_PRESETS にありません`); }
    else warn(`${name}: allow も soft も weights もないので、計算には使われません（記録だけ）`);
  } else {
    if (it.denoms) six(it.denoms, `${name} の denoms`, x => typeof x === 'number' && x > 1);
    else if (it.probs) six(it.probs, `${name} の probs`, x => typeof x === 'number' && x > 0 && x < 1);
    else err(`${name}: denoms（1/○○ の○○）か probs（割合）が必要です`);
    if (it.base && !(mc.items ?? []).some(x => x.id === it.base)) err(`${name}: base "${it.base}" という項目がありません`);
    if (it.per && !['total', 'at'].includes(it.per)) err(`${name}: per は "total" か "at" です`);
    // 設定1→6で単調でない（逆転がある）ときは、表の読み違いの可能性がある
    const p = itemProbs(it);
    const up = p.every((v, i) => i === 0 || v >= p[i - 1]), down = p.every((v, i) => i === 0 || v <= p[i - 1]);
    if (!up && !down) warn(`${name}: 設定1→6で数値が上下しています。読み違いでないか確認（${(it.denoms ?? it.probs).join(' / ')}）`);
    if (Math.max(...p) / Math.min(...p) < 1.02) warn(`${name}: 設定差がほぼありません（判別に効きません）`);
  }
}
// settings: その機種にある設定（設定5がない台など）。書くなら6個の0/1
if (mc.settings !== undefined && (!Array.isArray(mc.settings) || mc.settings.length !== 6 || mc.settings.some(v => v !== 0 && v !== 1) || !mc.settings[5] || mc.settings.filter(Boolean).length < 2))
  err('settings は [1,1,1,1,0,1] のような6個の0/1（設定6は1、ある設定が2つ以上）にしてください');
for (const r of mc.reference ?? []) if (!r.label || !Array.isArray(r.values) || r.values.length !== 6) err(`reference "${r.label}": values は6個必要です`);

// 当たり履歴
const hist = mc.history;
if (hist) {
  const fids = (hist.fields ?? []).map(f => f.id);
  if (new Set(fids).size !== fids.length) err('history.fields の id が重複しています');
  for (const t of hist.types ?? []) {
    const name = `履歴の種類 ${t.id}`;
    if (!t.id || !t.label) err(`${name}: id と label が必要です`);
    for (const c of t.count == null ? [] : [].concat(t.count)) if (!ids.has(c)) err(`${name}: count "${c}" という項目がありません`);
    if (t.outcome) {
      const ok = v => v === 'at' || v === 'fail';
      if (typeof t.outcome === 'string') { if (!ok(t.outcome)) err(`${name}: outcome は "at" か "fail" です`); }
      else for (const [r, v] of Object.entries(t.outcome)) {
        if (!(t.results ?? []).includes(r)) err(`${name}: outcome の "${r}" が results にありません`);
        if (!ok(v)) err(`${name}: outcome の値は "at" か "fail" です`);
      }
    }
  }
}

// モード判定
const M = mc.modes;
if (M) {
  const n = M.names?.length ?? 0;
  if (n < 2) err('modes.names にモード名を並べてください');
  if (!hist) err('modes を使うには history が必要です');
  else if (!hist.fields?.some(f => f.id === M.field)) err(`modes.field "${M.field}" が history.fields にありません`);
  if (!Array.isArray(M.lag) || M.lag.length !== 2 || !(M.lag[0] <= M.lag[1])) err('modes.lag は [最小, 最大] の2個です');
  const lenN = (a, name) => { if (!Array.isArray(a) || a.length !== n) err(`${name}: モードの数（${n}個）と同じ長さにしてください`); };
  for (const [z, a] of Object.entries(M.zones ?? {})) { if (!(Number(z) > 0)) err(`modes.zones のキー "${z}" はゲーム数（数字）にしてください`); lenN(a, `modes.zones["${z}"]`); }
  if (!Object.keys(M.zones ?? {}).length) err('modes.zones がありません');
  lenN(M.noDrop, 'modes.noDrop');
  if (M.kakenuke) lenN(M.kakenuke, 'modes.kakenuke');
  for (const c of M.cards ?? []) { if (!c.id || !c.label) err('modes.cards の各カードに id と label が必要です'); lenN(c.allow, `modes.cards "${c.label}" の allow`); }
  if (M.tips && mc.tips) warn('tips が modes.tips と tips の両方にあります。表示されるのは tips だけです');
  if (!(hist?.types ?? []).some(t => t.zone)) warn('history.types に zone: true の種類がないので、ゾーンからのモード判定は働きません');
}

// Tips（モード判定のある台は modes.tips、ない台は tips）
for (const tp of mc.tips ?? M?.tips ?? []) {
  if (!tp.title) err('Tips に title のないものがあります');
  if (tp.table) {
    const w = tp.table.head?.length;
    if (!w) err(`Tips「${tp.title}」: table.head がありません`);
    tp.table.rows?.forEach((r, i) => { if (r.length !== w) err(`Tips「${tp.title}」: ${i + 1}行目の列数（${r.length}）が見出し（${w}）と違います`); });
  }
  if (!tp.table && !tp.lines?.length) warn(`Tips「${tp.title}」に中身がありません`);
}

// sw.js のキャッシュ番号を上げ忘れていないか（git が使えるときだけ）
try {
  const now = fs.readFileSync(rel('sw.js'), 'utf8').match(/const CACHE = '([^']+)'/)?.[1];
  const head = execSync('git show HEAD:sw.js', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/const CACHE = '([^']+)'/)?.[1];
  if (now && head && now === head) warn(`sw.js の CACHE が前回のコミットと同じ（${now}）です。公開前に番号を1つ上げてください`);
} catch { /* git がない環境では飛ばす */ }

// ── 2. 理想値テスト ──
// 示唆以外の項目を「全部数えた」として、設定sの確率どおりの回数を入れる
const G = 4000; // 通常時ゲーム数
const sim = s => {
  const obs = { games: G, totalGames: Math.round(G * 1.3), counts: {}, tracked: {} };
  const items = (mc.items ?? []).filter(it => !isHint(it));
  const at = obs.totalGames - obs.games;
  for (const it of items.filter(it => !it.base)) {
    const n = it.per === 'total' ? obs.totalGames : it.per === 'at' ? at : G;
    obs.counts[it.id] = n * itemProbs(it)[s]; // 丸めない（まれな項目で0.5回→1回になり向きが狂うため）
  }
  for (const it of items.filter(it => it.base)) obs.counts[it.id] = (obs.counts[it.base] || 0) * itemProbs(it)[s];
  return estimate(items, obs, { exists: mc.settings }).pct;
};
const fmt = a => a.map(p => p.toFixed(1)).join(' / ');
const lines = [];
if (!errors.length && (mc.items ?? []).some(it => !isHint(it))) {
  const low = mc.settings ? mc.settings.indexOf(1) : 0; // いちばん低い設定（設定1がない台もある）
  for (const s of [low, 5]) {
    const pct = sim(s);
    const best = pct.indexOf(Math.max(...pct));
    lines.push(`  設定${s + 1}の理想値（通常時${G}G）→ ${fmt(pct)}  最有力: 設定${best + 1}`);
    if (s === low && best > low + 2) err(`理想値テスト: 設定${low + 1}の台なのに設定${best + 1}が最有力です（数値の向きを確認）`);
    if (s === 5 && best < 3) err(`理想値テスト: 設定6の台なのに設定${best + 1}が最有力です（数値の向きを確認）`);
  }
}

// ── 3. 示唆テスト ──
for (const it of (mc.items ?? []).filter(isHardHint)) {
  const r = estimate([it], { games: 0, counts: { [it.id]: 1 }, tracked: {} });
  const bad = it.allow.some((a, s) => !a && r.pct[s] > 0);
  if (bad) err(`示唆テスト: 「${it.label}」を押しても除外されない設定があります`);
}
const soft = (mc.items ?? []).filter(isSoftHint);
if (soft.length) lines.push(`  弱い示唆（係数）: ${soft.map(it => `${it.label}=×${Math.max(...softWeights(it))}`).join('、')}`);

// モード判定が動くか（ゾーンごとに1回当てた履歴で）
if (M && !errors.length) {
  try {
    const t = hist.types.find(x => x.zone);
    const z = Object.keys(M.zones)[0];
    const v = Number(z) + Math.round((M.lag[0] + M.lag[1]) / 2);
    const tr = modesLib.trackModes(M, hist.types, [{ id: 'x', type: t.id, fields: { [M.field]: String(v) } }]);
    lines.push(`  モード判定: ${M.field}=${v} で当選 → 「${modesLib.modeText(M, tr.rows[0].set) ?? '判定なし'}」（${tr.rows[0].why.join('・') || '根拠なし'}）`);
  } catch (e) { err(`モード判定でエラー: ${e.message}`); }
}

report();

function report() {
  console.log(`■ ${id} の点検結果`);
  if (lines.length) console.log(lines.join('\n'));
  if (warns.length) console.log('警告:\n' + warns.map(w => '  - ' + w).join('\n'));
  if (errors.length) { console.log('エラー:\n' + errors.map(e => '  - ' + e).join('\n')); process.exit(1); }
  console.log('OK（エラーなし）');
  process.exit(0);
}
