// 設定1〜6の可能性を「ベイズ推定」で計算する
// 考え方: 各設定で「今の回数が出る確からしさ」を計算し、全体が100%になるよう割合にする

// 項目ごとの確率（設定1〜6の6個）を返す。denoms は「1/○○」の○○、probs は 0〜1 の割合
export function itemProbs(item) {
  return item.probs ?? item.denoms.map(d => 1 / d);
}

// 示唆の項目か（終了画面・招待状など、出たら押すもの）
export const isHint = item => item.type === 'hint';

// 確定系の示唆か（「設定4以上濃厚」「設定1否定」のように、ありえない設定がはっきりするもの）
export const isHardHint = item => isHint(item) && Array.isArray(item.allow);

// 弱い示唆（「高設定示唆（強）」「偶数示唆」など）に使う、あらかじめ決めた係数
// 数字は「その示唆が1回出たとき、設定ごとにどれくらい出やすいとみなすか」の比率。
// 解析サイトに出現率が載っていないことが多いため、独自に控えめな値にしている（推定）。
// 機種データに weights（6個の数字）を書けば、そちらが優先される
export const SOFT_PRESETS = {
  'high-weak':   [1.0, 1.1, 1.2, 1.3, 1.4, 1.5], // 高設定示唆（弱）
  'high-mid':    [1.0, 1.2, 1.4, 1.6, 1.8, 2.0], // 高設定示唆（中）
  'high-strong': [1.0, 1.4, 1.8, 2.2, 2.6, 3.0], // 高設定示唆（強）
  'odd-weak':    [1.3, 1.0, 1.3, 1.0, 1.3, 1.0], // 奇数設定示唆（弱）
  'odd':         [1.5, 1.0, 1.5, 1.0, 1.5, 1.0], // 奇数設定示唆
  'odd-strong':  [1.8, 1.0, 1.8, 1.0, 1.8, 1.0], // 奇数設定示唆（強）
  'even-weak':   [1.0, 1.3, 1.0, 1.3, 1.0, 1.3], // 偶数設定示唆（弱）
  'even':        [1.0, 1.5, 1.0, 1.5, 1.0, 1.5], // 偶数設定示唆
  'even-strong': [1.0, 1.8, 1.0, 1.8, 1.0, 1.8], // 偶数設定示唆（強）
  // ごく弱い: 1回に何度も出る示唆用（エンディングのカードなど）。回数が多くても効きすぎないように
  'high-tiny':   [1.0, 1.02, 1.04, 1.06, 1.08, 1.10],
  'high-small':  [1.0, 1.03, 1.06, 1.09, 1.12, 1.15],
  'odd-tiny':    [1.03, 1.0, 1.03, 1.0, 1.03, 1.0],
  'even-tiny':   [1.0, 1.03, 1.0, 1.03, 1.0, 1.03],
  // 小さい: 奇数／偶数示唆のうち、少し強めのもの（エンディングの強カード、AT終了画面など）
  'odd-small':   [1.05, 1.0, 1.05, 1.0, 1.05, 1.0],
  'even-small':  [1.0, 1.05, 1.0, 1.05, 1.0, 1.05]
};

export const softWeights = item => item.weights ?? SOFT_PRESETS[item.soft] ?? null;

// 弱い示唆か（係数付きで、控えめに計算へ入れるもの）
export const isSoftHint = item => isHint(item) && !isHardHint(item) && !!softWeights(item);

// AT中ゲーム数 = 総ゲーム数 − 通常時ゲーム数（両方入っていて、矛盾がないときだけ。それ以外は null）
// obs.games = 通常時ゲーム数、obs.totalGames = 総ゲーム数（AT込み）
export function atGames(obs) {
  const total = obs.totalGames || 0, normal = obs.games || 0;
  return total > 0 && normal > 0 && total >= normal ? total - normal : null;
}

// 試行回数（何回のうち何回出たか、の「何回」）
// - base があれば、その項目の回数（例: BIG 1回あたり）
// - per: 'total' なら総ゲーム数、'at' なら AT中ゲーム数、指定なしなら通常時ゲーム数
export function trials(item, obs) {
  if (item.base) return obs.counts[item.base] || 0;
  if (item.per === 'total') return obs.totalGames || 0;
  if (item.per === 'at') return atGames(obs) ?? 0;
  return obs.games || 0;
}

// items: 機種データの判別項目、obs: { games: 総ゲーム数, counts: { 項目id: 回数 } }
// options.soft: 弱い示唆を計算に入れるか（初期値: 入れる）
// 戻り値の conflict が true のときは、示唆どうしが矛盾している（押し間違いの可能性）
// options.exists: その機種にある設定（例: 設定5がない台は [1,1,1,1,0,1]）。ない設定は最初から0%
export function estimate(items, obs, { soft = true, exists = null } = {}) {
  // 設定ごとの「確からしさ」（桁あふれを防ぐため対数で持つ）
  const logL = exists ? exists.map(e => (e ? 0 : -Infinity)) : [0, 0, 0, 0, 0, 0];
  const used = [], skipped = [];
  for (const it of items) {
    const k = obs.counts[it.id] || 0;
    if (isHint(it)) {
      if (k <= 0) continue;
      if (isHardHint(it)) {
        // 確定系: ありえない設定（allow が 0）を除外する
        it.allow.forEach((a, s) => { if (!a) logL[s] = -Infinity; });
        used.push(it);
      } else if (soft && isSoftHint(it)) {
        // 弱い示唆: 出た回数だけ係数をかける（何回も出るほど効く）
        softWeights(it).forEach((w, s) => { logL[s] += k * Math.log(w); });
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
