// Muse đổi giao diện video (11/12/2026, linux-ts2): ô trả lời chỉ còn THẺ (ảnh xem trước + nhãn «0:10», chữ ẩn
// «Video duration: 0:10»), KHÔNG có <video> cho tới khi bấm thẻ — bấm mới mở trình xem toàn màn hình (<video> + nút
// «…» › «Save»). Bản cũ trả «Muse did not make a video: Video duration: 0:10 0:10». Ảnh đại diện động của Muse cũng là
// <video> (data-hatch-media-owner="avatar-layer").
//
// Chromium THẬT nối qua CDP (đúng như muse_tool chạy thật), trang giả trên máy, video mp4 10 s 1280×720 do ffmpeg tạo:
//   A. kiểu cũ: <video> blob ngay trong ô trả lời → vẫn lấy được (không hồi quy)
//   B. thẻ kiểu mới: turnState đếm là video; saveVideos bấm thẻ → lấy <video> của trình xem → file mp4 đúng từng byte,
//      1280×720, 10 s; trình xem được đóng lại
//   C. ảnh đại diện <video> (cả trong ô trả lời) không bao giờ bị tính / tải
//   D. blob của trình xem không fetch được (đã revoke) → «…» › «Save» → file tải về
//   E. ô giọng đọc «0:00» và đoạn chữ có «0:10» KHÔNG bị coi là thẻ video
// Run:  node tests/muse_video_card_test.js   (cần ffmpeg + Playwright của tubecli/extensions/browser; thiếu thì SKIP)
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let PASS = 0, FAIL = 0;
const check = (name, ok, detail = '') => {
  if (ok) { PASS++; console.log(`[PASS] ${name}`); } else { FAIL++; console.log(`[FAIL] ${name}  ${String(detail).slice(0, 400)}`); }
};

function loadPlaywright() {
  const here = path.join(ROOT, 'tubecli', 'extensions', 'browser', 'node_modules', 'playwright');
  const sibling = path.join(ROOT, '..', 'tubecli', 'tubecli', 'extensions', 'browser', 'node_modules', 'playwright');
  for (const p of [here, sibling]) { if (fs.existsSync(p)) { try { return require(p); } catch (_) { /* thử chỗ kế */ } } }
  return null;
}

const M = require(path.join(ROOT, 'tubecli', 'extensions', 'browser', 'muse_tool.cjs'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-card-'));
const CLIP = path.join(TMP, 'clip.mp4');
const AVATAR = path.join(TMP, 'avatar.mp4');
try {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=24', '-t', '10',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-movflags', '+faststart', CLIP]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=pink:size=480x480:rate=24', '-t', '5',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', AVATAR]);
} catch (e) {
  console.log('SKIP: ffmpeg không chạy được — ' + String(e.message).split('\n')[0]);
  process.exit(0);
}

const PAGE = (mode) => `<!doctype html><html><head><style>
  body { margin:0; font-family:sans-serif; } .msg { width:700px; padding:12px; }
  #card { position:relative; width:280px; height:280px; background:#ddd; border-radius:24px; cursor:pointer; }
  .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); }
  .badge { position:absolute; right:10px; bottom:10px; background:#333; color:#fff; padding:2px 6px; border-radius:8px; }
  #viewer { position:fixed; inset:0; background:#030; } #viewer video { position:absolute; left:110px; top:76px; width:1150px; height:647px; }
  [role=menu] { position:fixed; right:20px; top:60px; background:#222; padding:6px; }
</style></head><body>
<div data-hatch-status-sidebar-avatar="true"><video id="av1" data-hatch-media-owner="avatar-layer" autoplay muted loop playsinline style="width:120px;height:120px"></video></div>
<div data-message-item="true" data-message-role="user" data-message-id="u-old" class="msg">older question</div>
<div data-message-item="true" data-message-role="assistant" data-message-id="a-old" class="msg">
  ${mode === 'old' ? '' : '<div id="oldcard" style="position:relative;width:280px;height:280px"><span class="badge">0:10</span></div>'}
</div>
<div data-message-item="true" data-message-role="user" data-message-id="u1" class="msg">make a 10 second video</div>
<div data-message-item="true" data-message-role="assistant" data-message-id="a1" class="msg">
  <div data-hatch-avatar-interaction="true"><video id="av2" data-hatch-media-owner="avatar-layer" autoplay muted loop playsinline style="width:40px;height:40px"></video></div>
  ${mode === 'old'
    ? '<div data-hatch-video-wrapper="true" aria-label="clip"><video id="inline" muted playsinline style="width:320px;height:180px"></video></div>'
    : mode === 'text'
      ? '<p>The voice-over runs from <b>0:00</b> to the end; the hook lands at</p><ul><li><code>0:10</code></li></ul><p>and the rest of the script follows with a lot more words in it.</p>'
        + '<div data-testid="hatch-chat-attachment-presentation-audio" style="width:300px;height:90px"><button>Play</button><span>0:00</span></div>'
      : '<div id="card" role="button" tabindex="0"><span class="sr">Video duration: 0:10</span><span class="badge">0:10</span></div>'}
</div>
<script>
  const blobOf = async (u) => URL.createObjectURL(await (await fetch(u)).blob());
  (async () => {
    const av = await blobOf('/avatar.mp4');
    document.getElementById('av1').src = av; document.getElementById('av2').src = av;
    const inline = document.getElementById('inline');
    if (inline) inline.src = await blobOf('/clip.mp4');
  })();
  window.viewerOpens = 0;
  const card = document.getElementById('card');
  if (card) card.addEventListener('click', async () => {
    window.viewerOpens++;
    const v = document.createElement('div');
    v.id = 'viewer'; v.setAttribute('role', 'dialog');
    v.innerHTML = '<button aria-label="Close">x</button><button aria-label="More options">…</button><video muted playsinline></video>';
    document.body.appendChild(v);
    const vid = v.querySelector('video');
    const url = await blobOf('/clip.mp4');
    vid.src = url;
    ${mode === 'revoke' ? "vid.addEventListener('loadedmetadata', () => URL.revokeObjectURL(url));" : ''}
    v.querySelector('[aria-label="More options"]').addEventListener('click', () => {
      const m = document.createElement('div');
      m.setAttribute('role', 'menu');
      m.innerHTML = '<div role="menuitem" id="save">Save</div>';
      document.body.appendChild(m);
      m.querySelector('#save').addEventListener('click', () => {
        const a = document.createElement('a'); a.href = '/clip.mp4'; a.download = 'muse_video.mp4';
        document.body.appendChild(a); a.click(); m.remove();
      });
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('#viewer,[role=menu]').forEach((x) => x.remove());
  });
</script></body></html>`;

(async () => {
  const pw = loadPlaywright();
  if (!pw) { console.log('SKIP: không có Playwright'); process.exit(0); }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/clip.mp4' || u.pathname === '/avatar.mp4') {
      const f = u.pathname === '/clip.mp4' ? CLIP : AVATAR;
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(f).size });
      fs.createReadStream(f).pipe(res);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE(u.searchParams.get('mode') || 'card'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const cdpPort = 9400 + Math.floor(Math.random() * 400);
  let launched;
  try {
    launched = await pw.chromium.launch({ headless: true, args: [`--remote-debugging-port=${cdpPort}`, '--autoplay-policy=no-user-gesture-required'] });
  } catch (e) {
    console.log('SKIP: không mở được Chromium — ' + String(e.message).split('\n')[0]); server.close(); process.exit(0);
  }
  // Nối qua CDP như muse_tool (connectOverCDP + context mặc định), không dùng context Playwright tự tạo.
  const browser = await pw.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const ctx = browser.contexts()[0];
  const open = async (mode) => {
    const page = await ctx.newPage();
    await page.goto(base + '?mode=' + mode);
    await page.waitForFunction(() => document.getElementById('av1').readyState >= 1, null, { timeout: 15000 });
    return page;
  };
  const seen = ['u-old'];
  const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration',
    '-of', 'json', file]).toString());
  const clipBytes = fs.readFileSync(CLIP);

  // A — kiểu cũ
  let page = await open('old');
  await page.waitForFunction(() => document.getElementById('inline').readyState >= 1, null, { timeout: 15000 });
  let st = await M.turnState(page, seen, 256);
  check('A1 <video> trong ô trả lời (kiểu cũ) được đếm; ảnh đại diện thì không', st.vids.length === 1 && /^1280x720@10$/.test(st.vids[0]), JSON.stringify(st.vids));
  let saved = await M.saveVideos(page, seen, path.join(TMP, 'A'), 1);
  check('A2 kiểu cũ vẫn tải được, đúng từng byte', saved.length === 1 && saved[0].path && fs.readFileSync(saved[0].path).equals(clipBytes), JSON.stringify(saved));
  await page.close();

  // B — thẻ kiểu mới
  page = await open('card');
  st = await M.turnState(page, seen, 256);
  check('B1 thẻ «0:10» (không có <video>) được đếm là video — vòng chờ không phải đợi hết 4 phút', st.vids.length === 1 && st.vids[0] === 'card:0:10', JSON.stringify(st.vids));
  check('B2 thẻ của lượt CŨ (trong seen) không tính', st.vids.length === 1);
  const t0 = Date.now();
  saved = await M.saveVideos(page, seen, path.join(TMP, 'B'), 1);
  const ok = saved.length === 1 && saved[0].path && fs.existsSync(saved[0].path);
  check('B3 bấm thẻ → lấy <video> của trình xem → file mp4', ok, JSON.stringify(saved));
  check('B4 …đúng từng byte của video gốc (không phải ảnh đại diện)', ok && fs.readFileSync(saved[0].path).equals(clipBytes));
  if (ok) {
    const p = probe(saved[0].path);
    check('B5 …1280×720, dài 10 s (ffprobe)', p.streams[0].width === 1280 && p.streams[0].height === 720
      && Math.abs(Number(p.format.duration) - 10) < 0.2, JSON.stringify(p));
    check('B6 …kèm kích thước + độ dài đọc từ trình phát', saved[0].width === 1280 && saved[0].height === 720 && Math.round(saved[0].duration) === 10, JSON.stringify(saved[0]));
  }
  check('B7 trình xem đã đóng, mở đúng một lần', await page.evaluate(() => !document.getElementById('viewer') && window.viewerOpens === 1));
  check('B8 không để lại dấu data-tubecli-*', await page.evaluate(() => !document.querySelector('[data-tubecli-vcard],[data-tubecli-viewer]')));
  check('B9 nhanh (< 15 s)', Date.now() - t0 < 15000, `${Date.now() - t0} ms`);
  await page.close();

  // D — blob của trình xem không đọc được → «…» › «Save»
  page = await open('revoke');
  saved = await M.saveVideos(page, seen, path.join(TMP, 'D'), 1);
  const okD = saved.length === 1 && saved[0].path && fs.existsSync(saved[0].path);
  check('D1 blob hỏng → «…» › «Save» → file tải về', okD && saved[0].via === 'save', JSON.stringify(saved));
  check('D2 …đúng từng byte', okD && fs.readFileSync(saved[0].path).equals(clipBytes));
  check('D3 …trình xem / menu đã đóng', await page.evaluate(() => !document.getElementById('viewer') && !document.querySelector('[role=menu]')));
  await page.close();

  // E — ô giọng đọc + đoạn chữ có «0:10»
  page = await open('text');
  st = await M.turnState(page, seen, 256);
  check('E1 ô giọng đọc «0:00» và chữ «0:10» trong bài KHÔNG là thẻ video', st.vids.length === 0, JSON.stringify(st.vids));
  saved = await M.saveVideos(page, seen, path.join(TMP, 'E'), 1);
  check('E2 …không tải gì, không mở gì', saved.length === 0, JSON.stringify(saved));
  await page.close();

  await launched.close();
  server.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* Windows giữ file */ }
  console.log(`\n${PASS} passed, ${FAIL} failed`);
  process.exit(FAIL ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
