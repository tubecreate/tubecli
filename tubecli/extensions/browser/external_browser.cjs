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
// kind «local» (18/12/2026): trình duyệt GỐC cài trên máy (Chrome, Edge, Brave…). Không có API: lõi tự chạy
// file chạy tìm thấy ở chỗ cài chuẩn (local_browsers.json — KHÔNG BAO GIỜ lấy đường dẫn từ config.json) với
// --user-data-dir=<hồ sơ>/local_browser_data --remote-debugging-port=0, đọc cổng ở DevToolsActivePort rồi gắn CDP.
//
// Quy tắc đóng (user chốt 11/12/2026): hồ sơ do TubeCLI MỞ thì chạy xong đóng;
// hồ sơ người dùng đã mở sẵn bằng tay thì chỉ gắn vào rồi để nguyên. Ai mở được ghi
// ở <hồ sơ>/external_session.json để cả Node lẫn Python (nút Stop) cùng biết.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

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
    if (ext.kind === 'local') return (ext.provider && ext.browser) ? ext : null;
    if (!ext.provider || !ext.open || !ext.open.url) return null;
    return ext;
}

// ── trình duyệt gốc (kind «local») ──────────────────────────────────────────
const LOCAL_DATA_DIR = 'local_browser_data';

function platformKey() {
    if (process.platform === 'win32') return 'win32';
    if (process.platform === 'darwin') return 'darwin';
    return 'linux';
}

function expandPath(p) {
    if (platformKey() === 'win32') {
        let missing = false;
        const out = String(p).replace(/%([^%]+)%/g, (m, name) => {
            const v = process.env[name];
            if (v === undefined) { missing = true; return m; }
            return v;
        });
        return missing ? null : out;
    }
    return String(p).replace(/^~(?=\/|$)/, os.homedir());
}

/** {id, label, exe} của trình duyệt gốc đã cài, hay null — chỉ từ local_browsers.json. */
function resolveLocal(browserId, opts = {}) {
    let cat;
    try { cat = JSON.parse(fs.readFileSync(opts.catalog || path.join(__dirname, 'local_browsers.json'), 'utf-8')); }
    catch (e) { return null; }
    const exists = opts.exists || ((f) => { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
    const b = (cat.browsers || []).find((x) => x && x.id === String(browserId || ''));
    if (!b) return null;
    for (const cand of b[opts.platform || platformKey()] || []) {
        const exe = expandPath(cand);
        if (exe && exists(exe)) return { id: b.id, label: b.label || b.id, exe };
    }
    return null;
}

function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function portAlive(port, timeoutMs = 1500) {
    return new Promise((resolve) => {
        const sock = net.connect({ host: '127.0.0.1', port });
        const done = (ok) => { try { sock.destroy(); } catch (e) {} resolve(ok); };
        sock.setTimeout(timeoutMs, () => done(false));
        sock.once('connect', () => done(true));
        sock.once('error', () => done(false));
    });
}

/** Cổng CDP Chrome ghi trong <user-data-dir>/DevToolsActivePort, hay null. */
function readActivePort(dataDir) {
    try {
        const first = fs.readFileSync(path.join(dataDir, 'DevToolsActivePort'), 'utf-8').split(/\r?\n/)[0].trim();
        const port = parseInt(first, 10);
        return port > 0 && port < 65536 ? port : null;
    } catch (e) { return null; }
}

/** Máy có màn hình để mở cửa sổ thật? Windows/macOS luôn có; Linux cần DISPLAY hoặc WAYLAND_DISPLAY. */
function hasDisplay(platform, env) {
    if (platform === 'win32' || platform === 'darwin') return true;
    return !!(env && (env.DISPLAY || env.WAYLAND_DISPLAY));
}

/** UA của bản không màn hình (Linux) bỏ chữ «Headless»: lấy số phiên bản lớn từ `<exe> --version`. Hỏng → ''. */
function headlessUserAgent(exe, browserId, run = execFileSync) {
    try {
        const out = String(run(exe, ['--version'], { timeout: 5000, encoding: 'utf-8', windowsHide: true }) || '');
        const m = out.match(/(\d+)\.\d+\.\d+/);
        if (!m) return '';
        const major = m[1];
        return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
            + (browserId === 'edge' ? ` Edg/${major}.0.0.0` : '');
    } catch (e) { return ''; }
}

function localArgs(dataDir, cfg, opts = {}) {
    const args = [`--user-data-dir=${dataDir}`, '--remote-debugging-port=0', '--no-first-run',
        '--no-default-browser-check',
        // Gắn CDP làm navigator.webdriver = true → trang biết là đang bị điều khiển; cờ này trả về false như người dùng thật.
        '--disable-blink-features=AutomationControlled',
        '--hide-crash-restore-bubble',
        // Chrome DỰNG TRƯỚC trang khi rê chuột qua tile trang tab mới / gợi ý thanh địa chỉ; bấm vào thì tab đổi sang
        // trang dựng sẵn theo đường Playwright (connectOverCDP) không theo được → live view bám trang chết, hình đứng
        // (18/12/2026, tái hiện: rê + bấm tile bot.sannysoft.com trên NTP). Tắt Prerender2 thì theo đúng tab.
        '--disable-features=Prerender2'];
    const proxy = String((cfg && cfg.proxy) || '').trim();
    if (proxy) {
        // Có user:pass thì Chrome không tự đăng nhập được. TỪ CHỐI MỞ chứ không bỏ proxy: bỏ là lặng lẽ chạy bằng IP
        // thật của máy (proxy từ Kho thường có mật khẩu).
        let u = null;
        try { u = new URL(proxy.includes('://') ? proxy : `http://${proxy}`); } catch (e) {}
        if (!u || u.username || u.password || !u.hostname || !u.port
            || !['http:', 'https:', 'socks5:', 'socks4:'].includes(u.protocol)) {
            throw new ExternalBrowserError('LOCAL_PROXY_UNSUPPORTED',
                'Proxy của hồ sơ này có mật khẩu (hoặc sai dạng) — trình duyệt gốc không đăng nhập proxy được, nên không mở để khỏi lộ IP thật.');
        }
        args.push(`--proxy-server=${u.protocol.replace(':', '')}://${u.hostname}:${u.port}`);
    }
    const ws = cfg && cfg.window_size;
    if (ws && ws.width > 0 && ws.height > 0) args.push(`--window-size=${Math.round(ws.width)},${Math.round(ws.height)}`);
    if (opts.headless) {
        if (hasDisplay(opts.platform || process.platform, opts.env || process.env)) {
            // Chạy ẩn THẬT thì UA lộ «HeadlessChrome» (và brand trong userAgentData) — trang nhận ra ngay. Máy có màn
            // hình: chạy có cửa sổ thật nhưng đặt ngoài màn hình, không cho Chrome ngủ khi cửa sổ bị che (live view vẫn có hình).
            // Không dùng -32000: Windows coi toạ độ đó là cửa sổ thu nhỏ → ngừng vẽ.
            args.push('--window-position=-10000,-10000', '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding', '--disable-background-timer-throttling');
        } else {
            args.push('--headless=new');                               // Linux không màn hình: không còn cách khác
            if (opts.userAgent) args.push(`--user-agent=${opts.userAgent}`);
        }
    }
    return args;
}

/** Chạy trình duyệt gốc (hay gắn lại phiên ta mở trước đó). Trả { address, port, openedByUs, pidBrowser }. */
async function openLocal(ext, profileDir, opts = {}) {
    const log = opts.log || (() => {});
    const hit = (opts.resolve || resolveLocal)(ext.browser);
    if (!hit) {
        throw new ExternalBrowserError('LOCAL_NOT_INSTALLED',
            `${ext.label || ext.browser} không có trên máy này — cài nó, hoặc dùng hồ sơ khác.`);
    }
    const dataDir = path.join(profileDir, LOCAL_DATA_DIR);
    fs.mkdirSync(dataDir, { recursive: true });
    const live = async () => {
        const port = readActivePort(dataDir);
        return port && await portAlive(port) ? port : null;
    };
    // Phiên của ta còn sống (khung live view mở trước, hay lượt trước chưa đóng) → gắn vào.
    let port = await live();
    if (port) {
        const prev = readSession(profileDir) || {};
        log(`[Local] ${hit.label} của hồ sơ này đang chạy (CDP ${port}) — gắn vào.`);
        const info = { address: `127.0.0.1:${port}`, port, openedByUs: true,
            pidBrowser: Number.isInteger(prev.pid_browser) ? prev.pid_browser : null };
        writeLocalSession(profileDir, ext, info);
        return info;
    }
    try { fs.unlinkSync(path.join(dataDir, 'DevToolsActivePort')); } catch (e) {}
    markCleanExit(dataDir);
    const cfg = readConfig(profileDir);
    const lopts = { ...opts };
    if (opts.headless && !lopts.userAgent && !hasDisplay(opts.platform || process.platform, opts.env || process.env)) {
        lopts.userAgent = headlessUserAgent(hit.exe, ext.browser, opts.execFileSync);
    }
    const args = localArgs(dataDir, cfg, lopts);
    log(`[Local] Mở ${hit.label} (${path.basename(hit.exe)}) với thư mục riêng của hồ sơ...`);
    const child = (opts.spawn || spawn)(hit.exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    let exited = null;
    child.on('exit', (code) => { exited = code === null ? 'killed' : code; });
    child.on('error', (e) => { exited = e.message; });
    if (child.unref) child.unref();
    const started = Date.now();
    const deadline = started + (opts.timeoutMs || 45000);
    while (Date.now() < deadline) {
        port = await live();
        if (port) break;
        if (exited !== null && Date.now() - started > 3000) {
            // Thoát sớm mà chưa có cổng: hoặc chuyển tay cho một bản đang chạy trên cùng thư mục (đã xử ở trên),
            // hoặc hỏng thật.
            port = await live();
            if (port) break;
            throw new ExternalBrowserError('LOCAL_EXITED', `${hit.label} thoát ngay khi mở (mã ${exited}).`);
        }
        await new Promise((r) => setTimeout(r, 300));
    }
    if (!port) {
        killTree(child.pid);
        throw new ExternalBrowserError('LOCAL_NO_CDP', `${hit.label} không mở cổng điều khiển (DevToolsActivePort) kịp.`);
    }
    const info = { address: `127.0.0.1:${port}`, port, openedByUs: true, pidBrowser: child.pid || null };
    writeLocalSession(profileDir, ext, info);
    return info;
}

function writeLocalSession(profileDir, ext, info) {
    writeSession(profileDir, {
        provider: ext.provider, kind: 'local', id: String(ext.id), address: info.address, port: info.port,
        opened_by_tubecli: true, pid: process.pid, pid_browser: info.pidBrowser, at: new Date().toISOString(),
    });
}

/** CDP Browser.close qua websocket ghi trong DevToolsActivePort (WebSocket có sẵn từ Node 22). true = đã gửi. */
function cdpClose(dataDir, timeoutMs = 3000, WS = globalThis.WebSocket) {
    return new Promise((resolve) => {
        let lines;
        try { lines = fs.readFileSync(path.join(dataDir, 'DevToolsActivePort'), 'utf-8').split(/\s+/); } catch (e) { return resolve(false); }
        const port = parseInt(lines[0], 10);
        if (!WS || !(port > 0 && port < 65536) || !String(lines[1] || '').startsWith('/devtools/browser/')) return resolve(false);
        let done = false;
        const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
        const timer = setTimeout(() => finish(false), timeoutMs);
        try {
            const ws = new WS(`ws://127.0.0.1:${port}${lines[1]}`);
            ws.onopen = () => { try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); finish(true); } catch (e) { finish(false); } };
            ws.onerror = () => finish(false);
        } catch (e) { finish(false); }
    });
}

async function killTree(pid, waitMs = 5000, dataDir = null) {
    if (!pidAlive(pid)) return false;
    try {
        // Đóng ÊM trước bằng CDP Browser.close: tắt cưỡng bức làm Chrome ghi «thoát không sạch» → lần mở sau hiện bong bóng
        // «Restore pages? Chrome didn't shut down correctly» ngay trên màn hình người dùng. (taskkill không /F: Chrome lờ đi.)
        if (dataDir && await cdpClose(dataDir)) {
            for (let t = 0; t < waitMs && pidAlive(pid); t += 250) await new Promise((r) => setTimeout(r, 250));
            if (!pidAlive(pid)) return true;
        }
        if (process.platform === 'win32') {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
            try { process.kill(-pid, 'SIGTERM'); } catch (e) { process.kill(pid, 'SIGTERM'); }
        }
        return true;
    } catch (e) { return false; }
}

/** Ghi «lần trước thoát sạch» vào Preferences của hồ sơ — lỡ bị tắt cưỡng bức (mất điện, khởi động lại server) thì
 *  lần mở sau cũng không hiện bong bóng «Restore pages?». Chưa có file (lần đầu) → bỏ qua. */
function markCleanExit(dataDir) {
    const f = path.join(dataDir, 'Default', 'Preferences');
    try {
        const prefs = JSON.parse(fs.readFileSync(f, 'utf-8'));
        prefs.profile = prefs.profile || {};
        if (prefs.profile.exit_type === 'Normal' && prefs.profile.exited_cleanly === true) return false;
        prefs.profile.exit_type = 'Normal';
        prefs.profile.exited_cleanly = true;
        fs.writeFileSync(f, JSON.stringify(prefs));
        return true;
    } catch (e) { return false; }
}

/** Đóng trình duyệt gốc ta đã mở: chỉ khi cổng CDP của CHÍNH thư mục hồ sơ còn sống (pid không bị cấp lại). */
async function closeLocal(ext, profileDir, opts = {}) {
    const log = opts.log || (() => {});
    const sess = readSession(profileDir) || {};
    try {
        const port = readActivePort(path.join(profileDir, LOCAL_DATA_DIR));
        if (!(port && await portAlive(port))) return false;
        if (!(await killTree(sess.pid_browser, 5000, path.join(profileDir, LOCAL_DATA_DIR)))) return false;
        log(`[Local] Đã đóng ${ext.label || ext.browser} của hồ sơ.`);
        return true;
    } finally {
        clearSession(profileDir);
    }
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
    if (ext.kind === 'local') return openLocal(ext, profileDir, opts);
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
    if (ext.kind === 'local') return closeLocal(ext, profileDir, opts);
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
    const info = await openExternal(ext, profileDir, { ...opts, log });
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
        if (ext.kind === 'local' && info.openedByUs) {
            // Trình duyệt gốc: xin nó tự đóng gọn (lưu cookie) trước khi ngắt; không kịp thì closeIfOurs giết cây.
            try {
                const s = await browser.newBrowserCDPSession();
                await Promise.race([s.send('Browser.close'), new Promise((r) => setTimeout(r, 3000))]);
                await new Promise((r) => setTimeout(r, 500));
            } catch (e) {}
        }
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
    resolveLocal, openLocal, closeLocal, localArgs, readActivePort, LOCAL_DATA_DIR, hasDisplay, headlessUserAgent, markCleanExit, cdpClose,
};
