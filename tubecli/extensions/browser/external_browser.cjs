// Trình duyệt NGOÀI (ixBrowser, sau này AdsPower/GoLogin…): hồ sơ do một phần mềm
// antidetect khác quản lý, TubeCLI chỉ giữ một thư mục "giữ chỗ" có config.json.
//
// Lõi KHÔNG biết từng nhà cung cấp. Extension của nhà cung cấp (vd Chợ "ixbrowser")
// khi đồng bộ ghi vào config.json khối `external` — một CÔNG THỨC gọi API cục bộ:
//
//   "external": {
//     "provider": "ixbrowser", "label": "ixBrowser", "id": "10304", "name": "BIN9",
//     "open":   { "url": "http://127.0.0.1:53200/api/v2/profile-open",  "body": {...} },
//     "close":  { "url": "http://127.0.0.1:53200/api/v2/profile-close", "body": {...} },
//     "opened": { "url": ".../native-client-profile-opened-list", "body": {},
//                 "list_path": "data", "id_field": "profile_id" },
//     "cdp_path": "debugging_address",          // trong data của open / phần tử opened
//     "data_path": "data",                      // data của phản hồi open
//     "ok_path": "error.code", "ok_value": 0, "message_path": "error.message"
//   }
//
// Lõi chỉ làm đúng ba việc: mở (lấy "host:port" CDP), hỏi đang mở chưa, đóng.
// Bản sao Python: external_browser.py (routes dùng để kiểm trước + đóng khi Stop).
//
// Quy tắc đóng (user chốt 11/12/2026): hồ sơ do TubeCLI MỞ thì chạy xong đóng;
// hồ sơ người dùng đã mở sẵn bằng tay thì chỉ gắn vào rồi để nguyên. Ai mở được ghi
// ở <hồ sơ>/external_session.json để cả Node lẫn Python (nút Stop) cùng biết.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');

const SESSION_FILE = 'external_session.json';

// Chỉ gọi API trên CHÍNH máy này: config.json là file trên đĩa, ai sửa được nó
// không được biến lõi thành công cụ gửi request đi nơi khác.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function readConfig(profileDir) {
    try {
        return JSON.parse(fs.readFileSync(path.join(profileDir, 'config.json'), 'utf-8')) || {};
    } catch (e) { return {}; }
}

/** Khối external hợp lệ của hồ sơ, hoặc null (hồ sơ ShardX/BAS bình thường). */
function externalOf(configOrDir) {
    const cfg = typeof configOrDir === 'string' ? readConfig(configOrDir) : (configOrDir || {});
    const ext = cfg && cfg.external;
    if (!ext || typeof ext !== 'object') return null;
    if (!ext.provider || !ext.open || !ext.open.url) return null;
    return ext;
}

function getPath(obj, dotted) {
    if (!dotted) return obj;
    let cur = obj;
    for (const k of String(dotted).split('.')) {
        if (cur == null) return undefined;
        cur = cur[k];
    }
    return cur;
}

class ExternalBrowserError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}

function label(ext) { return ext.label || ext.provider; }

function postJson(rawUrl, body, timeoutMs) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(rawUrl); } catch (e) {
            return reject(new ExternalBrowserError('EXTERNAL_BAD_URL', `URL không hợp lệ: ${rawUrl}`));
        }
        if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) {
            return reject(new ExternalBrowserError('EXTERNAL_BAD_URL',
                `Chỉ gọi API trình duyệt ngoài trên máy này (127.0.0.1), không gọi ${u.host}.`));
        }
        const data = Buffer.from(JSON.stringify(body || {}), 'utf-8');
        const req = http.request({
            host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || 80,
            path: u.pathname + u.search, method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
            timeout: timeoutMs,
        }, (res) => {
            let buf = '';
            res.setEncoding('utf-8');
            res.on('data', (c) => { buf += c; });
            res.on('end', () => {
                if (res.statusCode !== 200) {
                    return reject(new ExternalBrowserError('EXTERNAL_HTTP', `HTTP ${res.statusCode} từ ${u.host}${u.pathname}`));
                }
                try { resolve(JSON.parse(buf)); }
                catch (e) { reject(new ExternalBrowserError('EXTERNAL_BAD_RESPONSE', `Phản hồi không phải JSON từ ${u.pathname}`)); }
            });
        });
        req.on('timeout', () => { req.destroy(new ExternalBrowserError('EXTERNAL_TIMEOUT', `Hết giờ chờ ${u.host}${u.pathname}`)); });
        req.on('error', (e) => {
            if (e instanceof ExternalBrowserError) return reject(e);
            reject(new ExternalBrowserError('EXTERNAL_UNREACHABLE', e.code === 'ECONNREFUSED'
                ? `Không kết nối được ${u.host} — phần mềm chưa mở hoặc chưa bật Local API.`
                : `Lỗi kết nối ${u.host}: ${e.message}`));
        });
        req.end(data);
    });
}

/** Gọi một bước của công thức; ném lỗi khi API báo hỏng, trả cả phản hồi khi ổn. */
async function callStep(ext, step, timeoutMs) {
    const res = await postJson(step.url, step.body, timeoutMs);
    if (ext.ok_path) {
        const code = getPath(res, ext.ok_path);
        const okValue = ext.ok_value === undefined ? 0 : ext.ok_value;
        if (code !== okValue) {
            const msg = getPath(res, ext.message_path) || JSON.stringify(res).slice(0, 200);
            throw new ExternalBrowserError('EXTERNAL_API_ERROR', `${label(ext)}: ${msg} (mã ${code})`);
        }
    }
    return res;
}

function normalizeCdp(addr) {
    const s = String(addr || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const m = s.match(/^(127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})$/);
    return m ? { host: m[1], port: parseInt(m[2], 10), address: `${m[1]}:${m[2]}` } : null;
}

/** Hồ sơ đang mở trên máy? Trả {address, port} hoặc null. Không có công thức → null. */
async function findOpened(ext, timeoutMs = 8000) {
    if (!ext.opened || !ext.opened.url) return null;
    const res = await callStep(ext, ext.opened, timeoutMs);
    let list = getPath(res, ext.opened.list_path || 'data');
    if (list && !Array.isArray(list) && typeof list === 'object') list = Object.values(list);
    if (!Array.isArray(list)) return null;
    const idField = ext.opened.id_field || 'profile_id';
    const hit = list.find((it) => it && String(it[idField]) === String(ext.id));
    return hit ? normalizeCdp(getPath(hit, ext.cdp_path || 'debugging_address')) : null;
}

/**
 * Mở (hoặc gắn vào) hồ sơ ngoài. Trả { address, port, openedByUs }.
 * Đã mở sẵn bằng tay → openedByUs=false, không ghi đè quyền đóng của người dùng.
 */
async function openExternal(ext, profileDir, opts = {}) {
    const log = opts.log || (() => {});
    let already = null;
    try { already = await findOpened(ext); }
    catch (e) { if (e.code === 'EXTERNAL_UNREACHABLE') throw e; log(`[External] Không hỏi được danh sách đang mở: ${e.message}`); }

    // Phiên trước của CHÍNH TubeCLI (vd khung live view còn giữ) vẫn là "của ta".
    const prev = readSession(profileDir);
    let openedByUs;
    let cdp = already;
    if (already) {
        openedByUs = !!(prev && prev.opened_by_tubecli && prev.address === already.address);
        log(`[External] ${label(ext)} hồ sơ ${ext.id} đang mở sẵn ở ${already.address} — gắn vào`
            + (openedByUs ? ' (phiên TubeCLI mở trước đó).' : ', không đóng khi xong.'));
    } else {
        log(`[External] Mở hồ sơ ${label(ext)} ${ext.id}${ext.name ? ` («${ext.name}»)` : ''}...`);
        const res = await callStep(ext, ext.open, opts.timeoutMs || 120000);
        const data = getPath(res, ext.data_path === undefined ? 'data' : ext.data_path);
        cdp = normalizeCdp(getPath(data, ext.cdp_path || 'debugging_address'));
        if (!cdp) {
            throw new ExternalBrowserError('EXTERNAL_NO_CDP',
                `${label(ext)} mở hồ sơ nhưng không trả địa chỉ CDP (${ext.cdp_path || 'debugging_address'}).`);
        }
        openedByUs = true;
    }
    writeSession(profileDir, {
        provider: ext.provider, id: String(ext.id), address: cdp.address, port: cdp.port,
        opened_by_tubecli: openedByUs, pid: process.pid, at: new Date().toISOString(),
    });
    return { ...cdp, openedByUs };
}

async function closeExternal(ext, profileDir, opts = {}) {
    const log = opts.log || (() => {});
    if (!ext.close || !ext.close.url) { clearSession(profileDir); return false; }
    try {
        await callStep(ext, ext.close, opts.timeoutMs || 30000);
        log(`[External] Đã đóng hồ sơ ${label(ext)} ${ext.id}.`);
        return true;
    } catch (e) {
        log(`[External] Không đóng được hồ sơ ${label(ext)} ${ext.id}: ${e.message}`);
        return false;
    } finally {
        clearSession(profileDir);
    }
}

/** Đóng CHỈ khi phiên ghi là TubeCLI mở. Dùng ở mọi đường kết thúc. */
async function closeIfOurs(ext, profileDir, opts = {}) {
    const s = readSession(profileDir);
    if (!s) return false;
    if (!s.opened_by_tubecli) { clearSession(profileDir); return false; }
    return closeExternal(ext, profileDir, opts);
}

function readSession(profileDir) {
    if (!profileDir) return null;
    try { return JSON.parse(fs.readFileSync(path.join(profileDir, SESSION_FILE), 'utf-8')); }
    catch (e) { return null; }
}
function writeSession(profileDir, data) {
    if (!profileDir) return;
    try { fs.writeFileSync(path.join(profileDir, SESSION_FILE), JSON.stringify(data, null, 2), 'utf-8'); } catch (e) {}
}
function clearSession(profileDir) {
    if (!profileDir) return;
    try { fs.unlinkSync(path.join(profileDir, SESSION_FILE)); } catch (e) {}
}

/**
 * Mở + connectOverCDP. Trả context mặc định của trình duyệt ngoài, với close()
 * được thay: ngắt CDP (KHÔNG giết cửa sổ qua CDP) rồi đóng bằng API nếu ta mở.
 * Mọi người gọi cũ (open.js, preview_server, script_runner) cứ gọi context.close().
 */
async function connectExternal(chromium, ext, profileDir, opts = {}) {
    const log = opts.log || console.log;
    const info = await openExternal(ext, profileDir, { log });
    let browser;
    let lastErr;
    // Cửa sổ vừa bật có thể chưa nghe cổng ngay.
    for (let i = 0; i < 10; i++) {
        try {
            browser = await chromium.connectOverCDP(`http://${info.address}`, { timeout: 15000 });
            break;
        } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 500)); }
    }
    if (!browser) {
        if (info.openedByUs) await closeExternal(ext, profileDir, { log });
        throw new ExternalBrowserError('EXTERNAL_CDP_FAILED',
            `Không nối được CDP ${info.address} của ${label(ext)}: ${String(lastErr && lastErr.message).split('\n')[0]}`);
    }
    const context = browser.contexts()[0] || await browser.newContext();
    let closed = false;
    const finish = async () => {
        if (closed) return;
        closed = true;
        try { await browser.close(); } catch (e) {}       // connectOverCDP: chỉ ngắt kết nối
        await closeIfOurs(ext, profileDir, { log });
    };
    context.close = finish;
    context.__external = { provider: ext.provider, id: String(ext.id), ...info, finish };
    log(`[External] Đã gắn ${label(ext)} qua CDP ${info.address}.`);
    return { context, browser, info };
}

module.exports = {
    externalOf, readConfig, openExternal, closeExternal, closeIfOurs, connectExternal,
    findOpened, readSession, normalizeCdp, ExternalBrowserError, SESSION_FILE,
};
