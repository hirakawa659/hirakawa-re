/**
 * コードで同期：コードの保管と Supabase の関数呼び出し
 */
import { getDeviceId } from '../data/storage.js';

const CODE_KEY = 'n_sync_code';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // I L O U は読み間違えやすいので使わない

export function getSyncCode() {
    try { return localStorage.getItem(CODE_KEY) || null; } catch (_) { return null; }
}
export function setSyncCode(code) {
    if (code) localStorage.setItem(CODE_KEY, code);
    else localStorage.removeItem(CODE_KEY);
}
export function generateSyncCode() {
    return Array.from(crypto.getRandomValues(new Uint8Array(20)), b => ALPHABET[b % 32]).join('');
}
export function normalizeSyncCode(input) {
    return String(input || '').normalize('NFKC').toUpperCase()
        .replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}
export function formatSyncCode(code) {
    return (code || '').match(/.{1,5}/g)?.join('-') || '';
}
export function deviceName() {
    return typeof window.detectDeviceName === 'function' ? window.detectDeviceName() : '不明な端末';
}
export async function codeRpc(sb, name, args = {}, code = getSyncCode()) {
    const res = await sb.rpc(name, { p_code: code, p_device: getDeviceId(), ...args });
    if (res.error) {
        const m = String(res.error.message || '');
        if (m.includes('code_not_found')) res.error = { message: 'このコードは使えません（入力違い、または作り直されています）。' };
        else if (m.includes('device_removed')) res.error = { message: 'この端末は同期済み端末から削除されています。同期を解除して、コードを入力し直してください。' };
        else if (res.error.code === 'PGRST202') res.error = { message: 'サーバー側の設定がまだです（supabase-sync-code.sql を実行してください）。' };
    }
    return res;
}
