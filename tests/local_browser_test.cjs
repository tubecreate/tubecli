// Trình duyệt GỐC của máy làm nhân hồ sơ (kind «local», external_browser.cjs) — 18/12/2026.
// Chạy: node tests/local_browser_test.cjs — KHÔNG mở trình duyệt thật: spawn GIẢ ghi DevToolsActivePort + mở một
// cổng TCP ở 127.0.0.1; Playwright GIẢ; hồ sơ trong thư mục tạm.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');
const eb = require('../tubecli/extensions/browser/external_browser.cjs');

let passed = 0, failed = 0;
function check(name, cond, detail) {
    if (cond) passed++;
    else { failed++; console.log(`FAIL ${name}`, detail === undefined ? '' : detail); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'local_browser_test_'));
const servers = [];

function listen() {
    return new Promise((resolve) => {
        const srv = net.createServer((s) => s.end());
        srv.listen(0, '127.0.0.1', () => { servers.push(srv); resolve(srv.address().port); });
    });
}

function mkProfile(name, cfg) {
    const dir = path.join(TMP, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    return dir;
}

const EXT = { provider: 'chrome', kind: 'local', browser: 'chrome', label: 'Google Chrome', id: 'p', name: 'p' };
const FAKE = { id: 'chrome', label: 'Google Chrome', exe: path.join(TMP, 'chrome.exe') };

// spawn giả: sau `delay` ms ghi DevToolsActivePort với cổng đang nghe (hoặc thoát luôn khi `exit`)
function fakeSpawn(port, { delay = 50, exit = null } = {}) {
    const calls = [];
    const fn = (exe, args) => {
        calls.push({ exe, args });
        const child = new EventEmitter();
        child.pid = 4242;
        child.unref = () => {};
        const dataArg = args.find((a) => a.startsWith('--user-data-dir='));
        const dataDir = dataArg.slice('--user-data-dir='.length);
        setTimeout(() => {
            if (exit !== null) { child.emit('exit', exit); return; }
            fs.writeFileSync(path.join(dataDir, 'DevToolsActivePort'), `${port}\n/devtools/browser/abc\n`);
        }, delay);
        return child;
    };
    fn.calls = calls;
    return fn;
}

(async () => {
    // ── A. externalOf / resolveLocal ──
    check('A1 externalOf nhận kind local không cần công thức API', !!eb.externalOf({ external: EXT }));
    check('A2 local thiếu browser → null', eb.externalOf({ external: { ...EXT, browser: '' } }) === null);
    check('A3 ixBrowser (không kind) vẫn đòi open.url', eb.externalOf({ external: { provider: 'ixbrowser' } }) === null);
    const cat = path.join(TMP, 'cat.json');
    fs.writeFileSync(cat, JSON.stringify({ browsers: [
        { id: 'chrome', label: 'Google Chrome', win32: ['%NOPE_VAR%\\c.exe', 'C:\\A\\chrome.exe', 'C:\\B\\chrome.exe'],
          linux: ['/usr/bin/google-chrome'] }] }));
    const exists = (f) => f === 'C:\\B\\chrome.exe' || f === '/usr/bin/google-chrome';
    const r1 = eb.resolveLocal('chrome', { catalog: cat, exists, platform: 'win32' });
    check('A4 resolveLocal: bỏ biến thiếu, lấy chỗ cài đầu tiên CÓ file', r1 && r1.exe === 'C:\\B\\chrome.exe', r1);
    check('A5 resolveLocal: id lạ → null', eb.resolveLocal('firefox', { catalog: cat, exists, platform: 'win32' }) === null);
    check('A6 resolveLocal theo nền tảng', eb.resolveLocal('chrome', { catalog: cat, exists, platform: 'linux' }).exe
        === '/usr/bin/google-chrome');
    check('A7 catalog thật có chrome/edge/brave, không có firefox', (() => {
        const ids = JSON.parse(fs.readFileSync(path.join(__dirname, '../tubecli/extensions/browser/local_browsers.json'))).browsers.map((b) => b.id);
        return ['chrome', 'edge', 'brave'].every((x) => ids.includes(x)) && !ids.includes('firefox');
    })());

    // ── B. localArgs ──
    const a = eb.localArgs('D', { proxy: 'socks5://1.2.3.4:1080', window_size: { width: 1280, height: 720 } }, {});
    check('B1 cờ cơ bản + thư mục riêng + cổng tự chọn', a.includes('--user-data-dir=D') && a.includes('--remote-debugging-port=0')
        && a.includes('--no-first-run'), a);
    check('B2 proxy không mật khẩu → --proxy-server', a.includes('--proxy-server=socks5://1.2.3.4:1080'), a);
    check('B3 cỡ cửa sổ', a.includes('--window-size=1280,720'), a);
    {
        const lin = eb.localArgs('D', {}, { headless: true, platform: 'linux', env: {}, userAgent: 'UA-X' });
        check('B4 Linux không màn hình: ẩn thật + UA không «Headless»', lin.includes('--headless=new') && lin.includes('--user-agent=UA-X'));
        const win = eb.localArgs('D', {}, { headless: true, platform: 'win32', env: {} });
        check('B4a máy có màn hình: KHÔNG --headless (UA lộ HeadlessChrome) — cửa sổ thật đặt ngoài màn hình, không ngủ',
            !win.some((x) => x.startsWith('--headless')) && win.includes('--window-position=-10000,-10000')
            && win.includes('--disable-backgrounding-occluded-windows') && !win.some((x) => x.startsWith('--user-agent')));
        check('B4c Linux có DISPLAY / macOS cũng đi cửa sổ ngoài màn hình',
            !eb.localArgs('D', {}, { headless: true, platform: 'linux', env: { DISPLAY: ':0' } }).includes('--headless=new')
            && !eb.localArgs('D', {}, { headless: true, platform: 'darwin', env: {} }).includes('--headless=new'));
        check('B4d không đòi ẩn → không thêm gì', !eb.localArgs('D', {}, { platform: 'win32' }).some((x) => /headless|window-position/.test(x)));
        const ua = eb.headlessUserAgent('x', 'edge', () => 'Microsoft Edge 159.0.4402.55 \n');
        check('B4e UA cho Linux ẩn lấy số bản lớn từ --version (Edge thêm Edg/)',
            ua === 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0', ua);
        {
            const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lb_prefs_'));
            check('B4g chưa có Preferences (lần đầu) → không tạo gì', eb.markCleanExit(d) === false && !fs.existsSync(path.join(d, 'Default')));
            fs.mkdirSync(path.join(d, 'Default'));
            fs.writeFileSync(path.join(d, 'Default', 'Preferences'), JSON.stringify({ profile: { exit_type: 'Crashed', exited_cleanly: false, name: 'x' }, a: 1 }));
            const changed = eb.markCleanExit(d);
            const pr = JSON.parse(fs.readFileSync(path.join(d, 'Default', 'Preferences'), 'utf-8'));
            check('B4h lần trước bị tắt cưỡng bức → ghi thoát sạch (không hiện «Restore pages?»), giữ các khoá khác',
                changed && pr.profile.exit_type === 'Normal' && pr.profile.exited_cleanly === true && pr.profile.name === 'x' && pr.a === 1);
            check('B4i đã sạch → không ghi lại', eb.markCleanExit(d) === false);
            check('B4j cờ ẩn bong bóng khôi phục', eb.localArgs('D', {}, {}).includes('--hide-crash-restore-bubble'));
            fs.rmSync(d, { recursive: true, force: true });
        }
        {
            const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lb_cdp_'));
            check('B4k cdpClose: chưa có DevToolsActivePort → false', await eb.cdpClose(d, 500, class {}) === false);
            fs.writeFileSync(path.join(d, 'DevToolsActivePort'), '9333\n/devtools/browser/abc\n');
            const sent = []; let url = '';
            class FakeWS { constructor(u) { url = u; setTimeout(() => this.onopen && this.onopen(), 5); } send(m) { sent.push(JSON.parse(m)); } }
            const ok = await eb.cdpClose(d, 500, FakeWS);
            check('B4l cdpClose gửi Browser.close đúng websocket của hồ sơ', ok === true && url === 'ws://127.0.0.1:9333/devtools/browser/abc'
                && sent.length === 1 && sent[0].method === 'Browser.close', JSON.stringify({ ok, url, sent }));
            class DeadWS { constructor() { setTimeout(() => this.onerror && this.onerror(), 5); } send() {} }
            check('B4m nối hỏng → false (đi đường cưỡng bức)', await eb.cdpClose(d, 500, DeadWS) === false);
            fs.rmSync(d, { recursive: true, force: true });
        }
        {
            const ps = fs.readFileSync(path.join(__dirname, '..', 'tubecli', 'extensions', 'browser', 'preview_server.cjs'), 'utf-8');
            check('B4n live view: toạ độ theo khung trang THẬT (viewportSize null ở trình duyệt ngoài → đo innerWidth)',
                ps.includes('async function realViewport()') && ps.includes('window.innerWidth, height: window.innerHeight')
                && (ps.match(/await realViewport\(\)/g) || []).length === 4 && !/viewportSize\(\)\) \|\| \{ width: 1280/.test(ps)
                && !ps.includes('page.viewportSize() || { width: 1280'));
            check('B4p live view theo tab thật: tab mở thoáng qua rồi đóng không chiếm khung; tab đang chiếu đóng → về tab còn lại; trang chết → chuyển',
                ps.includes('if (np.isClosed()) { broadcastTabs(); return; }')
                && ps.includes("const rest = context.pages().filter((x) => x !== p && !x.isClosed());")
                && ps.includes('if (/closed/i.test(String(e && e.message))) {')
                && (ps.match(/caret: 'initial', timeout: 4000 \}/g) || []).length === 2);
            check('B4q trình duyệt gốc tắt Prerender2 (bấm tile NTP đổi target, Playwright mất dấu tab)',
                eb.localArgs('D', {}, {}).includes('--disable-features=Prerender2'));
            check('B4o tab mới của trình duyệt ngoài không bị ép 1280x800',
                ps.includes('if (!attachMode && !externalSession) p.setViewportSize({ width: 1280, height: 800 })'));
        }
        check('B4f --version hỏng → "" (không ghi UA rác)', eb.headlessUserAgent('x', 'chrome', () => { throw new Error('x'); }) === ''
            && eb.headlessUserAgent('x', 'chrome', () => 'weird') === '');
    }
    check('B4b không lộ navigator.webdriver (trang thấy như người dùng thật)',
        eb.localArgs('D', {}, {}).includes('--disable-blink-features=AutomationControlled')
        && !eb.localArgs('D', {}, {}).some((x) => x.startsWith('--enable-automation')));
    check('B5 host:port trần = http', eb.localArgs('D', { proxy: '5.6.7.8:3128' }, {}).includes('--proxy-server=http://5.6.7.8:3128'));
    let err = null;
    try { eb.localArgs('D', { proxy: 'socks5://u:p@1.2.3.4:1080' }, {}); } catch (e) { err = e; }
    check('B6 proxy có mật khẩu → TỪ CHỐI (không lặng lẽ chạy IP thật)', err && err.code === 'LOCAL_PROXY_UNSUPPORTED', err);
    err = null;
    try { eb.localArgs('D', { proxy: 'ftp://1.2.3.4:21' }, {}); } catch (e) { err = e; }
    check('B7 kiểu proxy lạ → từ chối', err && err.code === 'LOCAL_PROXY_UNSUPPORTED');

    // ── C. openLocal ──
    const port = await listen();
    const dir = mkProfile('p1', { external: EXT, proxy: '' });
    const sp = fakeSpawn(port);
    const info = await eb.openLocal(EXT, dir, { resolve: () => FAKE, spawn: sp, timeoutMs: 5000 });
    check('C1 chạy đúng file từ catalog, thư mục dữ liệu trong hồ sơ', sp.calls.length === 1 && sp.calls[0].exe === FAKE.exe
        && sp.calls[0].args.includes(`--user-data-dir=${path.join(dir, eb.LOCAL_DATA_DIR)}`), sp.calls);
    check('C2 trả địa chỉ CDP đọc từ DevToolsActivePort', info.address === `127.0.0.1:${port}` && info.openedByUs, info);
    const sess = eb.readSession(dir);
    check('C3 phiên ghi kind local + pid trình duyệt', sess && sess.kind === 'local' && sess.pid_browser === 4242
        && sess.opened_by_tubecli === true, sess);
    const sp2 = fakeSpawn(port);
    const info2 = await eb.openLocal(EXT, dir, { resolve: () => FAKE, spawn: sp2, timeoutMs: 5000 });
    check('C4 đang chạy (cổng sống) → gắn lại, KHÔNG chạy bản thứ hai', sp2.calls.length === 0 && info2.port === port
        && info2.pidBrowser === 4242, { calls: sp2.calls, info2 });
    err = null;
    try { await eb.openLocal(EXT, mkProfile('p2', { external: EXT }), { resolve: () => null }); } catch (e) { err = e; }
    check('C5 chưa cài → LOCAL_NOT_INSTALLED', err && err.code === 'LOCAL_NOT_INSTALLED', err);
    err = null;
    const sp3 = fakeSpawn(port);
    try {
        await eb.openLocal(EXT, mkProfile('p3', { external: EXT, proxy: 'http://u:p@1.1.1.1:80' }),
            { resolve: () => FAKE, spawn: sp3 });
    } catch (e) { err = e; }
    check('C6 proxy có mật khẩu → từ chối TRƯỚC khi chạy', err && err.code === 'LOCAL_PROXY_UNSUPPORTED' && sp3.calls.length === 0,
        { err, calls: sp3.calls });
    err = null;
    const dead = path.join(TMP, 'p4');
    const t0 = Date.now();
    try {
        await eb.openLocal(EXT, mkProfile('p4', { external: EXT }),
            { resolve: () => FAKE, spawn: fakeSpawn(port, { delay: 10, exit: 21 }), timeoutMs: 8000 });
    } catch (e) { err = e; }
    check('C7 thoát ngay mà không có cổng → LOCAL_EXITED, không chờ hết hạn', err && err.code === 'LOCAL_EXITED'
        && Date.now() - t0 < 6000, { err, ms: Date.now() - t0, dead });
    // DevToolsActivePort cũ (cổng chết) không được coi là đang chạy
    const dir5 = mkProfile('p5', { external: EXT });
    fs.mkdirSync(path.join(dir5, eb.LOCAL_DATA_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir5, eb.LOCAL_DATA_DIR, 'DevToolsActivePort'), '1\n/x\n');
    const sp5 = fakeSpawn(port);
    const info5 = await eb.openLocal(EXT, dir5, { resolve: () => FAKE, spawn: sp5, timeoutMs: 5000 });
    check('C8 file cổng cũ (cổng chết) → chạy mới', sp5.calls.length === 1 && info5.port === port, info5);

    // ── D. connectExternal / đóng ──
    const sent = [];
    const fakeChromium = {
        connectOverCDP: async (url) => ({
            contexts: () => [{ close: async () => {} }],
            newContext: async () => ({}),
            newBrowserCDPSession: async () => ({ send: async (m) => { sent.push(m); } }),
            close: async () => { sent.push('disconnect'); },
            url,
        }),
    };
    const dir6 = mkProfile('p6', { external: EXT });
    const { context } = await eb.connectExternal(fakeChromium, EXT, dir6,
        { log: () => {}, resolve: () => FAKE, spawn: fakeSpawn(port), timeoutMs: 5000 });
    check('D1 gắn CDP qua connectExternal', !!context.__external);
    await context.close();
    check('D2 đóng: xin Browser.close rồi mới ngắt', sent[0] === 'Browser.close' && sent.includes('disconnect'), sent);
    check('D3 phiên dọn sau khi đóng', eb.readSession(dir6) === null);
    // closeLocal khi cổng đã chết: không giết gì (pid có thể đã bị cấp lại)
    const dir7 = mkProfile('p7', { external: EXT });
    fs.writeFileSync(path.join(dir7, eb.SESSION_FILE), JSON.stringify({ kind: 'local', opened_by_tubecli: true, pid_browser: process.pid }));
    const killed = await eb.closeLocal(EXT, dir7, {});
    check('D4 cổng chết → không giết pid ghi trong phiên (pid có thể đã thuộc chương trình khác)', killed === false
        && eb.readSession(dir7) === null);

    servers.forEach((s) => s.close());
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
