// 設定1〜6の可能性を「ベイズ推定」で計算する
// 考え方: 各設定で「今の回数が出る確からしさ」を計算し、全体が100%になるよう割合にする

// 項目ごとの確率（設定1〜6の6個）を返す。denoms は「1/○○」の○○、probs は 0〜1 の割合
export function itemProbs(item) {
  return item.probs ?? item.denoms.map(d => 1 / d);
}

// 示唆の項目か（終了画面・招待状など、出たら押すもの）
export const isHint = item => item.type === 'hint';

// 計算に使う示唆か（「設定4以上濃厚」「設定1否定」のように、ありえない設定がはっきりするもの）
// allow がない示唆（「高設定示唆（弱）」など出現率が非公開のもの）は記録だけで、計算には使わない
export const isHardHint = item => isHint(item) && Array.isArray(item.allow);

// 試行回数（何回のうち何回出たか、の「何回」）
// 通常は総ゲーム数。base があれば、その項目の回数（例: BIG 1回あたり）
export function trials(item, obs) {
  return item.base ? (obs.counts[item.base] || 0) : (obs.games || 0);
}

// items: 機種データの判別項目、obs: { games: 総ゲーム数, counts: { 項目id: 回数 } }
// 戻り値の conflict が true のときは、示唆どうしが矛盾している（押し間違いの可能性）
export function estimate(items, obs) {
  const logL = [0, 0, 0, 0, 0, 0]; // 設定ごとの「確からしさ」（桁あふれを防ぐため対数で持つ）
  const used = [], skipped = [];
  for (const it of items) {
    const k = obs.counts[it.id] || 0;
    if (isHint(it)) {
      // 示唆: 1回でも出ていれば、ありえない設定（allow が 0）を除外する
      if (k > 0 && isHardHint(it)) {
        it.allow.forEach((a, s) => { if (!a) logL[s] = -Infinity; });
        used.push(it);
      }
      continue;
    }
    const n = trials(it, obs);
    if (n <= 0) continue;
    if (k > n) { skipped.push(it); continue; } // 回数が分母を超えるのは入力ミスなので外す
    itemProbs(it).forEach((p, s) => {
      logL[s] += k * Math.log(p) + (n - k) * Math.log1p(-p);
    });
    used.push(it);
  }
  // どの設定も同じくらいありうる、という前提から出発して割合にする
  const max = Math.max(...logL);
  if (max === -Infinity) {
    return { pct: [0, 0, 0, 0, 0, 0], used, skipped, conflict: true };
  }
  const w = logL.map(x => Math.exp(x - max));
  const sum = w.reduce((a, b) => a + b, 0);
  return { pct: w.map(x => (x / sum) * 100), used, skipped, conflict: false };
}
