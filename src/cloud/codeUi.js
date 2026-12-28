/**
 * コードで同期：画面の操作
 */
import { getDeviceId } from '../data/storage.js';
import { getSupabase, updateSyncUiState, closeSyncModal } from './auth.js';
import { buildSyncPayload, resetSyncBaseline, markSynced, pullFromCloud } from './sync.js';
import { getSyncCode, setSyncCode, generateSyncCode, normalizeSyncCode, formatSyncCode, deviceName, codeRpc } from './syncCode.js';

let busy = false;
async function run(fn) {
    if (busy) return;
    const sb = getSupabase();
    if (!sb) { alert('クラウド機能を読み込めていません。通信状況を確認して再読み込みしてください。'); return; }
    busy = true;
    try { await fn(sb); }
    catch (err) { alert('失敗しました: ' + ((err && err.message) || err)); }
    finally { busy = false; }
}
function check(res) { if (res.error) throw new Error(res.error.message); return res; }

export function toggleCodeSyncPanel() {
    const p = document.getElementById('syncCodePanel');
    if (p) p.style.display = p.style.display === 'none' ? 'flex' : 'none';
}

export function createSyncCode() {
    return run(async sb => {
        const code = generateSyncCode();
        const payload = buildSyncPayload();
        const nowIso = new Date().toISOString();
        check(await codeRpc(sb, 'sync_create', { p_name: deviceName(), p_data: payload, p_updated_at: nowIso }, code));
        setSyncCode(code);
        resetSyncBaseline();
        markSynced(nowIso);
        updateSyncUiState(new Date(nowIso));
        alert('同期コードを作りました。\n\n' + formatSyncCode(code) + '\n\n別の端末でこのコードを入力すると同期できます。コードを知っている人は原稿を読み書きできるので、他人に教えないでください。忘れないように控えてください。');
    });
}

export function joinSyncCode() {
    return run(async sb => {
        const input = document.getElementById('syncCodeInput');
        const code = normalizeSyncCode(input && input.value);
        if (code.length !== 20) { alert('コードは20文字です。入力を確認してください。'); return; }
        check(await codeRpc(sb, 'sync_join', { p_name: deviceName() }, code));
        setSyncCode(code);
        resetSyncBaseline();
        if (input) input.value = '';
        updateSyncUiState();
        await pullFromCloud(false); // 両方に原稿があって中身が違う時は競合画面が出る
    });
}

export function leaveSyncCode() {
    if (!confirm('この端末の同期を解除しますか？\n端末内の原稿は残ります。再開にはコードが必要なので、控えがあるか確認してください。')) return;
    return run(async sb => {
        await codeRpc(sb, 'sync_remove_device', { p_target: getDeviceId() }); // 通信失敗でも解除は進める
        setSyncCode(null);
        resetSyncBaseline();
        updateSyncUiState();
        closeSyncModal();
    });
}

export function rotateSyncCode() {
    if (!confirm('コードを作り直しますか？\n今のコードは使えなくなり、他の端末は新しいコードを入力し直すまで同期できません。')) return;
    return run(async sb => {
        const next = generateSyncCode();
        check(await codeRpc(sb, 'sync_rotate', { p_new_code: next }));
        setSyncCode(next);
        updateSyncUiState();
        alert('新しい同期コードです。\n\n' + formatSyncCode(next));
    });
}

export function toggleSyncCodeVisible() {
    const el = document.getElementById('syncCodeText');
    if (!el) return;
    const show = el.dataset.visible !== '1';
    el.dataset.visible = show ? '1' : '0';
    el.textContent = show ? formatSyncCode(getSyncCode()) : '●●●●●-●●●●●-●●●●●-●●●●●';
}

export async function copySyncCode() {
    const text = formatSyncCode(getSyncCode());
    try { await navigator.clipboard.writeText(text); alert('コードをコピーしました。'); }
    catch (_) { prompt('このコードを選択してコピーしてください', text); }
}

export async function renderCodeDeviceList() {
    const box = document.getElementById('deviceListBox');
    const note = document.getElementById('deviceListNote');
    const sb = getSupabase();
    if (!box || !sb) return;
    box.textContent = '確認中…';
    const res = await codeRpc(sb, 'sync_devices', { p_name: deviceName() });
    if (res.error) { box.textContent = '端末一覧を取得できません: ' + res.error.message; return; }
    box.textContent = '';
    const me = getDeviceId();
    (res.data || []).forEach(row => {
        const card = document.createElement('div');
        card.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid #e2e8f0;border-radius:6px';
        const info = document.createElement('div');
        info.style.cssText = 'font-size:12px;color:#1e293b;white-space:pre-line';
        info.textContent = (row.device_name || '不明な端末') + (row.device_id === me ? '（この端末）' : '') +
            '\n最終同期: ' + window.formatSyncDate(row.last_synced_at) + '\n端末ID: …' + String(row.device_id).slice(-6);
        card.appendChild(info);
        if (row.device_id !== me) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = '削除';
            btn.style.cssText = 'background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;padding:5px 10px;border-radius:6px;font-size:11px;font-weight:bold;cursor:pointer;flex-shrink:0';
            btn.onclick = () => {
                if (!confirm('この端末を削除しますか？\n※コードを知っていれば再登録できます。完全に締め出すには「コードを作り直す」を使ってください。')) return;
                run(async client => {
                    check(await codeRpc(client, 'sync_remove_device', { p_target: row.device_id }));
                    await renderCodeDeviceList();
                });
            };
            card.appendChild(btn);
        }
        box.appendChild(card);
    });
    if (note) note.textContent = (res.data || []).length + ' 台が登録されています';
}
