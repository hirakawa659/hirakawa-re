/**
 * フォルダ・ノートごとのメモ（4枠）。通常の<script>で読み込む（d / g / f はインライン側のもの）。
 * 保存先は原稿ツリー内なので、自動保存・クラウド同期・丸ごとバックアップの対象になる。
 *   フォルダ/ノート: item.memos = ['', '', '', '']
 *   最上層        : メモ用フォルダ(memoRoot).rootMemos.write / .memo
 */
(function () {
  const COUNT = 4;
  let saveTimer = null;
  let closeOpen = null;

  const modeKey = () => (isMemoMode() ? 'memo' : 'write');

  // id=null は最上層。毎回引き直す（同期で d が入れ替わっても古い参照に書かないため）
  function readMemos(id) {
    const list = id ? g(id)?.memos : getMemoRootItem(false)?.rootMemos?.[modeKey()];
    return Array.from({ length: COUNT }, (_, i) => list?.[i] || '');
  }

  function writeMemo(id, index, text) {
    const list = readMemos(id);
    list[index] = text;
    if (id) {
      const item = g(id);
      if (!item) return false;
      item.memos = list;
    } else {
      const root = getMemoRootItem(true);
      if (!root) return false;
      root.rootMemos = { ...root.rootMemos, [modeKey()]: list };
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
    return true;
  }

  function flush() {
    if (saveTimer === null) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!writeAppDataToStorage()) return;
    if (typeof setGlobalData === 'function') setGlobalData(d);
    scheduleCloudSync();
  }

  function paintButtons(box, id) {
    const list = readMemos(id);
    box.textContent = '';
    list.forEach((text, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'item-memo-btn' + (text.trim() ? ' filled' : '');
      b.textContent = 'メモ' + (i + 1);
      b.title = text.trim() ? text.trim().slice(0, 60) : '空のメモ';
      b.onclick = (ev) => {
        ev.stopPropagation();
        openMemo(id, i, () => paintButtons(box, id));
      };
      box.appendChild(b);
    });
  }

  function openMemo(id, index, repaint) {
    if (closeOpen) closeOpen();
    const item = id ? g(id) : null;
    if (id && !item) return;

    const back = document.createElement('div');
    back.id = 'itemMemoBack';
    back.innerHTML =
      '<div id="itemMemoPanel" role="dialog" aria-modal="true" aria-label="メモ">' +
      '<div class="im-head"><span class="im-title"></span><button type="button" class="im-close">閉じる</button></div>' +
      '<div class="im-tabs"></div><textarea placeholder="メモを入力"></textarea></div>';
    const area = back.querySelector('textarea');
    const tabs = back.querySelector('.im-tabs');
    back.querySelector('.im-title').textContent = '📝 ' + (item ? item.name || '無題' : rootLabel());

    let current = index;
    let base = '';   // 最後に読み書きした内容

    function show(i) {
      current = i;
      base = area.value = readMemos(id)[i];
      paintTabs();
    }
    function paintTabs() {
      const list = readMemos(id);
      tabs.textContent = '';
      list.forEach((text, i) => {
        const t = document.createElement('button');
        t.type = 'button';
        t.className = 'item-memo-btn' + (text.trim() ? ' filled' : '') + (i === current ? ' on' : '');
        t.textContent = 'メモ' + (i + 1);
        t.onclick = () => { flush(); show(i); };
        tabs.appendChild(t);
      });
    }
    area.oninput = () => {
      // 開いている間に同期で内容が変わっていたら、消さずに後ろへ残す
      const stored = readMemos(id)[current];
      if (stored !== base) area.value += '\n\n--- 別の端末の内容 ---\n' + stored;
      if (!writeMemo(id, current, area.value)) {
        alert('このメモの保存先が見つかりません。入力した内容はコピーしてから閉じてください。');
        return;
      }
      base = area.value;
      paintTabs();
    };

    // iPad等でキーボードが出ても隠れないように、見えている高さに合わせる
    const vv = window.visualViewport;
    const fit = () => {
      if (!vv) return;
      back.style.top = vv.offsetTop + 'px';
      back.style.height = vv.height + 'px';
    };
    const onKey = (ev) => { if (ev.key === 'Escape' && !ev.isComposing) close(); };
    function close() {
      flush();
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      document.removeEventListener('keydown', onKey);
      back.remove();
      closeOpen = null;
      repaint();
    }
    closeOpen = close;
    back.querySelector('.im-close').onclick = close;
    back.onclick = (ev) => { ev.stopPropagation(); if (ev.target === back) close(); };
    document.addEventListener('keydown', onKey);
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);

    document.body.appendChild(back);
    fit();
    show(index);
    if (window.matchMedia?.('(pointer:fine)').matches) area.focus();
  }

  window.renderEditorMemoButtons = function () {
    const box = document.getElementById('editorMemoBtns');
    if (!box) return;
    if (f && g(f)) paintButtons(box, f);
    else box.textContent = '';
  };

  window.renderShelfMemoButtons = function (parent, folderId) {
    if (!parent) return;
    const box = document.createElement('div');
    box.className = 'item-memo-row';
    parent.appendChild(box);
    paintButtons(box, folderId);
  };

  const style = document.createElement('style');
  style.textContent = `
.item-memo-row{display:flex;gap:4px;flex-shrink:0;flex-wrap:wrap}
.item-memo-btn{font-size:11px;font-weight:600;line-height:1.2;padding:3px 7px;margin:0;border:1px solid var(--sidebar-border,#cbd5e1);border-radius:6px;background:transparent;color:#64748b;cursor:pointer;box-shadow:none;white-space:nowrap;touch-action:manipulation;-webkit-user-select:none;user-select:none}
.item-memo-btn.filled{background:#fef3c7;border-color:#d97706;color:#92400e}
.item-memo-btn.on{outline:2px solid #d97706;outline-offset:0}
#itemMemoBack{position:fixed;left:0;right:0;top:0;height:100%;z-index:100000;background:rgba(15,23,42,.35);display:flex;justify-content:center;align-items:center;padding:10px;box-sizing:border-box}
#itemMemoPanel{width:min(720px,100%);height:100%;display:flex;flex-direction:column;background:var(--paper-bg,#fff);color:var(--text-color,#0f172a);border-radius:12px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.25)}
#itemMemoPanel .im-head{display:flex;align-items:center;gap:8px;padding:8px 12px}
#itemMemoPanel .im-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:bold;font-size:14px}
#itemMemoPanel .im-close{font-size:13px;padding:5px 12px;cursor:pointer}
#itemMemoPanel .im-tabs{display:flex;gap:6px;padding:0 12px 8px;border-bottom:1px solid var(--sidebar-border,#cbd5e1)}
#itemMemoPanel textarea{flex:1;min-height:0;width:100%;box-sizing:border-box;border:0;outline:0;resize:none;padding:12px 16px;font:16px/1.75 inherit;font-family:inherit;background:transparent;color:inherit}
@media print{#itemMemoBack{display:none}}`;
  document.head.appendChild(style);

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  window.renderEditorMemoButtons();
})();
