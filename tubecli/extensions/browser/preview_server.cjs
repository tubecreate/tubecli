#!/usr/bin/env node
/**
 * preview_server.cjs — Browser preview + element picker for Browser Extension.
 * Launches a visible browser and provides WebSocket API for element picking and canvas interaction.
 * 
 * Usage: node preview_server.cjs --profile <name> --url <url> --port <port> --profiles-dir <dir>
 */

const ASSET_HASH = "250ef35b8f5ff703706a2a787ecf6d55"; // build asset hash

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const minimist = require('minimist');
// Optional. playwright-with-fingerprints is the BAS binding, and BAS ships Windows
// binaries only — its npm package declares os=win32 and is not installed on Linux
// or macOS. Requiring it at the top made this file impossible to load there, so
// the preview server exited before it could listen and the viewer waited forever.
// ShardX does its own fingerprinting through --fingerprint-profile and needs none
// of this.
let plugin = null;
try {
    ({ plugin } = require('playwright-with-fingerprints'));
} catch (e) {
    console.log('[Preview] BAS fingerprint plugin unavailable on this platform; using ShardX only.');
}
const crypto = require('crypto');
const { Server: WebSocketServer } = require('ws');

const args = minimist(process.argv.slice(2));
const profileName = args.profile || 'default';
// --isolate: phiên do NGƯỜI LẠ điều khiển (skill browser.remote). Mạng qua net_guard.cjs,
// lệnh điều hướng chỉ http/https, không tải file về máy, mở phiên sạch (không khôi phục
// tab của người trước). Không cô lập được (nhân BAS) → thoát với lý do, KHÔNG mở trần.
const isolateMode = !!args.isolate;
const netGuardLib = isolateMode ? require('./net_guard.cjs') : null;
const startUrl = (isolateMode && !netGuardLib.isAllowedNavigation(args.url || '')) ? 'about:blank'
    : (args.url || 'about:blank');
const port = parseInt(args.port) || 9222;
const profilesDir = args['profiles-dir'] || '';

// ── --attach-cdp <cong>: XEM GHEP mot phien DANG CHAY ────────────────────────
// Luot chay theo lich mo Chromium qua open.js voi --remote-debugging-port=0
// (open.js:1075), nen chinh Chromium ghi cong CDP cua no vao
// <profile>/DevToolsActivePort. Che do nay NOI vao cong do thay vi mo mot browser
// moi: khong co Chromium nao duoc sinh ra, va browser VAN THUOC VE luot chay cua
// agent. Ba he qua bat buoc, tung cai deu la mot cach giet phien nguoi khac neu
// quen (xem cac guard `attachMode` ben duoi):
//   1. KHONG xoa SingletonLock / DevToolsActivePort / preview_cdp.json — chung la
//      cua mot browser DANG SONG, khong phai rac cua phien cu;
//   2. KHONG dieu huong, KHONG dong tab trang, KHONG dat lai viewport — moi thu do
//      lam hong chinh viec agent dang lam (toa do phan tu doi ngay lap tuc);
//   3. KHONG BAO GIO goi browser.close()/context.close() — voi connectOverCDP,
//      close() dong browser THAT. Khung xem thoat thi Chromium phai song tiep.
const attachCdpPort = parseInt(args['attach-cdp'], 10) || 0;
const attachMode = attachCdpPort > 0;

// Nhung thu KHUNG XEM GHEP khong duoc lam. Day khong phai gioi han ky thuat —
// page.mouse.click() qua CDP chay duoc — ma la ranh gioi: mot ban phim thu hai go
// vao phien agent lam hong chinh luot chay ma nguoi dung dang xem. Chi xem.
const ATTACH_MUTATING_WS = new Set([
    'mouse', 'keyboard', 'scroll', 'navigate', 'new_tab', 'close_tab', 'switch_tab',
    'nav', 'file_cancel',
]);
const ATTACH_MUTATING_HTTP = new Set([
    '/click', '/type', '/scroll', '/navigate', '/back', '/forward', '/reload',
    '/set-input-files', '/upload-files', '/pick/start', '/pick/stop',
]);
// Ham THUAN (nhan co attached tuong minh) de test goi duoc ma khong phai chay ca
// server — cung kieu voi classifyFatal.
function attachBlocks(kind, attached) {
    if (!attached) return false;
    const k = String(kind || '');
    return ATTACH_MUTATING_WS.has(k) || ATTACH_MUTATING_HTTP.has(k);
}
const ATTACH_REFUSAL_VI = 'Khung nay dang XEM GHEP phien cua agent — chi xem, khong dieu khien. '
    + 'Muon tu thao tac thi dung phien do roi mo lai browser.';

// Phím tắt chạm clipboard của HỆ ĐIỀU HÀNH máy chủ: Ctrl/Meta + C/V/X/Insert, Shift + Insert/
// Delete, phím Copy/Paste/Cut. Hàm thuần — test gọi thẳng.
function isClipboardShortcut(key) {
    const parts = String(key || '').split('+').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return false;
    const base = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));
    if (['copy', 'paste', 'cut'].includes(base)) return true;
    if ((mods.has('control') || mods.has('meta') || mods.has('controlormeta')) && ['c', 'v', 'x', 'insert'].includes(base)) return true;
    return mods.has('shift') && ['insert', 'delete'].includes(base);
}

// Trang mở đầu + máy tìm kiếm cho browser theo QUỐC GIA IP THẬT mà browser đi ra (browser_manager.resolveIPDetails,
// tính cả proxy của hồ sơ — hồ sơ ở Trung Quốc mà đi proxy nước ngoài vẫn vào Google). Trung Quốc đại lục chặn
// Google: máy Aliyun Bắc Kinh 6/10/2026 goto google.com hết 30 s, cloud báo «No frames received for too long».
// Gửi lên Flow trong browser_ready (home, search) để nút tab mới + tìm kiếm ở ô địa chỉ dùng đúng nơi.
// User 6/10/2026: trang đầu (browser mới, tab mới) + máy tìm kiếm mặc định là Bing cho MỌI máy. Dùng www.bing.com
// chứ không cn.bing.com: đo thật — từ Trung Quốc www.bing.com 302 sang cn.bing.com (0,33 s, tìm kiếm cũng thế),
// từ Việt Nam giữ www.bing.com; còn cn.bing.com mở từ ngoài Trung Quốc lại bị đẩy sang bản tiếng Trung (?mkt=zh-CN).
// Bảng theo quốc gia giữ lại để chỗ nào cần khác thì thêm một dòng.
const DEFAULT_HOME = { home: 'https://www.bing.com', search: 'https://www.bing.com/search?q=' };
const HOME_BY_COUNTRY = {};
let browserHome = DEFAULT_HOME;
function homeForCountry(cc) { return HOME_BY_COUNTRY[String(cc || '').toUpperCase()] || DEFAULT_HOME; }

function log(msg) {
    console.log(JSON.stringify({ type: 'log', message: msg, time: new Date().toISOString() }));
    if (typeof broadcast === 'function') {
        broadcast({ type: 'status_log', message: msg });
    }
}

const clients = new Set();
// Hàng lệnh WS chung cho mọi người xem (một trang, một con chuột) — xem ws.on('message').
let wsQueue = Promise.resolve();
const WS_NO_WAIT = new Set(['navigate', 'new_tab', 'nav']);
// Mốc lúc người xem CUỐI CÙNG rời đi (ms), null khi đang có người xem. /status phát
// ra để routes.py (free-memory) nhận ra live view BỎ HOANG — tab canvas đã đóng mà
// pagehide không kịp gọi /preview/stop — và phân biệt nó với live view đang có
// người nhìn. Lúc mới chạy chưa ai nối: tính từ lúc chạy, vì một phiên không ai
// nối tới cũng là bỏ hoang như nhau.
let lastViewerLeftAt = Date.now();
// XEM THEO TẦM NHÌN: một client báo khung xem của nó ĐANG ngoài màn (cuộn/zoom
// khỏi tầm) qua {type:'set_visible',visible:false}. Nó vẫn nối (giữ tabs/url/
// trạng thái) nhưng KHÔNG nhận frame, và khi MỌI client đều ẩn thì vòng chụp
// dừng hẳn — không ai nhìn thì không tốn CPU/băng thông chụp ảnh 5fps.
const pausedClients = new Set();
function activeViewerCount() {
    let n = 0;
    for (const ws of clients) if (!pausedClients.has(ws)) n++;
    return n;
}
const wss = new WebSocketServer({ noServer: true });

// ── Trạng thái "đã hiện được hình chưa" + dấu lỗi bền ────────────────────────
// everReady = đã tới trạng thái ready / đã stream được khung hình đầu. Nó chia đôi
// mọi đường CHẾT của browser:
//   • chết khi CHƯA everReady = LỖI mở (phải nói lý do phân loại), KHÔNG phải RAM —
//     vì các profile khác vẫn mở được thì không thể là hết RAM;
//   • chết SAU khi everReady = người dùng đã xem được rồi mới đóng ⇒ đóng bình
//     thường, thoát 0 như cũ.
// storageDirRef / serverRef nâng storageDir và server (vốn nằm trong IIFE) lên
// module-scope để các handler lỗi ở mức module (unhandledRejection/uncaughtException/
// emitFatalAndExit/onBrowserDeath) ghi file và đóng server được.
let everReady = false;
let storageDirRef = '';
let serverRef = null;

function writeLastError(reason, message, detail) {
    // Ghi lý do CHẾT-TRƯỚC-KHI-HIỆN-HÌNH ra file bền để routes.py đọc lại kể cả khi
    // khung WS 'fatal' bị mất do timing (WS chưa connect lúc server phát khung này).
    if (!storageDirRef) return;
    try {
        fs.writeFileSync(
            path.join(storageDirRef, 'preview_last_error.json'),
            JSON.stringify({ reason, message, detail: String(detail || '').slice(0, 4000),
                             at: new Date().toISOString() }),
            'utf-8');
    } catch (e) {}
}
function clearLastError() {
    // Một phiên đã xem được hình ⇒ dấu lỗi của phiên trước không còn đúng, xoá đi.
    if (!storageDirRef) return;
    try {
        const p = path.join(storageDirRef, 'preview_last_error.json');
        if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (e) {}
}
function markReady() {
    // Gọi khi đã tới ready / khung đầu tới được client. Đặt everReady + xoá dấu lỗi cũ.
    if (everReady) return;
    everReady = true;
    clearLastError();
}

function broadcast(data) {
    const msg = JSON.stringify(data);
    for (const ws of clients) {
        try {
            if (ws.readyState === 1) { // 1 means OPEN
                ws.send(msg);
            }
        } catch (e) {
            clients.delete(ws);
        }
    }
}

// Frames go out as raw bytes, not as base64 inside JSON.
//
// Base64 costs 33% on every byte, and on the receiving side each frame became a
// `data:` URI — a fresh image resource per frame, 5 times a second. Measured on
// a live session: 177 frames, 19.2 MB, about 108 KB per frame.
//
// The dropped-frame rule is the part that matters when things get slow.
// bufferedAmount is what the socket has accepted but not yet put on the wire; if
// that is climbing, the viewer is already behind and adding another frame only
// makes the backlog longer and the picture older. A live view wants the NEWEST
// frame, never a queue of stale ones — so when the buffer is over a frame or two
// deep, this one is skipped entirely.
const MAX_BUFFERED_BYTES = 512 * 1024;

function broadcastFrame(buffer) {
    let sent = 0, skipped = 0;
    for (const ws of clients) {
        try {
            if (ws.readyState !== 1) continue;
            if (pausedClients.has(ws)) continue;   // ngoài tầm nhìn: đừng gửi frame
            if (ws.bufferedAmount > MAX_BUFFERED_BYTES) { skipped++; continue; }
            ws.send(buffer, { binary: true });
            sent++;
        } catch (e) {
            clients.delete(ws);
        }
    }
    if (sent > 0) markReady();   // khung đầu tới được client = đã hiện được hình
    return { sent, skipped };
}

// ── Báo lý do CHẾT trước khi tiến trình biến mất ─────────────────────────────
// Trước đây: mở Chromium hỏng 3 lần thì `throw` trong IIFE không .catch → Node 20
// kết thúc tiến trình, WS đóng CÂM, cloud chỉ thấy "phiên đóng sớm" không lý do.
// Giờ: phân loại lastError rồi GỬI một khung WS {type:'fatal',...} cho mọi client,
// đợi socket đẩy ra dây, MỚI thoát. (Bị OOM SIGKILL thẳng vào tiến trình thì vẫn
// không kịp gửi gì — đó là lý do phía server có preflight RAM và phía cloud có câu
// suy đoán mặc định khi đóng câm.)
//
// Chỉ dám gọi tên nguyên nhân khi chuỗi lỗi RÕ RÀNG; mơ hồ ("Target closed") thì
// để 'launch_failed' kèm nguyên văn ở detail, KHÔNG đoán bừa là OOM.
function classifyFatal(err) {
    const raw = (err && err.message) ? String(err.message) : String(err || '');
    const m = raw.toLowerCase();
    // Key engine hết hạn / thiếu — chuỗi do browser_manager.js ném ra (Key expired!…).
    if (/key expired|invalid key|security browser|bypass hook|query limit/.test(m)) {
        return { reason: 'engine_expired',
                 message: 'Nhân trình duyệt (Security Browser) hết hạn hoặc thiếu khoá. '
                        + 'Đổi profile này sang nhân ShardX (miễn phí, không cần khoá) rồi thử lại.' };
    }
    // Profile đang bị một tiến trình khác giữ khoá.
    if (/singletonlock|processsingleton|profile.*in use|failed to create.*lock|profilelock/.test(m)) {
        return { reason: 'lock',
                 message: 'Profile đang bị một tiến trình khác giữ (khoá SingletonLock). '
                        + 'Đóng phiên kia rồi thử lại sau vài giây.' };
    }
    // CHỈ khi có tín hiệu bộ nhớ RÕ RÀNG mới dám nói OOM.
    if (/cannot allocate memory|spawn enomem|\benomem\b|out of memory|oom-kill|std::bad_alloc/.test(m)) {
        return { reason: 'oom',
                 message: 'Không đủ RAM để mở trình duyệt (hệ điều hành từ chối cấp bộ nhớ). '
                        + 'Đóng bớt trình duyệt đang mở hoặc nâng RAM rồi thử lại.' };
    }
    // Browser MỞ ĐƯỢC rồi target/renderer chết giữa chừng — Playwright ném các chuỗi
    // này khi context/target/trang biến mất. KHÔNG phải hết RAM (các profile khác vẫn
    // mở được): thường do hồ sơ hỏng, user-data-dir lỗi, hay nhân trình duyệt không hợp.
    //
    // Cố ý KHÔNG bắt "browser has been closed" ở đây: chuỗi "Target page, context or
    // browser has been closed" là lỗi lúc MỞ (launch thất bại) — để nguyên launch_failed.
    // Đường CHẾT-SAU-KHI-MỞ đã được onBrowserDeath quy về browser_crashed rồi.
    if (/(^|[^a-z])target closed|browsercontext.*newpage|protocol error/.test(m)) {
        return { reason: 'browser_crashed',
                 message: `Trình duyệt mở lên rồi tắt ngay (hồ sơ «${profileName}»). Thường do hồ sơ `
                        + `này bị lỗi hoặc nhân trình duyệt không hợp — KHÔNG phải hết RAM (các hồ sơ `
                        + `khác vẫn mở được). Thử tạo lại hồ sơ hoặc đổi nhân.` };
    }
    // Còn lại: nói thẳng "không mở được", nguyên văn lastError nằm ở detail — KHÔNG đoán.
    return { reason: 'launch_failed',
             message: 'Không mở được trình duyệt sau nhiều lần thử. Xem chi tiết kỹ thuật '
                    + 'bên dưới; nếu máy đang thiếu RAM, hãy đóng bớt việc rồi thử lại.' };
}

// Playwright nhét NGUYÊN dòng lệnh Chromium (~1.900 ký tự: hàng chục cờ + đường dẫn vân tay) vào dòng
// «<launching> …» ngay đầu nhật ký, còn lý do thật (exitCode, [err] của Chromium) nằm SAU nó — detail cắt ở
// 2.000 ký tự nên mất đúng đoạn cần đọc (máy Windows 7/10/2026: chỉ thấy cờ, không thấy vì sao thoát).
// Rút dòng đó về «tên exe + số cờ»; các dòng khác giữ nguyên.
function trimLaunchLog(text) {
    return String(text == null ? '' : text).replace(/^(\s*<launching>\s+)(\S+)((?:[ \t]+\S+)*)/gm,
        (all, head, exe, rest) => {
            const n = (rest.match(/\S+/g) || []).length;
            return `${head}${exe}${n ? ` … (${n} args)` : ''}`;
        });
}

// Trình duyệt ngoài (ixBrowser…): lastLaunchInfo của lượt mở, null với ShardX/BAS.
// Hot-patch có thể mang file này tới máy lõi cũ chưa có module → bản rỗng.
let externalBrowser;
try {
    externalBrowser = require('./external_browser.cjs');
} catch (e) {
    externalBrowser = { externalOf: () => null, closeIfOurs: async () => false, SESSION_FILE: 'external_session.json' };
}
let externalSession = null;

let __fatalEmitted = false;
function emitFatalAndExit(reason, message, detail, code = 1) {
    // Gửi MỘT lần: nếu vừa emit ở chỗ throw rồi thì handler unhandledRejection sau
    // đó chỉ việc thoát, không phát 'fatal' nhân đôi.
    if (__fatalEmitted) { try { process.exit(code); } catch (e) {} return; }
    __fatalEmitted = true;
    // Trước khi thoát vì BẤT KỲ lý do gì mà CHƯA hiện được hình, ghi lý do ra file bền
    // để PHẦN B (/preview/last-error) đọc lại kể cả khi khung 'fatal' qua WS bị mất.
    if (!everReady) writeLastError(reason, message, detail);
    // người lạ (--isolate) không được thấy chi tiết lỗi: đường dẫn hồ sơ, tên người dùng máy
    try { broadcast({ type: 'fatal', reason, message, detail: isolateMode ? '' : String(detail || '').slice(0, 2000) }); } catch (e) {}
    try { log(`FATAL[${reason}]: ${message}`); } catch (e) {}
    // Cho socket kịp đẩy khung 'fatal' ra dây trước khi tiến trình chết — ws.send
    // chỉ ghi vào buffer nội bộ; thoát ngay thì cloud lại chỉ thấy onclose câm.
    setTimeout(() => { try { process.exit(code); } catch (e) {} }, 300);
}

// ── Mọi đường CHẾT của browser đều phải mang lý do khi CHƯA hiện được hình ─────
// Dùng cho context.on('close') / browser.on('disconnected') / page.on('crash').
// Định nghĩa ở module-scope (dùng serverRef thay vì server) để test trích được
// nguyên hàm, và để attachPageListeners/context.on trong IIFE gọi qua closure.
function onBrowserDeath(kind, detail) {
    // Trình duyệt ngoài bị đóng từ phía phần mềm kia (người dùng bấm X trong
    // ixBrowser): sổ phiên phải chết theo, kẻo nút Stop sau này đóng nhầm một
    // phiên người dùng tự mở lại bằng tay.
    if (externalSession && storageDirRef) {
        try { fs.unlinkSync(path.join(storageDirRef, externalBrowser.SESSION_FILE)); } catch (e) {}
    }
    if (attachMode) {
        // Khung XEM GHEP: browser nay KHONG phai cua ta. Mat ket noi nghia la luot
        // chay cua agent da ket thuc (hoac co nguoi bam dung) — do la ket thuc BINH
        // THUONG cua thu ta dang xem, khong phai su co cua khung nay, va khong bao
        // gio duoc phan loai thanh browser_crashed/oom. Chi noi ra roi thoat 0.
        // KHONG goi close() o bat ky duong nao: voi connectOverCDP, close() dong
        // browser THAT — dung dieu ma xem ghep the la se khong lam.
        const bye = 'Phiên của agent đã kết thúc — khung xem đóng theo. '
                  + 'Mở lại trình duyệt như bình thường nếu bạn muốn tự thao tác.';
        try { log(`Phiên agent kết thúc (${kind}) — đóng khung xem ghép.`); } catch (e) {}
        try { broadcast({ type: 'attach_ended', message_vi: bye }); } catch (e) {}
        if (!everReady) writeLastError('attach_ended', bye, detail || kind);
        try { if (serverRef) serverRef.close(); } catch (e) {}
        setTimeout(() => { try { process.exit(0); } catch (e) {} }, 300);
        return;
    }
    if (everReady) {
        // Người dùng đã xem được hình rồi mới đóng → đóng bình thường, thoát 0 như cũ.
        try { log(`Browser closed (${kind})`); } catch (e) {}
        try { if (serverRef) serverRef.close(); } catch (e) {}
        process.exit(0);
        return;
    }
    // Chết TRƯỚC khi hiện được hình: đây là LỖI mở, KHÔNG phải người dùng đóng.
    const c = classifyFatal(detail || kind);
    if (c.reason === 'launch_failed') {
        // classifyFatal không nhận ra tín hiệu cụ thể (engine/lock/oom). Nhưng browser
        // ĐÃ mở (launch success) rồi mới chết ⇒ bản chất là "mở rồi tắt ngay" =
        // browser_crashed. KHÔNG suy đoán hết RAM (các hồ sơ khác vẫn mở được).
        emitFatalAndExit('browser_crashed',
            `Trình duyệt mở lên rồi tắt ngay (hồ sơ «${profileName}»). Thường do hồ sơ này bị `
          + `lỗi hoặc nhân trình duyệt không hợp — KHÔNG phải hết RAM (các hồ sơ khác vẫn mở `
          + `được). Thử tạo lại hồ sơ hoặc đổi nhân.`,
            detail || kind);
    } else {
        // engine_expired / lock / oom / browser_crashed — nói đúng tên đã phân loại.
        emitFatalAndExit(c.reason, c.message, detail || kind);
    }
}

// Lưới an toàn cho MỌI throw khác trong IIFE (nhánh fallback, page.goto, v.v.):
// Node 20 vốn đã kết thúc tiến trình khi có unhandledRejection/uncaughtException —
// ta không làm nó chết thêm, chỉ kịp gửi lý do trước khi chết.
process.on('unhandledRejection', (err) => {
    const { reason, message } = classifyFatal(err);
    emitFatalAndExit(reason, message, (err && err.stack) || String(err));
});
process.on('uncaughtException', (err) => {
    const { reason, message } = classifyFatal(err);
    emitFatalAndExit(reason, message, (err && err.stack) || String(err));
});

(async () => {
    // Dynamic import BrowserManager (it's ESM)
    const { BrowserManager } = await import('./browser_manager.js');

    let context = null;
    let page = null;
    let isBrowserReady = false;
    let activeFileChooser = null;

    // Resolve profile — use profilesDir from backend (DATA_DIR/browser_profiles)
    let storageDir = '';
    if (profilesDir && profileName) {
        const profileDir = path.join(profilesDir, profileName);
        if (fs.existsSync(profileDir)) {
            storageDir = profileDir;
        }
    }
    storageDirRef = storageDir;   // để handler lỗi module-scope ghi preview_last_error.json

    // Cleanup stale locks. attachMode: KHONG dung — day la khoa cua mot Chromium
    // DANG SONG (phien agent), xoa di la mo duong cho tien trinh thu hai vao cung
    // user-data-dir, tuc la pha hong dung cai phien ta dinh xem.
    if (!attachMode && storageDir && fs.existsSync(storageDir)) {
        for (const lf of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'LOCK']) {
            try {
                const p = path.join(storageDir, lf);
                if (fs.existsSync(p)) fs.unlinkSync(p);
            } catch (e) {}
        }
    }

    // Cleanup stale temp uploads
    const tempDir = path.join(__dirname, 'data', 'temp_uploads');
    if (fs.existsSync(tempDir)) {
        try {
            fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (e) {}
    }

    // ── Cổng CDP của phiên live view ────────────────────────────────────────
    // Playwright điều khiển Chromium qua pipe, nên nếu không ép cổng thì KHÔNG có
    // CDP nào để script attach vào, và <profile>/DevToolsActivePort chỉ còn là rác
    // của phiên cũ (đúng cái bẫy làm nút ▶ chạy script báo ECONNREFUSED).
    const cdpFile = storageDir ? path.join(storageDir, 'preview_cdp.json') : '';
    let cdpPort = 0;
    // Dấu vết CỔNG của phiên trước phải chết cùng phiên đó. /preview/stop trên
    // Windows là taskkill /F: handler thoát không chạy, nên preview_cdp.json (và
    // DevToolsActivePort) ở lại, trỏ vào một cổng không còn của ai. Cổng ephemeral
    // thì hệ điều hành cấp lại cho tiến trình sau, nên lần attach sau nối vào
    // browser CỦA PROFILE KHÁC. Khung này đang mở lại chính profile này, nên mọi
    // file cổng còn sót ở đây là rác.
    // attachMode: DevToolsActivePort chinh la thu ta vua doc de tim duong vao, va
    // no la cua phien dang song — xoa la tu tay cat duong nay cho moi lan sau
    // (va lam script_runner mat cong CDP).
    if (storageDir && !attachMode) {
        for (const stale of ['preview_cdp.json', 'DevToolsActivePort']) {
            try {
                const p = path.join(storageDir, stale);
                if (fs.existsSync(p)) fs.unlinkSync(p);
            } catch (e) {}
        }
    }
    // Cổng Chromium THỰC SỰ mở, do chính nó ghi ra. Ép --remote-debugging-port=N
    // chỉ là phỏng đoán: N lấy được lúc thăm dò rồi nhả ra ngay, tới lúc launch có
    // thể đã bị tiến trình khác chiếm (hay gặp nhất: preview của profile khác khởi
    // động cùng lúc). Khi đó /json/version vẫn trả 200 — của browser NGƯỜI KHÁC —
    // và ta công bố cổng của họ dưới tên profile này. File này (bản cũ đã xoá ở
    // trên) là lời của chính Chromium vừa mở, nên nó là trọng tài.
    const boundCdpPort = () => {
        if (!storageDir) return 0;
        try {
            const raw = fs.readFileSync(path.join(storageDir, 'DevToolsActivePort'), 'utf-8');
            return parseInt(String(raw).split('\n')[0].trim(), 10) || 0;
        } catch (e) { return 0; }
    };
    const freePort = () => new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const p = srv.address().port;
            srv.close(() => resolve(p));
        });
    });
    const cdpAlive = (port) => new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1500 },
            (res) => { res.resume(); resolve(res.statusCode === 200); });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
    });
    const publishCdp = async () => {
        if (!cdpFile || !cdpPort) return;
        for (let i = 0; i < 20; i++) {                 // Chromium mở cổng sau khi khởi động
            const bound = boundCdpPort();
            if (bound && bound !== cdpPort) {
                log(`Cảnh báo: Chromium mở CDP ở cổng ${bound} chứ không phải ${cdpPort} — KHÔNG công bố (cổng kia có thể là của profile khác).`);
                return;
            }
            if (await cdpAlive(cdpPort)) {
                try {
                    fs.writeFileSync(cdpFile, JSON.stringify({
                        cdp_port: cdpPort, preview_port: port, pid: process.pid,
                        profile: profileName, started_at: new Date().toISOString(),
                    }), 'utf-8');
                    log(`CDP sẵn sàng ở cổng ${cdpPort} (đã ghi preview_cdp.json)`);
                } catch (e) { log('Không ghi được preview_cdp.json: ' + e.message); }
                return;
            }
            await new Promise((r) => setTimeout(r, 250));
        }
        log(`Cảnh báo: cổng CDP ${cdpPort} không phản hồi — script sẽ không attach được.`);
    };
    const unpublishCdp = () => {
        // File còn lại sau khi phiên chết = lần attach sau nối vào cổng ma. Xoá ngay.
        // attachMode: file KHONG phai cua ta — phien agent van song sau khi khung xem
        // thoat, xoa di la lam mo coi mot ban ghi con dung.
        if (attachMode) return;
        try { if (cdpFile && fs.existsSync(cdpFile)) fs.unlinkSync(cdpFile); } catch (e) {}
    };
    // 'exit' chỉ dọn file. Còn SIGINT/SIGTERM: hễ đăng ký listener là Node BỎ hành
    // vi mặc định "nhận tín hiệu thì thoát", nên nếu chỉ dọn file thì tiến trình
    // sống tiếp. Trên Linux/macOS mọi đường dừng preview đều là proc.terminate()
    // (SIGTERM) — /preview/stop, /stop, dọn khi khởi động quá hạn — nên khung đóng
    // xong mà node và Chromium của nó vẫn giữ user-data-dir của profile, lần mở sau
    // chết vì SingletonLock. Windows không lộ ra vì taskkill /F không gửi tín hiệu.
    process.on('exit', unpublishCdp);
    // Trình duyệt ngoài do TubeCLI mở: đóng qua API của phần mềm kia trước khi
    // thoát (Linux/macOS dừng bằng SIGTERM). Windows taskkill /F không tới đây —
    // routes.py đóng hộ sau khi giết node (external_browser.py).
    const closeExternalThenExit = async (code) => {
        unpublishCdp();
        if (externalSession && externalSession.opened_by_tubecli && storageDir) {
            const ext = externalBrowser.externalOf(storageDir);
            if (ext) {
                await Promise.race([
                    externalBrowser.closeIfOurs(ext, storageDir, { log }),
                    new Promise((r) => setTimeout(r, 8000)),
                ]);
            }
        }
        process.exit(code);
    };
    process.once('SIGINT', () => { closeExternalThenExit(130); });
    process.once('SIGTERM', () => { closeExternalThenExit(143); });

    log('Launching preview browser using BrowserManager...');
    if (plugin) plugin.setWorkingFolder(path.join(__dirname, 'data'));
    const browserManager = new BrowserManager({ baseDir: profilesDir });

    async function getElementInfo(x, y) {
        if (!page) return null;
        try {
            const info = await page.evaluate(({x, y}) => {
                const el = document.elementFromPoint(x, y);
                if (!el) return null;
                // Generate CSS selector
                function getSelector(el) {
                    if (el.id) return '#' + el.id;
                    let path = '';
                    while (el && el.nodeType === 1) {
                        let sel = el.tagName.toLowerCase();
                        if (el.id) { path = '#' + el.id + (path ? ' > ' + path : ''); break; }
                        if (el.className && typeof el.className === 'string') {
                            const cls = el.className.trim().split(/\s+/).filter(c => !c.startsWith('sc-')).slice(0, 2);
                            if (cls.length) sel += '.' + cls.join('.');
                        }
                        const parent = el.parentElement;
                        if (parent) {
                            const siblings = Array.from(parent.children).filter(c => c.tagName === el.tagName);
                            if (siblings.length > 1) sel += ':nth-child(' + (Array.from(parent.children).indexOf(el) + 1) + ')';
                        }
                        path = sel + (path ? ' > ' + path : '');
                        el = parent;
                    }
                    return path;
                }
                return {
                    tag: el.tagName.toLowerCase(),
                    id: el.id || '',
                    classes: el.className || '',
                    text: (el.innerText || '').slice(0, 100),
                    selector: getSelector(el),
                    attributes: Object.fromEntries(
                        Array.from(el.attributes).map(a => [a.name, a.value.slice(0, 200)])
                    ),
                    rect: el.getBoundingClientRect().toJSON(),
                };
            }, { x, y });
            return info;
        } catch (e) {
            return null;
        }
    }

    async function handleWSMessage(msg) {
        if (!msg || !msg.type || !page) return;
        // Khung XEM GHEP: chan o DAY, mot cho, thay vi rai `if` khap 12 nhanh ben
        // duoi. Tra loi hun (khong im lang) de UI noi duoc vi sao cu bam khong an.
        if (attachBlocks(msg.type, attachMode)) {
            broadcast({ type: 'attach_readonly', action: msg.type, message_vi: ATTACH_REFUSAL_VI });
            return;
        }
        try {
            if (msg.type === 'set_visible') {
                // Khung xem này vào/ra tầm nhìn. Ẩn hết -> ngừng chụp; hiện lại ->
                // chụp tiếp + đẩy ngay một khung để không thấy ảnh đông cứng.
                if (msg.visible === false) {
                    pausedClients.add(ws);
                    if (activeViewerCount() === 0) stopStreaming();
                } else {
                    pausedClients.delete(ws);
                    startStreaming();
                    await triggerImmediateFrame();
                }
                return;
            }
            else if (msg.type === 'mouse') {
                const { action, x, y } = msg;
                if (action === 'click') {
                    await page.mouse.click(x, y);
                } else if (action === 'dblclick') {
                    await page.mouse.click(x, y, { clickCount: 2 });
                } else if (action === 'move') {
                    await page.mouse.move(x, y);
                } else if (action === 'down') {
                    await page.mouse.down();
                } else if (action === 'up') {
                    await page.mouse.up();
                }
                kickFrame();
            }
            else if (msg.type === 'scroll') {
                const { deltaX, deltaY } = msg;
                // page.mouse.wheel gửi wheel event thật tại vị trí con trỏ →
                // cuộn được cả container bên trong (window.scrollBy chỉ cuộn document gốc)
                await page.mouse.wheel(deltaX, deltaY).catch(async () => {
                    await page.evaluate(({ deltaX, deltaY }) => window.scrollBy(deltaX, deltaY), { deltaX, deltaY });
                });
                kickFrame();
            }
            else if (msg.type === 'keyboard') {
                const { action, text, key } = msg;
                if (action === 'type') {
                    await page.keyboard.type(text);
                } else if (action === 'insert') {
                    // Paste. insertText delivers the whole string in one input
                    // event instead of synthesising a keystroke per character —
                    // faster for a long paste, and it does not trip the input
                    // debouncing some sites apply to rapid keydowns.
                    await page.keyboard.insertText(text || '');
                } else if (action === 'press') {
                    // Phiên người lạ: KHÔNG bấm phím tắt clipboard trên máy chủ (chép/dán đi qua
                    // clipboard của người xem — get_selection + insert). Chặn ở đây dù client
                    // đã không gửi: không để một client tự viết đọc/ghi clipboard của máy.
                    if (isolateMode && isClipboardShortcut(key)) return;
                    await page.keyboard.press(key);
                }
                kickFrame();
            }
            else if (msg.type === 'get_selection') {
                // Answering a copy from the remote page. Read it after the
                // mouse is released and hold it client-side, because a copy
                // event has to produce its data synchronously.
                // Chữ bôi đen trong ô nhập/textarea KHÔNG nằm trong window.getSelection()
                // (Chrome trả rỗng) — đọc selectionStart/End của ô đang focus. Ô mật khẩu
                // không bao giờ được đọc (hồ sơ có thể tự điền mật khẩu đã lưu).
                const text = await page.evaluate(() => {
                    const el = document.activeElement;
                    const typed = el && (el.tagName === 'TEXTAREA'
                        || (el.tagName === 'INPUT' && /^(text|search|url|tel|email|number|)$/i.test(el.getAttribute('type') || '')));
                    if (typed && typeof el.selectionStart === 'number' && el.selectionEnd > el.selectionStart) {
                        return String(el.value || '').substring(el.selectionStart, el.selectionEnd);
                    }
                    return (window.getSelection() || '').toString();
                }).then((s) => String(s || '').slice(0, 100000)).catch(() => '');
                // broadcast, not ws.send: handleWSMessage receives only the
                // message — there is no socket in scope here, which is why this
                // logged "ws is not defined" on every mouse release.
                broadcast({ type: 'selection', text });
            }
            else if (msg.type === 'navigate') {
                const { url } = msg;
                if (isolateMode && !netGuardLib.isAllowedNavigation(url)) {
                    broadcast({ type: 'nav_blocked', url: String(url || '').slice(0, 200) });
                    return;
                }
                await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
            } 
            else if (msg.type === 'new_tab') {
                if (isolateMode && msg.url && !netGuardLib.isAllowedNavigation(msg.url)) {
                    broadcast({ type: 'nav_blocked', url: String(msg.url || '').slice(0, 200) });
                    return;
                }
                const np = await context.newPage();
                attachPageListeners(np);
                // Không kèm URL → trang đầu theo quốc gia (Flow cũ luôn gửi google.com; Flow mới gửi rỗng khi chưa biết)
                const ntUrl = msg.url || browserHome.home;
                try { await np.goto(ntUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }); } catch (e) {}
                await switchToPage(np);
            }
            else if (msg.type === 'switch_tab') {
                const ps = context.pages(); if (ps[msg.index]) await switchToPage(ps[msg.index]);
            }
            else if (msg.type === 'close_tab') {
                const ps = context.pages();
                if (ps[msg.index]) {
                    const wasActive = ps[msg.index] === page;
                    try { await ps[msg.index].close(); } catch (e) {}
                    const rem = context.pages();
                    if (rem.length === 0) return;
                    if (wasActive) await switchToPage(rem[Math.min(msg.index, rem.length - 1)]); else await broadcastTabs();
                }
            }
            else if (msg.type === 'get_tabs') { await broadcastTabs(); }
            else if (msg.type === 'nav') {
                const { action } = msg;
                if (action === 'back') await page.goBack().catch(()=>{});
                else if (action === 'forward') await page.goForward().catch(()=>{});
                else if (action === 'reload') await page.reload().catch(()=>{});
            } 
            else if (msg.type === 'hover_inspect') {
                const { x, y } = msg;
                const info = await getElementInfo(x, y);
                if (info) {
                    broadcast({ type: 'inspect', ...info });
                }
            } 
            else if (msg.type === 'pick_element') {
                const { x, y } = msg;
                const info = await getElementInfo(x, y);
                if (info) {
                    broadcast({ type: 'picked', selector: info.selector });
                }
            }
            else if (msg.type === 'file_cancel') {
                activeFileChooser = null;
            }
        } catch (e) {
            log(`Error executing message action ${msg.type}: ${e.message}`);
        }
    }

    let isStreaming = false;
    let streamInterval = null;

    // Chuột/phím/cuộn KHÔNG chờ chụp khung: lệnh WS giờ chạy theo hàng (xem wsQueue), chờ
    // chụp ở mỗi lần di chuột thì kéo bôi đen trễ dồn. Lần chụp đang chạy thì chỉ hẹn thêm
    // MỘT lần sau nó — không chồng hàng chục lần chụp khi kéo chuột.
    let frameBusy = false, frameAgain = false;
    function kickFrame() {
        if (frameBusy) { frameAgain = true; return; }
        frameBusy = true;
        triggerImmediateFrame().finally(() => {
            frameBusy = false;
            if (frameAgain) { frameAgain = false; kickFrame(); }
        });
    }

    // Kích thước khung trang THẬT. Trình duyệt ngoài (ixBrowser, trình duyệt gốc) và phiên xem ghép không bị ép viewport
    // → page.viewportSize() = null; trước đây rơi về 1280x800 dù trang thật 1920x937, nên toạ độ chuột người xem gửi bị
    // co 2/3 — bấm lệch, «không thao tác được» (18/12/2026). Đo innerWidth/innerHeight (cache 1 s, chờ tối đa 800 ms).
    let _vpCache = null, _vpAt = 0, _vpPage = null;
    async function realViewport() {
        const set = page && page.viewportSize && page.viewportSize();
        if (set) return set;
        if (_vpCache && _vpPage === page && Date.now() - _vpAt < 1000) return _vpCache;
        try {
            const r = await Promise.race([
                page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
                new Promise((res) => setTimeout(() => res(null), 800)),
            ]);
            if (r && r.width > 0 && r.height > 0) { _vpCache = r; _vpAt = Date.now(); _vpPage = page; return r; }
        } catch (e) {}
        return (_vpPage === page && _vpCache) || { width: 1280, height: 800 };
    }

    async function triggerImmediateFrame() {
        if (clients.size === 0 || !page) return;
        try {
            // timeout 4 s: trang không hiện (tab nền / trang ẩn của trình duyệt có cửa sổ thật) làm screenshot treo tới 30 s.
            const buffer = await page.screenshot({ type: 'jpeg', quality: 50, caret: 'initial', timeout: 4000 });
            // Same binary channel as the stream — the two must not disagree
            // about the wire format, or a click would send a frame the client
            // cannot read. This one is never skipped: it exists precisely to
            // show the result of something the user just did.
            const vp = await realViewport();
            broadcast({ type: 'viewport', viewport: vp });
            broadcastFrame(buffer);
        } catch (e) {}
    }

    function startStreaming() {
        if (isStreaming) return;
        isStreaming = true;
        let capturing = false;
        let lastHash = '';
        let lastViewport = '';
        let idleTicks = 0;

        streamInterval = setInterval(async () => {
            if (capturing || clients.size === 0 || !page) return;
            capturing = true;
            try {
                const buffer = await page.screenshot({ type: 'jpeg', quality: 50, caret: 'initial', timeout: 4000 });

                // Skip frames identical to the one already on screen. A page
                // sitting still used to cost five full JPEGs a second for a
                // picture that never changed — most of the traffic on a normal
                // session, since most of a session IS the page sitting still.
                // md5 over ~60 KB is far cheaper than sending it.
                const hash = crypto.createHash('md5').update(buffer).digest('hex');
                if (hash === lastHash) {
                    idleTicks++;
                    return;   // finally{} still clears `capturing`
                }
                lastHash = hash;
                idleTicks = 0;

                // Viewport travels only when it changes, on the JSON channel.
                const vp = await realViewport();
                const vpKey = `${vp.width}x${vp.height}`;
                if (vpKey !== lastViewport) {
                    lastViewport = vpKey;
                    broadcast({ type: 'viewport', viewport: vp });
                }

                broadcastFrame(buffer);
            } catch (e) {
                // Trang đang chiếu đã chết mà Playwright chưa báo close (đổi target kiểu lạ ở trình duyệt thật) → chuyển sang
                // tab còn sống thay vì đứng hình mãi.
                if (/closed/i.test(String(e && e.message))) {
                    const rest = context.pages().filter((x) => x !== page && !x.isClosed());
                    if (rest.length) { try { await switchToPage(rest[rest.length - 1]); } catch (e2) {} }
                }
            } finally {
                capturing = false;
            }
        }, 200); // 5 FPS ceiling; an unchanged page sends nothing at all
    }

    function stopStreaming() {
        isStreaming = false;
        if (streamInterval) {
            clearInterval(streamInterval);
            streamInterval = null;
        }
    }

    // HTTP + WS server
    const server = http.createServer((req, res) => {
        // HAI đường ra mang DỮ LIỆU của trang (chữ đang hiển thị, URL đang mở)
        // KHÔNG được nhận Access-Control-Allow-Origin: * nữa.
        //
        // Server này chạy bên CẠNH cửa đã khoá của API (routes.py::
        // proxy_preview_control chỉ nhận owner-token), không phải phía sau nó.
        // Với wildcard, BẤT KỲ trang web nào đang mở trong BẤT KỲ trình duyệt
        // nào trên máy cũng fetch được http://127.0.0.1:<cổng>/read và ĐỌC
        // ĐƯỢC phần trả về — tức chữ của trang mà phiên ĐÃ ĐĂNG NHẬP của chủ
        // máy đang mở (hộp thư, trang nội bộ, bài trả tiền). /status thì lộ
        // tên hồ sơ + active_url. Không consumer thật nào cần CORS ở đây: mọi
        // phía (nodes.js, WorkspaceViewer, group_actions) đi qua proxy của API
        // bằng requests/aiohttp phía server — nơi CORS không tồn tại.
        const _path = String(req.url || '').split('?')[0];
        const isData = (_path === '/read' || _path === '/status');
        if (!isData) {
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        }
        if (req.method === 'OPTIONS') { res.writeHead(isData ? 403 : 200); res.end(); return; }

        if (req.url === '/status') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            // active_tab: tab ĐANG ĐƯỢC STREAM. Script attach mặc định chạy trên tab
            // "đang hoạt động" của CDP — thường KHÔNG phải tab người dùng đang nhìn,
            // nên nó chạy ở nơi không ai thấy. Ai muốn "trực quan" thì hỏi chỗ này.
            // KHÔNG kèm cổng CDP ở đây: endpoint này là đường ra dữ liệu (nay đã
            // bỏ CORS wildcard và chỉ nghe trên loopback, nhưng vẫn không có
            // xác thực nào) và không ai cần cổng đó qua HTTP (script_runner đọc
            // preview_cdp.json,
            // phía nhóm hỏi routes.py) — phát ra chỉ là chỉ đường tới cả cái browser.
            let activeTab = -1;
            try { activeTab = context ? context.pages().indexOf(page) : -1; } catch (e) {}
            let activeUrl = '';
            try { activeUrl = page ? page.url() : ''; } catch (e) {}
            res.end(JSON.stringify({ status: isBrowserReady ? 'running' : 'initializing',
                profile: profileName, active_tab: activeTab, active_url: activeUrl,
                // viewers/idle_since: cho free-memory (routes.py) biết phiên này còn ai xem không.
                viewers: clients.size, idle_since: clients.size === 0 ? lastViewerLeftAt : null }));
            return;
        }

        // For other endpoints, require browser ready
        if (!isBrowserReady || !page) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Browser is still initializing' }));
            return;
        }

        // Cua HTTP (sharee trong nhom, group_actions) di cung mot ranh gioi voi WS:
        // che do xem ghep KHONG dieu khien duoc. 409 chu khong 403 — day khong phai
        // van de quyen, ma la "phien nay khong nhan lenh".
        if (attachBlocks(_path, attachMode)) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'attach_readonly', message_vi: ATTACH_REFUSAL_VI }));
            return;
        }

        if (req.url === '/screenshot') {
            page.screenshot({ type: 'jpeg', quality: 60 }).then(buf => {
                res.writeHead(200, { 'Content-Type': 'image/jpeg' });
                res.end(buf);
            }).catch(() => { res.writeHead(500); res.end(); });
        } else if (req.url === '/read' && req.method === 'POST') {
            // CHỮ của trang đang chiếu — đường ra cho browser_read (agent trong Nhóm).
            //
            // KHÔNG viết bộ trích xuất mới: dùng lại actions/extract_content.js, nhánh
            // type:'text'. Nhánh đó chỉ đọc innerText của vùng nội dung chính (main /
            // article / body), KHÔNG tải ảnh, KHÔNG ghi scraped_data, KHÔNG đụng
            // history.json — những việc chỉ hợp lý cho luồng scraper, và là lý do
            // không gọi thẳng extract_content mặc định. Nó cũng tự trả null khi trang
            // là màn kiểm tra người/bot (Cloudflare, "Just a moment") — tín hiệu thật,
            // đáng nói với model hơn là một khối trống.
            //
            // extract_content.js là ESM (package.json "type":"module") còn file này là
            // .cjs, nên nạp bằng import() động — y như browser_manager.js ở trên.
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                let here = '';
                try { here = page.url(); } catch (e) {}
                try {
                    const b = JSON.parse(body || '{}');
                    let limit = parseInt(b.limit, 10);
                    if (!Number.isFinite(limit) || limit <= 0) limit = 20000;
                    limit = Math.min(limit, 200000);
                    const mod = await import('./actions/extract_content.js');
                    const out = await mod.extract_content(page, { type: 'text', profileName });
                    if (!out) {
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ status: 'empty', url: here,
                            reason: 'no readable text (the page may be a human check, or still loading)' }));
                        return;
                    }
                    // innerText của trang thật đầy dòng trống (menu, quảng cáo, khung
                    // nhúng). Gom lại trước khi cắt, kẻo hạn mức ký tự bị tiêu vào
                    // khoảng trắng thay vì vào nội dung.
                    const text = String(out.content || '')
                        .replace(/\r\n?/g, '\n')
                        .replace(/[ \t\u00a0]+\n/g, '\n')
                        .replace(/\n{3,}/g, '\n\n')
                        .trim();
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        status: 'ok',
                        url: out.url || here,
                        title: String(out.title || ''),
                        length: text.length,
                        truncated: text.length > limit,
                        text: text.slice(0, limit)
                    }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message, url: here }));
                }
            });
        } else if (req.url === '/pick/start') {
            page.evaluate(() => window.__scriptStudio.startPicker()).then(() => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'picker_started' }));
            });
        } else if (req.url === '/pick/stop') {
            page.evaluate(() => window.__scriptStudio.stopPicker()).then(() => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'picker_stopped' }));
            });
        } else if (req.url === '/element' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                try {
                    const { x, y } = JSON.parse(body);
                    const info = await getElementInfo(x, y);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ element: info }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
        } else if (req.url === '/navigate' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                try {
                    const { url } = JSON.parse(body);
                    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ status: 'navigated', url: await page.url() }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
        } else if ((req.url === '/click' || req.url === '/type' || req.url === '/scroll') && req.method === 'POST') {
            // HTTP control cho workspace sharee (không dùng WebSocket). Nhận toạ độ chuẩn
            // hoá pctX/pctY 0..1 rồi nhân viewport server-side → khỏi phụ thuộc client biết
            // kích thước trang. Mirror logic của handleWSMessage (mouse/keyboard/scroll).
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                try {
                    const b = JSON.parse(body || '{}');
                    if (req.url === '/click') {
                        const vp = await realViewport();
                        const x = b.x != null ? b.x : (b.pctX || 0) * vp.width;
                        const y = b.y != null ? b.y : (b.pctY || 0) * vp.height;
                        if (b.dblclick) await page.mouse.click(x, y, { clickCount: 2 });
                        else await page.mouse.click(x, y);
                    } else if (req.url === '/type') {
                        if (b.key) await page.keyboard.press(b.key);
                        else await page.keyboard.type(String(b.text || ''));
                    } else { // /scroll
                        const dx = b.deltaX || 0, dy = b.deltaY || 0;
                        // Đưa con trỏ tới đúng vị trí sharee đang trỏ (pctX/pctY) trước khi cuộn,
                        // để cuộn đúng phần tử dưới chuột (không cuộn ở vị trí cũ).
                        if (b.pctX != null || b.pctY != null) {
                            const vp = await realViewport();
                            try { await page.mouse.move((b.pctX || 0) * vp.width, (b.pctY || 0) * vp.height); } catch (e) {}
                        }
                        await page.mouse.wheel(dx, dy).catch(async () => {
                            await page.evaluate(({ dx, dy }) => window.scrollBy(dx, dy), { dx, dy });
                        });
                    }
                    await triggerImmediateFrame().catch(() => {});
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ status: 'ok' }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
        } else if ((req.url === '/back' || req.url === '/forward' || req.url === '/reload') && req.method === 'POST') {
            (async () => {
                try {
                    if (req.url === '/back') await page.goBack().catch(() => {});
                    else if (req.url === '/forward') await page.goForward().catch(() => {});
                    else await page.reload().catch(() => {});
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ status: 'ok', url: await page.url() }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            })();
        } else if (req.url === '/set-input-files' && req.method === 'POST') {
            // Gắn file vào ô <input type=file> mà KHÔNG cần filechooser.
            // /upload-files chỉ chạy khi Playwright vừa bắn sự kiện 'filechooser', tức là
            // khi CÓ NGƯỜI bấm nút tải lên trên trang. Một agent chạy một mình không có
            // ai bấm hộ, nên nó cần đường này: setInputFiles thao tác thẳng lên input.
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                try {
                    const { filePaths, selector } = JSON.parse(body || '{}');
                    if (!filePaths || !filePaths.length) {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: 'no files' }));
                        return;
                    }
                    const sel = (typeof selector === 'string' && selector.trim()) || 'input[type=file]';
                    // Ô upload hay nằm trong iframe (trình tải video, khung nhúng) và
                    // thường bị ẩn sau nút giả, nên duyệt mọi frame và KHÔNG đòi visible.
                    let done = null;
                    for (const fr of page.frames()) {
                        const h = await fr.$(sel).catch(() => null);
                        if (!h) continue;
                        await h.setInputFiles(filePaths);
                        done = { frame: fr.url() || 'main', count: filePaths.length };
                        break;
                    }
                    if (!done) {
                        res.writeHead(404, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: `no element matching ${sel} on this page` }));
                        return;
                    }
                    log(`setInputFiles: ${filePaths.length} file(s) -> ${sel}`);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ status: 'attached', ...done }));
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
        } else if (req.url === '/upload-files' && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', async () => {
                try {
                    const { filePaths } = JSON.parse(body);
                    if (activeFileChooser && filePaths && filePaths.length > 0) {
                        await activeFileChooser.setFiles(filePaths);
                        log(`Successfully uploaded ${filePaths.length} file(s).`);
                        activeFileChooser = null;
                        res.writeHead(200, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ status: 'uploaded', count: filePaths.length }));
                    } else {
                        log('Warning: File chooser was not active or no files selected.');
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: 'File chooser not active or no files' }));
                    }
                } catch (e) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: e.message }));
                }
            });
        } else {
            res.writeHead(404);
            res.end('Not found');
        }
    });
    serverRef = server;   // để onBrowserDeath (module-scope) đóng được server khi thoát

    // Handle WebSocket upgrade
    server.on('upgrade', (req, socket, head) => {
        if (req.headers['upgrade'] && req.headers['upgrade'].toLowerCase() === 'websocket') {
            wss.handleUpgrade(req, socket, head, (ws) => {
                wss.emit('connection', ws, req);
            });
        }
    });

    wss.on('connection', (ws) => {
        clients.add(ws);
        lastViewerLeftAt = null;
        startStreaming();

        // Send initial state if ready
        if (isBrowserReady && page) {
            try {
                ws.send(JSON.stringify({ type: 'url_changed', url: page.url() }));
                ws.send(JSON.stringify({ type: 'browser_ready', url: page.url(), home: browserHome.home, search: browserHome.search }));
            } catch (e) {}
            triggerImmediateFrame().catch(()=>{});
        }

        // Lệnh chạy ĐÚNG THỨ TỰ nhận. Trước chạy song song: «hỏi chữ bôi đen» chen trước các
        // phím Shift+← chưa bấm xong → Ctrl+C chép vùng cũ; nhấn/kéo/thả chuột và gõ nhanh
        // cũng có thể đảo thứ tự (28/9). Điều hướng không giữ hàng (trang chậm vẫn bấm được),
        // mỗi lệnh có trần thời gian để một lệnh treo không khoá cả hàng.
        ws.on('message', (message) => {
            let msg;
            try {
                msg = JSON.parse(message.toString('utf8'));
            } catch (e) {
                log(`Error parsing WS data: ${e.message}`);
                return;
            }
            wsQueue = wsQueue.then(() => {
                const p = handleWSMessage(msg);
                if (msg && WS_NO_WAIT.has(msg.type)) return undefined;
                return Promise.race([p, new Promise((r) => setTimeout(r, 8000))]);
            }).catch((e) => log(`WS action failed: ${e && e.message}`));
        });

        ws.on('close', () => {
            clients.delete(ws);
            pausedClients.delete(ws);
            if (clients.size === 0) { lastViewerLeftAt = Date.now(); stopStreaming(); }
        });

        ws.on('error', () => {
            clients.delete(ws);
            pausedClients.delete(ws);
            if (clients.size === 0) { lastViewerLeftAt = Date.now(); stopStreaming(); }
        });
    });

    // CHỈ loopback. Thiếu tham số host, Node bind 0.0.0.0/:: — nghĩa là mọi máy
    // cùng mạng LAN/VPS đoán trúng cổng là gọi được /read, /screenshot,
    // /navigate mà không cần một mẩu xác thực nào. Bộ dò cổng trống ở trên
    // (srv.listen(0, '127.0.0.1')) vốn đã đo trên 127.0.0.1, và mọi phía dùng
    // thật đều tới đây qua proxy của API trên chính máy này.
    server.listen(port, '127.0.0.1', () => {
        log(`Preview server listening on 127.0.0.1:${port}`);
        console.log(JSON.stringify({ type: 'ready', port }));
    });

    // Launch Browser background thread / async start
    if (attachMode) {
        // NOI vao browser dang song. Khong Popen gi ca, khong dung toi user-data-dir.
        // connectOverCDP tra ve Browser cua chinh Chromium do; contexts()[0] la
        // persistent context that su cua profile (kem tab agent dang mo).
        const { chromium } = require('playwright');
        log(`Noi vao phien dang chay qua CDP 127.0.0.1:${attachCdpPort} (CHI XEM)`);
        let attached = null;
        try {
            attached = await chromium.connectOverCDP(`http://127.0.0.1:${attachCdpPort}`, { timeout: 15000 });
        } catch (e) {
            emitFatalAndExit('attach_failed',
                `Khong noi duoc vao phien dang chay cua ho so «${profileName}». Phien do co the vua `
              + `ket thuc — dong khung nay roi mo lai browser nhu binh thuong.`,
                (e && (e.stack || e.message)) || String(e));
            return;
        }
        context = attached.contexts()[0] || await attached.newContext();
        log(`Da noi: ${context.pages().length} tab dang mo trong phien cua agent`);
    } else if (storageDir) {
        let attempt = 1;
        const maxAttempts = 3;
        let success = false;
        let lastError = null;

        while (attempt <= maxAttempts && !success) {
            log(`Launch attempt ${attempt}/${maxAttempts}...`);
            let fingerprint = null;
            try {
                fingerprint = await browserManager.getFingerprint(profileName);
            } catch (e) {
                log(`Warning: Failed to fetch fingerprint: ${e.message}`);
            }

            const launchArgs = [
                '--no-sandbox',
                '--window-size=1280,900'
            ];

            if (fingerprint) {
                let ua = "";
                try {
                    let innerFp = fingerprint;
                    if (typeof fingerprint === 'object' && fingerprint.fingerprint) {
                        innerFp = typeof fingerprint.fingerprint === 'string' ? JSON.parse(fingerprint.fingerprint) : fingerprint.fingerprint;
                    }
                    if (typeof innerFp === 'object' && innerFp.navigator && innerFp.navigator.userAgent) {
                        ua = innerFp.navigator.userAgent.toLowerCase();
                    } else if (typeof fingerprint === 'string') {
                        ua = fingerprint.toLowerCase();
                    }
                } catch(e) {}

                if (ua.includes('android') || ua.includes('iphone') || ua.includes('ipad')) {
                    log('Mobile fingerprint detected. Setting small window size.');
                    launchArgs.push('--window-size=450,900');
                }
            }

            try {
                if (!cdpPort) {
                    try { cdpPort = await freePort(); } catch (e) { log('Không lấy được cổng CDP trống: ' + e.message); }
                }
                if (cdpPort) launchArgs.push(`--remote-debugging-port=${cdpPort}`);
                context = await browserManager.launch(profileName, {
                    headless: true,
                    fingerprint,
                    args: launchArgs,
                    isolate: isolateMode,
                });
                success = true;
                log(`Launch successful on attempt ${attempt}`);
                // Trình duyệt ngoài (ixBrowser…) mở cổng CDP CỦA NÓ, không phải cổng ta ép;
                // DevToolsActivePort nằm trong thư mục dữ liệu của phần mềm kia nên
                // publishCdp không đối chiếu được — cổng do chính API của nó trả là trọng tài.
                const li = browserManager.lastLaunchInfo || {};
                if (li.engine === 'external' && li.cdp_port) {
                    externalSession = li;
                    cdpPort = li.cdp_port;
                    log(`Trình duyệt ngoài ${li.provider_label} (hồ sơ ${li.external_id}) — CDP ${li.cdp_address}`
                        + (li.opened_by_tubecli ? ', TubeCLI mở nên sẽ đóng khi dừng.' : ', đang mở sẵn nên giữ nguyên khi dừng.'));
                }
                publishCdp();                       // không await: khung phải stream ngay
            } catch (e) {
                lastError = e;
                log(`Launch attempt ${attempt} failed: ${e.message}`);
                // Cổng đã ghim có thể chính là lý do hỏng: Chromium không bind được
                // thì không in dòng "DevTools listening on ...", mà Playwright chờ
                // đúng dòng đó khi args có --remote-debugging-port — launch treo tới
                // hết hạn. Giữ nguyên số cũ là ba lần thử cùng một cổng chết, và
                // khung live view không bao giờ mở. Lấy cổng khác.
                cdpPort = 0;
                
                // Xoa van tay la hanh dong PHA DU LIEU: van tay on dinh chinh la
                // danh tinh chong phat hien cua profile, mat la mat luon.
                // Ban cu so khop NGUYEN THAN loi voi chuoi "fingerprint". Moi lan mo
                // ShardX deu truyen --fingerprint-profile=<duong dan>, con Playwright thi
                // nhet ca dong lenh vao thong bao loi ("spawn EINVAL" roi "Call log: -
                // <launching> chrome.exe --fingerprint-profile=..."), nen chi can engine
                // chet la van tay bi thoi bay oan. Workflow nay day THEM rat nhieu profile
                // sang ShardX nen cai bay do no thuong xuyen hon.
                // Chi tin hai bang chung: co do chinh ta gan khi engine that su tu choi van
                // tay, hoac DONG DAU cua loi (headline, khong kem dong tham so).
                const fpErrHead = String(e.message || '').split('\n')[0].toLowerCase();
                if (e.code === 'FINGERPRINT_INVALID'
                    || e.message === 'FINGERPRINT_FATAL_ERROR'
                    || fpErrHead.includes('fingerprint')
                    || fpErrHead.includes('incorrect format')) {
                    log(`Fingerprint error detected. Deleting saved fingerprint for profile ${profileName} and re-fetching...`);
                    try {
                        const fingerprintPath = path.join(storageDir, 'fingerprint_saved.json');
                        const legacyFingerprintPath = path.join(storageDir, 'fingerprint.json');
                        if (fs.existsSync(fingerprintPath)) {
                            fs.unlinkSync(fingerprintPath);
                        }
                        if (fs.existsSync(legacyFingerprintPath)) {
                            fs.unlinkSync(legacyFingerprintPath);
                        }
                    } catch (ex) {
                        log(`Warning: Failed to delete fingerprint file: ${ex.message}`);
                    }
                }

                // Clean locks for retry
                try {
                    for (const lf of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'LOCK']) {
                        const p = path.join(storageDir, lf);
                        if (fs.existsSync(p)) fs.unlinkSync(p);
                    }
                } catch (ex) {}
                
                attempt++;
                if (attempt <= maxAttempts) {
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }
            }
        }

        if (!success) {
            // Phân loại lastError (đã được browser_manager.js gắn hint) rồi BÁO qua WS
            // trước khi thoát — thay cho `throw` câm cũ. return: không throw để tránh
            // handler unhandledRejection phát 'fatal' lần hai.
            const { reason, message } = classifyFatal(lastError);
            const detail = `Failed after ${maxAttempts} attempts. Last error: ${trimLaunchLog(lastError?.message || lastError)}`;
            emitFatalAndExit(reason, message, detail);
            return;
        }
    } else if (plugin) {
        const browser = await plugin.launch({ headless: true });
        context = await browser.newContext();
    } else {
        // No profile storage and no BAS plugin (Linux/macOS). Plain Playwright
        // Chromium is enough for a scratch preview; the fingerprinted path is the
        // profile branch above, which runs on ShardX.
        const { chromium } = require('playwright');
        const args = ['--window-size=1280,900'];
        if (process.platform === 'linux') {
            args.push('--disable-dev-shm-usage');
            if (typeof process.getuid === 'function' && process.getuid() === 0) {
                args.push('--no-sandbox', '--disable-setuid-sandbox');
            }
        }
        const browser = await chromium.launch({ headless: true, args });
        context = await browser.newContext();
    }

    // ── Bắt mọi đường CHẾT của browser NGAY khi context tồn tại ───────────────
    // Đặt SỚM (ngay sau launch) để crash trong lúc goto/khởi tạo trang cũng có
    // listener bắt, không rơi vào onclose CÂM. context.on('close') là tín hiệu chung
    // cho cả persistent context (ShardX) lẫn context thường. browser.on('disconnected')
    // chỉ có khi context.browser() != null (persistent context trả null — 'close' đã
    // đủ). page.on('crash') gắn trong attachPageListeners. Phân loại & thoát nằm trong
    // onBrowserDeath: chưa everReady → báo lý do; đã everReady → đóng bình thường.
    context.on('close', () => onBrowserDeath('context closed'));
    try {
        const browserObj = (typeof context.browser === 'function') ? context.browser() : null;
        if (browserObj && typeof browserObj.on === 'function') {
            browserObj.on('disconnected', () => onBrowserDeath('browser disconnected'));
        }
    } catch (e) {}

    // ── Quản lý nhiều tab ────────────────────────────────────────────
    function attachPageListeners(p) {
        if (p.__ssBound) return; p.__ssBound = true;
        // attachMode: KHONG dat lai viewport. Trang thuoc ve agent; doi kich thuoc
        // khung nhin la doi toan bo toa do phan tu ngay giua luc no dang bam.
        // Trình duyệt ngoài (ixBrowser, trình duyệt gốc): cửa sổ thật — ép 1280x800 làm screen/innerWidth lệch khỏi
        // outerWidth (trang nhận ra màn hình nhỏ hơn cửa sổ). Để nguyên như dòng page.setViewportSize phía dưới.
        if (!attachMode && !externalSession) p.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
        p.on('filechooser', async (fc) => { activeFileChooser = fc; broadcast({ type: 'file_chooser_open', multiple: fc.isMultiple() }); });
        if (isolateMode) {
            // Người lạ không được ghi file xuống đĩa máy chủ (đầy đĩa, mã độc chờ ai mở).
            p.on('download', async (d) => {
                try { await d.cancel(); } catch (e) {}
                broadcast({ type: 'download_blocked', name: String(d.suggestedFilename() || '').slice(0, 120) });
            });
        }
        p.on('crash', () => {
            // Renderer của tab chết. Nếu CHƯA hiện được hình (thường tab chính đang tải)
            // → đây là lỗi mở, báo lý do. Nếu ĐÃ hiện hình rồi thì chỉ MỘT tab hỏng,
            // browser vẫn sống — KHÔNG xé cả phiên preview, chỉ ghi log (context.on('close')
            // sẽ lo nếu cả browser chết).
            if (!everReady) onBrowserDeath('page crashed', 'Target page crashed before first frame');
            else { try { log('Một tab bị crash (renderer) nhưng phiên vẫn chạy.'); } catch (e) {} }
        });
        p.on('framenavigated', async () => { if (p === page) { broadcast({ type: 'url_changed', url: p.url() }); await triggerImmediateFrame(); } broadcastTabs(); });
        p.on('load', async () => { if (p === page) { broadcast({ type: 'url_changed', url: p.url() }); await triggerImmediateFrame(); } broadcastTabs(); });
        p.on('close', async () => {
            // Tab ĐANG CHIẾU bị đóng (trang tự đóng, popup đo lường như mc.yandex.ru/metrika/match.html) → quay về tab còn
            // lại. Trước 18/12/2026 khung giữ nguyên trang đã chết: hình đứng, bấm không thấy gì đổi.
            if (p === page) {
                const rest = context.pages().filter((x) => x !== p && !x.isClosed());
                if (rest.length) { try { await switchToPage(rest[rest.length - 1]); } catch (e) {} }
            }
            try { broadcastTabs(); } catch (e) {}
        });
    }
    async function broadcastTabs() {
        try {
            const ps = context.pages();
            const tabs = await Promise.all(ps.map(async (pg, i) => { let t = ''; try { t = await pg.title(); } catch (e) {} return { index: i, title: (t || pg.url() || 'Tab'), url: pg.url(), active: pg === page }; }));
            broadcast({ type: 'tabs', tabs });
        } catch (e) {}
    }
    async function switchToPage(p) {
        if (!p) return; page = p; attachPageListeners(p);
        // attachMode: bringToFront doi TAB DANG HIEN cua browser that — agent dang
        // thao tac tren tab cua no, keo tieu diem di la lam hong luot chay.
        if (!attachMode) { try { await p.bringToFront(); } catch (e) {} }
        broadcast({ type: 'url_changed', url: p.url() });
        await triggerImmediateFrame(); broadcastTabs();
    }

    // ── Nối vào phiên cũ thay vì chất thêm tab ───────────────────────
    // Chromium tự khôi phục các tab của phiên trước (đúng thứ người dùng muốn), NHƯNG
    // mỗi lần khởi động lại kèm một about:blank từ tham số dòng lệnh, và goto(startUrl)
    // đè lên pages()[0] biến tab trắng thành một tab mới nữa → mỗi lần mở là +1 tab,
    // vài hôm sau thành một đống (đã thấy: about:blank ×5, YouTube ×3).
    // Quy tắc: dọn hết tab trắng thừa; đã có tab đúng trang cần mở thì DÙNG LẠI nó;
    // không có gì khôi phục thì mới điều hướng tab trắng còn lại.
    if (attachMode) {
        // KHONG dong tab nao, KHONG dieu huong: cac tab nay la viec cua agent. Chi
        // CHON tab de chieu — tab that gan nhat, la thu nguoi dung muon nhin.
        const real = context.pages().filter((p) => p.url() !== 'about:blank');
        page = real[real.length - 1] || context.pages()[0];
        if (!page) { emitFatalAndExit('attach_failed',
            `Phien cua ho so «${profileName}» khong con tab nao de xem.`, 'no pages over CDP'); return; }
        log(`Xem ghep tab: ${page.url()}`);
    } else if (isolateMode) {
        // Phiên sạch: đóng các tab trình duyệt tự khôi phục (của người xem TRƯỚC) — người
        // sau không được thấy người trước đang xem gì. Giữ đúng một tab.
        const all = context.pages();
        page = all[0] || await context.newPage();
        for (const p of all.slice(1)) { try { await p.close(); } catch (e) {} }
        try { await page.goto('about:blank'); } catch (e) {}
        log(`Phiên cô lập: đóng ${Math.max(0, all.length - 1)} tab khôi phục`);
    } else {
        const all = context.pages();
        const real = all.filter((p) => p.url() !== 'about:blank');
        const blanks = all.filter((p) => p.url() === 'about:blank');
        // giữ đúng 1 tab trắng khi không còn tab thật nào — đóng sạch thì context chết
        const keep = real.length ? 0 : 1;
        for (let i = 0; i < blanks.length - keep; i++) {
            try { await blanks[i].close(); } catch (e) {}
        }
        log(`Phiên cũ: ${real.length} tab thật, dọn ${Math.max(0, blanks.length - keep)} tab trắng thừa`);
        page = context.pages()[0] || await context.newPage();
    }

    attachPageListeners(page);
    context.on('page', async (np) => {
        attachPageListeners(np);
        try { await np.waitForLoadState('domcontentloaded', { timeout: 8000 }); } catch (e) {}
        // Trang mở thoáng qua rồi tự đóng (vd. Yandex Metrika trên bot.sannysoft.com) → KHÔNG chuyển khung sang nó.
        if (np.isClosed()) { broadcastTabs(); return; }
        await switchToPage(np);
    });

    // Trình duyệt ngoài là CỬA SỔ THẬT người dùng nhìn thấy: ép viewport làm trang
    // trong cửa sổ đó co/lệch khỏi khung. Để nguyên kích thước của nó.
    if (!attachMode && !externalSession) {
        try {
            await page.setViewportSize({ width: 1280, height: 800 });
        } catch (e) {
            log(`Warning: Failed to set viewport size: ${e.message}`);
        }
    }

    browserHome = homeForCountry(browserManager.lastIpDetails && browserManager.lastIpDetails.countryCode);
    let pendingHome = '';
    if (attachMode) {
        // Khong dieu huong gi het. startUrl cua yeu cau xem ghep luon la about:blank,
        // nhung viet ro nhanh nay de mot lan sua sau khong lo goto() vao trang agent.
        log('Che do xem ghep: khong dieu huong, khong doi tab.');
    } else if (startUrl !== 'about:blank') {
        // So theo origin+path (bỏ query): trang như YouTube Studio tự đổi query liên tục,
        // so cả chuỗi URL thì không bao giờ trúng và lại mở trùng tab.
        const sameDoc = (a, b) => {
            try { const x = new URL(a), y = new URL(b); return x.origin === y.origin && x.pathname === y.pathname; } catch (e) { return false; }
        };
        const pages = context.pages();
        const hit = pages.find((p) => sameDoc(p.url(), startUrl));
        if (hit) {
            await switchToPage(hit);                    // phiên cũ đã có trang này → dùng lại
        } else {
            const blank = pages.find((p) => p.url() === 'about:blank');
            const target = blank || (pages.some((p) => p.url() !== 'about:blank') ? await context.newPage() : page);
            page = target; attachPageListeners(target);
            await target.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
    } else {
        // Không yêu cầu URL nào → DÙNG LẠI tab CUỐI của phiên trước, không mở gì thêm.
        const real = context.pages().filter((p) => p.url() !== 'about:blank');
        // Tab khôi phục mà tải hỏng (chrome-error://, vd. tab Google cũ trên máy Trung Quốc) không phải trang
        // người dùng muốn nhìn: ưu tiên tab tải được; tab nào cũng hỏng thì đưa tab đó về trang đầu.
        const loaded = real.filter((p) => !p.url().startsWith('chrome-error://'));
        if (loaded.length) {
            await switchToPage(loaded[loaded.length - 1]);
        } else if (real.length) {
            await switchToPage(real[real.length - 1]);
            pendingHome = browserHome.home;
        } else {
            // Browser MỚI (chưa có tab thật nào để khôi phục) → trang đầu (Bing — Google bị chặn ở Trung Quốc),
            // thay vì bỏ người dùng ở trang about:blank trắng trơn. KHÔNG chờ: trước đây await tới 30 s nên
            // phiên chưa «sẵn sàng», không phát hình, và Flow báo «No frames received» khi trang chậm hay bị chặn.
            // Mở SAU khi phiên đã sẵn sàng và phát khung đầu (xem pendingHome dưới): goto chạy song song với bước
            // tiêm bộ chọn phần tử làm «Execution context was destroyed» và giết cả phiên (máy Bắc Kinh 6/10/2026).
            pendingHome = browserHome.home;
        }
    }
    log(`Browser ready at: ${await page.url()}`);

    // Inject element picker overlay
    const pickerScript = `
    window.__scriptStudio = window.__scriptStudio || {};
    window.__scriptStudio.pickerActive = false;
    window.__scriptStudio.startPicker = function() {
        this.pickerActive = true;
        document.body.style.cursor = 'crosshair';
        const overlay = document.createElement('div');
        overlay.id = '__ss_overlay';
        overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:999999;pointer-events:none;';
        document.body.appendChild(overlay);
        
        const highlight = document.createElement('div');
        highlight.id = '__ss_highlight';
        highlight.style.cssText = 'position:fixed;border:2px solid #4CAF50;background:rgba(76,175,80,0.15);z-index:999998;pointer-events:none;display:none;';
        document.body.appendChild(highlight);
        
        const info = document.createElement('div');
        info.id = '__ss_info';
        info.style.cssText = 'position:fixed;bottom:10px;left:10px;background:#1a1a2e;color:#e0e0e0;padding:8px 12px;border-radius:6px;font:12px monospace;z-index:999999;pointer-events:none;display:none;box-shadow:0 2px 8px rgba(0,0,0,0.5);';
        document.body.appendChild(info);
    };
    window.__scriptStudio.stopPicker = function() {
        this.pickerActive = false;
        document.body.style.cursor = '';
        ['__ss_overlay','__ss_highlight','__ss_info'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.remove();
        });
    };
    `;
    // Trang trong che do xem ghep thuoc ve agent va co the dang dieu huong: tiem
    // hong thi chi mat bo chon phan tu, KHONG duoc giet ca khung xem.
    // Trang dang dieu huong (chuyen trang la chuyen thuong) cung chi mat bo chon phan tu — KHONG giet ca phien.
    // Truoc day ngoai che do xem ghep thi nem loi o day: goto Google het han o Trung Quoc ma trang van dang tai
    // → «Execution context was destroyed» → FATAL launch_failed, Flow bao «No frames received» (6/10/2026).
    await page.evaluate(pickerScript).catch((e) => {
        log((attachMode ? 'Khong tiem duoc picker vao trang cua agent: ' : 'Khong tiem duoc picker (trang dang chuyen): ') + e.message);
    });

    // Listeners điều hướng đã gắn qua attachPageListeners; phát tab ban đầu
    broadcastTabs();

    isBrowserReady = true;
    markReady();   // đã tới ready → everReady, và xoá dấu lỗi phiên trước nếu còn
    log('Browser is now ready and streaming.');
    
    // Broadcast initial state to any already-connected clients
    broadcast({ type: 'url_changed', url: page.url() });
    broadcast({ type: 'browser_ready', url: page.url(), home: browserHome.home, search: browserHome.search });
    triggerImmediateFrame().catch(()=>{});
    if (pendingHome) {
        const home = pendingHome;
        page.goto(home, { waitUntil: 'domcontentloaded', timeout: 30000 })
            .catch((e) => log(`Warning: default nav to ${home} failed: ${e.message}`));
    }

    // Đóng browser đã được onBrowserDeath xử lý (đăng ký ngay sau launch, ở trên): chưa
    // everReady → báo lý do phân loại; đã everReady → log + đóng server + thoát 0. KHÔNG
    // đăng ký context.on('close') câm ở đây nữa (đó chính là chỗ trước đây thoát 0 không
    // lý do khiến cloud rơi về câu suy đoán "hết RAM").
})();
