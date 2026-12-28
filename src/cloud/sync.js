/**
 * クラウドデータ同期（更新比較・競合防止・自動保存・安全スナップショット）
 */
import {
    d,
    f,
    s,
    g,
    writeManuscript,
    setGlobalData,
    setCurrentFileId,
    walkAllItems,
    getDeviceId,
    saveSafetySnapshot,
    getSafetySnapshots,
    restoreSafetySnapshot,
    deleteSafetySnapshot,
    getManuscriptStats,
    SCHEMA_VERSION
} from '../data/storage.js';
import { getSupabase, currentUser, setSyncStatusBadge } from './auth.js';
import { getSyncCode, codeRpc, deviceName } from './syncCode.js';

const isCodeMode = () => !currentUser && !!getSyncCode();
const canSync = () => !!currentUser || !!getSyncCode();

async function fetchRemote(sb) {
    if (isCodeMode()) {
        const { data, error } = await codeRpc(sb, 'sync_pull', { p_name: deviceName() });
        return { data: (data && data[0]) || null, error };
    }
    return sb.from('user_novels').select('data, updated_at').eq('user_id', currentUser.id).maybeSingle();
}

async function writeRemote(sb, payload, nowIso, seen) {
    if (isCodeMode()) {
        return codeRpc(sb, 'sync_push', { p_name: deviceName(), p_data: payload, p_updated_at: nowIso });
    }
    const row = { user_id: currentUser.id, data: payload, updated_at: nowIso };
    if (seen === undefined) return sb.from('user_novels').upsert(row, { onConflict: 'user_id' }); // 強制上書き
    if (seen === null) {
        const res = await sb.from('user_novels').insert(row);
        return res.error && res.error.code === '23505' ? { changed: true } : res;
    }
    const res = await sb.from('user_novels').update(row).eq('user_id', currentUser.id).eq('updated_at', seen).select('user_id');
    return !res.error && !(res.data || []).length ? { changed: true } : res;
}

// 一度も同期できていない端末は、日時の新旧だけで相手の原稿を上書きしない
function judge(localData, record) {
    const comp = compareLocalAndCloud(localData, record);
    if (!parseInt(localStorage.getItem('n_base_cloud_sync_time') || '0', 10) &&
        !['content_matched', 'no_cloud_data', 'cloud_is_empty', 'local_is_empty'].includes(comp.reason)) {
        return { status: 'conflict', reason: 'first_code_sync' };
    }
    return comp;
}

export function buildSyncPayload() {
    const n = parseInt(localStorage.getItem('n_w'), 10);
    return {
        schemaVersion: SCHEMA_VERSION,
        deviceId: getDeviceId(),
        d: d,
        f: f,
        sw: (!isNaN(n) && n >= 18 && n <= 100) ? n : 30,
        timestamp: Date.now()
    };
}

export function resetSyncBaseline() {
    if (cloudSyncTimeout) clearTimeout(cloudSyncTimeout);
    localStorage.removeItem('n_base_cloud_sync_time');
    lastSyncedUpdatedAt = null;
    dismissedConflictKey = null;
}

export function markSynced(nowIso) {
    lastSyncTimestamp = new Date(nowIso);
    localStorage.setItem('n_base_cloud_sync_time', String(lastSyncTimestamp.getTime()));
    lastSyncedUpdatedAt = d.updatedAt || null;
}

export let cloudSyncTimeout = null;
export let lastSyncTimestamp = null;
export let pendingConflictData = null;

// 「クラウドと同じ内容だと確認できた時点」の更新日時。ノートを切り替えただけ（本文は未変更）の時に
// 同期処理を走らせないための目印。本文・構成が変わると d.updatedAt が変わるので、その時だけ再同期する。
let lastSyncedUpdatedAt = null;
// 「クラウド保存前」の安全バックアップは全原稿の複製をIndexedDBへ書くため、頻繁には取らない
let lastPushSnapshotAt = 0;
const PUSH_SNAPSHOT_MIN_INTERVAL_MS = 10 * 60 * 1000;

// 「閉じた（未解決のまま）」競合の目印。同じクラウド版に対しては、タブ復帰や自動保存のたびに
// 画面を出し直さない。クラウド側が更新された・再読み込みした・手動で読み込んだ場合は再び出る。
// ※ 同期の基準時刻は動かさない（動かすとローカルが新しい扱いになり、クラウドを勝手に上書きするため）
let dismissedConflictKey = null;

function conflictKeyOf(cloudRecord) {
    if (!cloudRecord) return null;
    const ts = cloudRecord.updated_at || (cloudRecord.data && cloudRecord.data.timestamp) || '';
    return String(ts);
}

// 競合になった理由を後から調べられるようにコンソールへ残す（動作には影響しない）
function logConflict(where, comp, localData, cloudRecord) {
    try {
        console.info('[sync] conflict', {
            where,
            status: comp && comp.status,
            reason: comp && comp.reason,
            local_updatedAt: localData && localData.updatedAt,
            cloud_updated_at: cloudRecord && cloudRecord.updated_at,
            base_cloud_sync_time: localStorage.getItem('n_base_cloud_sync_time'),
            local_device: getDeviceId(),
            cloud_device: cloudRecord && cloudRecord.data && cloudRecord.data.deviceId
        });
    } catch (_) {}
}

export function formatSyncDate(dateVal) {
    if (!dateVal) return '-';
    const date = new Date(dateVal);
    if (isNaN(date.getTime())) return '-';
    const Y = date.getFullYear();
    const M = String(date.getMonth() + 1).padStart(2, '0');
    const D = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    const s = String(date.getSeconds()).padStart(2, '0');
    return `${Y}/${M}/${D} ${h}:${m}:${s}`;
}

/**
 * ローカルデータとクラウドデータの差分・更新日時比較
 * 判定結果:
 * - 'identical': 内容が完全に同一
 * - 'local_newer': ローカルのほうが新しい（安全にプッシュ可能）
 * - 'cloud_newer': クラウドのほうが新しい（安全にプル可能）
 * - 'conflict': 同時期に変更・競合状態（破棄せずユーザー選択または統合）
 */
export function compareLocalAndCloud(localData, cloudRecord) {
    if (!cloudRecord || !cloudRecord.data || !cloudRecord.data.d) {
        return { status: 'local_newer', reason: 'no_cloud_data' };
    }

    const cloudData = cloudRecord.data;
    const cloudD = cloudData.d;

    // 原稿ツリーJSONによる内容完全一致チェック
    const localJson = JSON.stringify(localData.r || []);
    const cloudJson = JSON.stringify(cloudD.r || []);
    if (localJson === cloudJson) {
        return { status: 'identical', reason: 'content_matched' };
    }

    // 初期状態・空原稿かどうかの判定
    const isLocalEmpty = (!localData.r || localData.r.length === 0 ||
        (localData.r.length === 1 && localData.r[0].id === 'd_default_root' &&
         (!localData.r[0].content || localData.r[0].content === '<div>　</div>' || localData.r[0].content === '<div><br></div>')));
    const isCloudEmpty = (!cloudD.r || cloudD.r.length === 0 ||
        (cloudD.r.length === 1 && cloudD.r[0].id === 'd_default_root' &&
         (!cloudD.r[0].content || cloudD.r[0].content === '<div>　</div>' || cloudD.r[0].content === '<div><br></div>')));

    if (isCloudEmpty && !isLocalEmpty) {
        return { status: 'local_newer', reason: 'cloud_is_empty' };
    }
    if (isLocalEmpty && !isCloudEmpty) {
        return { status: 'cloud_newer', reason: 'local_is_empty' };
    }

    // 更新日時・タイムスタンプ取得
    const localTimeMs = new Date(localData.updatedAt || localStorage.getItem('n_last_saved_time') || 0).getTime();
    const cloudTimeMs = new Date(cloudRecord.updated_at || cloudData.timestamp || (cloudD.updatedAt) || 0).getTime();
    const baseCloudSyncMs = parseInt(localStorage.getItem('n_base_cloud_sync_time') || '0', 10);
    const localDeviceId = getDeviceId();
    const cloudDeviceId = cloudData.deviceId || null;

    // 以前の同期基準点が存在する場合の確実な判定
    if (baseCloudSyncMs > 0) {
        const cloudChanged = (cloudTimeMs > baseCloudSyncMs + 1000);
        const localChanged = (localTimeMs > baseCloudSyncMs + 1000);

        if (cloudChanged && localChanged) {
            // 同一端末かつローカルが進行している場合
            if (cloudDeviceId && cloudDeviceId === localDeviceId && localTimeMs >= cloudTimeMs) {
                return { status: 'local_newer', reason: 'same_device_progression' };
            }
            return { status: 'conflict', reason: 'concurrent_modification' };
        } else if (cloudChanged && !localChanged) {
            return { status: 'cloud_newer', reason: 'cloud_updated_remote' };
        } else if (!cloudChanged && localChanged) {
            return { status: 'local_newer', reason: 'local_updated_offline' };
        }

        // 前回の同期から両方とも更新されておらず、更新日時も同じ版を指しているのに中身だけ違う場合。
        // 復元時の正規化などによる細かな差で、同時に編集された証拠はないので競合扱いにしない。
        // （競合扱いにすると、復元した直後にまた同じ画面が出てしまう）
        if (!cloudChanged && !localChanged && Math.abs(localTimeMs - cloudTimeMs) <= 3000) {
            return { status: 'identical', reason: 'same_version_content_differs' };
        }
    }

    // 基準点がない場合のタイムスタンプ差分比較
    const timeDiff = localTimeMs - cloudTimeMs;
    if (Math.abs(timeDiff) <= 3000) {
        // 3秒以内の僅差かつ内容相違は競合扱い
        return { status: 'conflict', reason: 'near_timestamps' };
    } else if (timeDiff > 3000) {
        return { status: 'local_newer', reason: 'local_timestamp_newer' };
    } else {
        return { status: 'cloud_newer', reason: 'cloud_timestamp_newer' };
    }
}

export function scheduleCloudSync() {
    if (!canSync()) return; // 未ログイン時は同期保留
    // 前回の同期から原稿の中身が変わっていなければ、同期中表示にも送信にもしない
    // （ノートを開き直すだけで s() 経由でここが呼ばれ、同期処理が走りすぎていた）
    if (d && d.updatedAt && d.updatedAt === lastSyncedUpdatedAt) return;
    setSyncStatusBadge('syncing');
    if (cloudSyncTimeout) clearTimeout(cloudSyncTimeout);
    cloudSyncTimeout = setTimeout(async () => {
        await pushToCloud(false);
    }, 1500);
}

/**
 * pushToCloud() の失敗結果からユーザー向けメッセージを作る
 */
function pushFailureMessage(res) {
    if (res && res.reason === 'not_logged_in') {
        return 'クラウドに保存できませんでした：ログインしていません。';
    }
    if (res && res.reason === 'conflict_detected') {
        return '他の端末で新しい更新があるため保存を中止しました。';
    }
    const msg = res && res.error && res.error.message ? String(res.error.message) : '';
    // 機内モードや圏外のときにブラウザが返す定型の失敗メッセージ
    if (/load failed|failed to fetch|networkerror|network request failed/i.test(msg)) {
        return 'ネットワークに接続できないため、クラウドへ保存できませんでした。ローカルのデータは残っています。通信が回復してからもう一度お試しください。';
    }
    return 'クラウドへの保存に失敗しました。ローカルのデータは残っています。' + (msg ? '\n' + msg : '');
}

/**
 * クラウドへの保存
 * @param {boolean} isForce 強制上書きフラグ（競合解決時や手動保存時）
 */
export function pushToCloud(isForce = false) {
    // 送信は1件ずつ（自分の送信どうしが競合扱いにならないように）
    const run = pushQueue.then(() => pushToCloudNow(isForce, 0));
    pushQueue = run.catch(() => {});
    return run;
}
let pushQueue = Promise.resolve();

async function pushToCloudNow(isForce, retry) {
    const sb = getSupabase();
    if (!sb || !canSync()) return { success: false, reason: 'not_logged_in' };
    try {
        setSyncStatusBadge('syncing');

        // 楽観的排他チェック: 事前に他端末でクラウドが更新されていないか確認
        let seen; // 確認時点のクラウドの版（null = 行がまだない）
        if (!isForce) {
            const { data: remoteRecord, error: checkError } = await fetchRemote(sb);

            // 確認に失敗したら送信しない
            if (checkError) {
                setSyncStatusBadge('error', checkError.message);
                return { success: false, error: checkError };
            }

            seen = remoteRecord ? remoteRecord.updated_at : null;

            if (remoteRecord && remoteRecord.data && remoteRecord.data.d) {
                const comp = judge(d, remoteRecord);
                if (comp.status === 'identical') {
                    // すでにクラウドと同じ内容：送信しない
                    const cloudMs = new Date(remoteRecord.updated_at || remoteRecord.data.timestamp || Date.now()).getTime();
                    localStorage.setItem('n_base_cloud_sync_time', String(cloudMs));
                    lastSyncedUpdatedAt = d.updatedAt || null;
                    lastSyncTimestamp = new Date(remoteRecord.updated_at || Date.now());
                    setSyncStatusBadge('synced', null, lastSyncTimestamp);
                    return { success: true, skipped: 'identical' };
                }
                if (comp.status === 'cloud_newer') {
                    // この端末では未編集で、他の端末だけが更新された状態。競合ではないので
                    // 画面は出さず、安全バックアップを取ってクラウドの内容を取り込む
                    // （いま開いているノートはそのまま開いておく）
                    saveSafetySnapshot('before_cloud_pull');
                    applyCloudDataToLocal(remoteRecord, f);
                    const cloudMs = new Date(remoteRecord.updated_at || remoteRecord.data.timestamp || Date.now()).getTime();
                    localStorage.setItem('n_base_cloud_sync_time', String(cloudMs));
                    lastSyncedUpdatedAt = d.updatedAt || null;
                    lastSyncTimestamp = new Date(remoteRecord.updated_at || Date.now());
                    setSyncStatusBadge('synced', null, lastSyncTimestamp);
                    return { success: true, skipped: 'cloud_newer_applied' };
                }
                if (comp.status === 'conflict') {
                    logConflict('push', comp, d, remoteRecord);
                    setSyncStatusBadge('conflict', '他端末で新しい更新が見つかりました');
                    saveSafetySnapshot('conflict_local_state');
                    openConflictModal(d, remoteRecord);
                    return { success: false, reason: 'conflict_detected' };
                }
            }
        }

        // 保存前の安全ローカルスナップショット（毎回ではなく、一定時間に1回まで）
        if (isForce || Date.now() - lastPushSnapshotAt >= PUSH_SNAPSHOT_MIN_INTERVAL_MS) {
            lastPushSnapshotAt = Date.now();
            saveSafetySnapshot('before_cloud_push');
        }
        const sentUpdatedAt = d.updatedAt || null;

        const l = document.getElementById('l');
        const nowIso = new Date().toISOString();
        const nowMs = Date.now();
        const { error, changed } = await writeRemote(sb, buildSyncPayload(), nowIso, seen);

        if (changed) {
            // 確認後に他の端末が保存した：読み直して判定し直す
            if (retry < 1) return pushToCloudNow(false, retry + 1);
            const busy = { message: '他の端末の保存と重なりました。もう一度お試しください。' };
            setSyncStatusBadge('error', busy.message);
            return { success: false, error: busy };
        }

        if (error) {
            console.error('Supabase push error:', error);
            setSyncStatusBadge('error', error.message);
            return { success: false, error };
        } else {
            lastSyncTimestamp = new Date(nowIso);
            localStorage.setItem('n_base_cloud_sync_time', String(nowMs));
            lastSyncedUpdatedAt = sentUpdatedAt;
            setSyncStatusBadge('synced', null, lastSyncTimestamp);
            return { success: true };
        }
    } catch (err) {
        console.error('Supabase push exception:', err);
        setSyncStatusBadge('error', err.message);
        return { success: false, error: err };
    }
}

/**
 * クラウドからデータを取得・比較して安全に反映
 * @param {boolean} isManual 手動ボタンによる読み込みかどうか
 */
export async function pullFromCloud(isManual = false) {
    const sb = getSupabase();
    if (!sb || !canSync()) return;
    try {
        setSyncStatusBadge('syncing');
        const { data, error } = await fetchRemote(sb);

        if (error) {
            console.error('Supabase pull error:', error);
            setSyncStatusBadge('error', error.message);
            if (isManual) alert('クラウドからのデータ取得に失敗しました: ' + error.message);
            return;
        }

        if (!data || !data.data || !data.data.d || !Array.isArray(data.data.d.r)) {
            // クラウドにデータがまだ存在しない場合はローカルデータを初登録
            await pushToCloud(false);
            return;
        }

        const comp = judge(d, data);

        if (comp.status === 'identical') {
            const cloudMs = new Date(data.updated_at || data.data.timestamp || Date.now()).getTime();
            localStorage.setItem('n_base_cloud_sync_time', String(cloudMs));
            lastSyncedUpdatedAt = d.updatedAt || null;
            lastSyncTimestamp = new Date(data.updated_at || Date.now());
            setSyncStatusBadge('synced', null, lastSyncTimestamp);
            if (isManual) alert('ローカルとクラウドの原稿データは完全に最新で一致しています。');
            return;
        }

        if (comp.status === 'local_newer') {
            // ローカルのほうが新しい場合：古いクラウドデータでローカルを上書きしない
            if (isManual) {
                const proceed = confirm(
                    '【安全確認】ローカル端末の原稿（最新）のほうがクラウドよりも新しい状態です。\n\n' +
                    '「OK」を押すと、ローカルの最新原稿をクラウドへ安全に同期保存します。\n' +
                    '（古いクラウドデータでローカルを上書きすることは防止されました）'
                );
                if (proceed) {
                    const res = await pushToCloud(false);
                    if (res && res.success) {
                        alert('ローカルの最新原稿をクラウドに保存しました。');
                    } else {
                        alert(pushFailureMessage(res));
                    }
                }
            } else {
                // 自動同期時：ローカルの最新状態をクラウドへ安全にプッシュ
                await pushToCloud(false);
            }
            return;
        }

        if (comp.status === 'cloud_newer') {
            // クラウドのほうが新しい場合：上書き直前のローカル状態をスナップショットに保存してから反映
            saveSafetySnapshot('before_cloud_pull');
            applyCloudDataToLocal(data);
            const cloudMs = new Date(data.updated_at || data.data.timestamp || Date.now()).getTime();
            localStorage.setItem('n_base_cloud_sync_time', String(cloudMs));
            lastSyncedUpdatedAt = d.updatedAt || null;
            lastSyncTimestamp = new Date(data.updated_at || Date.now());
            setSyncStatusBadge('synced', null, lastSyncTimestamp);
            if (isManual) {
                alert('クラウドから最新の原稿データを復元しました。\n（直前のローカル原稿は安全バックアップに自動保管されました）');
            }
            return;
        }

        if (comp.status === 'conflict') {
            // 競合状態（複数端末で同時期に変更あり）
            logConflict('pull', comp, d, data);
            saveSafetySnapshot('conflict_local_state');
            setSyncStatusBadge('conflict', '競合を検出しました');
            openConflictModal(d, data, isManual);
        }
    } catch (err) {
        console.error('Supabase pull exception:', err);
        setSyncStatusBadge('error', err.message);
        if (isManual) alert('エラーが発生しました: ' + err.message);
    }
}

/**
 * クラウドデータをローカルに適用
 */
export function applyCloudDataToLocal(record, keepFileId = null) {
    if (!record || !record.data || !record.data.d) return;
    setGlobalData(record.data.d);

    if (keepFileId && g(keepFileId)) {
        // いま開いているノートがクラウド側にも存在するなら、そのまま開いておく
        setCurrentFileId(keepFileId);
    } else if (record.data.f && g(record.data.f)) {
        setCurrentFileId(record.data.f);
    } else {
        let firstFile = null;
        walkAllItems(it => {
            if (!firstFile && it.type === 'file') firstFile = it.id;
        });
        if (firstFile) setCurrentFileId(firstFile);
    }
    s();
    // s() が付ける現在時刻を、クラウド側の日時に戻す（編集していないのに競合になるのを防ぐ）
    if (record.data.d.updatedAt || record.updated_at) {
        d.updatedAt = record.updated_at || record.data.d.updatedAt;
        writeManuscript(JSON.stringify(d));
    }

    const l = document.getElementById('l');
    if (record.data.sw && l) {
        l.value = record.data.sw;
        localStorage.setItem('n_w', String(record.data.sw));
        if (typeof window.updateColsDisplay === 'function') window.updateColsDisplay();
    }
    if (typeof window.r === 'function') window.r();
    if (typeof window.o === 'function' && f) window.o(f);
    if (typeof window.updateCurrentStoryDisplay === 'function') window.updateCurrentStoryDisplay();
}

/**
 * 競合解決アクションの実行
 * @param {'merge_both' | 'keep_local' | 'keep_cloud'} mode
 * @param {object} cloudRecord
 */
async function resolveConflictInner(mode, cloudRecord) {
    dismissedConflictKey = null;

    if (mode === 'merge_both') {
        // 両方を安全に保持して統合
        saveSafetySnapshot('before_merge_both');
        const cloudDateStr = formatSyncDate(cloudRecord.updated_at || cloudRecord.data.timestamp);
        const conflictFolder = {
            id: 'f_cloud_backup_' + Date.now(),
            type: 'folder',
            name: `📁 クラウド競合データ (${cloudDateStr})`,
            children: JSON.parse(JSON.stringify(cloudRecord.data.d.r || []))
        };
        if (!d.r) d.r = [];
        d.r.unshift(conflictFolder);
        s();
        saveSafetySnapshot('merged_both_result');
        const pushRes = await pushToCloud(true);
        if (typeof window.r === 'function') window.r();
        closeConflictModal(false);
        if (pushRes && pushRes.success) {
            alert('両方の原稿データを統合しました！\n左側の原稿一覧の「📁 クラウド競合データ」から確認できます。');
        } else {
            // ローカルへの統合は完了済み。二重に統合しないよう画面は閉じ、再保存を案内する
            alert('両方の原稿データをこの端末上で統合しましたが、クラウドへの保存に失敗しました。\n' +
                '（' + pushFailureMessage(pushRes) + '）\n' +
                '通信状況を確認してから「今すぐクラウドへ保存」を押してください。');
        }
    } else if (mode === 'keep_local') {
        // ローカル優先
        saveSafetySnapshot('cloud_overridden_by_local', cloudRecord.data.d);
        const keepRes = await pushToCloud(true);
        if (!keepRes || !keepRes.success) {
            // 失敗時は画面を閉じず、そのままやり直せるようにする
            alert(pushFailureMessage(keepRes) + '\n競合画面は開いたままです。通信状況を確認してもう一度お試しください。');
            return;
        }
        closeConflictModal(false);
        alert('ローカルの原稿データを優先してクラウドを更新しました。\n（クラウド版は安全バックアップに保管されました）');
    } else if (mode === 'keep_cloud') {
        // クラウド優先
        saveSafetySnapshot('local_overridden_by_cloud', d);
        applyCloudDataToLocal(cloudRecord);
        const cloudMs = new Date(cloudRecord.updated_at || cloudRecord.data.timestamp || Date.now()).getTime();
        localStorage.setItem('n_base_cloud_sync_time', String(cloudMs));
        lastSyncedUpdatedAt = d.updatedAt || null;
        lastSyncTimestamp = new Date(cloudRecord.updated_at || Date.now());
        setSyncStatusBadge('synced', null, lastSyncTimestamp);
        closeConflictModal(false);
        alert('クラウドの原稿データを復元しました。\n（直前のローカル原稿は安全バックアップに保管されました）');
    }
}

// ボタンから呼ばれる入口。途中で失敗しても無反応にならず、理由を画面に出す。連打も防ぐ。
let resolvingConflict = false;
export async function resolveConflict(mode, cloudRecord = pendingConflictData) {
    if (resolvingConflict) return;
    if (!cloudRecord || !cloudRecord.data) {
        alert('競合データを読み込めませんでした。この画面を閉じて、同期画面の「クラウドから最新データを復元（読み込み）」をもう一度押してください。');
        return;
    }
    resolvingConflict = true;
    try {
        await resolveConflictInner(mode, cloudRecord);
    } catch (err) {
        console.error('resolveConflict failed:', err);
        // 原因調査用：エラーの呼び出し履歴（先頭の数行）を残す。無限再帰ならここに同じ関数名が並ぶ
        let stackTop = '';
        try {
            stackTop = err && err.stack ? String(err.stack).split('\n').slice(0, 8).join('\n') : '';
            localStorage.setItem('n_last_conflict_error', JSON.stringify({
                time: new Date().toISOString(),
                mode: mode,
                message: err && err.message ? String(err.message) : String(err),
                stack: err && err.stack ? String(err.stack).slice(0, 4000) : ''
            }));
        } catch (_) {}
        alert('競合の解決中にエラーが発生しました：' + (err && err.message ? err.message : err) +
              (stackTop ? '\n\n【調査用】\n' + stackTop : ''));
    } finally {
        resolvingConflict = false;
    }
}

export async function manualPushToCloud() {
    const btn = document.getElementById('syncPushBtn');
    if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
    let res;
    try {
        res = await pushToCloud(true);
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<span>今すぐクラウドへ保存（上書き）</span>'; }
    }
    if (res && res.success) {
        alert('クラウドに最新データを安全に保存しました。');
    } else {
        alert(pushFailureMessage(res));
    }
}

export async function manualPullFromCloud() {
    const btn = document.getElementById('syncPullBtn');
    if (btn) { btn.disabled = true; btn.textContent = '読み込み中...'; }
    await pullFromCloud(true);
    if (btn) { btn.disabled = false; btn.innerHTML = '<span>クラウドから最新データを復元（読み込み）</span>'; }
}

/**
 * 競合モーダルの開閉と表示
 */
export function openConflictModal(localData, cloudRecord, force = false) {
    pendingConflictData = cloudRecord;
    const modal = document.getElementById('conflictModal');
    if (!modal) return;

    // 同じクラウド版の競合を、すでに閉じている場合は自動では出し直さない（バッジの警告表示は残る）
    if (force !== true && dismissedConflictKey !== null && dismissedConflictKey === conflictKeyOf(cloudRecord)) {
        return;
    }

    const localStats = getManuscriptStats(localData);
    const cloudStats = getManuscriptStats(cloudRecord.data ? cloudRecord.data.d : null);

    const localTimeEl = document.getElementById('conflictLocalTime');
    const localInfoEl = document.getElementById('conflictLocalInfo');
    const cloudTimeEl = document.getElementById('conflictCloudTime');
    const cloudInfoEl = document.getElementById('conflictCloudInfo');

    const localTimeMs = new Date(localData.updatedAt || localStorage.getItem('n_last_saved_time') || 0);
    const cloudTimeMs = new Date(cloudRecord.updated_at || cloudRecord.data?.timestamp || 0);

    if (localTimeEl) localTimeEl.textContent = formatSyncDate(localTimeMs);
    if (localInfoEl) {
        localInfoEl.textContent = `${localStats.fileCount}枚 (${localStats.totalChars.toLocaleString()}文字) - 「${localStats.sampleTitle || '無題'}」`;
    }

    if (cloudTimeEl) cloudTimeEl.textContent = formatSyncDate(cloudTimeMs);
    if (cloudInfoEl) {
        cloudInfoEl.textContent = `${cloudStats.fileCount}枚 (${cloudStats.totalChars.toLocaleString()}文字) - 「${cloudStats.sampleTitle || '無題'}」`;
    }

    modal.style.display = 'flex';
}

export function closeConflictModal(markDismissed = true) {
    const modal = document.getElementById('conflictModal');
    // ✕・背景タップで閉じたときだけ「未解決のまま閉じた」と記録する（解決ボタン経由は false）
    if (markDismissed !== false && modal && modal.style.display !== 'none' && pendingConflictData) {
        dismissedConflictKey = conflictKeyOf(pendingConflictData);
    }
    if (modal) modal.style.display = 'none';
}

/**
 * 安全バックアップ（スナップショット）一覧モーダル
 */
export async function openSafetySnapshotsModal() {
    const modal = document.getElementById('snapshotModal');
    const listEl = document.getElementById('snapshotListContainer');
    if (!modal || !listEl) return;

    const snapshots = await getSafetySnapshots();
    listEl.innerHTML = '';

    if (snapshots.length === 0) {
        listEl.innerHTML = '<div style="padding:16px;text-align:center;color:#64748b;font-size:12px">安全バックアップはまだ作成されていません。</div>';
    } else {
        snapshots.forEach((snap, idx) => {
            const card = document.createElement('div');
            card.style.cssText = 'background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:8px';
            
            let reasonLabel = '自動保存';
            if (snap.reason === 'before_cloud_pull') reasonLabel = 'クラウド読み込み前';
            if (snap.reason === 'before_cloud_push') reasonLabel = 'クラウド保存前';
            if (snap.reason === 'conflict_local_state') reasonLabel = '競合検出時の退避';
            if (snap.reason === 'local_overridden_by_cloud') reasonLabel = 'クラウド復元による退避';
            if (snap.reason === 'cloud_overridden_by_local') reasonLabel = 'ローカル優先による退避';
            if (snap.reason === 'before_merge_both') reasonLabel = '競合統合前';

            card.innerHTML = `
                <div style="display:flex;flex-direction:column;gap:2px;overflow:hidden">
                    <div style="display:flex;align-items:center;gap:6px">
                        <span style="font-size:11.5px;font-weight:bold;color:#1e293b">${formatSyncDate(snap.timestamp)}</span>
                        <span style="background:#e0e7ff;color:#3730a3;font-size:9.5px;padding:1px 5px;border-radius:3px;font-weight:bold">${reasonLabel}</span>
                    </div>
                    <div style="font-size:11px;color:#475569">
                        <span>${snap.fileCount || 0}枚</span> / <span>${(snap.totalChars || 0).toLocaleString()}文字</span> - <span style="font-weight:500;color:#1e293b">${snap.sampleTitle || '無題'}</span>
                    </div>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;flex-shrink:0">
                    <button type="button" onclick="execRestoreSnapshot('${snap.id}')" style="background:#2563eb;color:#ffffff;border:none;padding:5px 10px;border-radius:4px;font-size:11px;font-weight:bold;cursor:pointer;white-space:nowrap;flex-shrink:0">
                    復元
                </button>
                    <button type="button" onclick="execDeleteSnapshot('${snap.id}')" style="background:#fef2f2;color:#b91c1c;border:1px solid #fca5a5;padding:5px 10px;border-radius:4px;font-size:11px;font-weight:bold;cursor:pointer;white-space:nowrap">削除</button>
                </div>
            `;
            listEl.appendChild(card);
        });
    }

    modal.style.display = 'flex';
}

export function closeSafetySnapshotsModal() {
    const modal = document.getElementById('snapshotModal');
    if (modal) modal.style.display = 'none';
}

export async function execDeleteSnapshot(snapshotId) {
    const snap = (await getSafetySnapshots()).find(x => x.id === snapshotId);
    const label = snap ? `${formatSyncDate(snap.timestamp)}（${(snap.totalChars || 0).toLocaleString()}文字）の` : 'この';
    if (!confirm(`${label}安全バックアップを削除しますか？\n削除すると元に戻せません。今の原稿は消えません。`)) return;
    if (!await deleteSafetySnapshot(snapshotId)) alert('削除できませんでした。');
    await openSafetySnapshotsModal();
}

export async function execRestoreSnapshot(snapshotId) {
    if (!confirm('この安全バックアップ時点の原稿状態を復元しますか？\n（現在の状態も新しいバックアップとして退避されます）')) return;
    const ok = await restoreSafetySnapshot(snapshotId);
    if (ok) {
        closeSafetySnapshotsModal();
        alert('指定したバックアップから原稿を復元しました。');
    } else {
        alert('バックアップの復元に失敗しました。');
    }
}

