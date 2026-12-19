// 通常時のモード（内部状態）を、当たり履歴から推定する
// 機種データの "modes" に書いたルールだけで動く（機種ごとのプログラムは書かない）
//
// 考え方: 「ありうるモード」の集合を、6個の true/false の並びで持つ。
//   例 [false, true, true, true, true, true] = 通常B以上
// 1. 前の当たりの結果から引き継ぐ（AT駆け抜け→B以上、CZ失敗→同じモード以上 など）
// 2. この当たりが何Gのゾーンだったか（液晶右下の数字）で絞る
// 3. 2つを合わせたものが「この回のモード」。そこから次の回へ引き継ぐ

const ALL = n => Array(n).fill(true);
const and = (a, b) => a.map((v, i) => v && !!b[i]);
const any = a => a.some(Boolean);
const same = (a, b) => a.every((v, i) => v === b[i]);

// 液晶右下の数字（前兆込み）から、当選したゾーンを探す
// 前兆の長さ（lag の範囲）を差し引いた位置にあるゾーンを1つ選ぶ。なければ null
export function findZone(modes, value) {
  const v = Number(value);
  if (!(v > 0)) return null;
  const [lo, hi] = modes.lag;
  const hits = Object.keys(modes.zones).map(Number).filter(z => v - z >= lo && v - z <= hi);
  return hits.length === 1 ? hits[0] : null;
}

// 結果（成功/失敗）から、この当たりの後に何が起きるか: 'at' / 'fail' / null（未定）
export function outcomeOf(type, h) {
  const o = type?.outcome;
  if (!o) return null;
  return typeof o === 'string' ? o : (h.result ? o[h.result] ?? null : null);
}

// 履歴（古い順）を順に見て、各回のモードと「今のモード」を出す
export function trackModes(modes, types, history) {
  const n = modes.names.length;
  const typeOf = id => types.find(t => t.id === id);
  const rows = [];
  let carry = ALL(n), carryWhy = []; // 前の回から引き継いだ情報

  history.forEach((h, idx) => {
    const t = typeOf(h.type);
    const no = idx + 1;
    // この回のモード
    let set = carry.slice(), why = [...carryWhy], zone = null, zoneMsg = null;
    if (t?.zone) {
      const v = h.fields?.[modes.field];
      zone = findZone(modes, v);
      if (zone != null) {
        const z = modes.zones[zone];
        const next = and(set, z);
        if (any(next)) {
          if (!same(next, set)) why.push(`${zone}Gゾーン当選`);
          set = next;
        } else { // 引き継ぎと食い違う（入力違いや朝一など）→ ゾーンの情報だけ使う
          set = z.map(Boolean); why = [`${zone}Gゾーン当選（前回からの情報と食い違い）`];
        }
      } else if (Number(v) > 0) zoneMsg = 'ゾーン外の数字（判定なし）';
    }
    const row = { id: h.id, no, set, why, zone, zoneMsg };

    // 次の回へ引き継ぐ
    const oc = outcomeOf(t, h);
    if (oc === 'fail') {
      // CZ失敗: 下がらないモードならそのモード以上。天国など下がりうるモードが入っていたら不明
      let next = ALL(n).map(() => false);
      set.forEach((on, m) => {
        if (!on) return;
        if (modes.noDrop[m]) for (let k = m; k < n; k++) next[k] = true;
        else next = ALL(n);
      });
      let nwhy = any(next) && !next.every(Boolean) ? [`#${no} CZ失敗でモード維持`] : [];
      const card = modes.cards?.find(c => c.id === h.card);
      if (card) {
        const withCard = and(next, card.allow);
        if (any(withCard)) { if (!same(withCard, next)) nwhy.push(`#${no} 終了画面「${card.label}」`); next = withCard; }
        else { next = card.allow.map(Boolean); nwhy = [`#${no} 終了画面「${card.label}」`]; }
      }
      carry = next; carryWhy = nwhy;
    } else if (oc === 'at') {
      // AT終了後は前のモードに関係なく選び直し。駆け抜けなら下限あり
      carry = h.kake ? modes.kakenuke.map(Boolean) : ALL(n);
      carryWhy = h.kake ? [`#${no} AT駆け抜け`] : [];
    } else {
      carry = ALL(n); carryWhy = []; // 結果がまだ → 次の回は分からない
    }
    row.outcome = oc;
    rows.push(row);
  });
  return { rows, now: { set: carry, why: carryWhy } };
}

// 集合を「通常B以上」「天国濃厚」などの文字にする。何も分からなければ null
export function modeText(modes, set) {
  const names = modes.names, n = names.length;
  const on = set.map((v, i) => v ? i : -1).filter(i => i >= 0);
  if (on.length === n || on.length === 0) return null;
  if (on.length === 1) return `${names[on[0]]}濃厚`;
  const first = on[0];
  if (on.length === n - first) return `${names[first]}以上濃厚`; // first から最後まで全部ある
  const off = set.map((v, i) => v ? -1 : i).filter(i => i >= 0);
  if (off.length <= 2) return `${off.map(i => names[i]).join('・')}否定`;
  return `${on.map(i => names[i]).join('／')}のどれか`;
}
