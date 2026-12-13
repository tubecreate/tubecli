// Đăng nhập MỘT tài khoản Google vào MỘT hồ sơ trình duyệt, kiểm lại, đọc kênh YouTube rồi đóng (13/12/2026 —
// user: «ghi lại công cụ login ixbrowser vào mcp»). core/account_login.py gọi script này cho từng tài khoản.
//
// Vì sao KHÔNG đi qua open.js: lần mở đầu của hồ sơ ixBrowser mới tinh qua open.js treo renderer ở myaccount.google.com
// (đo 13/12/2026: mọi lệnh CDP quá hạn), còn mở thẳng bằng BrowserManager + Playwright thì chạy. Script này chỉ làm đúng
// việc đăng nhập: không chèn tiêu đề, không con trỏ chuột giả, không dọn popup.
//
// Vào (stdin, JSON một dòng): {profile, profilesDir, email, password, recoveryEmail, twoFactorCodes, youtube, warmup}
//   — bí mật CHỈ qua stdin (không argv: danh sách tiến trình ai cũng đọc được).
// Ra (stdout): các dòng log, rồi đúng MỘT dòng «@@RESULT@@ {json}» không chứa bí mật:
//   {ok, signedIn, alreadySignedIn, emailSeen, youtube: {checked, channels:[{name, handle, id}], error}, error, stage}
// warmup = hồ sơ ixBrowser vừa tạo: mở một lượt vào google.com rồi đóng trước khi đăng nhập (lần mở đầu của hồ sơ
// mới hay treo renderer — 13/12/2026 hai trên năm hồ sơ treo, mở lượt hai thì chạy).
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARD_LIMIT_MS = 6 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let finished = false;
function done(res) {
  if (finished) return;
  finished = true;
  process.stdout.write('@@RESULT@@ ' + JSON.stringify(res) + '\n');
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms))]);

// Email đang đăng nhập (myaccount.google.com hiện email khi đã đăng nhập; chưa thì chuyển sang trang giới thiệu/đăng nhập).
async function signedInEmail(page) {
  await page.goto('https://myaccount.google.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(3000);
  const url = page.url();
  if (/accounts\.google\.com\/(v3\/)?signin|ServiceLogin|\/account\/about/.test(url)) return '';
  const txt = await withTimeout(page.evaluate(() => document.body ? document.body.innerText : ''), 10000, 'read page');
  return ((txt.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || [''])[0]).toLowerCase();
}

// Kênh YouTube của tài khoản đang đăng nhập: tên (youtube.com/account), @handle (/handle), id kênh (/account_advanced).
// Tài khoản CHƯA có kênh ⇒ channels rỗng.
async function youtubeChannel(page) {
  const txtOf = async (url, wait = 4000) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(wait);
    return withTimeout(page.evaluate(() => document.body ? document.body.innerText : ''), 10000, 'read page');
  };
  const acct = await txtOf('https://www.youtube.com/account', 5000);
  const m = acct.match(/Your channel\s*\n\s*([^\n]+)/);
  if (!m) return { checked: true, channels: [] };
  const name = m[1].trim().slice(0, 200);
  let handle = '';
  try { handle = ((await txtOf('https://www.youtube.com/handle')).match(/Your handle is (@[^\s]+)/) || ['', ''])[1]; } catch (e) { /* tên đủ dùng */ }
  let id = '';
  try {
    await txtOf('https://www.youtube.com/account_advanced');
    id = await withTimeout(page.evaluate(() => [...document.querySelectorAll('input, #text, yt-formatted-string')]
      .map((e) => (e.value || e.textContent || '').trim()).find((v) => /^UC[\w-]{20,}$/.test(v)) || ''), 10000, 'read id');
  } catch (e) { /* id không bắt buộc */ }
  return { checked: true, channels: [{ name, handle: handle.slice(0, 120), id: id.slice(0, 64) }] };
}

async function main() {
  const inp = await readStdin();
  const res = { ok: false, signedIn: false, alreadySignedIn: false, emailSeen: '', youtube: { checked: false, channels: [] }, error: '', stage: 'launch' };
  const want = String(inp.email || '').trim().toLowerCase();
  if (!inp.profile || !want) { res.error = 'profile and email are required'; return done(res); }
  const timer = setTimeout(() => { res.error = res.error || `gave up after ${HARD_LIMIT_MS / 60000} minutes at ${res.stage}`; done(res); process.exit(3); }, HARD_LIMIT_MS);

  const { BrowserManager } = await import(pathToFileURL(path.join(HERE, 'browser_manager.js')).href);
  const { login } = await import(pathToFileURL(path.join(HERE, 'actions', 'login.js')).href);
  const bm = new BrowserManager(inp.profilesDir ? { baseDir: inp.profilesDir } : {});
  let context = null;
  try {
    let fingerprint = null;
    try { fingerprint = await bm.getFingerprint(inp.profile); } catch (e) { fingerprint = null; }
    const launch = () => withTimeout(bm.launch(inp.profile, { headless: false, fingerprint, args: ['--remote-debugging-port=0', '--test-type'] }), 120000, 'open the profile');
    if (inp.warmup) {
      res.stage = 'warmup';
      let warm = null;
      try {
        warm = await launch();
        const wp = warm.pages().find((p) => !p.isClosed()) || await warm.newPage();
        await withTimeout(wp.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }), 40000, 'warm-up page');
        await sleep(2000);
        console.log('[AccountLogin] warm-up done');
      } catch (e) {
        console.log(`[AccountLogin] warm-up: ${String(e.message || e).split('\n')[0]}`);
      } finally {
        if (warm) { try { await withTimeout(warm.close(), 30000, 'close'); } catch (e) { /* đóng lại ở lượt chính */ } }
      }
      await sleep(3000);
      res.stage = 'launch';
    }
    context = await launch();
    const pages = context.pages().filter((p) => !p.isClosed());
    const page = pages.find((p) => p.url() && p.url() !== 'about:blank') || pages[0] || await context.newPage();

    res.stage = 'check';
    let seen = '';
    try { seen = await signedInEmail(page); } catch (e) { console.log(`[AccountLogin] check before login failed: ${e.message}`); }
    if (seen !== want) {
      res.stage = 'login';
      if (seen) console.log('[AccountLogin] another Google account is signed in — signing in as the requested one');
      await withTimeout(login(page, { platform: 'google', email: inp.email, password: inp.password || '',
        recoveryEmail: inp.recoveryEmail || undefined, twoFactorCodes: inp.twoFactorCodes || undefined }), 4 * 60 * 1000, 'Google sign-in');
      res.stage = 'verify';
      seen = await signedInEmail(page);
    } else {
      console.log('[AccountLogin] already signed in');
      res.alreadySignedIn = true;
    }
    res.emailSeen = seen;
    res.signedIn = seen === want;
    if (!res.signedIn) {
      const u = page.url();
      res.error = /challenge|signin\/rejected|speedbump|deniedsigninrejected/i.test(u)
        ? 'Google asked for more verification or refused the sign-in — finish it by hand in this profile'
        : (seen ? `a different account is signed in (${seen})` : 'not signed in after the sign-in steps');
    }
    if (res.signedIn && inp.youtube !== false) {
      res.stage = 'youtube';
      try { res.youtube = await youtubeChannel(page); } catch (e) { res.youtube = { checked: false, channels: [], error: e.message.slice(0, 200) }; }
    }
    res.ok = res.signedIn;
    res.stage = 'done';
  } catch (e) {
    res.error = String(e && e.message || e).split('\n')[0].slice(0, 300);
  } finally {
    clearTimeout(timer);
    // Hồ sơ ngoài (ixBrowser…): context.close() = ngắt CDP + đóng hồ sơ nếu TubeCLI mở nó (external_browser.cjs).
    if (context) { try { await withTimeout(context.close(), 30000, 'close'); } catch (e) { console.log(`[AccountLogin] close: ${e.message}`); } }
  }
  done(res);
  process.exit(0);
}

main().catch((e) => { done({ ok: false, signedIn: false, error: String(e && e.message || e).slice(0, 300), stage: 'start' }); process.exit(1); });
