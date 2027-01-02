/**
 * フォルダ・紙ごとのプロット（12枠）。保存先: item.plots / 最上層は memoRoot.rootPlots
 * 1枠は [{t:展開, c:内容}, ...]。並び順がそのまま矢印の順。
 */
(function () {
  const COUNT = 12;
  let timer = null;

  const read = (id) => (id ? g(id)?.plots : getMemoRootItem(false)?.rootPlots) || {};
  const cards = (id, i) => (read(id)[i] || []).map((x) => ({ t: x.t || '', c: x.c || '' }));

  function write(id, i, list) {
    const item = id ? g(id) : getMemoRootItem(true);
    if (!item) return false;
    const key = id ? 'plots' : 'rootPlots';
    item[key] = { ...item[key], [i]: list.map((x) => ({ ...x })) };
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
    return true;
  }

  function flush() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    if (!writeAppDataToStorage()) return;
    if (typeof setGlobalData === 'function') setGlobalData(d);
    scheduleCloudSync();
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    if (tag === 'button') n.type = 'button';
    return n;
  };

  function paint(row, id) {
    row.textContent = '';
    for (let i = 0; i < COUNT; i++) {
      const b = el('button', 'item-memo-btn' + (cards(id, i).length ? ' filled' : ''), 'プロット' + (i + 1));
      b.onclick = (ev) => { ev.stopPropagation(); open(id, i, () => paint(row, id)); };
      row.appendChild(b);
    }
  }

  function open(id, index, repaint) {
    const back = el('div'); back.id = 'plotBack';
    const panel = el('div', 'pl-panel');
    const head = el('div', 'pl-head');
    const shut = el('button', '', '閉じる');
    head.append(el('b', '', 'プロット' + (index + 1) + '　' + (id ? g(id)?.name || '無題' : '最上層')), shut);
    const body = el('div', 'pl-body');
    const add = el('button', 'pl-add', '＋ 展開を追加');
    panel.append(head, body, add);
    back.appendChild(panel);

    let list = cards(id, index);
    let base = JSON.stringify(list);

    function save() {
      // 開いている間に同期で変わっていたら、相手の分を消さずに後ろへ残す
      const stored = cards(id, index);
      let merged = false;
      if (JSON.stringify(stored) !== base) {
        const mine = new Set(list.map((x) => JSON.stringify(x)));
        stored.filter((x) => !mine.has(JSON.stringify(x))).forEach((x) => { list.push(x); merged = true; });
      }
      if (!write(id, index, list)) { alert('保存先が見つかりません。内容をコピーしてから閉じてください。'); return; }
      base = JSON.stringify(list);
      if (merged) draw();
    }

    function field(card, key, tag, label) {
      const wrap = el('label', 'pl-field', label);
      const input = el('textarea');
      input.value = card[key];
      input.rows = tag;
      input.oninput = () => { card[key] = input.value; grow(input); save(); };
      wrap.appendChild(input);
      return wrap;
    }

    // 入力欄を文字量に合わせた高さにする
    function grow(area) {
      const top = body.scrollTop;
      area.style.height = 'auto';
      area.style.height = area.scrollHeight + 'px';
      body.scrollTop = top;
    }

    function draw() {
      body.textContent = '';
      list.forEach((card) => {
        const box = el('div', 'pl-card');
        const main = el('div', 'pl-main');
        const del = el('button', 'pl-del', '×');
        main.append(field(card, 't', 1, '展開：'), field(card, 'c', 2, '内容：'));
        del.onclick = () => {
          if ((card.t || card.c) && !confirm('この展開を削除しますか？')) return;
          list.splice(list.indexOf(card), 1);
          // 削除は相手の分と混ぜずにそのまま保存
          write(id, index, list); base = JSON.stringify(list); draw();
        };

        // 長押しでつかんで上下に並び替え（入力中の欄は除く）
        let dragging = false;
        box.addEventListener('touchmove', (e) => { if (dragging) e.preventDefault(); }, { passive: false });
        box.oncontextmenu = (e) => { if (dragging) e.preventDefault(); };
        box.onpointerdown = (ev) => {
          const t = ev.target;
          if (ev.button > 0 || t === del || t === document.activeElement) return;
          let wait = null;
          const start = () => {
            dragging = true;
            document.activeElement?.blur();
            box.classList.add('drag');
          };
          const move = (e) => {
            if (e.pointerId !== ev.pointerId) return;
            if (!dragging) {
              // 長押しの前に動いたらスクロールとみなす
              if (Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) > 8) end();
              return;
            }
            e.preventDefault();
            const others = [...body.children].filter((n) => n !== box);
            const next = others.find((n) => {
              const r = n.getBoundingClientRect();
              return e.clientY < r.top + r.height / 2;
            });
            // つかんでいる要素は動かさず、周りを動かす
            if ((next || null) !== box.nextElementSibling) {
              const at = next ? others.indexOf(next) : others.length;
              others.slice(0, at).forEach((n) => body.insertBefore(n, box));
              others.slice(at).forEach((n) => body.appendChild(n));
            }
            const r = body.getBoundingClientRect();
            if (e.clientY < r.top + 40) body.scrollTop -= 12;
            if (e.clientY > r.bottom - 40) body.scrollTop += 12;
          };
          const end = (e) => {
            if (e && e.pointerId !== ev.pointerId) return;
            clearTimeout(wait);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', end);
            window.removeEventListener('pointercancel', end);
            if (!dragging) return;
            dragging = false;
            box.classList.remove('drag');
            const order = [...body.children].map((n) => n.card);
            if (order.some((x, k) => x !== list[k])) { list = order; save(); }
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', end);
          window.addEventListener('pointercancel', end);
          wait = setTimeout(start, 350);
        };
        box.card = card;
        box.append(main, del);
        body.appendChild(box);
      });
      body.querySelectorAll('textarea').forEach(grow);
    }

    const vv = window.visualViewport;
    const fit = () => { if (vv) { back.style.top = vv.offsetTop + 'px'; back.style.height = vv.height + 'px'; } body.querySelectorAll('textarea').forEach(grow); };
    add.onclick = () => {
      list.push({ t: '', c: '' }); save(); draw();
      body.scrollTop = body.scrollHeight;
    };
    shut.onclick = () => {
      flush();
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      back.remove();
      repaint();
    };
    back.onclick = (ev) => ev.stopPropagation();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    document.body.appendChild(back);
    fit();
    draw();
  }

  function row(domId, anchor) {
    let n = document.getElementById(domId);
    if (!n && anchor) { n = el('div', 'plot-row'); n.id = domId; anchor(n); }
    return n;
  }

  // メモボタンを描く処理に続けて、その下にプロットの列を描く
  const editorMemo = window.renderEditorMemoButtons;
  window.renderEditorMemoButtons = function () {
    editorMemo();
    const box = document.getElementById('editorMemoBtns');
    const n = box && row('editorPlotBtns', (x) => box.parentNode.appendChild(x));
    if (!n) return;
    if (f && g(f)) paint(n, f); else n.textContent = '';
  };
  const shelfMemo = window.renderShelfMemoButtons;
  window.renderShelfMemoButtons = function (folderId) {
    shelfMemo(folderId);
    const box = document.getElementById('shelfMemoBtns');
    const n = box && row('shelfPlotBtns', (x) => box.parentNode.after(x));
    if (n) paint(n, folderId);
  };

  const style = el('style');
  style.textContent = `
.plot-row{display:flex;gap:4px;width:100%;min-width:0;overflow-x:auto;padding:2px 0}
.plot-row .item-memo-btn{flex-shrink:0}
body.memo-mode .plot-row,body.memo-mode #plotBack{display:none}
#plotBack{position:fixed;left:0;right:0;top:0;height:100%;z-index:100000;background:rgba(15,23,42,.35);display:flex;justify-content:center;padding:10px;box-sizing:border-box}
.pl-panel{width:min(640px,100%);display:flex;flex-direction:column;background:var(--paper-bg,#fff);color:var(--text-color,#0f172a);border-radius:12px;overflow:hidden}
.pl-head{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--sidebar-border,#cbd5e1)}
.pl-body{flex:1;min-height:0;overflow-y:auto;padding:12px}
.pl-card{flex-shrink:0;display:flex;align-items:stretch;border:1.5px solid #64748b;border-radius:6px;position:relative;margin-bottom:26px;-webkit-touch-callout:none}
.pl-card :not(input):not(textarea){-webkit-user-select:none;user-select:none}
.pl-card:not(:last-child)::after{content:'↓';position:absolute;left:50%;bottom:-25px;font-size:18px;line-height:24px;color:#64748b}
.pl-card.drag{background:#fef3c7;border-color:#d97706}
.pl-main{flex:1;min-width:0;padding:4px 0 4px 10px}
.pl-field textarea:not(:focus){-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.pl-field{display:flex;gap:4px;font-size:13px;font-weight:bold;line-height:1.8}
.pl-field textarea{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;font:16px/1.5 sans-serif;resize:none;overflow:hidden;padding:0;margin:0;box-sizing:border-box}
.pl-del{border:0;background:transparent;color:#94a3b8;font-size:18px;padding:0 10px;cursor:pointer}
.pl-add{margin:8px 12px 12px;padding:8px;cursor:pointer}
@media print{#plotBack{display:none}}`;
  document.head.appendChild(style);

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.renderEditorMemoButtons();
})();
