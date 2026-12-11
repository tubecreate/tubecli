// Trình duyệt NGOÀI (ixBrowser…) phía Node: external_browser.cjs (11/12/2026).
// Chạy: node tests/external_browser_test.cjs — Local API ixBrowser GIẢ ở 127.0.0.1,
// Playwright GIẢ (không mở trình duyệt thật), hồ sơ trong thư mục tạm.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const eb = require('../tubecli/extensions/browser/external_browser.cjs');

let passed = 0, failed = 0;
function check(name, cond, detail) {
    if (cond) passed++;
    else { failed++; console.log(`FAIL ${name}`, detail === undefined ? '' : detail); }
}

const calls = [];
const opened = {};
const server = http.createServer((req, res) => {
    let buf = '';
    req.on('data', (c) => { buf += c; });
    req.on('end', () => {
        const body = JSON.parse(buf || '{}');
        const action = req.url.split('/').pop();
        calls.push([action, body]);
        let out = { error: { code: 0, message: 'success' } };
        if (action === 'native-client-profile-opened-list') {
            out.data = Object.entries(opened).map(([k, v]) => ({ profile_id: Number(k), debugging_address: v }));
        } else if (action === 'profile-open') {
            if (body.profile_id === 999) out = { error: { code: 2007, message: 'Profile does not exist' }, data: null };
            else if (body.profile_id === 998) out.data = { profile_id: 998 };   // thiếu địa chỉ CDP
            else { opened[String(body.profile_id)] = '127.0.0.1:46001'; out.data = { debugging_address: '127.0.0.1:46001' }; }
        } else if (action === 'profile-close') {
            delete opened[String(body.profile_id)];
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
    });
});

function recipe(api, pid) {
    return {
        provider: 'ixbrowser', label: 'ixBrowser', id: String(pid), name: 'P' + pid,
        open: { url: `${api}/profile-open`, body: { profile_id: pid } },
        close: { url: `${api}/profile-close`, body: { profile_id: pid } },
        opened: { url: `${api}/native-client-profile-opened-list`, body: {}, list_path: 'data', id_field: 'profile_id' },
        data_path: 'data', cdp_path: 'debugging_address',
        ok_path: 'error.code', ok_value: 0, message_path: 'error.message',
    };
}

// Playwright giả: connectOverCDP ghi lại địa chỉ, browser.close() chỉ ghi "ngắt".
function fakeChromium(log, failTimes = 0) {
    let fails = failTimes;
    return {
        async connectOverCDP(url) {
            log.push(['connect', url]);
            if (fails-- > 0) throw new Error('ECONNREFUSED');
            const ctx = { pages: () => [], close: async () => log.push(['REAL_CONTEXT_CLOSE']) };
            return { contexts: () => [ctx], newContext: async () => ctx, close: async () => log.push(['disconnect']) };
        },
    };
}

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const api = `http://127.0.0.1:${server.address().port}/api/v2`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extbrowser_'));
    const mk = (name, ext) => {
        const d = path.join(tmp, name);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ browser_version: 'ixBrowser', external: ext }));
        return d;
    };
    const quiet = { log: () => {} };

    // externalOf
    check('externalOf plain', eb.externalOf({ browser_version: 'ShardX 152' }) === null);
    check('externalOf dir', eb.externalOf(mk('ix_a_1', recipe(api, 1))).id === '1');
    check('normalizeCdp', eb.normalizeCdp('127.0.0.1:5555').port === 5555);
    check('normalizeCdp rejects LAN', eb.normalizeCdp('10.0.0.2:5555') === null);

    // mở mới → của ta
    const d2 = mk('ix_b_2', recipe(api, 2));
    calls.length = 0;
    const o2 = await eb.openExternal(recipe(api, 2), d2, quiet);
    check('fresh open ours', o2.openedByUs === true && o2.port === 46001, o2);
    check('fresh open called open', calls.some(([a]) => a === 'profile-open'));
    check('session written ours', eb.readSession(d2).opened_by_tubecli === true);

    // gọi lại khi phiên của ta còn mở → vẫn là của ta
    calls.length = 0;
    const o2b = await eb.openExternal(recipe(api, 2), d2, quiet);
    check('reopen keeps ours', o2b.openedByUs === true, o2b);
    check('reopen no second open call', !calls.some(([a]) => a === 'profile-open'), calls);

    // người dùng mở sẵn → không phải của ta
    const d3 = mk('ix_c_3', recipe(api, 3));
    opened['3'] = '127.0.0.1:46003';
    const o3 = await eb.openExternal(recipe(api, 3), d3, quiet);
    check('user-opened not ours', o3.openedByUs === false && o3.port === 46003, o3);
    calls.length = 0;
    check('closeIfOurs leaves user-opened', (await eb.closeIfOurs(recipe(api, 3), d3, quiet)) === false);
    check('no close call for user-opened', !calls.some(([a]) => a === 'profile-close'), calls);
    check('user window still open', !!opened['3']);

    // lỗi API → thông báo của ixBrowser
    try { await eb.openExternal(recipe(api, 999), mk('ix_d_999', recipe(api, 999)), quiet); check('api error', false); }
    catch (e) { check('api error', e.code === 'EXTERNAL_API_ERROR' && /does not exist/.test(e.message), e.message); }
    try { await eb.openExternal(recipe(api, 998), mk('ix_e_998', recipe(api, 998)), quiet); check('no cdp', false); }
    catch (e) { check('no cdp', e.code === 'EXTERNAL_NO_CDP', e.message); }

    // không tới được
    const dead = recipe('http://127.0.0.1:1/api/v2', 5);
    try { await eb.openExternal(dead, mk('ix_f_5', dead), quiet); check('unreachable', false); }
    catch (e) { check('unreachable', e.code === 'EXTERNAL_UNREACHABLE', e.code); }

    // ngoài loopback
    const lan = recipe('http://192.168.1.9:53200/api/v2', 6);
    try { await eb.openExternal(lan, mk('ix_g_6', lan), quiet); check('lan refused', false); }
    catch (e) { check('lan refused', e.code === 'EXTERNAL_BAD_URL', e.code); }

    // connectExternal: context.close() = ngắt CDP + đóng bằng API (của ta)
    const d7 = mk('ix_h_7', recipe(api, 7));
    const log7 = [];
    const r7 = await eb.connectExternal(fakeChromium(log7), recipe(api, 7), d7, quiet);
    check('connect address', log7[0][1] === 'http://127.0.0.1:46001', log7);
    calls.length = 0;
    await r7.context.close();
    check('close disconnects only', log7.some(([a]) => a === 'disconnect') && !log7.some(([a]) => a === 'REAL_CONTEXT_CLOSE'), log7);
    check('close calls API for ours', calls.some(([a, b]) => a === 'profile-close' && b.profile_id === 7), calls);
    check('session removed after close', eb.readSession(d7) === null);
    calls.length = 0;
    await r7.context.close();
    check('double close is no-op', !calls.length, calls);

    // connectExternal trên cửa sổ người dùng: đóng chỉ ngắt
    const d8 = mk('ix_i_8', recipe(api, 8));
    opened['8'] = '127.0.0.1:46008';
    const log8 = [];
    const r8 = await eb.connectExternal(fakeChromium(log8), recipe(api, 8), d8, quiet);
    calls.length = 0;
    await r8.context.close();
    check('user window: no close call', !calls.some(([a]) => a === 'profile-close'), calls);
    check('user window: still open', !!opened['8']);

    // CDP chưa sẵn sàng vài lần → thử lại
    const d9 = mk('ix_j_9', recipe(api, 9));
    const log9 = [];
    const r9 = await eb.connectExternal(fakeChromium(log9, 2), recipe(api, 9), d9, quiet);
    check('retry connect', log9.filter(([a]) => a === 'connect').length === 3 && !!r9.context, log9);
    await r9.context.close();

    server.close();
    console.log(`external_browser_test.cjs: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
