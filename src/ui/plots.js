/**
 * フォルダ・紙ごとのプロット（12枠）。保存先: item.plots / 最上層は memoRoot.rootPlots
 * 1枠は [{t:展開, c:内容}, ...]。並び順がそのまま矢印の順。
 */
(function () {
  const COUNT = 12;
  let timer = null;

  const read = (id) => (id ? g(id)?.plots : getMemoRootItem(false)?.rootPlots) || {};
  // 展開は {t, c}、章・節は {t, id, k:[中身]}
  const copy = (x) => (x.k ? { t: x.t || '', id: x.id, k: x.k.map(copy) } : { t: x.t || '', c: x.c || '' });
  const cards = (id, i) => (read(id)[i] || []).map(copy);
  const RAINBOW = [['#fee2e2', '#ef4444'], ['#ffedd5', '#f97316'], ['#fef9c3', '#eab308'], ['#dcfce7', '#22c55e'],
    ['#dbeafe', '#3b82f6'], ['#e0e7ff', '#4f46e5'], ['#f3e8ff', '#a855f7']];
  const FOLD = 'plot_collapsed';
  const folded = () => { try { return new Set(JSON.parse(localStorage.getItem(FOLD)) || []); } catch { return new Set(); } };
  const keepFolded = (set) => { try { localStorage.setItem(FOLD, JSON.stringify([...set])); } catch { /* 保存できなくても動作は続ける */ } };

  function write(id, i, list) {
    const item = id ? g(id) : getMemoRootItem(true);
    if (!item) return false;
    const key = id ? 'plots' : 'rootPlots';
    item[key] = { ...item[key], [i]: list.map(copy) };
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
    const foot = el('div', 'pl-foot');
    const addDir = el('button', '', '＋ 章・節を追加');
    const add = el('button', '', '＋ 展開を追加');
    const fold = el('button', '', '枝を畳む');
    foot.append(addDir, add, fold);
    panel.append(head, body, foot);
    back.appendChild(panel);

    let list = cards(id, index);
    let base = JSON.stringify(list);
    const closed = folded();
    const newDir = () => ({ t: '', id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), k: [] });

    function save() {
      // 開いている間に同期で変わっていたら、相手が変えた分を消さずに後ろへ残す
      const stored = cards(id, index);
      let merged = false;
      if (JSON.stringify(stored) !== base) {
        const known = new Set([...JSON.parse(base), ...list].map((x) => JSON.stringify(x)));
        stored.filter((x) => !known.has(JSON.stringify(x))).forEach((x) => { list.push(x); merged = true; });
      }
      if (!write(id, index, list)) { alert('保存先が見つかりません。内容をコピーしてから閉じてください。'); return; }
      base = JSON.stringify(list);
      if (merged) draw();
    }

    // 入力欄を文字量に合わせた高さにする
    function grow(area) {
      const top = body.scrollTop;
      area.style.height = 'auto';
      area.style.height = area.scrollHeight + 'px';
      body.scrollTop = top;
    }
    const growAll = () => body.querySelectorAll('textarea').forEach(grow);

    function field(node, key, rows, label, hint) {
      const wrap = el('label', 'pl-field', label);
      const input = el('textarea');
      input.value = node[key];
      input.rows = rows;
      if (hint) input.placeholder = hint;
      input.oninput = () => { node[key] = input.value; grow(input); save(); };
      wrap.appendChild(input);
      return wrap;
    }

    // 長押しでつかんで移動（上側=前へ／下側=後ろへ／章・節の中央=中へ）
    function draggable(row, node, siblings) {
      let dragging = false;
      let drop = null;
      const clear = () => body.querySelectorAll('.before,.after,.inside').forEach((n) => n.classList.remove('before', 'after', 'inside'));
      row.addEventListener('touchmove', (e) => { if (dragging) e.preventDefault(); }, { passive: false });
      row.oncontextmenu = (e) => { if (dragging) e.preventDefault(); };
      row.onpointerdown = (ev) => {
        const t = ev.target;
        if (ev.button > 0 || t.tagName === 'BUTTON' || t === document.activeElement) return;
        const wait = setTimeout(() => {
          dragging = true;
          document.activeElement?.blur();
          row.classList.add('drag');
        }, 350);
        const move = (e) => {
          if (e.pointerId !== ev.pointerId) return;
          if (!dragging) {
            if (Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) > 8) end(e);
            return;
          }
          e.preventDefault();
          clear();
          drop = null;
          const area = body.getBoundingClientRect();
          if (e.clientY < area.top + 40) body.scrollTop -= 12;
          if (e.clientY > area.bottom - 40) body.scrollTop += 12;
          const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.pl-row');
          if (!over || !body.contains(over)) return;
          // 自分自身と自分の中へは移動できない
          if (row.parentNode.contains(over)) return;
          const r = over.getBoundingClientRect();
          const y = (e.clientY - r.top) / r.height;
          const where = over.node.k && y > 0.25 && y < 0.75 ? 'inside' : y < 0.5 ? 'before' : 'after';
          over.classList.add(where);
          drop = { over, where };
        };
        const end = (e) => {
          if (e.pointerId !== ev.pointerId) return;
          clearTimeout(wait);
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
          if (!dragging) return;
          dragging = false;
          row.classList.remove('drag');
          clear();
          if (!drop || e.type === 'pointercancel') return;
          const { over, where } = drop;
          siblings.splice(siblings.indexOf(node), 1);
          if (where === 'inside') {
            over.node.k.push(node);
            closed.delete(over.node.id);
            keepFolded(closed);
          } else {
            over.siblings.splice(over.siblings.indexOf(over.node) + (where === 'after' ? 1 : 0), 0, node);
          }
          save();
          draw();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
      };
    }

    function addTo(target, node, dirId, at = target.length) {
      target.splice(at, 0, node);
      if (dirId) { closed.delete(dirId); keepFolded(closed); }
      save();
      draw();
    }

    function render(nodes, parent, depth = 0) {
      nodes.forEach((node) => {
        const wrap = el('div', 'pl-node');
        const row = el('div', 'pl-row ' + (node.k ? 'pl-dir' : 'pl-card'));
        row.node = node;
        if (node.k) {
          // 階層ごとの色：赤→橙→黄→緑→青→藍→紫（8段目から赤に戻る）
          const [bg, line] = RAINBOW[depth % RAINBOW.length];
          row.style.setProperty('--dir-bg', bg);
          row.style.setProperty('--dir-line', line);
        }
        row.siblings = nodes;
        const del = el('button', 'pl-del', '×');
        del.onclick = () => {
          const filled = node.k ? node.t || node.k.length : node.t || node.c;
          if (filled && !confirm(node.k ? 'この章・節を中身ごと削除しますか？' : 'この展開を削除しますか？')) return;
          nodes.splice(nodes.indexOf(node), 1);
          // 削除は相手の分と混ぜずにそのまま保存
          write(id, index, list); base = JSON.stringify(list); draw();
        };
        const main = el('div', 'pl-main');
        wrap.appendChild(row);
        parent.appendChild(wrap);
        if (!node.k) {
          main.append(field(node, 't', 1, '展開：'), field(node, 'c', 2, '内容：'));
          row.append(main, del);
        } else {
          const isClosed = closed.has(node.id);
          const toggle = el('button', 'pl-toggle', isClosed ? '▶' : '▼');
          toggle.onclick = () => {
            if (isClosed) closed.delete(node.id); else closed.add(node.id);
            keepFolded(closed); draw();
          };
          main.append(field(node, 't', 1, '', '章・節の名前'));
          row.append(main, del, toggle);
          if (!isClosed) {
            if (node.k.length) {
              const kids = el('div', 'pl-kids');
              wrap.appendChild(kids);
              render(node.k, kids, depth + 1);
            }
          }
        }
        draggable(row, node, nodes);

        // 矢印と追加ボタン。(新)=同じ階層の次へ、(中)=章・節の中の先頭へ
        const gap = el('div', 'pl-gap');
        const btns = el('div', 'pl-gap-btns');
        const button = (label, fn) => { const b = el('button', '', label); b.onclick = fn; btns.appendChild(b); };
        const after = () => nodes.indexOf(node) + 1;
        button('+節(新)', () => addTo(nodes, newDir(), null, after()));
        button('+展開(新)', () => addTo(nodes, { t: '', c: '' }, null, after()));
        if (node.k) {
          button('+節(中)', () => addTo(node.k, newDir(), node.id, 0));
          button('+展開(中)', () => addTo(node.k, { t: '', c: '' }, node.id, 0));
        }
        gap.append(el('span', 'pl-arrow', '↓'), btns);
        row.after(gap);
      });
    }

    function draw() {
      const top = body.scrollTop;
      body.textContent = '';
      render(list, body);
      [...body.querySelectorAll('.pl-gap')].pop()?.classList.add('end');
      growAll();
      body.scrollTop = top;
    }

    const vv = window.visualViewport;
    const fit = () => { if (vv) { back.style.top = vv.offsetTop + 'px'; back.style.height = vv.height + 'px'; } growAll(); };
    add.onclick = () => { addTo(list, { t: '', c: '' }); body.scrollTop = body.scrollHeight; };
    addDir.onclick = () => { addTo(list, newDir()); body.scrollTop = body.scrollHeight; };
    fold.onclick = () => {
      const walk = (nodes) => nodes.forEach((n) => { if (n.k) { closed.add(n.id); walk(n.k); } });
      walk(list); keepFolded(closed); draw();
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
#plotBack{position:fixed;left:0;right:0;top:0;height:100%;z-index:100000;display:flex;background:var(--paper-bg,#fff)}
.pl-panel{width:100%;min-width:0;display:flex;flex-direction:column;background:var(--paper-bg,#fff);color:var(--text-color,#0f172a);padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);box-sizing:border-box}
.pl-head{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--sidebar-border,#cbd5e1)}
.pl-body{flex:1;min-height:0;overflow-y:auto;padding:8px 0}
.pl-body>.pl-node>.pl-row{border-radius:0;border-left:0;border-right:0}
.pl-row{display:flex;align-items:stretch;border:1.5px solid #64748b;border-radius:6px;-webkit-touch-callout:none}
.pl-row :not(textarea){-webkit-user-select:none;user-select:none}
body .pl-gap{position:relative;display:flex;justify-content:flex-end;align-items:center;min-height:34px;padding:3px 0;-webkit-user-select:none;user-select:none}
.pl-arrow{position:absolute;right:calc(50vw - 10px);width:20px;text-align:center;font-size:18px;color:#64748b}
.pl-gap.end .pl-arrow{visibility:hidden}
.pl-gap-btns{display:flex;flex-wrap:wrap;gap:4px;width:calc(50vw - 14px)}
.pl-gap-btns button{font-size:11px;padding:3px 5px;white-space:nowrap;cursor:pointer}
.pl-foot{display:flex;gap:6px;flex-wrap:wrap}
.pl-dir{background:var(--dir-bg);border-color:var(--dir-line);color:#0f172a;align-items:center}
.pl-card{background:#fff;color:#0f172a}
.pl-kids{padding-left:18px}
.pl-foot{padding:8px 12px 12px}
.pl-foot button{flex:1;padding:8px;white-space:nowrap}
.pl-toggle{border:0;background:transparent;color:inherit;padding:0 10px;align-self:stretch}
.pl-row.drag{background:#fef3c7;color:#0f172a;border-color:#d97706;opacity:.7}
.pl-row.before{box-shadow:0 -4px 0 #2563eb}
.pl-row.after{box-shadow:0 4px 0 #2563eb}
.pl-row.inside{background:#dbeafe;color:#0f172a;box-shadow:0 0 0 3px #2563eb}
.pl-main{flex:1;min-width:0;padding:4px 0 4px 10px}
.pl-field textarea:not(:focus){-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.pl-field{display:flex;gap:4px;font-size:13px;font-weight:bold;line-height:1.8}
.pl-field textarea{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;font:16px/1.5 sans-serif;resize:none;overflow:hidden;padding:0;margin:0;box-sizing:border-box}
.pl-del{border:0;background:transparent;color:#94a3b8;font-size:18px;padding:0 10px;cursor:pointer}
@media print{#plotBack{display:none}}`;
  document.head.appendChild(style);

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.renderEditorMemoButtons();
})();
