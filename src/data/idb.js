/**
 * 原稿データ(n_d)の保存層（IndexedDB）
 * - 本体(index.html)より先に読み込む通常スクリプト。window.ManuscriptStore を公開する
 * - 画面表示は持たない（通知は onProblem で本体へ渡す）
 * - IndexedDB が使えず未移行の場合だけ、従来の localStorage で動く
 * - 移行前の localStorage 'n_d' は控えとして残す
 */
(function () {
  'use strict';
  const DB = 'novel-editor-manuscript', STORE = 'kv', KEY = 'n_d';
  const FLAG = 'n_idb_migrated', JOURNAL = 'n_d_pending';
  const TAB = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  let db = null, opening = null, mode = 'loading';
  let cache = null, baseRev = 0, seq = 0, savedSeq = 0, last = Promise.resolve();
  let enabled = false, frozen = false, stale = false, closing = false, failed = false;
  let handler = null, problem = null, appReadyDone;
  const appReady = new Promise(r => { appReadyDone = r; });
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(DB) : null;

  const lsGet = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
  const lsDel = k => { try { localStorage.removeItem(k); } catch (_) {} };

  function notify(type) { problem = type; if (handler) handler(type); }
  function markStale() { if (stale) return; stale = true; notify('stale'); }

  function open() {
    if (db) return Promise.resolve(db);
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      let done = false;
      // Safari で open が返らないことがあるため時間切れを設ける
      const timer = setTimeout(() => { done = true; reject(new Error('IndexedDB open timeout')); }, 8000);
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        if (done) { req.result.close(); return; }
        db = req.result;
        db.onversionchange = () => { db.close(); db = null; };
        db.onclose = () => { db = null; };
        resolve(db);
      };
      req.onerror = () => { clearTimeout(timer); reject(req.error); };
    });
    opening.then(() => { opening = null; }, () => { opening = null; });
    return opening;
  }

  function readRecord() {
    return open().then(conn => new Promise((resolve, reject) => {
      const req = conn.transaction(STORE).objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    }));
  }

  // 書き込みは呼んだ順にトランザクションを作るので、古い内容が後勝ちすることはない
  function put(conn, json) {
    return new Promise((resolve, reject) => {
      const tx = conn.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE);
      let conflict = false, rev = 0;
      const req = store.get(KEY);
      req.onsuccess = () => {
        const rec = req.result;
        // 別の画面が先に保存していたら上書きしない
        if (rec && rec.writer !== TAB && rec.rev !== baseRev && rec.json !== json) {
          conflict = true; tx.abort(); return;
        }
        rev = (rec ? rec.rev : 0) + 1;
        store.put({ json, rev, writer: TAB, savedAt: Date.now() }, KEY);
      };
      tx.oncomplete = () => { baseRev = rev; resolve(true); };
      tx.onabort = () => {
        if (conflict) { markStale(); resolve(false); }
        else reject(tx.error || new Error('IndexedDB write aborted'));
      };
    });
  }

  function journal() {
    if (mode === 'idb' && !stale && !frozen && savedSeq < seq) {
      lsSet(JOURNAL, JSON.stringify({ json: cache, rev: baseRev, at: Date.now() }));
    }
  }

  function write(json) {
    if (!enabled || frozen || stale) return Promise.resolve();
    if (mode === 'local') {
      localStorage.setItem(KEY, json); // 失敗は呼び出し元へ例外で返す
      cache = json; return Promise.resolve();
    }
    if (json === cache && !failed) return last;   // 内容が同じなら書かない
    cache = json;
    const mine = ++seq;
    const run = conn => put(conn, json);
    // 接続が無効になっていた場合（InvalidStateError）は、接続を捨てて1回だけ開き直す。
    // transaction() の例外は put() の Promise 内で起きるため、同期の try/catch では捕まえられない
    let p = (db ? run(db) : open().then(run)).catch(err => {
      if (err && err.name === 'InvalidStateError') { db = null; return open().then(run); }
      throw err;
    });
    last = p.then(ok => {
      if (!ok) return;
      savedSeq = Math.max(savedSeq, mine);
      if (mine === seq) { failed = false; lsDel(JOURNAL); }
      lsSet(FLAG, '1');
      if (channel) channel.postMessage({ tab: TAB });
    }, err => { failed = true; throw err; });
    if (closing) journal();
    return last;
  }

  function editedAt(json) {
    try { return Date.parse(JSON.parse(json).updatedAt) || 0; } catch (_) { return 0; }
  }

  async function load() {
    const legacy = lsGet(KEY), migrated = lsGet(FLAG) === '1';
    try {
      const rec = await readRecord();
      let pending = null;
      try { pending = JSON.parse(lsGet(JOURNAL) || 'null'); } catch (_) {}
      if (rec) { cache = rec.json; baseRev = rec.rev; }
      // 閉じる直前の保存が完了していなかった場合の控え
      if (pending && typeof pending.json === 'string' && (!rec || (pending.rev === rec.rev && pending.at > rec.savedAt))) {
        await put(await open(), pending.json);
        cache = pending.json;
      } else if (rec && legacy !== null && editedAt(legacy) > rec.savedAt) {
        // 旧版(localStorage保存)で後から書かれた原稿がある：新しい方を採り、IndexedDB側は退避する
        const conn = await open();
        conn.transaction(STORE, 'readwrite').objectStore(STORE).put(rec, KEY + '_replaced');
        await put(conn, legacy);
        cache = legacy;
      } else if (!rec && legacy !== null) {
        await put(await open(), legacy);             // 移行
        const check = await readRecord();
        if (!check || check.json !== legacy) throw new Error('migration verify failed');
        cache = legacy;
        if (migrated) notify('restored-old');
      }
      lsDel(JOURNAL);
      if (cache !== null) lsSet(FLAG, '1');
      mode = 'idb';
    } catch (err) {
      console.error('ManuscriptStore:', err);
      if (migrated) {                               // 古い控えで上書きしないように停止する
        mode = 'blocked';
        notify('blocked');
        return new Promise(() => {});
      }
      cache = legacy;
      mode = 'local';
    }
  }

  if (channel) channel.onmessage = async ev => {
    if (!enabled || mode !== 'idb' || !ev.data || ev.data.tab === TAB) return;
    try {
      const rec = await readRecord();
      if (!rec || rec.writer === TAB) return;
      if (rec.json === cache) baseRev = rec.rev; else markStale();
    } catch (err) { console.warn(err); }
  };
  window.addEventListener('storage', ev => {
    if (mode === 'local' && enabled && ev.key === KEY && ev.newValue !== cache) markStale();
  });
  const onHide = () => { closing = true; journal(); };
  window.addEventListener('pagehide', onHide);
  window.addEventListener('beforeunload', onHide);
  window.addEventListener('pageshow', () => { closing = false; });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onHide(); else closing = false;
  });

  window.ManuscriptStore = {
    ready: load(),
    appReady,
    markAppReady: () => appReadyDone(),
    enableWrites: () => { enabled = true; },
    freeze: () => { frozen = true; },
    peek: () => cache,
    write,
    get mode() { return mode; },
    onProblem(fn) { handler = fn; if (problem) fn(problem); },
    async removeLegacyCopy() {
      const rec = await readRecord();
      if (mode !== 'idb' || !rec) throw new Error('IndexedDB にデータがありません');
      lsDel(KEY);
    }
  };
})();
