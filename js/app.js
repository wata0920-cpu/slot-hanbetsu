// 画面の表示と操作をまとめたファイル
// URL の「#」以降で画面を切り替える（# なし = トップ、#m-機種id = その台の判別画面）
import { estimate, itemProbs, trials } from './bayes.js';

{
  const view = document.getElementById('view');

  // 機種データの文字をそのまま画面に出すと危ないので、記号を置き換える（エスケープ）
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // 端末内の保存（localStorage）。カウントは押すたびに自動で保存され、
  // 開き直しても残る。消えるのは「リセット」を押したときだけ
  const store = {
    ok: (() => { // この端末で保存できるか最初に試す
      try { localStorage.setItem('hanbetsu:test', '1'); localStorage.removeItem('hanbetsu:test'); return true; }
      catch { return false; }
    })(),
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch {} }
  };

  // 画面を切り替えるたびに、前の画面のボタン処理を外す（重なって二重に数えないように）
  let screen = null;
  const newScreen = () => { screen?.abort(); screen = new AbortController(); return screen.signal; };

  async function getJSON(path) {
    const r = await fetch(path, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${path} を読めませんでした（${r.status}）`);
    return r.json();
  }

  let list = null; // 機種一覧（machines/index.json）

  async function route() {
    const h = location.hash.slice(1);
    try {
      list ??= await getJSON('machines/index.json');
      if (h.startsWith('m-')) {
        const meta = list.machines.find(m => m.id === h.slice(2));
        if (!meta) showTop('その台は見つかりませんでした。');
        else showMachine(await getJSON(`machines/${meta.id}.json`));
      } else showTop();
    } catch (e) {
      view.innerHTML = `<p class="err">${esc(e.message)}</p><p><a href="#">トップへ戻る</a></p>`;
    }
    scrollTo(0, 0);
  }

  // ───────── トップページ（台を選ぶ） ─────────
  function showTop(msg) {
    newScreen();
    document.title = 'スロット設定判別';
    view.innerHTML = `
      <header class="hero">
        <h1>今から打つ台は？</h1>
        <p>台を選ぶと判別画面に進みます。</p>
      </header>
      ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
      <input id="q" type="search" placeholder="機種名で絞り込む" aria-label="機種名で絞り込む">
      <ul class="machines" id="machines"></ul>`;
    const ul = document.getElementById('machines');
    const draw = q => {
      const hit = list.machines.filter(m => m.name.includes(q));
      ul.innerHTML = hit.length ? hit.map(m => `
        <li><a href="#m-${esc(m.id)}">
          <b>${esc(m.name)}</b>
          <span>${esc(m.maker)}・${esc(m.updated)} 更新</span>
        </a></li>`).join('') : '<li class="muted">該当する台がありません</li>';
    };
    document.getElementById('q').addEventListener('input', e => draw(e.target.value.trim()));
    draw('');
  }

  // ───────── 判別画面 ─────────
  function showMachine(mc) {
    const signal = newScreen();
    document.title = `${mc.name}｜設定判別`;
    const key = 'hanbetsu:obs:' + mc.id; // 途中経過の保存場所（台ごと）
    const obs = store.get(key) ?? { games: 0, counts: {} };
    obs.counts ??= {};
    const byId = Object.fromEntries(mc.items.map(i => [i.id, i]));
    const groups = [...new Set(mc.items.map(i => i.group))];
    const fmt = (it, p) => it.probs ? `${(p * 100).toFixed(1)}%` : `1/${(1 / p).toFixed(1)}`;
    const unit = it => it.base ? `${byId[it.base]?.label ?? it.base} 1回あたり` : '';
    const warned = mc.items.filter(i => i.unverified);

    view.innerHTML = `
      <a class="back" href="#">← 台を選ぶ</a>
      <h1>${esc(mc.name)}</h1>
      ${mc.isSample ? '<p class="note">動作確認用の仮データです。実在の機種の数値ではありません。</p>' : ''}
      ${store.ok ? '' : '<p class="err small">この端末ではデータを保存できません。開き直すとカウントが消えます。Safari のプライベートブラウズ中なら、通常のタブで開いてください。</p>'}

      <label class="games" for="games"><span>総ゲーム数</span>
        <input id="games" type="number" inputmode="numeric" min="0" placeholder="0" value="${obs.games || ''}">
      </label>

      ${groups.map(g => `
        <section class="group">
          <h2>${esc(g)}</h2>
          <div class="list">
          ${mc.items.filter(i => i.group === g).map(it => `
            <div class="counter" data-id="${esc(it.id)}">
              <div class="info">
                <b>${esc(it.label)}${it.unverified ? '<span class="warn">要注意</span>' : ''}</b>
                <small>${esc(unit(it))}${unit(it) ? '・' : ''}<span data-rate="${esc(it.id)}">—</span></small>
              </div>
              <button class="minus" data-d="-1" aria-label="${esc(it.label)}を1減らす">−</button>
              <output data-count="${esc(it.id)}">0</output>
              <button class="plus" data-d="1" aria-label="${esc(it.label)}を1増やす">+</button>
            </div>`).join('')}
          </div>
        </section>`).join('')}

      <section class="result">
        <h2>設定ごとの可能性</h2>
        <div id="bars"></div>
        <p id="rmsg" class="muted"></p>
      </section>

      <details class="spec">
        <summary>設定差の表</summary>
        <div class="scroll"><table>
          <thead><tr><th>項目</th>${[1, 2, 3, 4, 5, 6].map(s => `<th>設定${s}</th>`).join('')}</tr></thead>
          <tbody>${mc.items.map(it => `<tr><th>${esc(it.label)}${it.base ? `<small>（${esc(unit(it))}）</small>` : ''}</th>${
            itemProbs(it).map(p => `<td>${fmt(it, p)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </details>

      ${warned.length || mc.notes?.length ? `
        <section class="notes">
          <h2>注意書き</h2>
          <ul>
            ${(mc.notes ?? []).map(n => `<li>${esc(n)}</li>`).join('')}
            ${warned.map(i => `<li><b>${esc(i.label)}</b>：${esc(i.note ?? '数値の裏が取れていません。')}</li>`).join('')}
          </ul>
        </section>` : ''}

      <section class="notes">
        <h2>出典</h2>
        ${mc.sources?.length
          ? `<ul>${mc.sources.map(s => `<li><a href="${esc(s.url)}" rel="noopener">${esc(s.name)}</a></li>`).join('')}</ul>`
          : '<p class="muted">出典なし（仮データ）</p>'}
        <p class="muted">データ更新日：${esc(mc.updated)}</p>
      </section>

      <p class="saved muted" id="saved">${store.ok ? '入力は自動で端末に保存されます' : ''}</p>
      <button id="reset" class="reset">カウントをリセット</button>

      <div class="dock" id="dock" aria-label="設定ごとの可能性（要約）"></div>`;

    const $ = s => view.querySelector(s);

    // 数字や％を表示し直して保存する（入力のたびに呼ぶ）
    // msg を渡したとき（＝自分で数値を変えたとき）だけ、画面上部に一瞬お知らせを出す
    function update(msg) {
      for (const it of mc.items) {
        const k = obs.counts[it.id] || 0, n = trials(it, obs);
        view.querySelector(`[data-count="${it.id}"]`).textContent = k;
        view.querySelector(`[data-rate="${it.id}"]`).textContent =
          k > 0 && n > 0 ? fmt(it, k / n) : '—';
      }
      const r = estimate(mc.items, obs);
      const top = Math.max(...r.pct);
      $('#bars').innerHTML = r.pct.map((p, s) => `
        <div class="row${p === top && r.used.length ? ' top' : ''}">
          <span>設定${s + 1}</span>
          <i style="--w:${p.toFixed(2)}%"></i>
          <b>${p.toFixed(1)}%</b>
        </div>`).join('');
      $('#dock').innerHTML = r.pct.map((p, s) => `
        <div class="${p === top && r.used.length ? 'top' : ''}"><span>${s + 1}</span><b>${p.toFixed(1)}</b></div>`).join('');
      $('#rmsg').textContent = !r.used.length
        ? '総ゲーム数を入力すると計算が始まります。'
        : r.skipped.length
          ? `回数が分母を超えている項目は計算から外しています：${r.skipped.map(i => i.label).join('、')}`
          : `${r.used.length} 項目から計算しています。ゲーム数が少ないうちは結果がぶれやすいです。`;
      const saved = store.set(key, obs);
      if (!saved && store.ok) $('#saved').textContent = '保存に失敗しました（端末の空き容量や設定を確認してください）';
      if (msg) toast(saved ? msg : '保存できませんでした', !saved);
    }

    // ＋／－ボタン（まとめて1か所で受け取る）
    view.addEventListener('click', e => {
      const b = e.target.closest('button[data-d]');
      if (!b) return;
      const id = b.closest('.counter').dataset.id;
      obs.counts[id] = Math.max(0, (obs.counts[id] || 0) + Number(b.dataset.d));
      if (b.dataset.d === '1') navigator.vibrate?.(15); // 押したことが手に伝わるよう軽く振動（対応端末のみ）
      update('保存しました');
    }, { signal });

    $('#games').addEventListener('input', e => {
      obs.games = Math.max(0, Math.floor(Number(e.target.value) || 0));
      update('保存しました');
    });

    // リセットは押し間違い防止のため2回押し
    const reset = $('#reset');
    let armed = null;
    reset.addEventListener('click', () => {
      if (!armed) {
        reset.textContent = 'もう一度押すとリセットします';
        reset.classList.add('armed');
        armed = setTimeout(() => { armed = null; reset.textContent = 'カウントをリセット'; reset.classList.remove('armed'); }, 3000);
        return;
      }
      clearTimeout(armed); armed = null;
      obs.games = 0; obs.counts = {};
      $('#games').value = '';
      reset.textContent = 'カウントをリセット'; reset.classList.remove('armed');
      update('リセットしました');
    });

    update();
  }

  // 画面上部にすっと出て、すぐ消える小さなお知らせ（トースト）
  // 続けて押したときは、出たまま表示時間だけ延ばす
  const toastEl = document.createElement('div');
  toastEl.className = 'toast';
  toastEl.setAttribute('role', 'status'); // 読み上げ機能にも伝わるように
  document.body.append(toastEl);
  let toastTimer = null;
  function toast(text, isError = false) {
    toastEl.textContent = text;
    toastEl.classList.toggle('error', isError);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1200);
  }

  // オフライン対応: Service Worker（sw.js）を登録する。使えない環境では何もしない
  navigator.serviceWorker?.register('sw.js').catch(() => {});

  addEventListener('hashchange', route);
  route();
}
