// 画面の表示と操作をまとめたファイル
// URL の「#」以降で画面を切り替える
//   # なし = トップ、#m-機種id = その台の判別画面、#records = 記録一覧
import { estimate, itemProbs, trials, atGames, isHint, isHardHint, isSoftHint, softWeights } from './bayes.js';
import { trackModes, modeText, outcomeOf } from './modes.js';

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

  // 今日の日付（端末の時刻で YYYY-MM-DD）
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  // ───────── クラウド機能（ログイン・記録）─────────
  // 別ファイル（cloud.js）を後から読み込む。読み込めなくても判別そのものは使える
  let cloud = null, cloudFailed = false;
  const cloudReady = import('./cloud.js')
    .then(async m => {
      await m.ready;
      cloud = m;
      m.onUser(() => (location.hash === '#records' ? route() : refreshCloudUI()));
      refreshCloudUI();
      return m;
    })
    .catch(e => { console.warn(e); cloudFailed = true; refreshCloudUI(); return null; });

  // ログイン状態の表示（トップと記録一覧の上部）
  function drawAccount() {
    const el = document.getElementById('account');
    if (!el) return;
    const u = cloud?.currentUser();
    el.innerHTML = !cloud
      ? `<span class="muted">${cloudFailed ? '記録機能を読み込めませんでした（電波を確認してください）' : '記録機能を読み込み中…'}</span>`
      : u
        ? `<span class="who">ログイン中：${esc(u.displayName || u.email)}</span>
           ${location.hash === '#records' ? '' : '<a href="#records">記録を見る</a>'}
           <button class="link" data-act="logout">ログアウト</button>`
        : `<span class="muted">記録の保存にはログインが必要です</span>
           <button class="primary sm" data-act="login">Google でログイン</button>`;
  }

  // 判別画面の「記録して保存」の下の説明
  function drawSaveHint() {
    const el = document.getElementById('saveMsg');
    if (!el) return;
    el.textContent = !cloud
      ? (cloudFailed ? '記録機能を読み込めませんでした。電波のある所で一度開き直してください。' : '記録機能を読み込み中…')
      : cloud.currentUser()
        ? '途中保存はカウントを残したまま上書き、「保存して終了」は記録を確定してカウントをリセットします。'
        : 'ボタンを押すと Google のログイン画面が開きます。ログイン後にもう一度押してください。';
  }

  function refreshCloudUI() { drawAccount(); drawSaveHint(); }

  // ログイン・ログアウトのボタン（どの画面でも使えるよう、ページ全体で受け取る）
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b || !cloud) return;
    if (b.dataset.act === 'login') cloud.login().catch(err => toast(`ログインできませんでした（${err.code ?? err.message}）`, true, 3000));
    if (b.dataset.act === 'logout') cloud.logout().then(() => toast('ログアウトしました'));
  });

  // 画面の中でエラーが起きたら、画面上部に内容を出す（スマホで原因を伝えてもらうため）
  addEventListener('error', e => toast(`エラー: ${e.message}`, true, 6000));
  addEventListener('unhandledrejection', e => toast(`エラー: ${e.reason?.message ?? e.reason}`, true, 6000));

  let list = null; // 機種一覧（machines/index.json）

  async function route() {
    const h = location.hash.slice(1);
    try {
      list ??= await getJSON('machines/index.json');
      if (h.startsWith('m-')) {
        const meta = list.machines.find(m => m.id === h.slice(2));
        if (!meta) showTop('その台は見つかりませんでした。');
        else showMachine(await getJSON(`machines/${meta.id}.json`));
      } else if (h === 'records') showRecords();
      else showTop();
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
      <ul class="machines" id="machines"></ul>
      <div class="account" id="account"></div>`;
    drawAccount();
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
    obs.tracked ??= {}; // ＋か－を一度でも押した項目（＝数えている項目）
    obs.history ??= []; // 当たり履歴（打っている最中の CZ・AT などの記録）
    const hist = mc.history; // この台の履歴の設定（種類・入力欄）。ない台では履歴欄を出さない
    // 計算に使う項目: 示唆と、数えている項目だけ。
    // 数えていない項目まで「0回」として計算すると、結果が設定の低いほうへ引っぱられるため
    const counted = it => isHint(it) || obs.tracked[it.id] || (obs.counts[it.id] || 0) > 0;
    // 弱い示唆（係数付き）を計算に入れるか。全機種共通の設定として端末に覚えておく
    let useSoft = store.get('hanbetsu:soft') ?? true;
    const calc = () => estimate(mc.items.filter(counted), obs, { soft: useSoft, exists: mc.settings });
    const byId = Object.fromEntries(mc.items.map(i => [i.id, i]));
    // 設定5がない台など: その設定の列は「－」
    const noSet = s => !!mc.settings && !mc.settings[s];
    const cell = (s, v) => noSet(s) ? '－' : v;
    const groups = [...new Set(mc.items.map(i => i.group))];
    const inGroup = g => mc.items.filter(i => i.group === g);
    // 数える項目のグループと、示唆（出たら押す）のグループに分ける
    const countGroups = groups.filter(g => !inGroup(g).every(isHint));
    const hintGroups = groups.filter(g => inGroup(g).every(isHint));
    const fmt = (it, p) => it.probs ? `${(p * 100).toFixed(1)}%` : `1/${(1 / p).toFixed(1)}`;
    // 何あたりの確率か（通常時ゲーム数あたりのときは書かない）
    const unit = it => it.base ? `${byId[it.base]?.label ?? it.base} 1回あたり`
      : it.per === 'total' ? '総ゲーム数あたり'
      : it.per === 'at' ? 'AT中ゲーム数あたり'
      : '';
    // 注意書きに載せる項目（注記 note がある項目。同じ注記が何度も出ないよう、注記のある項目だけ）
    // Tips: モード判定のある台は modes.tips、ない台（ポイント管理など）は tips に書く
    const tips = mc.tips ?? mc.modes?.tips ?? [];
    const warned = mc.items.filter(i => i.note);

    // カウンター1行分（−／回数／＋）
    const counterHTML = it => `
      <div class="counter" data-id="${esc(it.id)}">
        <div class="info">
          <b>${esc(it.label)}${it.unverified ? '<span class="warn">要注意</span>' : ''}</b>
          <small>${isHint(it)
            ? `${esc(it.effect)}${isHardHint(it) ? '' : isSoftHint(it) ? '・控えめに反映' : '・計算に使わない'}`
            : `${esc(unit(it))}${unit(it) ? '・' : ''}<span data-rate="${esc(it.id)}">—</span>`}</small>
        </div>
        <button class="minus" data-d="-1" aria-label="${esc(it.label)}を1減らす">−</button>
        <output data-count="${esc(it.id)}">0</output>
        <button class="plus" data-d="1" aria-label="${esc(it.label)}を1増やす">+</button>
      </div>`;

    view.innerHTML = `
      <div class="topbar">
        <a class="back" href="#">← 台を選ぶ</a>
        <button id="clear" class="clear" title="この台のカウントとゲーム数を消します（保存した記録は消えません）">データクリア</button>
      </div>
      <h1>${esc(mc.name)}</h1>
      ${mc.isSample ? '<p class="note">動作確認用の仮データです。実在の機種の数値ではありません。</p>' : ''}
      ${store.ok ? '' : '<p class="err small">この端末ではデータを保存できません。開き直すとカウントが消えます。Safari のプライベートブラウズ中なら、通常のタブで開いてください。</p>'}

      <div class="games">
        <label for="total"><span>総ゲーム数<small>AT・CZ中も含む</small></span>
          <input id="total" type="number" inputmode="numeric" min="0" placeholder="0" value="${obs.totalGames || ''}">
        </label>
        <label for="games"><span>${esc(mc.gamesLabel ?? '通常時ゲーム数')}<small>AT・CZ中を除く</small></span>
          <input id="games" type="number" inputmode="numeric" min="0" placeholder="0" value="${obs.games || ''}">
        </label>
        <div class="atg"><span>AT中ゲーム数<small>自動計算（総 − 通常時）</small></span><b id="atg">—</b></div>
      </div>
      <p class="gnotes muted">${esc([mc.gamesNote, '＋−を押した項目だけ計算'].filter(Boolean).join('／'))}</p>

      ${hist ? `
        <section class="group history">
          <h2>当たり履歴</h2>
          ${mc.modes ? '<p class="hnow" id="hnow"></p>' : ''}
          <div class="hform">
            <div class="chips" id="htypes">${hist.types.map(t => `<button class="chip" data-htype="${esc(t.id)}" title="${esc(t.label)}">${esc(t.short ?? t.label)}</button>`).join('')}</div>
            <div class="hfields">${hist.fields.map(fl => `
              <label>${esc(fl.label)}<input id="hf-${esc(fl.id)}" inputmode="numeric" autocomplete="off" placeholder="${esc(fl.unit ?? '')}"></label>`).join('')}
            </div>
            <div class="chips" id="hresults"></div>
            <div class="chips" id="hextra"></div>
            <button id="hadd" class="primary">履歴に追加</button>
          </div>
          <ol class="hlist" id="hlist"></ol>
        </section>` : ''}

      ${countGroups.map(g => `
        <section class="group">
          <h2>${esc(g)}</h2>
          <div class="list">${inGroup(g).map(counterHTML).join('')}</div>
        </section>`).join('')}

      ${hintGroups.length ? `
        <section class="group">
          <h2>設定示唆（出たら押す）</h2>
          ${mc.items.some(isSoftHint) ? `
            <label class="switch">
              <input type="checkbox" id="soft" ${useSoft ? 'checked' : ''}>
              <span>弱い示唆（弱・強・奇数／偶数）も係数を付けて計算に入れる</span>
            </label>` : ''}
          ${hintGroups.map((g, gi) => `
            <details class="hints">
              <summary><span>${esc(g)}</span><span class="gsum" data-g="${gi}"></span></summary>
              <div class="list">${inGroup(g).map(counterHTML).join('')}</div>
            </details>`).join('')}
        </section>` : ''}

      <section class="result">
        <h2>設定ごとの可能性</h2>
        <div id="bars"></div>
        <p id="rmsg" class="muted"></p>
      </section>

      <section class="save">
        <h2>記録</h2>
        <div class="fields">
          <label class="hall">ホール<input id="hall" autocomplete="off" placeholder="例：駅前店" value="${esc(obs.hall ?? store.get('hanbetsu:hall') ?? '')}"></label>
          <label>台番号<input id="unit" inputmode="numeric" autocomplete="off" placeholder="例：123" value="${esc(obs.unit ?? '')}"></label>
          <label>日付<input id="date" type="date" value="${esc(obs.date ?? today())}"></label>
        </div>
        <div class="savebtns">
          <button id="saveMid" class="secondary">途中保存</button>
          <button id="save" class="primary">保存して終了</button>
        </div>
        <p class="small saved-state" id="saveState"></p>
        <p class="muted small" id="saveMsg"></p>
      </section>

      <details class="spec">
        <summary>設定差の表</summary>
        <div class="scroll"><table>
          <thead><tr><th>項目</th>${[1, 2, 3, 4, 5, 6].map(s => `<th>設定${s}</th>`).join('')}</tr></thead>
          <tbody>${mc.items.filter(it => !isHint(it)).map(it => `<tr><th>${esc(it.label)}${it.base ? `<small>（${esc(unit(it))}）</small>` : ''}</th>${
            itemProbs(it).map((p, s) => `<td>${cell(s, fmt(it, p))}</td>`).join('')}</tr>`).join('')}
            ${mc.items.filter(isHardHint).map(it => `<tr><th>${esc(it.label)}<small>${esc(it.group)}・${esc(it.effect)}</small></th>${
              it.allow.map((a, s) => `<td>${cell(s, a ? '○' : '×')}</td>`).join('')}</tr>`).join('')}
            ${mc.items.filter(isSoftHint).map(it => `<tr><th>${esc(it.label)}<small>${esc(it.group)}・${esc(it.effect)}（係数・推定）</small></th>${
              softWeights(it).map((w, s) => `<td>${cell(s, '×' + w.toFixed(2).replace(/0$/, ''))}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
        ${mc.items.some(isSoftHint) ? '<p class="muted small">「係数・推定」の行は、出現率が公開されていない示唆に独自に付けた控えめな重みです（1回出るごとにかけ合わせます）。</p>' : ''}
        ${mc.reference?.length ? `
          <p class="muted small">参考（計算には使っていない設定差）</p>
          <div class="scroll"><table>
            <thead><tr><th>項目</th>${[1, 2, 3, 4, 5, 6].map(s => `<th>設定${s}</th>`).join('')}</tr></thead>
            <tbody>${mc.reference.map(r => `<tr><th>${esc(r.label)}</th>${r.values.map((v, s) => `<td>${cell(s, esc(v))}</td>`).join('')}</tr>`).join('')}</tbody>
          </table></div>` : ''}
      </details>

      ${tips.length ? `
        <details class="spec tips">
          <summary>${esc(mc.tipsTitle ?? 'モードの Tips（ゾーン表・終了画面・アイキャッチなど）')}</summary>
          ${tips.map(tp => `
            <h3>${esc(tp.title)}</h3>
            ${tp.table ? `<div class="scroll"><table class="tiptable ${tp.table.rows.every(r => r.slice(1).every(c => String(c).length <= 4)) ? 'grid' : 'text'}">
              <thead><tr>${tp.table.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
              <tbody>${tp.table.rows.map(r => `<tr><th>${esc(r[0])}</th>${r.slice(1).map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>` : ''}
            ${tp.lines?.length ? `<ul>${tp.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}`).join('')}
          ${[mc.modes?.lagNote, mc.modes?.kakenukeNote && `AT駆け抜け＝${mc.modes.kakenukeNote}`].filter(Boolean)
            .map(t => `<p class="muted small">${esc(t)}</p>`).join('')}
        </details>` : ''}

      ${warned.length || mc.notes?.length ? `
        <details class="notes fold">
          <summary>注意書き</summary>
          <ul>
            ${(mc.notes ?? []).map(n => `<li>${esc(n)}</li>`).join('')}
            ${warned.map(i => `<li><b>${esc(isHint(i) ? i.group : i.label)}</b>：${esc(i.note ?? '数値の裏が取れていません。')}</li>`).join('')}
          </ul>
        </details>` : ''}

      <details class="notes fold">
        <summary>出典</summary>
        ${mc.sources?.length
          ? `<ul>${mc.sources.map(s => `<li><a href="${esc(s.url)}" rel="noopener">${esc(s.name)}</a></li>`).join('')}</ul>`
          : '<p class="muted">出典なし（仮データ）</p>'}
        <p class="muted">データ更新日：${esc(mc.updated)}</p>
      </details>

      <p class="saved muted" id="saved">${store.ok ? '入力は自動で端末に保存されます' : ''}</p>
      <button id="reset" class="reset">カウントをリセット</button>

      <div class="dock" id="dock" aria-label="設定ごとの可能性（要約）"></div>`;

    const $ = s => view.querySelector(s);
    // 通常時ゲーム数あたりの項目を数えているのに、通常時ゲーム数が空のとき true
    const needNormal = () => !(obs.games > 0) && mc.items.some(it => !isHint(it) && !it.base && !it.per && counted(it));

    // ───────── 当たり履歴 ─────────
    // 種類を選び、入力欄（例: 実ゲーム数・液晶右下）を入れて追加する。
    // 種類に count があれば、上のカウンターも自動で +1（履歴を消すと -1）
    const htype = id => hist?.types.find(t => t.id === id);
    // count は項目IDか、その配列（例: エピソードボーナス → ボーナス初当たりとAT当選の両方 +1）
    const countsOf = t => t?.count == null ? [] : [].concat(t.count);
    let selType = null, selResult = null, selCard = '', selKake = false;
    const modes = mc.modes; // モード判定のルール（ない台では判定しない）
    // CZ失敗の終了画面カードを選ぶ欄。attr で、追加フォーム用か一覧の行用かを分ける
    const cardSelect = (attr, val) => `<select class="hcard" ${attr}>
      <option value="">終了画面（任意）</option>
      ${modes.cards.map(c => `<option value="${esc(c.id)}"${c.id === val ? ' selected' : ''}>${esc(c.label)}：${esc(c.effect)}</option>`).join('')}
    </select>`;

    function drawHistoryForm() {
      if (!hist) return;
      view.querySelectorAll('[data-htype]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.htype === selType)));
      const t = htype(selType);
      $('#hresults').innerHTML = t?.results?.length
        ? `<span class="muted small">結果（あとでも選べます）</span>${t.results.map(r =>
            `<button class="chip" data-hres="${esc(r)}" aria-pressed="${r === selResult}">${esc(r)}</button>`).join('')}`
        : '';
      // モード判定用: CZ失敗なら終了画面、ATになるなら駆け抜け
      const oc = modes && t ? outcomeOf(t, { result: selResult }) : null;
      $('#hextra').innerHTML = oc === 'fail' && modes.cards?.length ? cardSelect('id="hcardNew"', selCard)
        : oc === 'at' ? `<button class="chip" id="hkakeNew" aria-pressed="${selKake}">AT駆け抜け</button><span class="muted small">ATが終わってからでも付けられます</span>`
        : '';
    }

    function drawHistory() {
      if (!hist) return;
      const n = obs.history.length;
      // モード判定（古い順に計算）
      const tr = modes ? trackModes(modes, hist.types, obs.history) : null;
      if (tr) {
        const txt = modeText(modes, tr.now.set);
        $('#hnow').innerHTML = `今のモード: <b>${esc(txt ?? '判定材料なし')}</b>${txt && tr.now.why.length ? `<small>（${esc(tr.now.why.join('・'))}）</small>` : ''}`;
        $('#hnow').classList.toggle('known', !!txt);
      }
      $('#hlist').innerHTML = n ? obs.history.slice().reverse().map((h, i) => {
        const t = htype(h.type);
        const row = tr?.rows.find(r => r.id === h.id);
        let mline = '';
        if (row) {
          const txt = modeText(modes, row.set);
          mline = txt ? `<small class="hmode">この回: <b>${esc(txt)}</b>${row.why.length ? `（${esc(row.why.join('・'))}）` : ''}</small>`
            : row.zoneMsg ? `<small class="hmode">${esc(row.zoneMsg)}</small>` : '';
          if (row.outcome === 'fail' && modes.cards?.length) mline += cardSelect(`data-hcard="${esc(h.id)}"`, h.card);
          if (row.outcome === 'at') mline += `<span><button class="chip sm" data-hkake="${esc(h.id)}" aria-pressed="${!!h.kake}">AT駆け抜け</button></span>`;
        }
        const vals = hist.fields.filter(fl => h.fields?.[fl.id] !== '' && h.fields?.[fl.id] != null)
          .map(fl => `${esc(fl.label)} <b>${esc(h.fields[fl.id])}</b>${esc(fl.unit ?? '')}`).join('・');
        const res = h.result
          ? `<span class="hres ${h.result === t?.results?.[0] ? 'ok' : ''}">${esc(h.result)}</span>`
          : (t?.results ?? []).map(r => `<button class="chip sm" data-hset="${esc(h.id)}" data-hres="${esc(r)}">${esc(r)}</button>`).join('');
        return `<li>
          <span class="hno">#${n - i}</span>
          <div class="hmain"><b>${esc(t?.label ?? h.type)}</b><small>${vals || '—'}</small>${mline}</div>
          <div class="hside">${res}<button class="link del" data-hdel="${esc(h.id)}">削除</button></div>
        </li>`;
      }).join('') : '<li class="muted small">まだ履歴がありません</li>';
    }

    if (hist) {
      view.addEventListener('click', e => {
        const tb = e.target.closest('[data-htype]');
        if (tb) { selType = tb.dataset.htype === selType ? null : tb.dataset.htype; selResult = null; selCard = ''; selKake = false; drawHistoryForm(); return; }

        // 追加フォームの結果ボタン
        const rb = e.target.closest('#hresults [data-hres]');
        if (rb) { selResult = rb.dataset.hres === selResult ? null : rb.dataset.hres; drawHistoryForm(); return; }
        if (e.target.closest('#hkakeNew')) { selKake = !selKake; drawHistoryForm(); return; }

        // 一覧の行で、AT駆け抜けを付け外し
        const kb = e.target.closest('[data-hkake]');
        if (kb) {
          const h = obs.history.find(x => x.id === kb.dataset.hkake);
          if (h) { h.kake = !h.kake; drawHistory(); update(h.kake ? 'AT駆け抜けを記録しました' : 'AT駆け抜けを外しました'); }
          return;
        }

        // 一覧の行で、あとから結果を付ける
        const sb = e.target.closest('[data-hset]');
        if (sb) {
          const h = obs.history.find(x => x.id === sb.dataset.hset);
          if (h) { h.result = sb.dataset.hres; drawHistory(); update('結果を記録しました'); }
          return;
        }

        // 削除（2回押し）。カウンターも -1 する
        const db = e.target.closest('[data-hdel]');
        if (db) {
          if (!db.classList.contains('armed')) {
            db.classList.add('armed'); db.textContent = 'もう一度で削除';
            setTimeout(() => { db.classList.remove('armed'); db.textContent = '削除'; }, 3000);
            return;
          }
          const idx = obs.history.findIndex(x => x.id === db.dataset.hdel);
          if (idx >= 0) {
            const h = obs.history[idx];
            for (const c of countsOf(htype(h.type))) {
              obs.counts[c] = Math.max(0, (obs.counts[c] || 0) - 1);
              // 間違えて追加した履歴を消したときは、そのカウンターを「未入力」に戻す
              const auto = Array.isArray(h.autoTracked) ? h.autoTracked.includes(c) : h.autoTracked;
              if (auto && obs.counts[c] === 0) delete obs.tracked[c];
            }
            obs.history.splice(idx, 1);
          }
          drawHistory(); update('履歴を削除しました');
          return;
        }

        if (e.target.closest('#hadd')) {
          const t = htype(selType);
          if (!t) return toast('種類を選んでください', true);
          const fields = Object.fromEntries(hist.fields.map(fl => [fl.id, $('#hf-' + fl.id).value.trim()]));
          // autoTracked = この履歴で初めてカウンターを「数えている」状態にした（消したときに元に戻すため）
          const cs = countsOf(t);
          const autoTracked = cs.filter(c => !obs.tracked[c] && !(obs.counts[c] > 0));
          const oc = modes ? outcomeOf(t, { result: selResult }) : null;
          obs.history.push({ id: Date.now().toString(36), type: t.id, fields, result: selResult, at: new Date().toISOString(), autoTracked,
            ...(oc === 'fail' && selCard ? { card: selCard } : {}), ...(oc === 'at' && selKake ? { kake: true } : {}) });
          for (const c of cs) { obs.counts[c] = (obs.counts[c] || 0) + 1; obs.tracked[c] = true; }
          hist.fields.forEach(fl => { $('#hf-' + fl.id).value = ''; });
          selType = null; selResult = null; selCard = ''; selKake = false;
          drawHistoryForm(); drawHistory();
          update(cs.length ? `履歴に追加しました（${cs.map(c => byId[c]?.label ?? c).join('・')} +1）` : '履歴に追加しました');
        }
      }, { signal });
      // 終了画面のカード（選ぶ欄は change で受け取る）
      view.addEventListener('change', e => {
        if (e.target.id === 'hcardNew') { selCard = e.target.value; return; }
        const id = e.target.dataset?.hcard;
        if (id == null) return;
        const h = obs.history.find(x => x.id === id);
        if (!h) return;
        if (e.target.value) h.card = e.target.value; else delete h.card;
        drawHistory(); update('終了画面を記録しました');
      }, { signal });
      drawHistoryForm(); drawHistory();
    }

    // 数字や％を表示し直して保存する（入力のたびに呼ぶ）
    // msg を渡したとき（＝自分で数値を変えたとき）だけ、画面上部に一瞬お知らせを出す
    function update(msg) {
      // AT中ゲーム数（総 − 通常時）を表示。通常時のほうが多いときは入力ミスとして知らせる
      const at = atGames(obs), atg = $('#atg');
      const bad = obs.totalGames > 0 && obs.games > obs.totalGames;
      atg.textContent = bad ? '通常時が総ゲーム数より多くなっています' : at === null ? '—' : `${at.toLocaleString()} G`;
      atg.classList.toggle('err', bad);
      $('#games').classList.toggle('need', needNormal()); // 通常時ゲーム数が空なら枠を赤くする
      for (const it of mc.items) {
        const k = obs.counts[it.id] || 0;
        view.querySelector(`[data-count="${it.id}"]`).textContent = k;
        if (isHint(it)) continue; // 示唆には「実測」がない
        const n = trials(it, obs);
        view.querySelector(`.counter[data-id="${it.id}"]`).classList.toggle('idle', !counted(it));
        view.querySelector(`[data-rate="${it.id}"]`).textContent =
          !counted(it) ? '未入力（計算に使わない）'
            : k > 0 && n > 0 ? fmt(it, k / n)
            : '0回';
      }
      // 示唆のグループを閉じていても、何回押したか見えるように見出しの横に出す
      hintGroups.forEach((g, gi) => {
        const total = inGroup(g).reduce((a, it) => a + (obs.counts[it.id] || 0), 0);
        view.querySelector(`[data-g="${gi}"]`).textContent = total ? `${total}回` : '';
      });
      const r = calc();
      const top = Math.max(...r.pct);
      $('#bars').innerHTML = r.pct.map((p, s) => `
        <div class="row${p === top && r.used.length ? ' top' : ''}">
          <span>設定${s + 1}</span>
          <i style="--w:${p.toFixed(2)}%"></i>
          <b>${noSet(s) ? '－' : p.toFixed(1) + '%'}</b>
        </div>`).join('');
      $('#dock').innerHTML = r.pct.map((p, s) => `
        <div class="${p === top && r.used.length ? 'top' : ''}"><span>${s + 1}</span><b>${noSet(s) ? '－' : p.toFixed(1)}</b></div>`).join('');
      $('#rmsg').textContent = r.conflict
        ? '示唆どうしが矛盾しています（どの設定もありえない状態です）。押し間違いがないか確認してください。'
        : needNormal()
        ? '通常時ゲーム数を入れてください（空のままだと計算できません）'
        : !r.used.length
        ? 'ゲーム数を入力すると計算が始まります。'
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
      obs.tracked[id] = true; // 0回のまま－を押した場合も「0回だった」として計算に入れる
      if (b.dataset.d === '1') navigator.vibrate?.(15); // 押したことが手に伝わるよう軽く振動（対応端末のみ）
      update('保存しました');
      if (needNormal()) toast('通常時ゲーム数を入れてください（空だと計算されません）', true, 2500);
    }, { signal });

    $('#games').addEventListener('input', e => {
      obs.games = Math.max(0, Math.floor(Number(e.target.value) || 0));
      update('保存しました');
    });
    $('#total').addEventListener('input', e => {
      obs.totalGames = Math.max(0, Math.floor(Number(e.target.value) || 0));
      update('保存しました');
    });

    // 弱い示唆を計算に入れるかの切り替え
    $('#soft')?.addEventListener('change', e => {
      useSoft = e.target.checked;
      store.set('hanbetsu:soft', useSoft);
      update(useSoft ? '弱い示唆を計算に入れました' : '弱い示唆を計算から外しました');
    });

    // この台の記録がすでにクラウドにあるか（途中保存済みか）を表示
    const drawSaveState = () => {
      const el = $('#saveState');
      if (!el) return;
      el.textContent = obs.recordId
        ? `途中保存済み（${obs.savedAt ?? ''}）。もう一度保存すると同じ記録に上書きされます。`
        : '';
    };

    // カウントとゲーム数を消す（ヘッダー右上の「データクリア」と、下の「カウントをリセット」）
    // 消したら「打ち直し」とみなし、次に保存するときは新しい記録にする
    const clearCounts = msg => {
      obs.games = 0; obs.totalGames = 0; obs.counts = {}; obs.tracked = {}; obs.history = [];
      delete obs.recordId; delete obs.recordAt; delete obs.savedAt;
      $('#games').value = ''; $('#total').value = '';
      update(msg);
      drawSaveState(); drawHistory();
    };

    // 押し間違い防止の2回押し。1回目で文言が変わり、3秒以内にもう一度押すと action が実行される
    const twoStep = (btn, label, armedLabel, action, canArm = () => true) => {
      let armed = null;
      const disarm = () => { clearTimeout(armed); armed = null; btn.textContent = label; btn.classList.remove('armed'); };
      btn.addEventListener('click', () => {
        if (!canArm()) return;
        if (!armed) {
          btn.textContent = armedLabel;
          btn.classList.add('armed');
          armed = setTimeout(disarm, 3000);
          return;
        }
        disarm();
        action();
      });
    };
    twoStep($('#reset'), 'カウントをリセット', 'もう一度押すとリセットします', () => clearCounts('リセットしました'));
    twoStep($('#clear'), 'データクリア', 'もう一度でクリア', () => clearCounts('データをクリアしました'));

    // ホール名・台番号・日付は、入力するたびに途中経過として保存しておく
    for (const id of ['hall', 'unit', 'date']) {
      $('#' + id).addEventListener('input', e => { obs[id] = e.target.value; store.set(key, obs); });
    }

    // 保存してよい状態か（記録機能・ログイン・入力の有無）。だめならお知らせを出して false
    const canSave = () => {
      if (!cloud) { toast(cloudFailed ? '記録機能を読み込めませんでした' : '記録機能を読み込み中です', true); return false; }
      if (!cloud.currentUser()) {
        cloud.login().catch(err => toast(`ログインできませんでした（${err.code ?? err.message}）`, true, 3000));
        return false;
      }
      const hasData = obs.games > 0 || obs.totalGames > 0 || Object.values(obs.counts).some(v => v > 0);
      if (!hasData) { toast('まだ何も入力されていません', true); return false; }
      return true;
    };

    // クラウドに記録を書く。final = true なら「打ち終わり」として確定する
    // 2回目以降は同じ記録（obs.recordId）に上書きする
    const writeRecord = final => {
      const r = calc();
      const pct = r.pct.map(p => Math.round(p * 10) / 10);
      const hall = $('#hall').value.trim();
      const now = new Date();
      obs.recordAt ??= now.toISOString(); // 最初に保存した時刻（一覧の並べ替えに使う）
      const { id, synced } = cloud.saveRecord({
        machineId: mc.id,
        machineName: mc.name,
        dataUpdated: mc.updated,          // どの版の設定差で判別したか
        hall,
        unit: $('#unit').value.trim(),
        date: $('#date').value || today(),
        games: obs.games || 0,            // 通常時ゲーム数
        totalGames: obs.totalGames || 0,  // 総ゲーム数（AT込み）
        atGames: atGames(obs),            // AT中ゲーム数（計算できないときは null）
        counts: { ...obs.counts },
        history: obs.history.map(h => ({ ...h })), // 当たり履歴
        tracked: mc.items.filter(i => !isHint(i) && counted(i)).map(i => i.id), // 計算に使った項目
        softHints: useSoft,               // 弱い示唆を計算に入れたか
        result: { pct, best: r.conflict ? null : pct.indexOf(Math.max(...pct)) + 1 },
        final,                            // true = 保存して終了（確定）、false = 途中保存
        clientAt: obs.recordAt,
        savedClientAt: now.toISOString()  // 最後に保存した時刻
      }, obs.recordId ?? null);
      // クラウドに届かなかったとき（ルール未設定など）だけ知らせる
      synced.catch(err => toast(`クラウドへの送信に失敗しました（${err.code ?? err.message}）`, true, 4000));
      store.set('hanbetsu:hall', hall); // ホール名は次回のために覚えておく
      return { id, time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` };
    };
    const savedMsg = () => navigator.onLine ? '' : '（端末に保存。電波が戻ると自動で送信します）';

    // 途中保存: カウントは消さず、同じ記録に上書きしていく（消す操作ではないので1回押し）
    $('#saveMid').addEventListener('click', () => {
      if (!canSave()) return;
      try {
        const { id, time } = writeRecord(false);
        const first = !obs.recordId;
        obs.recordId = id; obs.savedAt = time;
        store.set(key, obs);
        drawSaveState();
        toast((first ? '途中保存しました' : '上書き保存しました') + savedMsg(), false, 2500);
      } catch (e) {
        toast(`保存できませんでした（${e.message}）`, true, 3000);
      }
    });

    // 保存して終了: 最後にもう一度上書きして確定し、この台のカウントをリセットする（2回押し）
    twoStep($('#save'), '保存して終了', 'もう一度押すと保存してリセット', () => {
      try {
        writeRecord(true);
      } catch (e) {
        return toast(`保存できませんでした（${e.message}）`, true, 3000);
      }
      obs.games = 0; obs.totalGames = 0; obs.counts = {}; obs.tracked = {}; obs.history = [];
      delete obs.unit; delete obs.date; delete obs.hall;
      delete obs.recordId; delete obs.recordAt; delete obs.savedAt;
      $('#games').value = ''; $('#total').value = ''; $('#unit').value = ''; $('#date').value = today();
      update();
      drawSaveState(); drawHistory();
      toast('記録を保存して終了しました' + savedMsg(), false, 2500);
    }, canSave);

    update();
    drawSaveHint();
    drawSaveState();
  }

  // ───────── 記録一覧 ─────────
  async function showRecords() {
    const signal = newScreen();
    document.title = '記録｜設定判別';
    view.innerHTML = `
      <a class="back" href="#">← 台を選ぶ</a>
      <h1>記録</h1>
      <div class="account" id="account"></div>
      <div id="recs"><p class="muted">読み込み中…</p></div>`;
    drawAccount();
    await cloudReady;
    if (signal.aborted) return; // 読み込み中に別の画面へ移った
    const box = document.getElementById('recs');
    if (!cloud) { box.innerHTML = '<p class="err">記録機能を読み込めませんでした。</p>'; return; }
    if (!cloud.currentUser()) { box.innerHTML = '<p class="muted">ログインすると記録が表示されます。</p>'; return; }

    let recs;
    try { recs = await cloud.listRecords(); }
    catch (e) { box.innerHTML = `<p class="err">記録を読み込めませんでした（${esc(e.code ?? e.message)}）</p>`; return; }
    if (signal.aborted) return;

    box.innerHTML = recs.length ? `<ul class="records">${recs.map(r => `
      <li>
        <div class="rtop"><b>${esc(r.machineName)}</b><span>${esc(r.date)}</span></div>
        <div class="rsub">${esc(r.hall || 'ホール未入力')}${r.unit ? `・${esc(r.unit)}番台` : ''}・通常${esc(r.games)}G${r.totalGames ? `／総${esc(r.totalGames)}G` : ''}${
          r.final === false ? '<span class="warn">打ち中</span>' : ''}${r.pending ? '<span class="warn">未送信</span>' : ''}</div>
        <div class="rbar">${(r.result?.pct ?? []).map((p, s) => `
          <span class="${s + 1 === r.result.best ? 'top' : ''}">${s + 1}<b>${esc(p)}</b></span>`).join('')}</div>
        <button class="link del" data-del="${esc(r.id)}">削除</button>
      </li>`).join('')}</ul>` : '<p class="muted">まだ記録がありません。</p>';

    // 削除は2回押し
    view.addEventListener('click', e => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      if (!b.classList.contains('armed')) {
        b.classList.add('armed'); b.textContent = 'もう一度押すと削除';
        setTimeout(() => { b.classList.remove('armed'); b.textContent = '削除'; }, 3000);
        return;
      }
      cloud.deleteRecord(b.dataset.del).catch(err => toast(`削除に失敗しました（${err.code ?? err.message}）`, true, 3000));
      b.closest('li').remove();
      toast('削除しました');
    }, { signal });
  }

  // 画面上部にすっと出て、すぐ消える小さなお知らせ（トースト）
  // 続けて押したときは、出たまま表示時間だけ延ばす
  const toastEl = document.createElement('div');
  toastEl.className = 'toast';
  toastEl.setAttribute('role', 'status'); // 読み上げ機能にも伝わるように
  document.body.append(toastEl);
  let toastTimer = null;
  function toast(text, isError = false, ms = 1200) {
    toastEl.textContent = text;
    toastEl.classList.toggle('error', isError);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  // オフライン対応: Service Worker（sw.js）を登録する。使えない環境では何もしない
  navigator.serviceWorker?.register('sw.js').catch(() => {});

  addEventListener('hashchange', route);
  route();
}
