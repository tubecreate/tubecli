/**
 * TubeCLI Dashboard — SPA Logic
 * Dashboard → Extensions → API Manager → Settings
 * rev 1601045c71cd
 */
const API = localStorage.getItem('tubecli_api') || window.location.origin;

// ═══ Hash Router ═══
const ROUTE_TAB_MAP = {
    'dashboard': 'dashboard',
    'extensions': 'extensions',
    'api-manager': 'api-manager',
    'settings': 'settings',
    'ext-agents': 'ext-agents',
    'ext-browser': 'ext-browser',
    'ext-web-crawler': 'ext-web-crawler',
    'ext-sheets': 'ext-sheets',
    'ext-calendar': 'ext-calendar',
    'ext-douyin-downloader': 'ext-douyin-downloader',
    'ext-douyin_downloader': 'ext-douyin-downloader',
    'ext-livestream': 'ext-livestream',
    'ext-teams': 'ext-teams',
    'ext-story': 'ext-story',
    'ext-video-editor': 'ext-video-editor',
    'ext-studio': 'ext-studio',
    'ext-file-manager': 'ext-file-manager',
    'ext-video-manager': 'ext-video-manager',
    'ext-video-downloader': 'ext-video-downloader',
    'ext-video_downloader': 'ext-video-downloader',
    'ext-subtitle-extractor': 'ext-subtitle-extractor',
    'ext-workflows': 'ext-workflows',
    'workflows': 'ext-workflows',
    'ext-codex': 'ext-codex',
    'codex': 'ext-codex',
    'ext-chat': 'ext-chat',
    'chat': 'ext-chat',
};

function navigateTo(tab) {
    const openMode = localStorage.getItem('ext_open_mode') || 'dashboard';
    if (openMode === 'full_page' && tab.startsWith('ext-')) {
        const excludeTabs = ['ext-auth-manager', 'ext-calendar', 'ext-agents', 'ext-browser', 'ext-cloud-keys', 'ext-market', 'ext-codex', 'ext-chat'];
        if (!excludeTabs.includes(tab)) {
            let url = null;
            const panel = document.getElementById('tab-' + tab);
            if (panel) {
                const iframe = panel.querySelector('iframe.ext-iframe[data-src]');
                if (iframe) {
                    url = iframe.getAttribute('data-src');
                }
            } else {
                url = '/' + tab.replace('ext-', '');
            }
            if (url) {
                // Mở tab mới thì không có iframe nào để đồng bộ về sau, nên theme
                // phải nằm sẵn trên URL cho script tiền-vẽ của trang đó đọc.
                window.open(window.themedSrc(url), '_blank');
                return;
            }
        }
    }
    window.location.hash = '#/' + tab;
}

async function shutdownServer() {
    if (!confirm('Are you sure you want to shut down TubeCLI?')) return;
    try {
        const btn = document.querySelector('#sidebar-footer button');
        if (btn) btn.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px;display:inline-block;"></span> Shutting down...';
        await fetch(`${API}/api/v1/system/shutdown`, { method: 'POST' });
        setTimeout(() => {
            document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;background:var(--bg);color:var(--text);font-family:sans-serif;font-size:1.5rem;">TubeCLI has been shut down. You can close this window.</div>';
        }, 1000);
    } catch (e) {
        console.error('Failed to shutdown', e);
        alert('Failed to shutdown server.');
    }
}

// The dashboard's effective theme: an explicit data-theme (set from ?theme=
// before first paint) wins; otherwise the OS preference decides. Every
// extension iframe is told this value twice — as a ?theme= URL parameter so a
// page's pre-paint script can pick the right palette before its stylesheet
// applies (no dark flash inside a light dashboard), and as data-theme on the
// iframe's <html> after load so a page's own [data-theme="light"] token block
// activates even for tokens the dashboard never injects.
window.currentTheme = function() {
    const pinned = document.documentElement.dataset.theme;
    if (pinned === 'light' || pinned === 'dark') return pinned;
    try { return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; } catch (e) { return 'dark'; }
};

// Cài đặt > Giao diện. 'system' xoá data-theme để media query trong style.css
// tự quyết; 'light'/'dark' ghim. Áp dụng ngay, không tải lại trang: dashboard
// đọc token nên đổi là thấy, còn mỗi iframe đã mở được đóng dấu và tiêm lại
// token — trang nào có bảng màu riêng cũng đổi theo.
window.applyTheme = function(choice) {
    if (choice === 'light' || choice === 'dark') document.documentElement.dataset.theme = choice;
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('tubecli_theme', choice); } catch (e) {}
    document.querySelectorAll('iframe.ext-iframe[src]').forEach(f => window.syncThemeToIframe(f));
};

// Người dùng đổi trong Cài đặt: áp dụng ngay rồi mới lưu lên server, để giao
// diện không phải chờ một vòng mạng.
window.applyThemeChoice = function(choice, inputEl) {
    window.applyTheme(choice);
    autoSaveSetting('theme', choice, inputEl);
};
// Every extension iframe URL must carry the theme, so the page's pre-paint
// script picks the right palette BEFORE its stylesheet applies. Stamping
// data-theme after load (below) is the fallback, not the mechanism: on its own
// it shows a dark flash inside a light dashboard.
window.themedSrc = function(url) {
    return url + (url.includes('?') ? '&' : '?') + 'theme=' + window.currentTheme();
};
window.syncThemeToIframe = function(iframe) {
    try {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        if (!doc) return;
        try { doc.documentElement.setAttribute('data-theme', window.currentTheme()); } catch (e) {}
        const rootStyles = getComputedStyle(document.documentElement);
        const getVar = (...names) => {
            for (const n of names) {
                const v = rootStyles.getPropertyValue(n).trim();
                if (v) return v;
            }
            return '';
        };

        const mappedVars = {
            '--bg': getVar('--bg'),
            '--bg2': getVar('--bg2'),
            '--bg3': getVar('--bg3', '--bg-secondary'),
            '--bg-dark': getVar('--bg-dark', '--bg-canvas', '--bg'),
            '--bg-hover': getVar('--bg-hover', '--bg3'),
            '--bg-lighter': getVar('--bg-lighter', '--bg3'),
            '--sidebar-bg': getVar('--bg2', '--bg-secondary'),
            '--surface': getVar('--bg2', '--bg-secondary'),
            '--text': getVar('--text'),
            '--text2': getVar('--text2', '--text-muted'),
            '--text-muted': getVar('--text-muted', '--text2'),
            '--text3': getVar('--text-muted', '--text-subtle'),
            '--muted': getVar('--text-muted', '--text2'),
            '--border': getVar('--border'),
            '--border-subtle': getVar('--border-subtle', '--border'),
            '--card': getVar('--bg3', '--bg2'),
            '--card2': getVar('--bg-lighter', '--bg3'),
            '--card-bg': getVar('--bg3', '--bg2'),
            '--card-border': getVar('--border', '--border-subtle'),
            '--primary': getVar('--primary', '--accent'),
            '--primary-hover': getVar('--primary-hover', '--accent-hover'),
            '--primary-light': getVar('--primary-light'),
            '--accent': getVar('--accent', '--primary'),
            '--accent-hover': getVar('--accent-hover', '--primary-hover'),
            '--cyan': getVar('--cyan'),
            '--purple': getVar('--purple'),
            '--red': getVar('--red'),
            '--green': getVar('--green'),
            '--orange': getVar('--orange'),
            '--yellow': getVar('--yellow'),
            /* Workflow builder internal aliases — auto-derived from above */
            '--bg-deep':    getVar('--bg-dark', '--bg'),
            '--bg-canvas':  getVar('--bg-dark', '--bg'),
            '--bg-surface': getVar('--bg2'),
            '--bg-card':    getVar('--bg3'),
            '--bg-input':   getVar('--bg'),
            '--border-focus': getVar('--primary', '--accent'),
            '--text-primary':   getVar('--text'),
            '--text-secondary': getVar('--text2'),
        };
        // Two spellings of the same palette. The offered one lets a page that
        // declares its own light values keep them (:root[data-theme="light"] is
        // more specific than :root, and this sheet is merely last in the
        // cascade); the imposed one is for pages with no theme of their own,
        // which need !important to move at all.
        let offered = ':root { ', imposed = ':root { ';
        for (const [k, v] of Object.entries(mappedVars)) {
            if (!v) continue;
            offered += `${k}: ${v}; `;
            imposed += `${k}: ${v} !important; `;
        }
        offered += '} ';
        imposed += '} ';
        let cssText = offered;

        let styleEl = doc.getElementById('tubecli-theme-sync');
        if (!styleEl) {
            styleEl = doc.createElement('style');
            styleEl.id = 'tubecli-theme-sync';
            doc.head.appendChild(styleEl);
        }
        styleEl.innerHTML = cssText;

        // Rescue rules, for pages that do not theme themselves.
        //
        // These three blanket !important rules used to go into every page. A page
        // with its own light palette does not want them — .header alone overrides
        // five pages' own header styling — but an extension that never learned
        // about themes still renders its dark ground inside a light dashboard
        // without them. So: apply the tokens first, look at what the page
        // actually rendered, and only then decide.
        const wantLight = window.currentTheme() === 'light';
        let followed = false;
        try {
            const bg = doc.defaultView.getComputedStyle(doc.body).backgroundColor;
            const m = bg && bg.match(/rgba?\(([^)]+)\)/);
            if (m) {
                const [r, g, b, a] = m[1].split(',').map(Number);
                if (a === undefined || a > 0.5) {
                    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
                    followed = wantLight ? lum > 0.6 : lum < 0.4;
                }
            }
        } catch (e) { /* cross-origin or a document with no body yet: rescue it */ }

        if (!followed) {
            styleEl.innerHTML = imposed
                + 'body { background: var(--bg) !important; color: var(--text) !important; } '
                + '.header { background: var(--bg2) !important; border-bottom-color: var(--border) !important; } '
                + '.studio-layout, .studio-sidebar, .studio-toolbar { background: var(--bg) !important; } ';
        }
    } catch(e) {}
};
// When the OS flips light/dark and the dashboard is not pinned, every loaded
// extension iframe must follow — otherwise a page keeps the palette it was
// given at load and sits as a dark rectangle inside a now-light dashboard.
try {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
        document.querySelectorAll('iframe.ext-iframe[src]').forEach(f => window.syncThemeToIframe(f));
    });
} catch (e) {}

function handleRoute() {
    let hash = window.location.hash.replace('#/', '') || 'dashboard';

    // Support deep linking to extension details
    if (hash.startsWith('extensions/detail/')) {
        const extId = hash.substring('extensions/detail/'.length);
        activateTab('extensions', true);
        
        // Highlight Skills nav item if opening skills
        if (extId === 'skills') {
            document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
            const skillsBtn = document.getElementById('nav-skills');
            if (skillsBtn) skillsBtn.classList.add('active');
        }
        
        setTimeout(() => {
            const ext = EXT_REGISTRY.find(e => e.id === extId);
            if (ext) openExtDetail(extId);
            else openExternalExtDetail(extId);
        }, 150);
        return;
    }
    if (hash === 'skills' || hash === 'ext-skills') {
        activateTab('extensions', true);
        document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
        const skillsBtn = document.getElementById('nav-skills');
        if (skillsBtn) skillsBtn.classList.add('active');
        setTimeout(() => openExtDetail('skills'), 150);
        return;
    }

    const tab = ROUTE_TAB_MAP[hash] || (hash.startsWith('ext-') ? hash : 'dashboard');
    activateTab(tab);
}

function activateTab(tab, skipCloseDetail) {
    // Update sidebar active state
    document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
    const navBtn = document.querySelector(`.nav-item[data-tab="${tab}"]`);
    if (navBtn) navBtn.classList.add('active');

    // Toggle padding on content area for full-screen iframes (skip native calendar)
    const contentArea = document.querySelector('.content');
    if (contentArea) {
        if (tab.startsWith('ext-') && tab !== 'ext-calendar' && tab !== 'ext-agents' && tab !== 'ext-browser' && tab !== 'ext-cloud-keys') contentArea.classList.add('no-padding');
        else contentArea.classList.remove('no-padding');
    }

    // Switch tab panels
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    let panel = document.getElementById('tab-' + tab);
    
    // Auto-create panel for dynamic extensions if missing
    if (!panel && tab.startsWith('ext-')) {
        const extName = tab.replace('ext-', '');
        panel = document.createElement('section');
        panel.className = 'tab-panel';
        panel.id = 'tab-' + tab;
        panel.innerHTML = '<div class="iframe-container"><iframe data-src="/' + extName + '" class="ext-iframe"></iframe></div>';
        const contentArea = document.querySelector('.content');
        if (contentArea) contentArea.appendChild(panel);
    }

    if (panel) panel.classList.add('active');

    // Close extension detail overlay if switching main tabs
    if (!skipCloseDetail) {
        closeExtDetail(true);
    }

    // Lazy-load iframes: only set src when first activated
    if (tab.startsWith('ext-')) {
        const iframe = panel?.querySelector('iframe.ext-iframe[data-src]');
        if (iframe && (!iframe.getAttribute('src') || iframe.getAttribute('src') === '')) {
            const container = iframe.parentElement;
            
            // Add loading spinner UI
            const loader = document.createElement('div');
            loader.className = 'iframe-loader';
            loader.innerHTML = '<div class="iframe-loader-spinner"></div><div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">' + (typeof window.T === "function" ? window.T("app.loading_ext") : "Initializing Extension...") + '</div>';
            container.appendChild(loader);
            
            iframe.style.opacity = '0';
            
            iframe.onload = () => {
                iframe.style.opacity = '1';
                loader.style.opacity = '0';
                setTimeout(() => {
                    if (loader.parentNode) loader.parentNode.removeChild(loader);
                }, 300);
                window.syncThemeToIframe(iframe);
            };
            const rawSrc = iframe.getAttribute('data-src');
            iframe.src = window.themedSrc(rawSrc) + '&t=' + Date.now();
        }
    }

    // Tab-specific loading
    if (tab === 'settings') mountCloudPasswordCard();   // thẻ Mật khẩu & TubeCLI Cloud (29/10/2026)
    if (tab === 'dashboard') loadDashboard();
    else if (tab === 'extensions') loadExtensions();
    else if (tab === 'api-manager') loadApiManagerPage();
    else if (tab === 'ext-calendar') {
        renderCalendarManagerExt(document.getElementById('calendar-ext-body'));
    }
    else if (tab === 'ext-agents') {
        renderAgentsExt(document.getElementById('agents-ext-body'));
    }
    else if (tab === 'ext-browser') {
        renderBrowserExt(document.getElementById('browser-ext-body'));
    }
    else if (tab === 'ext-cloud-keys') {
        renderCloudApiExt(document.getElementById('cloud-keys-ext-body'));
    }
}

// Sidebar click → navigate via hash
document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
        navigateTo(btn.dataset.tab);
    });
});

// Listen for hash changes (back/forward)
window.addEventListener('hashchange', handleRoute);

// Agent Modal Tabs
document.querySelectorAll('.agent-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        if (!btn.dataset.atab) return;
        document.querySelectorAll('#modal-agent .agent-tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('#modal-agent .agent-tab-pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('atab-' + btn.dataset.atab).classList.add('active');
        if (btn.dataset.atab === 'history') {
            loadAgentHistory();
        }
        else if (btn.dataset.atab === 'runlog') {
            loadAgentRuns();
        }
    });
});

// ═══ API Helpers ═══
async function apiGet(path) { try { const r = await fetch(API + (path.includes('?') ? `${path}&_t=${Date.now()}` : `${path}?_t=${Date.now()}`)); if (!r.ok) { const t = await r.text().catch(()=>''); console.error('GET', path, r.status, t.slice(0,200)); return { error: `Server error ${r.status}`, status_code: r.status, detail: t.slice(0,200) }; } return await r.json(); } catch(e) { console.error('GET', path, e); return { error: e.message || 'Network error' }; } }
async function apiPost(path, data) { try { const r = await fetch(API + path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }); return await r.json(); } catch(e) { console.error('POST', path, e); return { error: e.message }; } }
async function apiPut(path, data) { try { const r = await fetch(API + path, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }); return await r.json(); } catch(e) { console.error('PUT', path, e); return { error: e.message }; } }
async function apiDelete(path, data) { try { const opts = { method:'DELETE' }; if(data) { opts.headers = {'Content-Type':'application/json'}; opts.body = JSON.stringify(data); } const r = await fetch(API + path, opts); return await r.json(); } catch(e) { console.error('DEL', path, e); return { error: e.message }; } }

// ═══════════════════════════════════════════════════════════
// ═══ DASHBOARD (Stats + Status) ═══
// ═══════════════════════════════════════════════════════════
async function loadDashboard() {
    // ── Phase 1: Fast data (stats) ── load immediately
    const [agents, profiles, skills, extensions, wfs, keysData] = await Promise.all([
        apiGet('/api/v1/agents'), apiGet('/api/v1/browser/profiles'),
        apiGet('/api/v1/skills'), apiGet('/api/v1/extensions'),
        apiGet('/api/v1/workflows'), apiGet('/api/v1/cloud-api/keys'),
    ]);
    document.getElementById('stat-agents').textContent = agents?.agents?.length ?? 0;
    document.getElementById('stat-profiles').textContent = profiles?.profiles?.length ?? 0;
    document.getElementById('stat-skills').textContent = skills?.skills?.length ?? 0;
    document.getElementById('stat-workflows').textContent = wfs?.workflows?.length ?? 0;
    document.getElementById('stat-extensions').textContent = extensions?.count ?? 0;
    let keyCount = 0;
    if (keysData?.keys) Object.values(keysData.keys).forEach(labels => { keyCount += Object.keys(labels).length; });
    document.getElementById('stat-api-keys').textContent = keyCount;
    document.getElementById('status-api-dot').style.color = 'var(--green)';
    document.getElementById('status-api-label').className = 'tag green';
    document.getElementById('status-api-label').textContent = T('status.online');

    // ── Phase 2: Slow status checks ── run in background, non-blocking
    _checkStatusesInBackground();
}

function _checkStatusesInBackground() {
    // Ollama
    apiGet('/api/v1/ollama/status').then(ollamaStatus => {
        if (ollamaStatus?.running) {
            document.getElementById('status-ollama-dot').style.color = 'var(--green)';
            document.getElementById('status-ollama-label').className = 'tag green';
            document.getElementById('status-ollama-label').textContent = `${T('status.online')} (${ollamaStatus.model_count} ${T('status.models')})`;
        } else {
            document.getElementById('status-ollama-dot').style.color = 'var(--red)';
            document.getElementById('status-ollama-label').className = 'tag';
            document.getElementById('status-ollama-label').textContent = T('status.offline');
        }
    }).catch(() => {
        document.getElementById('status-ollama-dot').style.color = 'var(--red)';
        document.getElementById('status-ollama-label').className = 'tag';
        document.getElementById('status-ollama-label').textContent = T('status.offline');
    });

    // Browser
    apiGet('/api/v1/browser/status').then(browserStatus => {
        const runCount = browserStatus?.instances?.length ?? 0;
        document.getElementById('status-browser-dot').style.color = runCount > 0 ? 'var(--green)' : 'var(--text-muted)';
        document.getElementById('status-browser-label').className = runCount > 0 ? 'tag green' : 'tag';
        document.getElementById('status-browser-label').textContent = runCount > 0 ? `${runCount} ${T('status.running')}` : T('status.idle');
    }).catch(() => {});

    // 9Router
    apiGet('/api/v1/cloud-api/9router/status').then(nrStatus => {
        if (nrStatus?.running) {
            document.getElementById('status-9router-dot').style.color = 'var(--green)';
            document.getElementById('status-9router-label').className = 'tag green';
            document.getElementById('status-9router-label').textContent = `${T('status.online')} (${nrStatus.model_count} models)`;
        } else {
            document.getElementById('status-9router-dot').style.color = 'var(--red)';
            document.getElementById('status-9router-label').className = 'tag';
            document.getElementById('status-9router-label').textContent = T('status.offline');
        }
    }).catch(() => {
        document.getElementById('status-9router-dot').style.color = 'var(--red)';
        document.getElementById('status-9router-label').className = 'tag';
        document.getElementById('status-9router-label').textContent = T('status.offline');
    });
}

// ═══════════════════════════════════════════════════════════
// ═══ EXTENSIONS (All features as clickable cards) ═══
// ═══════════════════════════════════════════════════════════
const EXT_REGISTRY = [
    // core: always in nav, not groupable
    { id:'agents',    tab:'ext-agents',   icon:'smart_toy',  name:'nav.dashboard', type:'core' },
    { id:'browser',   tab:'ext-browser',  icon:'public',     name:'stat.profiles', type:'core' },
    { id:'workflows', tab:'ext-workflows', icon:'sync',       name:'stat.workflows',type:'core', url:'/workflow' },
    { id:'skills',    tab:'skills',       icon:'bolt',       name:'stat.skills',   type:'core' },
    { id:'market',    tab:'ext-market',   icon:'storefront', name:'Marketplace',   type:'core' },
    // extension: shown when API enabled, groupable
    { id:'chat',               tab:'ext-chat',               icon:'forum',          name:'chat.nav',            type:'extension' },
    { id:'codex',              tab:'ext-codex',              icon:'checklist',      name:'codex.nav',           type:'extension' },
    { id:'cloud_api',          tab:'ext-cloud-keys',         icon:'cloud',          name:'dash.cloud_api_keys', type:'extension' },
    { id:'ollama',             tab:'ext-ollama',             icon:'🧠',             name:'Ollama Manager',      type:'extension' },
    { id:'multi_agents',       tab:'ext-teams',              icon:'groups',         name:'Teams AI',            type:'extension' },
    { id:'douyin_downloader',  tab:'ext-douyin-downloader',  icon:'download',       name:'Douyin Downloader',   type:'extension' },
    { id:'video_manager',      tab:'ext-video-manager',      icon:'video_library',  name:'Video Manager',       type:'extension' },
    { id:'sheets_manager',     tab:'ext-sheets',             icon:'table_chart',    name:'Google Sheets',       type:'extension' },
    { id:'calendar_manager',   tab:'ext-calendar',           icon:'calendar_month', name:'Calendar Manager',    type:'extension' },
    { id:'browser_scripts',    tab:'ext-browser-scripts',    icon:'integration_instructions', name:'Script Studio', type:'extension' },
    { id:'livestream',         tab:'ext-livestream',         icon:'cast',           name:'Livestream',          type:'extension' },
    // static: always shown, groupable (no API gate)
    { id:'story_engine',    tab:'ext-story',        icon:'movie',      name:'Story Engine',    type:'static' },
    { id:'studio_3d',       tab:'ext-studio',       icon:'palette',    name:'3D Studio',       type:'static' },
    { id:'content_tracker', tab:'ext-tracker',      icon:'monitoring', name:'Content Tracker', type:'static' },
    { id:'file_browser',    tab:'ext-file-manager', icon:'folder',     name:'Files',           type:'static' },
    { id:'media_library',   tab:'ext-media-library', icon:'perm_media', name:'media_library',   type:'static' },
    { id:'content_queue',   tab:'ext-content-queue', icon:'queue_play_next', name:'content_queue', type:'static' },
    { id:'content_dna',     tab:'ext-content-dna',   icon:'genetics',   name:'content_dna',     type:'static' },
];

// ── IDs that cannot be grouped (core nav) ──
const CORE_NAV_IDS = new Set(['agents','browser','workflows','skills','market',
    'dashboard','extensions','api_manager','auth_manager','cloud_keys','marketplace']);

/**
 * buildSidebar(extensions, groups)
 * - extensions: array from /api/v1/extensions
 * - groups:     array of {id, name, icon, extensions:[extId,...]}
 * 
 * Strategy:
 *   All extension buttons live in #ext-btn-pool (hidden).
 *   This function moves them into #ext-nav-zone (or group containers).
 *   Dynamic external extensions get new buttons created on the fly.
 *   No hardcoded lists — pool buttons have data-ext, static ones have data-ext-static.
 */
function buildSidebar(extensions, groups) {
    const pool    = document.getElementById('ext-btn-pool');
    const navZone = document.getElementById('ext-nav-zone');
    if (!pool || !navZone) return;

    // 1. Return ALL current children of navZone back to pool (reset)
    //    Also remove sidebar-group wrappers
    Array.from(navZone.children).forEach(el => pool.appendChild(el));
    navZone.querySelectorAll('.sidebar-group').forEach(el => el.remove());

    // 2. Build lookup maps
    const enabledSet = new Set();
    const extApiMap  = {};
    extensions.forEach(e => { extApiMap[e.name] = e; if (e.enabled) enabledSet.add(e.name); });
    allAvailableExtensions = extensions; // keep global in sync

    // 3. Handle non-nav ext-conditional elements (quick-action cards etc.)
    document.querySelectorAll('.ext-conditional[data-ext]').forEach(el => {
        if (!el.classList.contains('nav-item') || !pool.contains(el)) {
            el.style.display = enabledSet.has(el.dataset.ext) ? '' : 'none';
        }
    });

    // 4. Collect ordered list of items to place in sidebar
    //    Each item: { extId, btn } — order preserved from pool DOM order first,
    //    then dynamic API extensions at the end
    const items = [];
    const seenExtIds = new Set(); // track extIds already added (some have multiple buttons e.g. video_editor)

    // 4a. Pool buttons (built-in/static) — in DOM order
    pool.querySelectorAll('.nav-item[data-ext]').forEach(btn => {
        const extId   = btn.dataset.ext;
        const isStatic = btn.dataset.extStatic === 'true';
        if (!isStatic && !enabledSet.has(extId)) return; // optional ext not installed
        items.push({ extId, btn });
        seenExtIds.add(extId);
    });

    // 4b. Dynamic external extensions from API (not in pool, not core)
    extensions.forEach(ext => {
        if (!ext.enabled) return;
        if (CORE_NAV_IDS.has(ext.name)) return;
        if (seenExtIds.has(ext.name)) return; // handled by pool already
        const reg = EXT_REGISTRY.find(r => r.id === ext.name);
        if (reg && (reg.type === 'core' || reg.type === 'static')) return;
        // Only show: external extensions (installed by user) that have a display_name
        // Skip internal/system extensions (webui, file_manager, dash.*, etc.)
        if (ext.extension_type !== 'external') return;
        if (!ext.display_name) return; // no display name = internal/unregistered, skip

        const tabId = 'ext-' + ext.name;
        let btn = pool.querySelector(`[data-tab="${tabId}"]`) ||
                  navZone.querySelector(`[data-tab="${tabId}"]`) ||
                  document.querySelector(`[data-tab="${tabId}"].nav-item:not([data-tab="ext-agents"]):not([data-tab="ext-browser"])`);

        if (!btn || btn.closest('#ext-btn-pool') === null && btn.closest('#ext-nav-zone') === null) {
            // Create new button
            btn = document.createElement('button');
            btn.className = 'nav-item';
            btn.dataset.tab = tabId;
            btn.dataset.ext = ext.name;
            const regInfo = EXT_REGISTRY.find(r => r.id === ext.name) || {};
            const iconHtml = renderExtIcon(ext.icon || regInfo.icon);
            const label = ext.display_name || regInfo.name || ext.name;
            btn.innerHTML = `<span class="nav-icon" style="display:flex;align-items:center;">${iconHtml}</span> <span class="nav-text">${esc(label)}</span>`;
            btn.addEventListener('click', () => navigateTo(tabId));
            pool.appendChild(btn); // add to pool so it can be moved
        }

        // Ensure iframe panel exists
        if (ext.page_url && !document.getElementById('tab-' + tabId)) {
            const panel = document.createElement('section');
            panel.className = 'tab-panel';
            panel.id = 'tab-' + tabId;
            if (ext.route_error) {
                // The extension object loaded (so it is in the sidebar) but its
                // routes did not mount — every URL would 404. Until now that
                // rendered as a bare {"detail":"Not Found"} in the iframe with
                // no hint. Show the recorded reason and the usual remedy.
                panel.innerHTML = `
                    <div style="max-width:720px;margin:40px auto;padding:22px 24px;border:1px solid var(--red);border-radius:12px;background:rgba(239,68,68,.08)">
                        <h3 style="margin:0 0 8px;color:var(--red)">⚠️ ${esc(ext.display_name || ext.name)} — ${esc(T('ext.route_error_title') || 'không nạp được API/trang')}</h3>
                        <p style="margin:0 0 10px;color:var(--text-muted);font-size:.9rem">${esc(T('ext.route_error_hint') || 'Extension đã được cài nhưng mã của nó lỗi khi nạp, nên mọi đường dẫn trả 404. Lý do hệ thống ghi nhận:')}</p>
                        <pre style="white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px 12px;font-size:.8rem;margin:0 0 12px">${esc(ext.route_error)}${ext.deps_error ? '\n' + esc(ext.deps_error) : ''}</pre>
                        <p style="margin:0;color:var(--text-muted);font-size:.86rem">${esc(T('ext.route_error_fix') || 'Thường do thiếu thư viện Python trên máy này. Trong thư mục TubeCLI, chạy:')}</p>
                        <pre style="background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px 12px;font-size:.8rem;margin:6px 0 0">pip install ${esc((ext.dependencies || []).join(' ') || '&lt;thư viện trong lỗi trên&gt;')}\ntubecli api restart</pre>
                    </div>`;
            } else {
                panel.innerHTML = `<div class="iframe-container"><iframe data-src="${ext.page_url}" class="ext-iframe"></iframe></div>`;
            }
            document.querySelector('.content').appendChild(panel);
        }

        items.push({ extId: ext.name, btn });
        seenExtIds.add(ext.name);
    });

    // 5. Build group containers (only for groups with ≥1 visible item)
    const extToGroup = {};
    groups.forEach(g => (g.extensions || []).forEach(id => { extToGroup[id] = g.id; }));

    const groupContainers = {};
    const orderedGroupIds = [];
    groups.forEach(g => {
        const hasItem = items.some(i => extToGroup[i.extId] === g.id);
        if (!hasItem) return;
        orderedGroupIds.push(g.id);

        const gDiv = document.createElement('div');
        gDiv.className = 'sidebar-group expanded';
        gDiv.dataset.groupId = g.id;
        gDiv.innerHTML = `
            <div class="sidebar-group-header" onclick="this.closest('.sidebar-group').classList.toggle('expanded')">
                <div class="sidebar-group-header-left">
                    <span style="display:flex;align-items:center;font-size:18px;">${renderGroupIcon(g.icon)}</span>
                    <span class="nav-text">${esc(g.name)}</span>
                </div>
                <span class="material-symbols-outlined sidebar-group-chevron">expand_more</span>
            </div>
            <div class="sidebar-group-items"></div>`;
        navZone.appendChild(gDiv);
        groupContainers[g.id] = gDiv.querySelector('.sidebar-group-items');
    });

    // 6. Place items: grouped → into group container, ungrouped → into navZone
    items.forEach(({ extId, btn }) => {
        const gId   = extToGroup[extId];
        const target = gId && groupContainers[gId] ? groupContainers[gId] : navZone;
        target.appendChild(btn);
    });

    // 7. Re-attach click handler for pool buttons that navigateTo
    pool.querySelectorAll('.nav-item[data-tab]').forEach(btn => {
        if (!btn._sidebarListenerAttached) {
            btn.addEventListener('click', () => navigateTo(btn.dataset.tab));
            btn._sidebarListenerAttached = true;
        }
    });
}


async function loadExtensions() {
    const extensionData = await apiGet('/api/v1/extensions');
    const extensions = extensionData?.extensions || [];
    const extensionMap = {};
    extensions.forEach(p => { extensionMap[p.name] = p; });
    const grid = document.getElementById('extensions-grid');

    // ── Update Banner ──
    let bannerHtml = '';
    const cachedUpdates = _extUpdateCache;
    if (cachedUpdates && cachedUpdates.length > 0) {
        bannerHtml = `<div style="background:linear-gradient(135deg,rgba(245,158,11,0.12),rgba(59,130,246,0.08));border:1px solid rgba(245,158,11,0.3);border-radius:14px;padding:16px 20px;margin-bottom:20px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
            <div style="display:flex;align-items:center;gap:12px">
                <span style="font-size:1.5rem">⬆️</span>
                <div>
                    <div style="font-weight:600;color:var(--text);font-size:0.95rem">${cachedUpdates.length} extension${cachedUpdates.length>1?'s':''} có bản cập nhật mới</div>
                    <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px">${cachedUpdates.map(u=>''+esc(u.display_name||u.name)+' (v'+esc(u.local_version)+' → v'+esc(u.market_version)+')').join(' · ')}</div>
                </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${cachedUpdates.map(u => '<button class="btn-sm btn-primary" onclick="event.stopPropagation();doExtensionUpdate(\''+esc(u.name)+'\',\''+esc(u.public_id)+'\',\''+esc(u.git_url||'')+'\',this)" style="padding:6px 14px;border-radius:8px;font-size:0.8rem">⬆️ '+esc(u.display_name||u.name)+'</button>').join('')}<button class="btn-sm" onclick="event.stopPropagation();dismissAllExtUpdates()" style="padding:5px 10px;border-radius:8px;font-size:0.72rem;background:rgba(239,68,68,0.08);border-color:rgba(239,68,68,0.25);color:var(--red)">🚫 Tắt</button>
            </div>
        </div>`;
    }

    // Render built-in/known extensions from EXT_REGISTRY
    let cards = EXT_REGISTRY.map(ext => {
        const extension = extensionMap[ext.id];
        const version = extension?.version || '-';
        const isEnabled = extension ? extension.enabled : true;
        const isExternal = extension?.extension_type === 'external';
        const displayType = isExternal ? 'external' : ext.type;
        const tagClass = displayType === 'core' ? 'green' : 'blue';
        const hasUpdate = cachedUpdates && cachedUpdates.find(u => (u.name||'').toLowerCase().replace(/ /g,'_') === (ext.id||'').toLowerCase().replace(/ /g,'_'));

        let footerHtml = `<span class="tag ${tagClass}">${displayType}</span>`;
        if (hasUpdate) {
            footerHtml += `<span class="tag" style="background:rgba(245,158,11,0.2);color:var(--orange);border:1px solid rgba(245,158,11,0.3)">⬆️ Update</span>`;
        }
        if (isExternal && extension) {
            footerHtml += `
                <button class="${isEnabled ? 'btn-disable' : 'btn-enable'}"
                    onclick="event.stopPropagation();toggleExternalExt('${esc(ext.id)}',${isEnabled})">
                    ${isEnabled ? 'Disable' : 'Enable'}
                </button>
                <button class="btn-uninstall"
                    onclick="event.stopPropagation();uninstallExternalExt('${esc(ext.id)}')">
                    Uninstall
                </button>`;
        }

        let updateBtnHtml = '';
        if (hasUpdate) {
            updateBtnHtml = `
            <div style="margin: 6px 0 10px 0;">
                <button class="btn-ext-update-inline"
                    onclick="event.stopPropagation(); doExtensionUpdate('${esc(ext.id)}', '${esc(hasUpdate.public_id || '')}', '${esc(hasUpdate.git_url || '')}', this)">
                    ⬆️ Cập nhật ngay
                </button>
            </div>`;
        }

        return `<div class="card ext-card" onclick="openExtDetail('${ext.id}')" style="${!isEnabled ? 'opacity:0.5' : ''}">
            <div class="card-icon">${renderExtIcon(ext.icon, 32)}</div>
            <h3>${esc(T(ext.name))}</h3>
            <p class="card-meta">v${esc(version)} · ${esc(displayType)}</p>
            ${updateBtnHtml}
            <p class="card-desc">${esc(T(ext.desc))}</p>
            <div class="card-footer" style="margin-top:10px;gap:8px">${footerHtml}</div>
        </div>`;
    }).join('');

    // Also render external extensions not in EXT_REGISTRY (installed from market/git)
    extensions.forEach(ext => {
        const inRegistry = EXT_REGISTRY.some(e => e.id === ext.name);
        if (!inRegistry && ext.extension_type === 'external') {
            const isEnabled = ext.enabled;
            const hasUpdate = cachedUpdates && cachedUpdates.find(u => (u.name||'').toLowerCase().replace(/ /g,'_') === (ext.name||'').toLowerCase().replace(/ /g,'_'));
            const updateTag = hasUpdate ? '<span class="tag" style="background:rgba(245,158,11,0.2);color:var(--orange);border:1px solid rgba(245,158,11,0.3)">⬆️ Update</span>' : '';
            
            let updateBtnHtml = '';
            if (hasUpdate) {
                updateBtnHtml = `
                <div style="margin: 6px 0 10px 0;">
                    <button class="btn-ext-update-inline"
                        onclick="event.stopPropagation(); doExtensionUpdate('${esc(ext.name)}', '${esc(hasUpdate.public_id || '')}', '${esc(hasUpdate.git_url || '')}', this)">
                        ⬆️ Cập nhật ngay
                    </button>
                </div>`;
            }

            cards += `<div class="card ext-card" onclick="openExternalExtDetail('${esc(ext.name)}')" style="${!isEnabled ? 'opacity:0.5' : ''}">
                <div class="card-icon">${renderExtIcon(ext.icon, 32)}</div>
                <h3>${esc(ext.display_name || ext.name)}</h3>
                <p class="card-meta">v${esc(ext.version || '-')} · external</p>
                ${updateBtnHtml}
                <p class="card-desc">${esc(ext.description || '')}</p>
                <div class="card-footer" style="margin-top:10px;gap:8px">
                    <span class="tag blue">external</span>
                    ${updateTag}
                    <button class="${isEnabled ? 'btn-disable' : 'btn-enable'}"
                        onclick="event.stopPropagation();toggleExternalExt('${esc(ext.name)}',${isEnabled})">
                        ${isEnabled ? 'Disable' : 'Enable'}
                    </button>
                    <button class="btn-uninstall"
                        onclick="event.stopPropagation();uninstallExternalExt('${esc(ext.name)}')">
                        Uninstall
                    </button>
                </div>
            </div>`;
        }
    });

    grid.innerHTML = bannerHtml + cards;
}

async function toggleExternalExt(name, isEnabled) {
    const action = isEnabled ? 'disable' : 'enable';
    await apiPost(`/api/v1/extensions/${encodeURIComponent(name)}/${action}`, {});
    loadExtensions();
}

async function uninstallExternalExt(name) {
    if (!confirm(`Uninstall extension "${name}"?`)) return;
    const r = await apiDelete(`/api/v1/extensions/${encodeURIComponent(name)}/uninstall`);
    if (r && r.status === 'success') { closeExtDetail(); loadExtensions(); }
    else alert('Failed: ' + (r?.message || r?.detail || '?'));
}

async function openExternalExtDetail(name) {
    stopBrowserStatusPoller();
    const overlay = document.getElementById('ext-detail-overlay');
    const title = document.getElementById('ext-detail-title');
    const body = document.getElementById('ext-detail-body');
    const isAlreadyOpen = !overlay.classList.contains('hidden') && title.dataset.currentExtId === name;
    if (isAlreadyOpen) return;
    title.dataset.currentExtId = name;

    if (window.location.hash !== '#/extensions/detail/' + name) {
        window.location.hash = '#/extensions/detail/' + name;
    }

    const urlContainer = document.getElementById('ext-detail-url-container');
    if (urlContainer) urlContainer.innerHTML = '';

    title.textContent = '📦 ' + name;
    body.innerHTML = `
        <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
            <div class="iframe-loader-spinner"></div>
            <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("chat.loading", "Loading...") : "Loading..."}</div>
        </div>
    `;
    overlay.classList.remove('hidden');

    const info = await apiGet(`/api/v1/extensions/${encodeURIComponent(name)}/info`);
    if (!info || info.error) { body.innerHTML = `<p class="text-muted">Failed to load extension info.</p>`; return; }

    const manifest = info.manifest || {};
    const isEnabled = info.enabled;
    const icon = manifest.icon || '📦';
    const apiPrefix = manifest.api_prefix || '';
    let iconHtmlExt = icon;
    if (icon && icon.length > 2) {
        iconHtmlExt = `<span class="material-symbols-outlined" style="font-size: 28px; vertical-align: bottom; margin-right: 4px;">${icon}</span>`;
    } else {
        iconHtmlExt = `<span style="font-size: 24px; vertical-align: bottom; margin-right: 4px;">${icon}</span>`;
    }
    title.innerHTML = iconHtmlExt + (manifest.display_name || manifest.name || name);

    const gitUrl = info.git_url || info.homepage || manifest.homepage || '';
    if (urlContainer && gitUrl) {
        urlContainer.innerHTML = `<a href="${esc(gitUrl)}" target="_blank" style="color:var(--cyan); text-decoration:none; display:flex; align-items:center; gap:4px;"><span class="material-symbols-outlined" style="font-size:16px;">link</span> ${esc(gitUrl)}</a>`;
    }

    // Determine if this extension has a download-like API
    const hasDownload = apiPrefix && (apiPrefix.includes('ytdl') || apiPrefix.includes('download'));

    // Build code examples based on api_prefix
    const baseUrl = API;
    const exampleUrl = hasDownload ? `${apiPrefix}/download` : `${apiPrefix}`;
    const exampleBody = hasDownload
        ? JSON.stringify({url: 'https://youtube.com/watch?v=dQw4w9WgXcQ', format: 'mp4', quality: '720p'}, null, 2)
        : JSON.stringify({}, null, 2);

    const examples = {
        curl: `curl -X POST "${baseUrl}${exampleUrl}" \\
  -H "Content-Type: application/json" \\
  -d '${exampleBody.replace(/\n/g,'\\n')}'`,
        python: `import requests

response = requests.post(
    "${baseUrl}${exampleUrl}",
    json=${exampleBody}
)
print(response.json())`,
        javascript: `const response = await fetch("${baseUrl}${exampleUrl}", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(${exampleBody})
});
const data = await response.json();
console.log(data);`,
    };

    body.innerHTML = `
    <!-- Header info row -->
    <div class="ext-info-grid" style="margin-bottom:20px">
        <div class="ext-info-card"><div class="info-value">${esc(info.version||'-')}</div><div class="info-label">Version</div></div>
        <div class="ext-info-card"><div class="info-value">${icon}</div><div class="info-label">external</div></div>
        <div class="ext-info-card"><div class="info-value">${info.has_nodes?'✅':'—'}</div><div class="info-label">Nodes</div></div>
        <div class="ext-info-card"><div class="info-value">${info.has_skill_md?'✅':'—'}</div><div class="info-label">Skill.md</div></div>
    </div>
    <p style="color:var(--text-muted);margin-bottom:20px">${esc(info.description||'')}</p>

    <!-- Tab Chips -->
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px" id="ext-tab-chips">
        ${hasDownload?`<button class="ext-chip active" style="pointer-events:none">📥 Download Mode</button>`:''}
        <button class="ext-chip" onclick="document.getElementById('ext-api-dialog').showModal()">⚡ API</button>
        ${info.has_skill_md?`<button class="ext-chip" onclick="document.getElementById('ext-skill-dialog').showModal()">📖 SKILL.md</button>`:''}
        <button class="ext-chip" onclick="document.getElementById('ext-info-dialog').showModal()">ℹ️ Info</button>
        ${hasDownload?`<button class="ext-chip" onclick="document.getElementById('ytdl-settings-dialog').showModal()">⚙️ Settings</button>`:''}
    </div>

    <!-- TAB: Download -->
    ${hasDownload?`<div id="ext-tab-download" class="ext-tab-panel">
        <div style="background:var(--bg3);border-radius:12px;padding:20px">
            <label style="display:block;margin-bottom:8px;font-weight:600;color:var(--cyan)">🔗 Video / Audio URLs (Multi-row)</label>
            <textarea id="ytdl-url" rows="4" placeholder="https://youtube.com/...\nhttps://tiktok.com/...\nNhập nhiều URL, mỗi link một dòng. Hệ thống tự xếp hàng chờ tải (tối đa 5 luồng cùng lúc)."
                style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem;margin-bottom:12px;font-family:inherit;resize:vertical"></textarea>

            <button class="btn-primary" id="ytdl-btn" onclick="runYtdlDownload()"
                style="width:100%;padding:14px;font-size:1rem;font-weight:700;border-radius:10px">
                📥 Start Download
            </button>

            <div id="ytdl-queue-container" style="margin-top:16px;display:flex;flex-direction:column;gap:10px"></div>
        </div>
    </div>`:''}

    <!-- Dialog: Settings -->
    ${hasDownload?`<dialog id="ytdl-settings-dialog" style="margin:auto;top:50%;left:50%;transform:translate(-50%,-50%);padding:0;border:none;border-radius:12px;background:transparent;max-width:500px;width:90%;color:var(--text)">
        <div style="background:var(--bg3);border-radius:12px;padding:20px;border:1px solid var(--border);box-shadow:var(--shadow-dialog)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <h3 style="margin:0;color:var(--text)">⚙️ Cấu hình Download</h3>
                <button onclick="document.getElementById('ytdl-settings-dialog').close()" style="background:none;border:none;color:var(--text);font-size:1.2rem;cursor:pointer">✕</button>
            </div>
            
            <label style="display:block;margin-bottom:8px;font-weight:600;color:var(--text)">🏷️ Filename Template</label>
            <input id="set-ytdl-filename" type="text" placeholder="%(title)s.%(ext)s" value="${localStorage.getItem('ytdl_filename')||'%(title)s.%(ext)s'}"
                style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem;margin-bottom:12px">
            <div style="font-size:0.8rem;color:var(--text-muted);margin-top:-8px;margin-bottom:16px">Biến hỗ trợ: %(title)s, %(ext)s, %(id)s, %(uploader)s, %(resolution)s...</div>

            <label style="display:block;margin-bottom:8px;font-weight:600;color:var(--text)">📁 Save Directory</label>
            <input id="set-ytdl-save-dir" type="text" placeholder="Để trống = Mặc định" value="${localStorage.getItem('ytdl_save_dir')||''}"
                style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem;margin-bottom:16px">

            <div style="display:flex;gap:12px;margin-bottom:16px;flex-wrap:wrap">
                <div style="flex:1;min-width:120px">
                    <label style="display:block;margin-bottom:6px;font-size:.8rem;color:var(--text-muted)">Format</label>
                    <select id="set-ytdl-format" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text)">
                        <option value="mp4" ${localStorage.getItem('ytdl_format')==='mp4'?'selected':''}>🎬 MP4 (Video)</option>
                        <option value="mp3" ${localStorage.getItem('ytdl_format')==='mp3'?'selected':''}>🎵 MP3 (Audio)</option>
                        <option value="webm" ${localStorage.getItem('ytdl_format')==='webm'?'selected':''}>🎞️ WebM</option>
                    </select>
                </div>
                <div style="flex:1;min-width:120px">
                    <label style="display:block;margin-bottom:6px;font-size:.8rem;color:var(--text-muted)">Quality</label>
                    <select id="set-ytdl-quality" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text)">
                        <option value="720p" ${(localStorage.getItem('ytdl_quality')||'720p')==='720p'?'selected':''}>720p (HD)</option>
                        <option value="1080p" ${localStorage.getItem('ytdl_quality')==='1080p'?'selected':''}>1080p (Full HD)</option>
                        <option value="480p" ${localStorage.getItem('ytdl_quality')==='480p'?'selected':''}>480p</option>
                        <option value="360p" ${localStorage.getItem('ytdl_quality')==='360p'?'selected':''}>360p</option>
                        <option value="best" ${localStorage.getItem('ytdl_quality')==='best'?'selected':''}>Best quality</option>
                    </select>
                </div>
            </div>

            <button class="btn-primary" onclick="window.saveYtdlSettings()"
                style="width:100%;padding:14px;font-size:1rem;font-weight:700;border-radius:10px;background:var(--cyan);color:#000">
                💾 Save Settings
            </button>
        </div>
    </dialog>`:''}

    <!-- Dialog: API Examples -->
    <dialog id="ext-api-dialog" style="margin:auto;top:50%;left:50%;transform:translate(-50%,-50%);padding:0;border:none;border-radius:12px;background:transparent;max-width:600px;width:90%;color:var(--text)">
        <div style="background:var(--bg3);border-radius:12px;padding:20px;border:1px solid var(--border);box-shadow:var(--shadow-dialog)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <h3 style="margin:0;color:var(--text)">⚡ API Examples</h3>
                <button onclick="document.getElementById('ext-api-dialog').close()" style="background:none;border:none;color:var(--text);font-size:1.2rem;cursor:pointer">✕</button>
            </div>
            <div style="display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap">
                <button class="ext-chip active" onclick="switchCodeLang('curl',this)">🖥️ cURL</button>
                <button class="ext-chip" onclick="switchCodeLang('python',this)">🐍 Python</button>
                <button class="ext-chip" onclick="switchCodeLang('javascript',this)">🌐 JavaScript</button>
            </div>
            <div style="position:relative">
                <button onclick="copyExtCode()" style="position:absolute;top:8px;right:8px;z-index:1;padding:4px 10px;font-size:.75rem;background:var(--bg);border:1px solid var(--border);border-radius:6px;color:var(--text);cursor:pointer">📋 Copy</button>
                <pre id="ext-code-block" style="background:var(--bg);padding:16px;border-radius:10px;font-size:.82rem;overflow:auto;max-height:50vh;white-space:pre;tab-size:2;color:var(--text)">${esc(examples.curl)}</pre>
            </div>
            ${apiPrefix?`<p style="margin-top:12px;font-size:.8rem;color:var(--text-muted)">API Base: <code>${esc(baseUrl)}${esc(apiPrefix)}</code></p>`:''}
        </div>
    </dialog>

    <!-- Dialog: SKILL.md -->
    ${info.has_skill_md&&info.skill_md_content?`<dialog id="ext-skill-dialog" style="margin:auto;top:50%;left:50%;transform:translate(-50%,-50%);padding:0;border:none;border-radius:12px;background:transparent;max-width:800px;width:95%;color:var(--text)">
        <div style="background:var(--bg3);border-radius:12px;padding:20px;border:1px solid var(--border);box-shadow:var(--shadow-dialog)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <h3 style="margin:0;color:var(--text)">📖 SKILL.md</h3>
                <button onclick="document.getElementById('ext-skill-dialog').close()" style="background:none;border:none;color:var(--text);font-size:1.2rem;cursor:pointer">✕</button>
            </div>
            <pre style="background:var(--bg);padding:16px;border-radius:10px;font-size:.82rem;overflow:auto;max-height:60vh;white-space:pre-wrap;color:var(--text)">${esc(info.skill_md_content)}</pre>
        </div>
    </dialog>`:''}

    <!-- Dialog: Info -->
    <dialog id="ext-info-dialog" style="margin:auto;top:50%;left:50%;transform:translate(-50%,-50%);padding:0;border:none;border-radius:12px;background:transparent;max-width:400px;width:90%;color:var(--text)">
        <div style="background:var(--bg3);border-radius:12px;padding:20px;border:1px solid var(--border);box-shadow:var(--shadow-dialog)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <h3 style="margin:0;color:var(--text)">ℹ️ Info</h3>
                <button onclick="document.getElementById('ext-info-dialog').close()" style="background:none;border:none;color:var(--text);font-size:1.2rem;cursor:pointer">✕</button>
            </div>
            ${info.author?`<p style="margin-bottom:8px"><strong>Author:</strong> ${esc(info.author)}</p>`:''}
            ${apiPrefix?`<p style="margin-bottom:8px"><strong>API Prefix:</strong> <code>${esc(apiPrefix)}</code></p>`:''}
            ${(info.nodes||[]).length>0?`<p style="margin-bottom:8px"><strong>Nodes:</strong> ${info.nodes.map(n=>`<span class="tag">${esc(n)}</span>`).join(' ')}</p>`:''}
            ${(manifest.dependencies||[]).length>0?`<p style="margin-bottom:8px"><strong>Dependencies:</strong> ${manifest.dependencies.map(d=>`<code>${esc(d)}</code>`).join(', ')}</p>`:''}
            ${manifest.homepage?`<p style="margin-bottom:8px"><strong>Homepage:</strong> <a href="${esc(manifest.homepage)}" target="_blank">${esc(manifest.homepage)}</a></p>`:''}
        </div>
    </dialog>

    <!-- Footer buttons -->
    <div style="margin-top:24px;padding-top:16px;border-top:1px solid var(--border);display:flex;gap:10px">
        <button class="btn-primary ${isEnabled?'btn-danger':''}" onclick="toggleExternalExt('${esc(name)}',${isEnabled});closeExtDetail();loadExtensions()">
            ${isEnabled?'⏸ Disable':'▶ Enable'}
        </button>
        <button class="btn-sm" style="background:var(--red)" onclick="uninstallExternalExt('${esc(name)}')">
            🗑 Uninstall
        </button>
    </div>`;

    // Store examples for switchCodeLang
    window._extExamples = examples;
}

function switchExtTab(tab) {
    document.querySelectorAll('.ext-tab-panel').forEach(p => p.style.display = 'none');
    const el = document.getElementById('ext-tab-' + tab);
    if (el) el.style.display = '';
    document.querySelectorAll('#ext-tab-chips .ext-chip').forEach(c => {
        c.classList.toggle('active', c.textContent.toLowerCase().includes(tab) || (tab==='api'&&c.textContent.includes('API')) || (tab==='skill'&&c.textContent.includes('SKILL')) || (tab==='info'&&c.textContent.includes('Info')));
    });
}

function switchCodeLang(lang, btn) {
    document.querySelectorAll('#ext-tab-api .ext-chip').forEach(c => c.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const pre = document.getElementById('ext-code-block');
    if (pre && window._extExamples) pre.textContent = window._extExamples[lang] || '';
}

function copyExtCode() {
    const text = document.getElementById('ext-code-block')?.textContent || '';
    navigator.clipboard.writeText(text).then(() => {
        const btn = document.querySelector('#ext-tab-api button[onclick="copyExtCode()"]');
        if (btn) { btn.textContent = '✅ Copied!'; setTimeout(() => btn.textContent='📋 Copy', 1500); }
    });
}

window._ytdlQueue = [];
window._ytdlActive = 0;
const YTDL_CONCURRENCY = 5;

window.saveYtdlSettings = function() {
    localStorage.setItem('ytdl_filename', document.getElementById('set-ytdl-filename').value.trim());
    localStorage.setItem('ytdl_save_dir', document.getElementById('set-ytdl-save-dir').value.trim());
    localStorage.setItem('ytdl_format', document.getElementById('set-ytdl-format').value);
    localStorage.setItem('ytdl_quality', document.getElementById('set-ytdl-quality').value);
    document.getElementById('ytdl-settings-dialog').close();
};

function runYtdlDownload() {
    const text = document.getElementById('ytdl-url')?.value?.trim();
    if (!text) { alert('Nhập URL vào!'); return; }
    
    const urls = text.split('\n').map(u => u.trim()).filter(u => u);
    const format = localStorage.getItem('ytdl_format') || 'mp4';
    const quality = localStorage.getItem('ytdl_quality') || '720p';
    const save_dir = localStorage.getItem('ytdl_save_dir') || '';
    const filename_template = localStorage.getItem('ytdl_filename') || '';
    const container = document.getElementById('ytdl-queue-container');
    
    for (const url of urls) {
        const uid = 'q_' + Math.random().toString(36).slice(2);
        container.innerHTML += `
            <div id="${uid}" style="padding:12px;border-radius:8px;background:var(--bg2);border:1px solid var(--border)">
                <div style="font-size:.85rem;color:var(--text);margin-bottom:6px;word-break:break-all">${esc(url)}</div>
                <div style="display:flex;align-items:center;margin-bottom:4px;gap:8px">
                    <div style="flex:1;height:6px;background:var(--bg);border-radius:3px;overflow:hidden">
                        <div id="prog-${uid}" style="height:100%;width:0%;background:linear-gradient(90deg,var(--cyan),var(--green));transition:width 0.3s"></div>
                    </div>
                    <div id="pct-${uid}" style="font-size:.8rem;color:var(--text-muted);width:35px;text-align:right">0%</div>
                </div>
                <div id="stat-${uid}" style="font-size:.75rem;color:var(--text-muted)">⏳ Queued...</div>
                <div id="res-${uid}" style="margin-top:6px;display:none;font-size:0.85rem"></div>
            </div>`;
        window._ytdlQueue.push({uid, url, format, quality, save_dir, filename_template});
    }
    document.getElementById('ytdl-url').value = '';
    processYtdlQueue();
}

async function processYtdlQueue() {
    while (window._ytdlActive < YTDL_CONCURRENCY && window._ytdlQueue.length > 0) {
        const task = window._ytdlQueue.shift();
        window._ytdlActive++;
        startYtdlTask(task).finally(() => {
            window._ytdlActive--;
            processYtdlQueue();
        });
    }
}

async function startYtdlTask(task) {
    const st = document.getElementById('stat-' + task.uid);
    if(st) { st.textContent = '🚀 Preparing...'; st.style.color = 'var(--cyan)'; }
    try {
        const r = await apiPost('/api/v1/ytdl/download_async', { 
            url: task.url, 
            format: task.format, 
            quality: task.quality,
            save_dir: task.save_dir
        });
        if (r && r.status === 'success' && r.task_id) {
            await pollYtdlTask(task.uid, r.task_id);
        } else {
            if(st) { st.textContent = '❌ Lỗi khởi tạo'; st.style.color = 'var(--red)'; }
        }
    } catch(e) {
        if(st) { st.textContent = '❌ Lỗi server'; st.style.color = 'var(--red)'; }
    }
}

async function pollYtdlTask(uid, taskId) {
    return new Promise(resolve => {
        const poll = setInterval(async () => {
            try {
                const r = await apiGet('/api/v1/ytdl/status/' + taskId);
                if (r && r.success && r.data) {
                    const d = r.data;
                    const prog = document.getElementById('prog-' + uid);
                    const pct = document.getElementById('pct-' + uid);
                    const stat = document.getElementById('stat-' + uid);
                    const res = document.getElementById('res-' + uid);
                    
                    if (prog) prog.style.width = d.progress + '%';
                    if (pct) pct.textContent = Math.round(d.progress) + '%';
                    
                    if (d.status === 'downloading') {
                        const dl = (d.downloaded/1024/1024).toFixed(1);
                        const tot = (d.total_size/1024/1024).toFixed(1);
                        const spd = (d.speed/1024/1024).toFixed(1);
                        if (d.progress >= 100) {
                            if (stat) stat.textContent = `⚙️ Đang xử lý/gộp file video và audio (có thể mất thời gian tuỳ độ dài)...`;
                            if (prog) prog.style.background = 'var(--cyan)';
                        } else {
                            if (stat) stat.textContent = `⬇️ Đang tải: ${dl}MB / ${tot}MB (${spd}MB/s)`;
                        }
                    } else if (d.status === 'done') {
                        clearInterval(poll);
                        if (prog) prog.style.background = 'var(--green)';
                        if (stat) { stat.textContent = '✅ Xong! (100%)'; stat.style.color = 'var(--green)'; }
                        if (res) {
                            res.style.display = 'block';
                            res.innerHTML = `
                                <div style="font-weight:600;margin-bottom:8px;color:var(--text)">${esc(d.filename)}</div>
                                <a href="/api/v1/ytdl/downloads/${encodeURIComponent(d.filename)}" download class="btn-sm" style="background:var(--green);color:#fff;text-decoration:none">⬇️ Save File</a>
                            `;
                        }
                        resolve();
                    } else if (d.status === 'error') {
                        clearInterval(poll);
                        if (prog) prog.style.background = 'var(--red)';
                        if (stat) { stat.textContent = '❌ ' + esc(d.error || 'Syntax'); stat.style.color = 'var(--red)'; }
                        resolve();
                    }
                }
            } catch(e) {}
        }, 800);
    });
}


// ═══ Extension Detail Overlay ═══
function openExtDetail(id) {
    // Extensions with dedicated sidebar tabs → navigate via hash route
    const hashRoutes = {
        'market': 'ext-market',
        'agents': 'ext-agents',
        'browser': 'ext-browser',
        'web_crawler': 'ext-web-crawler',
        'sheets_manager': 'ext-sheets',
        'calendar_manager': 'ext-calendar',
        'douyin_downloader': 'ext-douyin-downloader',
        'video_downloader': 'ext-video-downloader',
        'multi_agents': 'ext-teams',
        'story_engine': 'ext-story',
        'video_editor': 'ext-video-editor',
        'file_manager': 'ext-file-manager',
        'studio3d': 'ext-studio',
        'video_manager': 'ext-video-manager',
        'subtitle_extractor': 'ext-subtitle-extractor',
        'cloud_api': 'ext-cloud-keys',
        'workflows': 'ext-workflows',
    };
    if (hashRoutes[id]) { navigateTo(hashRoutes[id]); return; }

    const ext = EXT_REGISTRY.find(e => e.id === id);
    if (!ext) return;
    const overlay = document.getElementById('ext-detail-overlay');
    const title = document.getElementById('ext-detail-title');
    const body = document.getElementById('ext-detail-body');
    const isAlreadyOpen = !overlay.classList.contains('hidden') && title.dataset.currentExtId === id;
    if (isAlreadyOpen) return;
    title.dataset.currentExtId = id;

    if (window.location.hash !== '#/extensions/detail/' + id) {
        window.location.hash = '#/extensions/detail/' + id;
    }

    const urlContainer = document.getElementById('ext-detail-url-container');
    if (urlContainer) urlContainer.innerHTML = '';
    const tabExt = document.getElementById('tab-extensions');
    if (tabExt) tabExt.style.display = 'none';

    let iconHtml = ext.icon;
    if (ext.icon && ext.icon.length > 2) {
        iconHtml = `<span class="material-symbols-outlined" style="font-size: 28px; vertical-align: bottom; margin-right: 4px;">${ext.icon}</span>`;
    } else {
        iconHtml = `<span style="font-size: 24px; vertical-align: bottom; margin-right: 4px;">${ext.icon}</span>`;
    }
    title.innerHTML = iconHtml + (typeof window.T === 'function' ? T(ext.name) : ext.name);
    body.innerHTML = `
        <div class="iframe-loader" style="position:relative; min-height:400px; background:transparent;">
            <div class="iframe-loader-spinner"></div>
            <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("chat.loading", "Loading...") : "Loading..."}</div>
        </div>
    `;
    overlay.classList.remove('hidden');

    // Display URL if extension info is available in allAvailableExtensions
    const dbExt = (typeof allAvailableExtensions !== 'undefined' ? allAvailableExtensions : []).find(e => e.name === id);
    const gitUrl = dbExt?.git_url || dbExt?.homepage || '';
    if (urlContainer && gitUrl) {
        urlContainer.innerHTML = `<a href="${esc(gitUrl)}" target="_blank" style="color:var(--cyan); text-decoration:none; display:flex; align-items:center; gap:4px;"><span class="material-symbols-outlined" style="font-size:16px;">link</span> ${esc(gitUrl)}</a>`;
    }

    // Route to detail renderer
    stopBrowserStatusPoller();
    if (id === 'agents') renderAgentsExt(body);
    else if (id === 'browser') renderBrowserExt(body);
    else if (id === 'workflows') renderFullPageExt(body, 'Workflow Builder', 'Visual workflow automation.', '/workflow');
    else if (id === 'skills') renderSkillsExt(body);
    else if (id === 'cloud_api') renderCloudApiExt(body);
    else if (id === 'ollama') renderOllamaExt(body);
    else if (id === 'video_editor') renderFullPageExt(body, 'Video Editor', 'AI-powered Video Editor with Timeline & FFmpeg Processing.', '/video-editor');
}
function closeExtDetail(skipHashReset) { 
    document.getElementById('ext-detail-overlay').classList.add('hidden'); 
    const tabExt = document.getElementById('tab-extensions');
    if (tabExt) tabExt.style.display = '';
    const urlContainer = document.getElementById('ext-detail-url-container');
    if (urlContainer) urlContainer.innerHTML = '';
    const title = document.getElementById('ext-detail-title');
    if (title) delete title.dataset.currentExtId;
    
    if (!skipHashReset) {
        const hash = window.location.hash;
        if (hash.includes('/detail/') || hash === '#/skills' || hash === '#/ext-skills') {
            window.location.hash = '#/extensions';
        }
    }
}

function renderFullPageExt(el, name, desc, url) {
    el.innerHTML = `
        <div style="height:100%; min-height:80vh; overflow:hidden; position:relative; display:flex; flex-direction:column;">
            <div class="iframe-loader">
                <div class="iframe-loader-spinner"></div>
                <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? window.T("app.loading_ext") : "Initializing Extension..."}</div>
            </div>
            <iframe src="${window.themedSrc(url)}" style="flex:1; width:100%; border:none; opacity:0; transition:opacity 0.3s"></iframe>
        </div>
    `;
    const iframe = el.querySelector('iframe');
    const loader = el.querySelector('.iframe-loader');
    iframe.onload = () => {
        iframe.style.opacity = '1';
        if (loader) {
            loader.style.opacity = '0';
            setTimeout(() => { if (loader.parentNode) loader.parentNode.removeChild(loader); }, 300);
        }
        window.syncThemeToIframe(iframe);
    };
}

// ── Calendar Manager Ext ──
let _calCredId = '';

async function renderCalendarManagerExt(el) {
    el.innerHTML = `
        <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
            <div class="iframe-loader-spinner"></div>
            <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("cal.loading", "Loading Calendar Manager...") : "Loading Calendar Manager..."}</div>
        </div>
    `;

    // Step 1: Load credentials
    let creds = [];
    try {
        const credRes = await apiGet('/api/v1/calendar/credentials');
        creds = credRes?.credentials || [];
    } catch(e) {}

    // If we have creds and no selection yet, use the first one
    if (creds.length > 0 && !_calCredId) _calCredId = creds[0].id;

    // Step 2: Load data with selected cred_id
    let calendars = [], events = [], reminderSettings = {};
    if (_calCredId) {
        try {
            const [calRes, evRes, remRes] = await Promise.all([
                apiGet(`/api/v1/calendar/calendars?cred_id=${_calCredId}`).catch(() => ({calendars:[]})),
                apiGet(`/api/v1/calendar/events?cred_id=${_calCredId}`).catch(() => ({events:[]})),
                apiGet('/api/v1/calendar/reminders/settings').catch(() => ({})),
            ]);
            calendars = calRes?.calendars || [];
            events = evRes?.events || [];
            reminderSettings = remRes || {};
        } catch(e) {}
    }

    const hasAuth = creds.length > 0;

    let h = '';

    // ── Account Selector (top-right, like Sheets Manager) ──
    h += `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:24px;flex-wrap:wrap;gap:15px">
        <div style="display:flex;align-items:center;gap:12px">
            <div class="ext-info-card" style="min-width:80px;padding:12px;background:var(--bg3);border:1px solid var(--border);border-radius:12px;text-align:center"><div class="info-value" style="font-size:1.4rem;font-weight:700;color:var(--cyan)">${calendars.length}</div><div class="info-label" style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px">${T('cal.calendars', 'Calendars')}</div></div>
            <div class="ext-info-card" style="min-width:80px;padding:12px;background:var(--bg3);border:1px solid var(--border);border-radius:12px;text-align:center"><div class="info-value" style="font-size:1.4rem;font-weight:700;color:var(--green)">${events.length}</div><div class="info-label" style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px">${T('cal.events', 'Events')}</div></div>
            <div class="ext-info-card" style="min-width:80px;padding:12px;background:var(--bg3);border:1px solid var(--border);border-radius:12px;text-align:center"><div class="info-value" style="font-size:1.4rem;font-weight:700;color:var(--purple)">${reminderSettings.minutes_before || 15}m</div><div class="info-label" style="font-size:0.75rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px">${T('cal.reminder', 'Reminder')}</div></div>
        </div>
        <div style="display:flex;align-items:center;gap:12px">
            <div style="position:relative">
                <select id="cal-cred-select" onchange="onCalCredChange()"
                    style="appearance:none;padding:12px 36px 12px 16px;border:1px solid var(--border);border-radius:10px;background:var(--bg2);color:var(--text);font-size:.95rem;font-weight:500;min-width:220px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,0.1)">
                    ${creds.length === 0
                        ? '<option value="">⚠️ Chưa có tài khoản auth</option>'
                        : creds.map(c => `<option value="${esc(c.id)}" ${c.id === _calCredId ? 'selected' : ''}>${esc(c.name)}${c.email ? ' (' + esc(c.email) + ')' : ''}</option>`).join('')
                    }
                </select>
                <div style="position:absolute;right:14px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--text-muted)">▼</div>
            </div>
            <button class="btn-sm" style="padding:12px;border-radius:10px;background:var(--bg3);border:1px solid var(--border);transition:all 0.2s" onclick="renderCalendarManagerExt(document.getElementById('ext-detail-body'))" title="Refresh" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='var(--bg3)'">🔄</button>
        </div>
    </div>`;

    if (!hasAuth) {
        h += `<div style="background:linear-gradient(135deg,rgba(239,68,68,0.1),rgba(245,158,11,0.1));border:1px solid rgba(239,68,68,0.3);border-radius:16px;padding:32px;margin-bottom:24px;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,0.1)">
            <div style="font-size:56px;margin-bottom:16px;filter:drop-shadow(0 4px 8px rgba(0,0,0,0.2))">🔐</div>
            <h3 style="color:var(--text);margin-bottom:12px;font-size:1.4rem">${T('cal.no_auth_title', 'Chưa xác thực Google Calendar')}</h3>
            <p style="color:var(--text-muted);margin-bottom:24px;font-size:1rem;max-width:500px;margin-left:auto;margin-right:auto;line-height:1.5">${T('cal.no_auth_desc', 'Vào <strong>Auth Manager</strong> → Thêm Google OAuth credential với scope <code>calendar</code> → Authorize email của bạn để cấp quyền.')}</p>
        </div>`;
    }

    // Wrap in a 2-column grid layout for modern UI
    h += `<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(450px, 1fr));gap:24px;align-items:start">`;

    // ── LEFT COLUMN (Events & Reminders) ──
    h += `<div style="display:flex;flex-direction:column;gap:24px">`;

    // ── Events List ──
    h += `<div style="background:var(--bg3);border-radius:16px;padding:24px;border:1px solid var(--border);box-shadow:0 4px 12px rgba(0,0,0,0.05)">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;border-bottom:1px solid var(--line-faint);padding-bottom:12px">
            <h3 style="color:var(--cyan);margin:0;font-size:1.2rem;display:flex;align-items:center;gap:8px"><span style="font-size:1.4rem">📋</span> ${T('cal.upcoming_events', 'Sự kiện sắp tới')}</h3>
        </div>`;

    if (events.length === 0) {
        h += `<div style="text-align:center;padding:40px 20px;background:var(--bg);border-radius:12px;border:1px dashed var(--border)">
            <div style="font-size:2rem;margin-bottom:12px;opacity:0.5">📭</div>
            <p class="text-muted" style="margin:0">${T('cal.no_events_7_days', 'Không có sự kiện nào trong 7 ngày tới.')}</p>
            </div>`;
    } else {
        h += `<div style="display:flex;flex-direction:column;gap:12px;max-height:500px;overflow-y:auto;padding-right:8px" class="custom-scrollbar">`;
        events.forEach(ev => {
            let timeStr = ev.start || '';
            try {
                const dt = new Date(ev.start);
                timeStr = dt.toLocaleString('vi-VN', {weekday:'short', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit'});
            } catch(e) {}
            const hasRecurrence = ev.recurrence && ev.recurrence.length > 0;
            h += `<div style="display:flex;align-items:center;gap:16px;padding:16px;background:var(--bg2);border-radius:12px;border:1px solid var(--border);transition:transform 0.2s, box-shadow 0.2s" onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(0,0,0,0.1)'" onmouseout="this.style.transform='none';this.style.boxShadow='none'">
                <div style="font-size:1.8rem;background:var(--surface-ghost);padding:10px;border-radius:12px">${hasRecurrence ? '🔄' : '📅'}</div>
                <div style="flex:1;min-width:0">
                    <div style="font-weight:600;font-size:1.05rem;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:4px">${esc(ev.summary || '(No title)')}</div>
                    <div style="font-size:.85rem;color:var(--text-muted);display:flex;align-items:center;gap:6px">
                        <span style="display:inline-block;padding:2px 8px;background:var(--ink-ghost);border-radius:4px">${esc(timeStr)}</span>
                        ${ev.location ? `<span style="opacity:0.5">•</span> <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px" title="${esc(ev.location)}">📍 ${esc(ev.location)}</span>` : ''}
                    </div>
                </div>
                <button class="btn-sm btn-danger" onclick="calDeleteEvent('${esc(ev.id)}')" style="width:36px;height:36px;padding:0;border-radius:50%;display:flex;align-items:center;justify-content:center;opacity:0.7;transition:opacity 0.2s" onmouseover="this.style.opacity='1'" onmouseout="this.style.opacity='0.7'">✕</button>
            </div>`;
        });
        h += `</div>`;
    }
    h += `</div>`; // End Events

    // ── Reminder Settings ──
    h += `<div style="background:var(--bg3);border-radius:16px;padding:24px;border:1px solid var(--border);box-shadow:0 4px 12px rgba(0,0,0,0.05)">
        <h3 style="color:var(--yellow);margin-bottom:16px;font-size:1.2rem;display:flex;align-items:center;gap:8px"><span style="font-size:1.4rem">🔔</span> ${T('cal.telegram_settings', 'Cài đặt nhắc nhở Telegram')}</h3>
        <div style="display:flex;gap:16px;align-items:flex-end;background:var(--bg2);padding:16px;border-radius:12px;border:1px solid var(--border)">
            <div style="flex:1">
                <label style="display:block;margin-bottom:8px;font-size:.85rem;font-weight:600;color:var(--text-muted);text-transform:uppercase">${T('cal.remind_before_min', 'Nhắc trước (phút)')}</label>
                <div style="position:relative">
                    <input id="cal-reminder-min" type="number" value="${reminderSettings.minutes_before || 15}" min="1" max="1440"
                        style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:1.1rem;font-weight:600">
                    <span style="position:absolute;right:16px;top:50%;transform:translateY(-50%);color:var(--text-muted);pointer-events:none">phút</span>
                </div>
            </div>
            <button class="btn-primary" onclick="calSaveReminder()" style="padding:12px 24px;border-radius:8px;font-weight:600;display:flex;align-items:center;gap:8px;height:47px"><span>💾</span> ${T('cal.save_settings', 'Lưu cài đặt')}</button>
        </div>
    </div>`;

    h += `</div>`; // End Left Column


    // ── RIGHT COLUMN (Forms) ──
    h += `<div style="display:flex;flex-direction:column;gap:24px">`;

    // ── Quick Add ──
    h += `<div style="background:var(--bg3);border-radius:16px;padding:24px;border:1px solid var(--border);box-shadow:0 4px 12px rgba(0,0,0,0.05);position:relative;overflow:hidden">
        <div style="position:absolute;top:-10px;right:-10px;font-size:100px;opacity:0.02;pointer-events:none transform:rotate(15deg)">⚡</div>
        <h3 style="color:var(--cyan);margin-bottom:16px;font-size:1.2rem;display:flex;align-items:center;gap:8px;position:relative"><span style="font-size:1.4rem">⚡</span> ${T('cal.quick_add_title', 'Quick Add Event')}</h3>
        <p style="color:var(--text-muted);font-size:0.9rem;margin-bottom:16px;position:relative">${T('cal.quick_add_desc', 'Sử dụng ngôn ngữ tự nhiên để thêm sự kiện siêu tốc.')}</p>
        <div style="display:flex;flex-direction:column;gap:12px;position:relative">
            <input id="cal-quick-text" type="text" placeholder='${T('cal.quick_add_placeholder', 'Ví dụ: "Meeting chiều mai 2h", "Livestream tiktok mỗi 8h tối"')}'
                style="width:100%;padding:14px 16px;border:1px solid rgba(6,182,212,0.3);border-radius:10px;background:var(--bg);color:var(--text);font-size:1rem;transition:all 0.2s"
                onfocus="this.style.borderColor='var(--cyan)';this.style.boxShadow='0 0 0 2px rgba(6,182,212,0.1)'"
                onblur="this.style.borderColor='rgba(6,182,212,0.3)';this.style.boxShadow='none'"
                onkeydown="if(event.key==='Enter')calQuickAdd()">
            <button class="btn-primary" onclick="calQuickAdd()" style="padding:14px;border-radius:10px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:8px;background-image:linear-gradient(135deg, var(--cyan), #0284c7)"><span>✨</span> ${T('cal.quick_add_btn', 'Thêm thông minh')}</button>
        </div>
        <div id="cal-quick-result" style="margin-top:16px;display:none;padding:12px 16px;border-radius:8px;background:var(--bg);font-size:.95rem;font-weight:500;text-align:center"></div>
    </div>`;

    // ── Create Event Form ──
    h += `<div style="background:var(--bg3);border-radius:16px;padding:24px;border:1px solid var(--border);box-shadow:0 4px 12px rgba(0,0,0,0.05)">
        <h3 style="color:var(--purple);margin-bottom:20px;font-size:1.2rem;display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--line-faint);padding-bottom:12px"><span style="font-size:1.4rem">📝</span> ${T('cal.create_event_title', 'Tạo sự kiện chi tiết')}</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
            <div style="grid-column:span 2">
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.event_name', 'Tên sự kiện *')}</label>
                <input id="cal-summary" type="text" placeholder="${T('cal.event_name_placeholder', 'Livestream tối, Meeting kế hoạch...')}"
                    style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem">
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.start_time', 'Bắt đầu *')}</label>
                <input id="cal-start" type="datetime-local" style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem"
                       onfocus="this.showPicker && this.showPicker()">
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.end_time', 'Kết thúc')}</label>
                <input id="cal-end" type="datetime-local" style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem"
                       onfocus="this.showPicker && this.showPicker()">
            </div>
            <div style="grid-column:span 2">
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.description', 'Mô tả chi tiết')}</label>
                <textarea id="cal-desc" placeholder="${T('cal.desc_placeholder', 'Agenda buổi meeting, link zoom...')}" rows="3"
                    style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem;resize:vertical;font-family:inherit"></textarea>
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.recurring', 'Lặp lại (Recurring)')}</label>
                <div style="position:relative">
                    <select id="cal-recurrence" style="appearance:none;width:100%;padding:12px 36px 12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem;cursor:pointer">
                        <option value="">${T('cal.rec_none', 'Không lặp lại')}</option>
                        <option value="RRULE:FREQ=DAILY">${T('cal.rec_daily', '🔄 Hằng ngày')}</option>
                        <option value="RRULE:FREQ=WEEKLY">${T('cal.rec_weekly', '🔄 Hằng tuần')}</option>
                        <option value="RRULE:FREQ=MONTHLY">${T('cal.rec_monthly', '🔄 Hằng tháng')}</option>
                        <option value="RRULE:FREQ=DAILY;COUNT=30">${T('cal.rec_daily_30', '🔄 Hằng ngày (30 ngày)')}</option>
                        <option value="RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR">${T('cal.rec_weekly_246', '🔄 T2, T4, T6')}</option>
                    </select>
                    <div style="position:absolute;right:14px;top:50%;transform:translateY(-50%);pointer-events:none;color:var(--text-muted);font-size:0.8rem">▼</div>
                </div>
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-size:.85rem;font-weight:600;color:var(--text-muted)">${T('cal.location', 'Địa điểm / Nền tảng')}</label>
                <input id="cal-location" type="text" placeholder="${T('cal.location_placeholder', 'Google Meet, Tiktok...')}"
                    style="width:100%;padding:12px 16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.95rem">
            </div>
        </div>
        <button class="btn-primary" onclick="calCreateEvent()" style="margin-top:24px;width:100%;padding:14px;font-weight:600;font-size:1.05rem;border-radius:10px;display:flex;align-items:center;justify-content:center;gap:8px;background-image:linear-gradient(135deg, var(--purple), #be185d)"><span>📅</span> ${T('cal.save_event', 'Lưu sự kiện')}</button>
        <div id="cal-create-result" style="margin-top:16px;display:none;padding:12px 16px;border-radius:8px;background:var(--bg);font-size:.95rem;font-weight:500;text-align:center"></div>
    </div>`;

    h += `</div>`; // End Right Column

    h += `</div>`; // End Grid Wrapper

    el.innerHTML = h;
}

// Calendar Manager — credential change handler
function onCalCredChange() {
    _calCredId = document.getElementById('cal-cred-select')?.value || '';
    renderCalendarManagerExt(document.getElementById('ext-detail-body'));
}

// Calendar Manager JS actions
async function calQuickAdd() {
    const text = document.getElementById('cal-quick-text')?.value?.trim();
    if (!text) { alert('Nhập mô tả sự kiện!'); return; }
    const res = document.getElementById('cal-quick-result');
    res.style.display = 'block';
    res.innerHTML = '<span style="color:var(--cyan)">⏳ Đang thêm...</span>';
    const r = await apiPost('/api/v1/calendar/quick-add', {text, cred_id: _calCredId});
    if (r?.status === 'success') {
        res.innerHTML = `<span style="color:var(--green)">✅ ${esc(r.message || 'Đã thêm!')}</span>`;
        document.getElementById('cal-quick-text').value = '';
        setTimeout(() => renderCalendarManagerExt(document.getElementById('ext-detail-body')), 1500);
    } else {
        res.innerHTML = `<span style="color:var(--red)">❌ ${esc(r?.detail || r?.message || 'Lỗi')}</span>`;
    }
}

async function calCreateEvent() {
    const summary = document.getElementById('cal-summary')?.value?.trim();
    const start = document.getElementById('cal-start')?.value;
    const end = document.getElementById('cal-end')?.value;
    const desc = document.getElementById('cal-desc')?.value?.trim();
    const recurrence = document.getElementById('cal-recurrence')?.value;
    const location = document.getElementById('cal-location')?.value?.trim();
    if (!summary || !start) { alert('Cần nhập tên sự kiện và thời gian bắt đầu!'); return; }
    const res = document.getElementById('cal-create-result');
    res.style.display = 'block';
    res.innerHTML = '<span style="color:var(--cyan)">⏳ Đang tạo...</span>';
    const startISO = new Date(start).toISOString();
    const endISO = end ? new Date(end).toISOString() : '';
    const body = {
        summary, start: startISO, end: endISO, description: desc, location,
        recurrence: recurrence ? [recurrence] : [],
        cred_id: _calCredId,
    };
    const r = await apiPost('/api/v1/calendar/events', body);
    if (r?.status === 'success') {
        res.innerHTML = `<span style="color:var(--green)">✅ ${esc(r.message || 'Đã tạo!')}</span>`;
        setTimeout(() => renderCalendarManagerExt(document.getElementById('ext-detail-body')), 1500);
    } else {
        res.innerHTML = `<span style="color:var(--red)">❌ ${esc(r?.detail || r?.message || 'Lỗi')}</span>`;
    }
}

async function calDeleteEvent(eventId) {
    if (!confirm('Xóa sự kiện này?')) return;
    const r = await apiDelete(`/api/v1/calendar/events/${encodeURIComponent(eventId)}?cred_id=${_calCredId}`);
    if (r?.status === 'success') {
        renderCalendarManagerExt(document.getElementById('ext-detail-body'));
    } else {
        alert('Lỗi: ' + (r?.detail || r?.message || '?'));
    }
}

async function calSaveReminder() {
    const min = parseInt(document.getElementById('cal-reminder-min')?.value) || 15;
    const r = await apiPut('/api/v1/calendar/reminders/settings', {minutes_before: min, enabled: true});
    if (r?.status === 'success') {
        alert('✅ Đã lưu cài đặt nhắc nhở!');
    } else {
        alert('Lỗi: ' + (r?.message || '?'));
    }
}

// ── Agents Ext ──
async function renderAgentsExt(el) {
    if (!el) return;
    const isPoller = el.querySelector('.cards-grid') || el.querySelector('.text-muted');
    if (!isPoller) {
        el.innerHTML = `
            <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
                <div class="iframe-loader-spinner"></div>
                <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("chat.loading", "Loading...") : "Loading..."}</div>
            </div>
        `;
    }
    const data = await apiGet('/api/v1/agents');
    const agents = data?.agents || [];
    agents.sort((a, b) => {
        const dateA = a.created_at ? new Date(a.created_at) : 0;
        const dateB = b.created_at ? new Date(b.created_at) : 0;
        return dateB - dateA;
    });
    let h = `<div style="display:flex;gap:10px;margin-bottom:20px">
        <button class="btn-primary" style="background-image:linear-gradient(135deg,#a855f7,#ec4899)" onclick="showGenerateAgent()">${T('agents.generate_ai')}</button>
        <button class="btn-primary" onclick="showCreateAgent()">${T('agents.create')}</button>
    </div>`;
    if (agents.length === 0) h += `<p class="text-muted">${T('agents.no_agents')}</p>`;
    else h += '<div class="cards-grid">' + agents.map(a => `<div class="card" style="display:flex;flex-direction:column;padding:16px;"><div style="display:flex;gap:12px;align-items:flex-start;margin-bottom:12px;"><div class="card-icon" style="margin:0;width:42px;height:42px;border-radius:10px;background:var(--surface-ghost);display:flex;align-items:center;justify-content:center;flex-shrink:0;">${a.avatar_icon && a.avatar_icon !== 'SMART_TOY' && a.avatar_icon !== 'smart_toy' ? (!/^[a-zA-Z_0-9-]+$/.test(a.avatar_icon) ? '<span style="font-size:24px">' + esc(a.avatar_icon) + '</span>' : '<span class="material-symbols-outlined" style="font-size: 28px;">' + esc(a.avatar_icon.toLowerCase()) + '</span>') : '<span class="material-symbols-outlined" style="font-size: 28px;">smart_toy</span>'}</div><div style="flex:1;min-width:0;"><h3 style="margin:0 0 4px 0;font-size:1.05rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.name)}</h3><p class="card-meta" style="margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(a.model||'default')}</p></div></div><p class="card-desc" style="flex:1;margin:0 0 16px 0;line-height:1.4;">${esc(a.description||'')}</p><div class="card-footer" style="padding-top:12px;border-top:1px solid var(--border);"><span class="tag">${(a.allowed_skills||[]).length} ${T('agents.skills_count')}</span><div class="card-actions"><button class="btn-sm btn-primary" onclick="openChatAgent('${a.id}','${esc(a.name)}')">${T('agents.chat')}</button><button class="btn-sm" onclick="openEditAgent('${a.id}', this)">${T('agents.edit')}</button><button class="btn-sm btn-danger" onclick="deleteAgent('${a.id}');renderAgentsExt(getAgentsBody())">${T('agents.delete')}</button></div></div></div>`).join('') + '</div>';
    el.innerHTML = h;
}

// ── Browser Ext ──
// Chuỗi proxy để HIỆN (thẻ hồ sơ): che phần đăng nhập, giữ scheme + host:port để còn biết là proxy nào.
// User 26/10/2026 (ảnh thẻ bas-001): thẻ in nguyên «socks5://user:pass@host:port» — tràn khỏi thẻ và lộ
// mật khẩu proxy cho ai nhìn màn hình. Ba dạng hay gặp: scheme://user:pass@host:port, user:pass@host:port,
// và dạng nhà cung cấp host:port:user:pass. Dạng khác (không có đăng nhập) giữ nguyên.
function maskProxy(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const at = s.lastIndexOf('@');
    if (at > 0) {
        const m = s.slice(0, at).match(/^([a-z0-9+.-]+:\/\/)?/i);
        return (m && m[1] ? m[1] : '') + '•••@' + s.slice(at + 1);
    }
    const parts = s.replace(/^[a-z0-9+.-]+:\/\//i, '').split(':');
    if (parts.length >= 4 && /^\d+$/.test(parts[1])) {
        const scheme = (s.match(/^[a-z0-9+.-]+:\/\//i) || [''])[0];
        return scheme + parts[0] + ':' + parts[1] + ':•••';
    }
    return s;
}

function getBrowserBody() { return document.getElementById('browser-ext-body') || document.getElementById('ext-detail-body'); }
function getAgentsBody() { return document.getElementById('agents-ext-body') || document.getElementById('ext-detail-body'); }
let _browserStatusPoller = null;
let _lastRunningProfiles = '';
function startBrowserStatusPoller(el) {
    stopBrowserStatusPoller();
    _browserStatusPoller = setInterval(async () => {
        try {
            const status = await apiGet('/api/v1/browser/status');
            const running = (status?.instances||[]).filter(i => i.status === 'running').map(i => i.profile).sort().join(',');
            if (running !== _lastRunningProfiles) {
                _lastRunningProfiles = running;
                renderBrowserExt(el);
            }
        } catch(e) {}
    }, 5000);
}
function stopBrowserStatusPoller() {
    if (_browserStatusPoller) { clearInterval(_browserStatusPoller); _browserStatusPoller = null; }
}

async function renderBrowserExt(el) {
    if (!el) return;
    const isPoller = el.querySelector('.cards-grid') || el.querySelector('.text-muted');
    if (!isPoller) {
        el.innerHTML = `
            <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
                <div class="iframe-loader-spinner"></div>
                <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("chat.loading", "Loading...") : "Loading..."}</div>
            </div>
        `;
    }
    const data = await apiGet('/api/v1/browser/profiles');
    const profiles = data?.profiles || [];
    const status = await apiGet('/api/v1/browser/status');
    const runningInstances = (status?.instances||[]).filter(i => i.status === 'running');
    const runningProfiles = runningInstances.map(i => i.profile);
    _lastRunningProfiles = runningProfiles.slice().sort().join(',');
    startBrowserStatusPoller(el);
    // Hide controls that cannot do anything on this host. BAS is Windows-only, so
    // its fingerprint key is meaningless elsewhere; and a browser window cannot
    // appear on a headless server or inside a container, which left the launch
    // button spinning on "Initializing browser..." forever.
    const plat = data?.platform || {};
    const basAvailable = plat.bas_available !== false;
    const canOpenWindow = plat.can_open_window !== false;

    let h = `<div style="margin-bottom:16px;display:flex;gap:10px;flex-wrap:wrap"><button class="btn-primary" onclick="showCreateProfile()">${T('browser.new_profile')}</button><button class="btn-secondary" onclick="showBrowserEnginesModal()">${T('browser.engines', 'Browser Engines')}</button>`
        + `<button class="btn-secondary" onclick="showProxyPoolModal()" title="${T('browser.proxy_pool_hint')}">${T('browser.proxy_pool')}</button>`
        + (basAvailable ? `<button class="btn-secondary" onclick="showBrowserKeyManager()" style="background:linear-gradient(135deg,rgba(139,92,246,0.15),rgba(139,92,246,0.08));border-color:rgba(139,92,246,0.4);color:var(--violet-ink);" title="Cấu hình BAS Fingerprint API Key">🔑 BAS Key</button>` : '')
        + `</div>`;
    if (!canOpenWindow) {
        h += `<div class="status-bar" style="background:rgba(6,182,212,0.1);border-color:rgba(6,182,212,0.35)">${T('browser.remote_only', 'No display on this machine, so profiles open in Remote (browser tab) instead of a local window.')}</div>`;
    }
    if (runningInstances.length > 0) h += `<div class="status-bar"><span class="pulse-dot"></span> ${runningInstances.length} ${T('status.running')}</div>`;
    if (profiles.length === 0) h += `<p class="text-muted">${T('browser.no_profiles')}</p>`;
    else h += '<div class="cards-grid">' + profiles.map(p => {
        const isR = runningProfiles.includes(p.name);
        const hasGA = p.google_account && p.google_account.email;
        return `<div class="card" style="position:relative"><button class="btn-settings" onclick="showProfileSettings('${esc(p.name)}')" title="${T('browser.settings', 'Settings')}">⚙️</button><div class="card-icon">🌐</div><h3>${esc(p.name)} ${isR ? '<span class="pulse-dot" style="display:inline-block"></span>' : ''}</h3><p class="card-meta" data-card-proxy="1" title="${esc(p.proxy ? (p.proxy_kho ? p.proxy_kho + ' · ' : '') + maskProxy(p.proxy) : '')}" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%">${p.proxy_kho ? `<span style="color:var(--primary)">📦 ${esc(p.proxy_kho)}</span> · ` : ''}${esc(p.proxy ? maskProxy(p.proxy) : T('browser.no_proxy'))}</p><p class="card-desc">${p.has_fingerprint ? T('browser.fp_ok', '🧬 FP OK') : `<span style="color:var(--orange)">${T('browser.no_fp', '⚠️ No FP')}</span>`} ${p.has_cookies ? '🍪' : ''} ${hasGA ? '<span style="color:var(--green)">🔐 ' + esc(p.google_account.email) + '</span>' : ''}</p><div class="card-footer" style="flex-wrap:wrap;gap:8px"><span class="tag green">${esc((p.created_at||'').slice(0,10))}</span><div class="card-actions">${isR ? `<button class="btn-sm btn-danger" onclick="stopProfile('${esc(p.name)}',this)">⏹</button>` : (canOpenWindow ? `<button class="btn-sm" onclick="launchProfile('${esc(p.name)}',this)">▶</button>` : '')}<button class="btn-sm" onclick="openWSProfile('${esc(p.name)}')" title="Mở Browser Remote (Tab mới)" style="background:linear-gradient(135deg,#06b6d4,#3b82f6);color:#fff">🌐 Remote</button><button class="btn-danger" onclick="deleteProfile('${esc(p.name)}');setTimeout(()=>renderBrowserExt(getBrowserBody()),500)">✕</button></div></div></div>`;
    }).join('') + '</div>';
    el.innerHTML = h;
}

// ── Browser BAS Key Manager ──
function showBASKeyModal() { showBrowserKeyManager(); }

async function showBrowserKeyManager() {
    let basKey = '';
    try {
        const s = await apiGet('/api/v1/settings');
        basKey = s?.bas_fingerprint_key || s?.browser_service_keys?.bas || '';
    } catch(e) {}

    const existing = document.getElementById('modal-key-manager');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'modal-key-manager';
    modal.className = 'modal';
    modal.innerHTML = `
        <div class="modal-content" style="max-width:440px; padding:20px; border-radius:12px; background:var(--bg-content); border:1px solid var(--border); box-shadow:var(--shadow-menu)">
            <div class="modal-header" style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--border); padding-bottom:12px; margin-bottom:16px">
                <h3 style="margin:0; font-size:1.1rem; display:flex; align-items:center; gap:8px">
                    <span style="color:var(--violet-ink)">🔑</span> Cấu hình BAS Fingerprint Key
                </h3>
                <button class="btn-close" onclick="document.getElementById('modal-key-manager').remove()" style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:1.2rem; line-height:1">✕</button>
            </div>
            
            <div style="margin-bottom:18px">
                <label style="display:block; font-size:0.8rem; font-weight:600; color:var(--text-muted); margin-bottom:6px">BAS Fingerprint API Key</label>
                <div style="display:flex; gap:6px; align-items:center">
                    <input type="password" id="km-bas-key" value="${esc(basKey)}"
                        placeholder="Chưa cấu hình (dùng key mặc định)"
                        style="flex:1; font-family:'JetBrains Mono',monospace; font-size:0.85rem; padding:8px 12px; border-radius:6px; border:1px solid var(--border); background:var(--bg-input); color:var(--text-primary)">
                    <button onclick="const i=document.getElementById('km-bas-key'); i.type=i.type==='password'?'text':'password'; this.textContent=i.type==='password'?'👁':'🙈'"
                        style="background:none; border:1px solid var(--border); border-radius:6px; padding:7px 10px; cursor:pointer; color:var(--text-muted); font-size:0.85rem; height:34px; width:36px; display:flex; align-items:center; justify-content:center" title="Hiển thị/Ẩn key">👁</button>
                </div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-top:6px; line-height:1.4">
                    Nhập API Key từ <a href="https://fingerprints.bablosoft.com" target="_blank" style="color:var(--violet-ink); text-decoration:underline">fingerprints.bablosoft.com</a> để sử dụng key của riêng bạn. Nếu bỏ trống, hệ thống sẽ tự động dùng key mặc định.
                </div>
            </div>

            <div class="modal-actions" style="display:flex; justify-content:flex-end; gap:8px; border-top:1px solid var(--border); padding-top:12px; margin-top:16px">
                <button class="btn-secondary" onclick="document.getElementById('modal-key-manager').remove()" style="padding:6px 12px; font-size:0.85rem">Hủy</button>
                <button class="btn-primary" id="btn-save-km" onclick="saveBASKey()" style="background:linear-gradient(135deg,#8b5cf6,#6d28d9); border-color:#7c3aed; padding:6px 14px; font-size:0.85rem; font-weight:600">💾 Lưu cài đặt</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
}

async function saveBASKey() {
    const btn = document.getElementById('btn-save-km');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang lưu...'; }
    const keyVal = document.getElementById('km-bas-key').value.trim();
    try {
        const r = await apiPut('/api/v1/settings', {
            bas_fingerprint_key: keyVal,
            browser_service_keys: {
                bas: keyVal
            }
        });
        if (r && r.status === 'success') {
            document.getElementById('modal-key-manager')?.remove();
            
            // Đồng bộ với input trong trang settings nếu đang mở
            const settingsInput = document.getElementById('set-bas-key');
            if (settingsInput) settingsInput.value = keyVal;

            const toast = document.createElement('div');
            toast.textContent = '✅ Đã lưu cấu hình BAS Fingerprint Key!';
            toast.style.cssText = 'position:fixed;top:20px;right:20px;background:linear-gradient(135deg,#8b5cf6,#6d28d9);color:#fff;padding:12px 22px;border-radius:10px;z-index:99999;font-weight:700;font-size:0.95rem;box-shadow:0 4px 20px rgba(139,92,246,0.4);animation:fadeIn .3s';
            document.body.appendChild(toast);
            setTimeout(() => toast.remove(), 3000);
        } else {
            alert('❌ Lưu thất bại: ' + JSON.stringify(r));
            if (btn) { btn.disabled = false; btn.textContent = '💾 Lưu cài đặt'; }
        }
    } catch(e) {
        alert('❌ Lỗi: ' + e.message);
        if (btn) { btn.disabled = false; btn.textContent = '💾 Lưu cài đặt'; }
    }
}

// ── Kho Proxy ──
// Hồ sơ trình duyệt chỉ giữ MỘT chuỗi proxy, và bulk_set_proxy đặt cùng một
// proxy cho nhiều hồ sơ. Hộp thoại này quản lý kho: gán theo nguồn ("một cái từ
// Kho VN") và phát đều, thay vì gõ tay từng địa chỉ.
//
// Màu: chỉ dùng token có mặt ở CẢ khối tối lẫn hai khối sáng của style.css.
// --bg-content/--bg-input/--text-primary là bí danh trỏ về --bg2/--bg/--text nên
// an toàn; token nào chỉ định nghĩa trong :root tối thì hộp thoại sẽ vỡ ở theme
// sáng (xem tests/theme_sync_test.py).
let _pp = { khos: [], proxies: [], kho: '', selected: new Set(), profiles: [],
            panels: { 'pp-import': false, 'pp-assign': false },
            msg: { 'pp-import-result': '', 'pp-assign-result': '' } };

// Qua T() chứ không viết cứng: hộp thoại này chạy trong bảng điều khiển 9 thứ
// tiếng, và một nhãn tiếng Việt giữa giao diện tiếng Anh là lỗi thấy ngay.
const PP_BLOCKER_KEY = {
    PROXY_FORMAT_UNSUPPORTED: 'browser.pp_blocker_format',
    PROXY_SOCKS5_AUTH_UNSUPPORTED: 'browser.pp_blocker_socks_auth',
};

async function showProxyPoolModal() {
    document.getElementById('modal-proxy-pool')?.remove();
    const modal = document.createElement('div');
    modal.id = 'modal-proxy-pool';
    modal.className = 'modal';
    modal.innerHTML = `
        <div class="modal-content" style="max-width:980px;width:94vw;max-height:92vh;display:flex;flex-direction:column;padding:20px;border-radius:12px;background:var(--bg-content);border:1px solid var(--border);box-shadow:var(--shadow-menu)">
            <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--border);padding-bottom:12px;margin-bottom:14px;flex-shrink:0">
                <h3 style="margin:0;font-size:1.1rem">${T('browser.proxy_pool')}</h3>
                <button class="btn-close" onclick="document.getElementById('modal-proxy-pool').remove()" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:1.2rem;line-height:1">✕</button>
            </div>
            <!-- .modal chỉ căn giữa (position:fixed;display:flex), KHÔNG cuộn. Mở cả
                 hai bảng Nhập + Gán trên màn 1366×768 làm hộp thoại cao 955px: tiêu đề,
                 nút ✕ và ô chọn kho bị cắt lên trên, chân trang bị cắt xuống dưới, và
                 không cuộn tới được — chỉ còn Esc hoặc F5. Giữ đầu/chân cố định, cho
                 phần thân cuộn. -->
            <div id="pp-body" style="overflow:auto;flex:1;min-height:0"><p class="text-muted">${T('common.loading', 'Đang tải...')}</p></div>
        </div>`;
    document.body.appendChild(modal);
    // Esc đóng hộp thoại: các hộp khác trong app.js đều thiếu, và người dùng
    // quen Esc sẽ bấm Esc.
    modal._onKey = (e) => { if (e.key === 'Escape') { modal.remove(); document.removeEventListener('keydown', modal._onKey); } };
    document.addEventListener('keydown', modal._onKey);
    await loadProxyPool();
}

// ═══ Mật khẩu & TubeCLI Cloud (thẻ trong Settings) ═══
// User 29/10/2026: «bên tubecli setting … không có chỗ để đồng bộ pass với cloud». Cloud giữ mật khẩu
// dashboard để đăng nhập hộ (Flow Builder, Dashboard ↗); đổi trên máy mà cloud không biết là Flow báo
// «TubeCLI login failed». Trước chỉ app TubeCLI Connect báo được. Lõi: /api/v1/auth/cloud-link (máy có
// liên kết không, qua đâu — KHÔNG trả token) + /api/v1/auth/cloud-sync + /auth/password {sync_cloud}
// (core/cloud_link.py). Chèn bằng JS: index.html đang có thay đổi dở của phiên khác.
let _cloudLink = null;

async function mountCloudPasswordCard() {
    const grid = document.querySelector('#tab-settings .settings-grid');
    if (!grid || !grid.parentNode) return;
    let card = document.getElementById('cloud-pw-card');
    if (!card) {
        const inp = 'style="width:100%"';
        card = document.createElement('div');
        card.id = 'cloud-pw-card';
        card.className = 'settings-card full-width';
        card.style.marginBottom = '20px';
        card.innerHTML = `
            <div class="settings-card-header">
                <div class="settings-card-icon purple"><span class="material-symbols-outlined" style="font-size:18px">cloud_sync</span></div>
                <div><h3>${esc(T('cloudpw.title'))}</h3><small>${esc(T('cloudpw.desc'))}</small></div>
            </div>
            <div id="cloud-pw-status" style="margin:0 0 14px;font-size:.85rem;color:var(--text-muted);line-height:1.5"></div>
            <div id="cloud-key-row" style="display:none;margin:0 0 14px;font-size:.85rem;color:var(--text-muted);line-height:1.5"></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px">
                <div>
                    <div style="font-weight:600;margin-bottom:8px">${esc(T('cloudpw.change_title'))}</div>
                    <div class="settings-field"><label>${esc(T('cloudpw.current'))}</label><input type="password" id="cpw-current" autocomplete="current-password" ${inp}></div>
                    <div class="settings-field"><label>${esc(T('cloudpw.new'))}</label><input type="password" id="cpw-new" autocomplete="new-password" ${inp}></div>
                    <div class="settings-field"><label>${esc(T('cloudpw.confirm'))}</label><input type="password" id="cpw-confirm" autocomplete="new-password" ${inp}></div>
                    <label style="display:flex;gap:8px;align-items:center;font-size:.85rem;margin:6px 0 12px;cursor:pointer"><input type="checkbox" id="cpw-sync" checked style="width:auto"> ${esc(T('cloudpw.sync_too'))}</label>
                    <button class="btn-primary" id="cpw-change-btn" onclick="cloudPwChange(this)">${esc(T('cloudpw.change_btn'))}</button>
                </div>
                <div>
                    <div style="font-weight:600;margin-bottom:8px">${esc(T('cloudpw.sync_title'))}</div>
                    <div style="margin-bottom:10px;font-size:.8rem;color:var(--text-muted);line-height:1.45">${esc(T('cloudpw.sync_hint'))}</div>
                    <div class="settings-field"><label>${esc(T('cloudpw.current'))}</label><input type="password" id="cpw-sync-pw" autocomplete="current-password" ${inp}></div>
                    <button class="btn-secondary" id="cpw-sync-btn" onclick="cloudPwSync(this)">${esc(T('cloudpw.sync_btn'))}</button>
                </div>
            </div>
            <div id="cloud-pw-result" role="status" style="margin-top:14px;font-size:.88rem;line-height:1.5"></div>`;
        grid.parentNode.insertBefore(card, grid);
    }
    const st = document.getElementById('cloud-pw-status');
    const d = await apiGet('/api/v1/auth/cloud-link');
    _cloudLink = (d && !d.error && typeof d.linked === 'boolean') ? d : null;
    const syncBox = document.getElementById('cpw-sync');
    const syncBtn = document.getElementById('cpw-sync-btn');
    if (!_cloudLink) {
        st.textContent = T('cloudpw.status_unknown');
        return;
    }
    if (_cloudLink.linked) {
        const k = _cloudLink.source === 'vps' ? 'cloudpw.linked_vps' : (_cloudLink.source === 'env' ? 'cloudpw.linked_env' : 'cloudpw.linked_connect');
        st.innerHTML = `<span style="color:var(--green)">●</span> ${esc(T(k))}`;
        if (syncBox) syncBox.disabled = false;
        if (syncBtn) syncBtn.disabled = false;
    } else {
        st.innerHTML = `<span style="color:var(--orange)">●</span> ${esc(T(_cloudLink.source === 'unreadable' ? 'cloudpw.unreadable' : 'cloudpw.not_linked'))}`;
        if (syncBox) { syncBox.checked = false; syncBox.disabled = true; }
        if (syncBtn) syncBtn.disabled = true;
    }
    // KHOÁ CLOUD (13/11/2026, core/auth.py): máy ghép nối bằng khoá thì cloud KHÔNG dùng mật khẩu dashboard —
    // không có gì để đồng bộ (gửi mật khẩu lên chỉ làm cloud bỏ khoá, quay về kiểu cũ). Hiện trạng thái + nút thu hồi.
    const keyRow = document.getElementById('cloud-key-row');
    const ck = _cloudLink.cloud_key;
    if (keyRow && ck && ck.set) {
        const when = ck.created_at ? new Date(ck.created_at * 1000).toLocaleDateString() : '';
        keyRow.style.display = '';
        keyRow.innerHTML = `<span style="color:var(--green)">●</span> ${esc(T('cloudpw.key_on', { date: when }))}
            <button class="btn-secondary" style="margin-left:10px;padding:4px 10px;font-size:.8rem" onclick="cloudKeyRevoke(this)">${esc(T('cloudpw.key_revoke_btn'))}</button>`;
        if (syncBox) { syncBox.checked = false; syncBox.disabled = true; }
        if (syncBtn) syncBtn.disabled = true;
    } else if (keyRow) {
        keyRow.style.display = 'none';
    }
}

async function cloudKeyRevoke(btn) {
    if (!confirm(T('cloudpw.key_revoke_confirm'))) return;
    btn.disabled = true;
    try {
        const r = await apiPost('/api/v1/auth/cloud-key/revoke', {});
        cloudPwShow([r && r.ok ? { ok: true, text: T('cloudpw.key_revoked') }
                               : { ok: false, text: (r && (r.detail || r.error)) || T('cloudpw.r_error') }]);
        if (r && r.ok) mountCloudPasswordCard();
    } finally {
        btn.disabled = false;
    }
}

// Câu cho một kết quả đồng bộ của lõi ({ok, code, error}).
function cloudPwSyncText(r) {
    if (!r) return { ok: false, text: T('cloudpw.r_error') };
    if (r.code === 'cloud_key') return { ok: true, text: T('cloudpw.r_cloud_key') };
    const map = { synced: 'cloudpw.r_synced', not_linked: 'cloudpw.r_not_linked', token_unreadable: 'cloudpw.r_unreadable',
                  not_recognised: 'cloudpw.r_not_recognised', cloud_login_failed: 'cloudpw.r_login_failed' };
    if (r.ok) return { ok: true, text: T('cloudpw.r_synced') };
    if (map[r.code]) return { ok: false, text: T(map[r.code]) };
    const lead = r.code === 'cloud_unreachable' ? T('cloudpw.r_unreachable') : T('cloudpw.r_error');
    return { ok: false, text: lead + (r.error || '') };
}

function cloudPwShow(lines) {
    const el = document.getElementById('cloud-pw-result');
    if (!el) return;
    el.innerHTML = lines.map(l => `<div style="color:${l.ok ? 'var(--green)' : 'var(--red)'}">${l.ok ? '✓' : '✗'} ${esc(l.text)}</div>`).join('');
}

async function cloudPwChange(btn) {
    const cur = document.getElementById('cpw-current').value;
    const nw = document.getElementById('cpw-new').value;
    const cf = document.getElementById('cpw-confirm').value;
    const syncBox = document.getElementById('cpw-sync');
    if (!cur || !nw || !cf) return cloudPwShow([{ ok: false, text: T('cloudpw.fill') }]);
    if (nw !== cf) return cloudPwShow([{ ok: false, text: T('cloudpw.mismatch') }]);
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = T('cloudpw.working');
    try {
        const r = await apiPost('/api/v1/auth/password', { current_password: cur, new_password: nw,
            sync_cloud: !!(syncBox && syncBox.checked && !syncBox.disabled) });
        if (!r || !r.ok) {
            cloudPwShow([{ ok: false, text: (r && (r.detail || r.error)) || T('cloudpw.r_error') }]);
            return;
        }
        const lines = [{ ok: true, text: T('cloudpw.changed') }];
        if (r.cloud) lines.push(cloudPwSyncText(r.cloud));
        cloudPwShow(lines);
        ['cpw-current', 'cpw-new', 'cpw-confirm'].forEach(id => { const i = document.getElementById(id); if (i) i.value = ''; });
    } finally {
        btn.disabled = false; btn.textContent = label;
    }
}

async function cloudPwSync(btn) {
    const pw = document.getElementById('cpw-sync-pw').value;
    if (!pw) return cloudPwShow([{ ok: false, text: T('cloudpw.fill') }]);
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = T('cloudpw.working');
    try {
        const r = await apiPost('/api/v1/auth/cloud-sync', { password: pw });
        if (r && r.detail && r.ok === undefined) { cloudPwShow([{ ok: false, text: String(r.detail) }]); return; }
        cloudPwShow([cloudPwSyncText(r)]);
        if (r && r.ok) document.getElementById('cpw-sync-pw').value = '';
    } finally {
        btn.disabled = false; btn.textContent = label;
    }
}

// ═══ Proxy từ KHO cho MỘT hồ sơ ═══
// User 26/10/2026 (ảnh Profile Settings): «chưa có chỗ thêm nhóm proxy (pool proxy)». Kho có từ .73 (nút
// «Kho Proxy» trên thanh hồ sơ) nhưng hai form hồ sơ chỉ có ô gõ MỘT chuỗi. Nay ngay trên ô proxy có ô chọn
// nguồn (Nhập tay | Kho …) + nút mở Kho Proxy để tạo kho / nhập proxy; gắn kho thì lõi tự lấy proxy ít hồ sơ
// dùng nhất và đổi trước mỗi lần mở (proxy_pool.refresh_profile_proxy). Chèn bằng JS (không sửa index.html)
// để hai form dùng chung một bộ và lõi cũ thiếu /proxy-pool vẫn còn ô nhập tay như trước.
const _proxyKhos = {};   // prefix ('settings' | 'profile') → [{name, total, live}]

async function mountProxySource(prefix, current) {
    const input = document.getElementById(prefix + '-proxy');
    if (!input || !input.parentNode) return;
    let sel = document.getElementById(prefix + '-proxy-src');
    if (!sel) {
        const box = document.createElement('div');
        box.id = prefix + '-proxy-src-box';
        box.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px';
        box.innerHTML = `<select id="${prefix}-proxy-src" data-proxy-src="${prefix}" style="flex:1;min-width:240px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:.85rem"></select>`
            + `<button type="button" class="btn-secondary btn-sm" id="${prefix}-proxy-manage">${esc(T('browser.proxy_manage_pool'))}</button>`;
        input.parentNode.insertBefore(box, input);
        const hint = document.createElement('div');
        hint.id = prefix + '-proxy-src-hint';
        hint.style.cssText = 'font-size:.75rem;margin-top:6px;color:var(--text-muted)';
        input.parentNode.insertBefore(hint, input.nextSibling);
        const rot = document.createElement('div');
        rot.id = prefix + '-proxy-rot-row';
        rot.style.cssText = 'display:none;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;font-size:.8rem;color:var(--text-muted)';
        rot.innerHTML = `<span>${esc(T('browser.proxy_rotate_after'))}</span>`
            + `<input id="${prefix}-proxy-rotate" type="number" min="0" max="1440" step="5" value="0" style="width:90px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-input);color:var(--text)">`
            + `<span>${esc(T('browser.proxy_rotate_unit'))}</span>`;
        input.parentNode.insertBefore(rot, input.nextSibling);
        sel = document.getElementById(prefix + '-proxy-src');
        sel.onchange = () => syncProxySource(prefix);
        document.getElementById(prefix + '-proxy-manage').onclick = () => openPoolFromProfile(prefix);
    }
    // Chưa nạp xong danh sách kho thì proxySourceValue() trả null → lưu sớm KHÔNG gỡ kho đang gắn.
    delete sel.dataset.ready;
    if (current) {
        sel.dataset.want = current.kho || '';
        const r = document.getElementById(prefix + '-proxy-rotate');
        if (r) r.value = String(current.rotate || 0);
    }
    await fillProxySources(prefix);
}

async function fillProxySources(prefix) {
    const sel = document.getElementById(prefix + '-proxy-src');
    if (!sel) return;
    const want = sel.dataset.want != null ? sel.dataset.want : sel.value;
    const d = await apiGet('/api/v1/browser/proxy-pool');
    const khos = (d && Array.isArray(d.khos)) ? d.khos : [];
    _proxyKhos[prefix] = khos;
    let opts = `<option value="">${esc(T('browser.proxy_src_manual'))}</option>`
        + khos.map(k => `<option value="${esc(k.name)}">${esc(T('browser.proxy_src_kho', { name: k.name, live: k.live, total: k.total }))}</option>`).join('');
    if (want && !khos.some(k => k.name === want)) {
        opts += `<option value="${esc(want)}">${esc(want + ' ' + T('browser.proxy_kho_missing'))}</option>`;
    }
    sel.innerHTML = opts;
    sel.value = want || '';
    delete sel.dataset.want;
    // Lõi cũ không có /proxy-pool → chỉ còn «Nhập tay», ẩn cả hàng cho khỏi rối.
    const box = document.getElementById(prefix + '-proxy-src-box');
    if (box) box.style.display = (d && d.error && !khos.length) ? 'none' : 'flex';
    sel.dataset.ready = '1';
    syncProxySource(prefix);
}

function syncProxySource(prefix) {
    const sel = document.getElementById(prefix + '-proxy-src');
    const input = document.getElementById(prefix + '-proxy');
    const rot = document.getElementById(prefix + '-proxy-rot-row');
    const hint = document.getElementById(prefix + '-proxy-src-hint');
    if (!sel || !input) return;
    const kho = sel.value;
    if (!kho) {
        input.readOnly = false;
        input.style.opacity = '';
        input.placeholder = 'socks5://user:pass@host:port';
        if (rot) rot.style.display = 'none';
        if (hint) hint.textContent = '';
        return;
    }
    const k = (_proxyKhos[prefix] || []).find(x => x.name === kho);
    input.readOnly = true;
    input.style.opacity = '.65';
    input.placeholder = T('browser.proxy_from_pool_ph');
    if (rot) rot.style.display = 'flex';
    if (hint) {
        const empty = !k || !k.total;
        hint.style.color = empty ? 'var(--orange)' : 'var(--text-muted)';
        hint.textContent = empty ? T('browser.proxy_kho_empty', { name: kho }) : T('browser.proxy_kho_hint');
    }
}

// {kho, rotate} để gửi lên lõi; null = ô chọn chưa sẵn sàng (đang nạp / lõi cũ) → người gọi gửi như cũ.
function proxySourceValue(prefix) {
    const sel = document.getElementById(prefix + '-proxy-src');
    if (!sel || !sel.dataset.ready) return null;
    const box = document.getElementById(prefix + '-proxy-src-box');
    if (box && box.style.display === 'none') return null;
    const raw = parseInt(document.getElementById(prefix + '-proxy-rotate')?.value, 10);
    const rotate = Math.max(0, Math.min(1440, Number.isFinite(raw) ? raw : 0));
    return { kho: sel.value || '', rotate };
}

// Mở Kho Proxy ngay từ form hồ sơ; đóng hộp đó (✕ / Esc) thì nạp lại danh sách kho (kho vừa tạo, proxy vừa
// nhập hiện ngay) và — nếu ô proxy nhập tay đang trống — chọn sẵn kho vừa mở bên trong.
async function openPoolFromProfile(prefix) {
    const sel = document.getElementById(prefix + '-proxy-src');
    if (sel && sel.value) _pp.kho = sel.value;
    await showProxyPoolModal();
    const timer = setInterval(() => {
        if (document.getElementById('modal-proxy-pool')) return;
        clearInterval(timer);
        const s = document.getElementById(prefix + '-proxy-src');
        if (!s) return;
        // Đang nhập tay mà ô proxy CÒN TRỐNG mới tự chọn kho vừa mở; đã gõ proxy thì giữ nguyên lựa chọn.
        const typed = (document.getElementById(prefix + '-proxy')?.value || '').trim();
        s.dataset.want = s.value || (typed ? '' : (_pp.kho || ''));
        fillProxySources(prefix);
    }, 400);
}

async function loadProxyPool() {
    const d = await apiGet('/api/v1/browser/proxy-pool' + (_pp.kho ? `?kho=${encodeURIComponent(_pp.kho)}` : ''));
    if (!d || d.error) {
        const b = document.getElementById('pp-body');
        if (b) b.innerHTML = `<p style="color:var(--red)">${esc(d?.error || 'Không tải được kho')}</p>`;
        return;
    }
    _pp.khos = d.khos || [];
    _pp.proxies = d.proxies || [];
    if (!_pp.kho && _pp.khos.length) _pp.kho = _pp.khos[0].name;
    renderProxyPool();
}

function renderProxyPool() {
    const el = document.getElementById('pp-body');
    if (!el) return;
    const rows = _pp.proxies.filter(p => !_pp.kho || p.kho === _pp.kho);
    const kho = _pp.khos.find(k => k.name === _pp.kho) || { total: 0, live: 0 };

    el.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
        <!-- loadProxyPool() chứ KHÔNG phải renderProxyPool(): server lọc sẵn theo
             ?kho=, nên sau lần nhập/xoá/gán đầu tiên _pp.proxies chỉ còn proxy của
             kho đang mở. Lọc lại danh sách đã hẹp đó theo tên kho MỚI luôn ra rỗng —
             bảng báo "kho này chưa có proxy" trong khi nhãn ngay cạnh ghi (10/10),
             và đóng mở lại hộp thoại không cứu được vì _pp.kho vẫn giữ nguyên. -->
        <select id="pp-kho" onchange="_pp.kho=this.value;_pp.selected.clear();loadProxyPool()"
            style="padding:7px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)">
            ${_pp.khos.map(k => `<option value="${esc(k.name)}" ${k.name === _pp.kho ? 'selected' : ''}>${esc(k.name)} (${k.live}/${k.total})</option>`).join('')}
        </select>
        <button class="btn-sm" onclick="ppCreateKho()">${T('browser.pp_new_kho')}</button>
        <button class="btn-sm" onclick="ppRenameKho()">${T('browser.pp_rename_kho')}</button>
        <button class="btn-sm btn-danger" onclick="ppDeleteKho()">${T('browser.pp_delete_kho')}</button>
        <span style="flex:1"></span>
        <button class="btn-sm" onclick="ppTogglePanel('pp-import')">${T('browser.pp_import')}</button>
        <button class="btn-sm" onclick="ppTestAll(this)">${T('browser.pp_test_all')}</button>
        <button class="btn-sm" onclick="ppTogglePanel('pp-assign');ppLoadProfiles()">${T('browser.pp_assign')}</button>
        <button class="btn-sm btn-danger" onclick="ppDeleteSelected()">${T('browser.pp_delete_selected')}</button>
    </div>

    <div id="pp-import" style="display:${_pp.panels['pp-import'] ? 'block' : 'none'};background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px">
        <textarea id="pp-import-text" rows="5" placeholder="${esc(T('browser.pp_import_placeholder'))}"
            style="width:100%;box-sizing:border-box;font-family:'JetBrains Mono',monospace;font-size:0.8rem;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)"></textarea>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
            <label style="font-size:0.8rem;color:var(--text-muted)">${T('browser.pp_expiry')}</label>
            <input id="pp-import-expiry" type="date" style="padding:6px 8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)">
            <input id="pp-import-note" placeholder="${esc(T('browser.pp_note'))}" style="flex:1;min-width:140px;padding:6px 8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)">
            <button class="btn-primary btn-sm" onclick="ppImport(this)">${T('browser.pp_do_import')}</button>
        </div>
        <div id="pp-import-result" style="font-size:0.78rem;margin-top:8px"></div>
    </div>

    <div id="pp-assign" style="display:${_pp.panels['pp-assign'] ? 'block' : 'none'};background:var(--bg3);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px">
        <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:6px">${T('browser.pp_assign_hint')}</div>
        <select id="pp-assign-profiles" multiple size="6" style="width:100%;box-sizing:border-box;padding:6px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)"></select>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
            <label style="font-size:0.8rem;color:var(--text-muted)">${T('browser.pp_rotate_every')}</label>
            <input id="pp-rotate" type="number" min="0" step="5" value="0" style="width:80px;padding:6px 8px;border-radius:6px;border:1px solid var(--border);background:var(--bg-input);color:var(--text)">
            <span style="font-size:0.8rem;color:var(--text-muted)">${T('browser.pp_minutes_zero_off')}</span>
            <span style="flex:1"></span>
            <button class="btn-primary btn-sm" onclick="ppAssign(this)">${T('browser.pp_do_assign')}</button>
        </div>
        <div id="pp-assign-result" style="font-size:0.78rem;margin-top:8px"></div>
    </div>

    <div style="border:1px solid var(--border);border-radius:8px">
    <table class="data-table" style="width:100%;border-collapse:collapse">
        <thead><tr>
            <th style="width:34px"><input type="checkbox" onchange="ppSelectAll(this.checked)"></th>
            <th>${T('browser.pp_col_proxy')}</th>
            <th style="width:110px">${T('browser.pp_col_expiry')}</th>
            <th style="width:80px">${T('browser.pp_col_profiles')}</th>
            <th style="width:230px">${T('browser.pp_col_state')}</th>
            <th style="width:110px"></th>
        </tr></thead>
        <tbody>${rows.length ? rows.map(ppRow).join('') : `<tr><td colspan="6" style="padding:18px;text-align:center;color:var(--text-muted)">${T('browser.pp_empty')}</td></tr>`}</tbody>
    </table>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:0.78rem;color:var(--text-muted)">
        <span>${kho.live}/${kho.total} ${T('browser.pp_live_of_total')}</span>
        <span id="pp-relays"></span>
    </div>`;
    // Thông báo phải sống qua lần vẽ lại: loadProxyPool() dựng lại toàn bộ thân
    // hộp thoại, nên viết kết quả TRƯỚC khi tải lại là viết vào phần tử sắp bị
    // vứt đi — người dùng không bao giờ đọc được dòng nào hỏng.
    for (const [id, html] of Object.entries(_pp.msg)) {
        const box = document.getElementById(id);
        if (box && html) box.innerHTML = html;
    }
    // Bang "Gan cho ho so" dang mo thi phai nap lai danh sach: ve lai dung o
    // <select> moi va rong, nen sau khi gan xong nguoi dung thay mot o trong va
    // tuong mat het ho so.
    if (_pp.panels['pp-assign']) ppLoadProfiles();
    ppLoadRelays();
}

function ppRow(p) {
    const blocked = p.blocker ? (PP_BLOCKER_KEY[p.blocker] ? T(PP_BLOCKER_KEY[p.blocker]) : p.blocker) : '';
    // SOCKS5 có mật khẩu KHÔNG phải lỗi chết: relay cục bộ chạy được nó, và trên
    // máy phát triển 11/14 proxy thuộc đúng loại này. Tô đỏ nó là nói dối.
    const fatal = p.blocker === 'PROXY_FORMAT_UNSUPPORTED';
    let state = '';
    if (p.expired) state += `<span class="tag" style="background:rgba(239,68,68,.15);color:var(--red)">${T('browser.pp_expired')}</span> `;
    if (blocked) state += `<span class="tag" style="background:${fatal ? 'rgba(239,68,68,.15)' : 'rgba(245,158,11,.15)'};color:var(--${fatal ? 'red' : 'orange'})">${esc(blocked)}</span> `;
    if (p.last_ok === true) state += `<span class="tag" style="background:rgba(34,197,94,.15);color:var(--green)">${esc(p.last_ip || '')} ${esc(p.last_country || '')}</span>`;
    else if (p.last_ok === false) state += `<span class="tag" style="background:rgba(239,68,68,.15);color:var(--red)">${T('browser.pp_test_failed')}</span>`;
    // Chuoi tran khong ghi scheme thi kho doan http. Phai noi ra: doan sai thi
    // trinh duyet mo len voi proxy chet ma khong ai biet vi sao. Bam Kiem tra la
    // sua duoc.
    if (p.scheme_guessed) state += ` <span class="tag" style="background:rgba(6,182,212,.15);color:var(--cyan)">${T('browser.pp_scheme_guessed')}</span>`;
    if (!state.trim()) state = `<span style="color:var(--text-muted)">${T('browser.pp_untested')}</span>`;
    return `<tr>
        <td><input type="checkbox" ${_pp.selected.has(p.id) ? 'checked' : ''} onchange="ppSelect('${esc(p.id)}',this.checked)"></td>
        <td style="font-family:'JetBrains Mono',monospace;font-size:0.78rem;word-break:break-all">${esc(p.proxy_str)}</td>
        <td style="font-size:0.8rem">${esc(p.expiry_date || '—')}</td>
        <td style="font-size:0.8rem;text-align:center">${p.profiles}</td>
        <td>${state}</td>
        <td><button class="btn-sm" onclick="ppTest('${esc(p.id)}',this)">${T('browser.pp_test')}</button>
            <button class="btn-sm btn-danger" onclick="ppDelete('${esc(p.id)}')">✕</button></td>
    </tr>`;
}

function ppTogglePanel(id) {
    _pp.panels[id] = !_pp.panels[id];
    const el = document.getElementById(id);
    if (el) el.style.display = _pp.panels[id] ? 'block' : 'none';
}

function ppSelect(id, on) { on ? _pp.selected.add(id) : _pp.selected.delete(id); }
function ppSelectAll(on) {
    _pp.proxies.filter(p => !_pp.kho || p.kho === _pp.kho)
        .forEach(p => on ? _pp.selected.add(p.id) : _pp.selected.delete(p.id));
    renderProxyPool();
}

async function ppCreateKho() {
    const name = prompt(T('browser.pp_new_kho_prompt'));
    if (!name) return;
    const r = await apiPost('/api/v1/browser/proxy-pool/kho/create', { name });
    if (r?.success) { _pp.kho = name; await loadProxyPool(); }
    else alert(r?.error || 'Lỗi');
}

async function ppRenameKho() {
    if (!_pp.kho) return;
    const name = prompt(T('browser.pp_rename_kho_prompt'), _pp.kho);
    if (!name || name === _pp.kho) return;
    const r = await apiPost('/api/v1/browser/proxy-pool/kho/rename', { name: _pp.kho, new_name: name });
    if (r?.success) { _pp.kho = name; await loadProxyPool(); }
    else alert(r?.error || 'Lỗi');
}

async function ppDeleteKho() {
    if (!_pp.kho) return;
    // Hỏi RIÊNG chuyện xoá proxy bên trong: mặc định chuyển sang kho khác, vì
    // xoá nhầm một kho 200 proxy đã mua thì không có nút hoàn tác.
    if (!confirm(T('browser.pp_delete_kho_confirm', { name: _pp.kho }))) return;
    const alsoProxies = confirm(T('browser.pp_delete_kho_proxies'));
    const r = await apiPost('/api/v1/browser/proxy-pool/kho/delete', { name: _pp.kho, delete_proxies: alsoProxies });
    if (r?.success) { _pp.kho = ''; await loadProxyPool(); }
    else alert(r?.error || 'Lỗi');
}

async function ppImport(btn) {
    const text = document.getElementById('pp-import-text')?.value || '';
    if (!text.trim()) return;
    btn.disabled = true;
    const r = await apiPost('/api/v1/browser/proxy-pool/import', {
        kho: _pp.kho,
        text,
        expiry_date: document.getElementById('pp-import-expiry')?.value || '',
        note: document.getElementById('pp-import-note')?.value || '',
    });
    btn.disabled = false;
    // Trả lại NGUYÊN VĂN dòng hỏng: báo "3 dòng lỗi" mà không nói dòng nào thì
    // người dùng phải tự dò trong 200 dòng vừa dán.
    _pp.msg['pp-import-result'] = `<span style="color:var(--green)">+${r.added || 0}</span>`
        + (r.duplicate ? ` · <span style="color:var(--orange)">${r.duplicate} ${T('browser.pp_duplicate')}${ppDupWhere(r.duplicate_where)}</span>` : '')
        + (r.guessed ? ` · <span style="color:var(--cyan)">${r.guessed} ${T('browser.pp_guessed_n')}</span>` : '')
        // Danh sách dòng hỏng phải CUỘN trong khung của nó. Dán 200 dòng mà 25
        // dòng không đọc được thì khối đỏ cao hơn màn hình, và vì .modal căn
        // giữa bằng flex và KHÔNG cuộn (style.css:331), phần tràn lên trên
        // không cách nào với tới: tiêu đề, nút ✕, ô chọn kho và cả thanh công
        // cụ biến mất khỏi màn hình. Thông báo còn sống trong _pp.msg nên đóng
        // rồi mở lại hộp thoại vẫn hỏng y như cũ — chỉ tải lại trang mới thoát.
        + ((r.invalid || []).length ? `<div style="color:var(--red);margin-top:4px">${T('browser.pp_invalid_lines')} (${r.invalid.length})<div style="max-height:96px;overflow:auto;margin-top:2px">${r.invalid.map(x => esc(x)).join('<br>')}</div></div>` : '');
    if (r.added) document.getElementById('pp-import-text').value = '';
    await loadProxyPool();
}

// Tên các kho đang giữ những proxy bị bỏ qua, không lặp lại.
function ppDupWhere(where) {
    const khos = [...new Set((where || []).map(d => d.kho).filter(Boolean))];
    return khos.length ? ` (${khos.map(k => esc(k)).join(', ')})` : '';
}

async function ppTest(id, btn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = '…';
    const r = await apiPost('/api/v1/browser/proxy-pool/test', { id });
    btn.disabled = false; btn.textContent = old;
    if (!r?.ok) alert((r?.error) || 'Proxy không đi được');
    await loadProxyPool();
}

async function ppTestAll(btn) {
    const rows = _pp.proxies.filter(p => !_pp.kho || p.kho === _pp.kho);
    if (!rows.length) return;
    const old = btn.textContent;
    btn.disabled = true;
    // Tuần tự chứ không song song: mỗi lượt đo giữ một kết nối ra ngoài trong tối
    // đa 15 giây, và bắn 200 lượt cùng lúc là tự chặn chính mình.
    for (let i = 0; i < rows.length; i++) {
        btn.textContent = `${i + 1}/${rows.length}`;
        await apiPost('/api/v1/browser/proxy-pool/test', { id: rows[i].id });
    }
    btn.disabled = false; btn.textContent = old;
    await loadProxyPool();
}

async function ppDelete(id) {
    if (!confirm(T('browser.pp_delete_confirm'))) return;
    await apiPost('/api/v1/browser/proxy-pool/delete', { id });
    _pp.selected.delete(id);
    await loadProxyPool();
}

async function ppDeleteSelected() {
    // Chỉ xoá những dòng ĐANG hiện trên bảng. `_pp.selected` sống sót qua
    // ppCreateKho/ppDeleteKho — hai nút đó đổi _pp.kho mà KHÔNG xoá lựa chọn,
    // khác với ô chọn kho (nó có .clear()). Nên chọn 4 proxy ở Kho A rồi bấm
    // "Kho mới" cho ra một bảng RỖNG mà nút này vẫn hỏi "Xoá 4 proxy?" và xoá
    // thật 4 proxy ở cái kho người dùng không còn nhìn thấy — không có hoàn tác.
    const here = new Set(_pp.proxies.filter(p => !_pp.kho || p.kho === _pp.kho).map(p => p.id));
    const ids = [..._pp.selected].filter(id => here.has(id));
    if (!ids.length) return alert(T('browser.pp_pick_some'));
    if (!confirm(T('browser.pp_delete_n_confirm', { n: ids.length }))) return;
    await apiPost('/api/v1/browser/proxy-pool/delete', { ids });
    ids.forEach(id => _pp.selected.delete(id));
    await loadProxyPool();
}

async function ppLoadProfiles() {
    const sel = document.getElementById('pp-assign-profiles');
    if (!sel || sel.dataset.loaded) return;
    const d = await apiGet('/api/v1/browser/profiles');
    const list = d?.profiles || d || [];
    sel.innerHTML = (Array.isArray(list) ? list : []).map(p =>
        `<option value="${esc(p.name)}">${esc(p.name)}${p.proxy ? ` — ${esc(p.proxy)}` : ''}</option>`).join('');
    sel.dataset.loaded = '1';
}

async function ppAssign(btn) {
    const sel = document.getElementById('pp-assign-profiles');
    const profiles = [...(sel?.selectedOptions || [])].map(o => o.value);
    const out = document.getElementById('pp-assign-result');
    if (!profiles.length) { if (out) out.innerHTML = `<span style="color:var(--orange)">${T('browser.pp_pick_profiles')}</span>`; return; }
    btn.disabled = true;
    const r = await apiPost('/api/v1/browser/proxy-pool/assign', {
        profiles, kho: _pp.kho,
        rotate_minutes: parseInt(document.getElementById('pp-rotate')?.value || '0', 10) || 0,
    });
    btn.disabled = false;
    _pp.msg['pp-assign-result'] = r?.success
        ? `<span style="color:var(--green)">${r.count} ${T('browser.pp_assigned')}</span><div style="color:var(--text-muted);margin-top:4px">${(r.assigned || []).map(a => `${esc(a.profile)} → ${esc(a.proxy)}`).join('<br>')}</div>`
        : `<span style="color:var(--red)">${esc(r?.error || 'Error')}</span>`;
    if (out) out.innerHTML = _pp.msg['pp-assign-result'];
    if (r?.success) {
        if (sel) sel.dataset.loaded = '';
        await loadProxyPool();
        // Thẻ hồ sơ hiển thị proxy, nên nền phía sau phải vẽ lại mới đúng.
        const body = typeof getBrowserBody === 'function' ? getBrowserBody() : null;
        if (body) renderBrowserExt(body);
    }
}

async function ppLoadRelays() {
    const el = document.getElementById('pp-relays');
    if (!el) return;
    const d = await apiGet('/api/v1/browser/proxy-pool/relays');
    const relays = d?.relays || {};
    const names = Object.keys(relays);
    if (!names.length) { el.textContent = T('browser.pp_no_relay'); return; }
    el.textContent = names.map(n => `${n}: ${relays[n].upstream || '—'}${relays[n].rotating ? ' ⟳' : ''}`).join(' · ');
}

// ── Workflows Ext ──
async function renderWorkflowsExt(el) {
    el.innerHTML = `<div style="height:calc(100vh - 150px);border:1px solid var(--border);border-radius:8px;overflow:hidden"><iframe src="${window.themedSrc('/workflow?v=3')}" style="width:100%;height:100%;border:none" onload="window.syncThemeToIframe(this)"></iframe></div>`;
}

// ── Skills Ext ──
let _loadedSkills = []; // cache for modals

function categorizeSkill(skill) {
    const nodes = skill.workflow_data?.nodes || [];
    const nodeTypes = nodes.map(n => n.type);
    
    if (skill.skill_type === 'Markdown' || nodes.length === 0) 
        return { cat: 'markdown', label: T('skills.cat_markdown'), color: '#ec4899', ink: 'var(--pink)', icon: '📝' };
        
    if (skill.skill_type === 'Workflow Skill' || nodes.some(n => n.type === 'google_sheets' || n.type === 'google_auth'))
        return { cat: 'workflow', label: T('skills.cat_workflow'), color: '#a855f7', ink: 'var(--cat-workflow)', icon: '🔧' };
        
    if (nodeTypes.includes('browser_action'))
        return { cat: 'browser', label: T('skills.cat_browser'), color: '#22d3ee', ink: 'var(--cat-browser)', icon: '🌐' };
        
    if (nodeTypes.includes('api_request'))
        return { cat: 'api', label: T('skills.cat_api'), color: '#ef4444', ink: 'var(--red)', icon: '⚡' };
        
    if (nodeTypes.includes('ai_node'))
        return { cat: 'ai', label: T('skills.cat_ai'), color: '#22c55e', ink: 'var(--green)', icon: '🧠' };
        
    return { cat: 'general', label: T('skills.cat_general'), color: '#f59e0b', ink: 'var(--orange)', icon: '⚡' };
}

async function renderSkillsExt(el) {
    el.innerHTML = `
        <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
            <div class="iframe-loader-spinner"></div>
            <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("skills.loading", "Loading Skills...") : "Loading Skills..."}</div>
        </div>
    `;
    const data = await apiGet('/api/v1/skills');
    const skills = data?.skills || [];
    _loadedSkills = skills; // cache
    
    let html = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px; gap:16px;">
        <div style="position: relative; display: flex; align-items: center;">
            <span class="material-symbols-outlined" style="position: absolute; left: 12px; color: var(--text-muted); font-size: 20px;">search</span>
            <input type="text" id="skills-search-input" class="input" placeholder="${T('skills.search')}" oninput="filterSkillsList()" style="width:320px; padding:10px 12px 10px 40px; margin:0; border-radius: 20px; background: var(--bg2); border: 1px solid var(--border); box-shadow: 0 2px 5px rgba(0,0,0,0.05); transition: all 0.3s; font-size: 0.9rem;" onfocus="this.style.boxShadow='0 0 0 2px var(--accent)';" onblur="this.style.boxShadow='0 2px 5px rgba(0,0,0,0.05)';">
        </div>
        <button class="btn-primary" onclick="openCreateSkillModal()" style="display:flex; align-items:center; gap:6px; background-image:linear-gradient(135deg, var(--accent), #7c3aed); font-weight:600; padding:10px 18px; border-radius:8px;">
            <span class="material-symbols-outlined" style="font-size:20px;">add_circle</span> ${T('skills.btn_create_new').replace('add_circle ', '')}
        </button>
    </div>
    <div id="skills-list-container">
    `;
    
    if (skills.length === 0) { 
        html += `<p class="text-muted" style="padding: 20px 0;">${T('skills.no_skills')}</p></div>`; 
        el.innerHTML = html;
        return; 
    }
    
    html += '<div class="cards-grid" id="skills-cards-grid">';
    
    skills.forEach(s => {
        const cat = categorizeSkill(s);
        
        let actionsHtml = `<div style="display: flex; width: 100%; justify-content: space-between; align-items: center; padding-top: 4px;">`;
        actionsHtml += `<button class="btn-sm" style="background-color:#10b981; background-image:linear-gradient(135deg,#10b981,#22c55e); color:#fff; border-color:transparent; display: flex; align-items: center; gap: 4px; padding: 6px 14px; font-weight: 600; border-radius: 8px; box-shadow: 0 4px 6px rgba(16,185,129,0.2);" onclick="openRunSkillModal('${s.id}', '${esc(s.name)}')">${T('skills.btn_run_test')}</button>`;

        actionsHtml += `<div style="display: flex; gap: 6px; align-items: center;">`;
        actionsHtml += `<button class="btn-icon btn-sm" onclick="showSkillMarkdown('${s.id}')" title="${T('skills.title_view_md')}" style="padding:4px; border-radius:6px; min-width:32px; height:32px;"><span class="material-symbols-outlined" style="font-size: 18px;">visibility</span></button>`;
        actionsHtml += `<button class="btn-icon btn-sm" onclick="openEditSkillModal('${s.id}')" title="${T('skills.title_edit')}" style="padding:4px; border-radius:6px; min-width:32px; height:32px;"><span class="material-symbols-outlined" style="font-size: 18px;">edit</span></button>`;
        
        if (cat.cat === 'workflow' || cat.cat === 'browser' || cat.cat === 'general' || cat.cat === 'api' || cat.cat === 'ai') {
            actionsHtml += `<button class="btn-icon btn-sm" onclick="window.open(window.themedSrc('/workflow?skill_id=${s.id}'), '_blank')" title="${T('skills.title_edit_wf')}" style="padding:4px; border-radius:6px; min-width:32px; height:32px;"><span class="material-symbols-outlined" style="font-size: 18px;">account_tree</span></button>`;
        }
        
        actionsHtml += `<button class="btn-icon btn-sm btn-danger-icon" onclick="deleteSkill('${s.id}')" title="${T('skills.title_delete')}" style="padding:4px; border-radius:6px; min-width:32px; height:32px; color: var(--danger);"><span class="material-symbols-outlined" style="font-size: 18px;">delete</span></button>`;
        actionsHtml += `</div></div>`;

        const notRunnable = (s.is_runnable === false);
        const warnBadge = notRunnable
            ? `<span class="tag" title="Skill này chưa có workflow/logic để thực thi — AI agent sẽ không nhìn thấy nó. Bấm Edit để hoàn thiện." style="background:rgba(245,158,11,0.15); color:var(--orange); border:1px solid rgba(245,158,11,0.4); font-size:0.72rem; font-weight:600;">⚠ Chưa chạy được</span>`
            : '';
        html += `
        <div class="card skill-item-card" data-name="${esc(s.name.toLowerCase())}" data-desc="${esc((s.description||'').toLowerCase())}" style="display:flex; flex-direction:column;${notRunnable ? ' opacity:0.75; border-color:rgba(245,158,11,0.35);' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:12px;">
                <div class="card-icon" style="margin:0; width:40px; height:40px; border-radius:10px; font-size:1.2rem; background:var(--ink-ghost); box-shadow:0 4px 10px rgba(0,0,0,0.1); display:flex; align-items:center; justify-content:center;">${cat.icon}</div>
                <div style="display:flex; gap:6px; align-items:center;">${warnBadge}<span class="tag" style="background:${cat.color}20; color:${cat.ink || cat.color}; border:1px solid ${cat.color}40; font-size:0.75rem; font-weight:600;">${cat.label}</span></div>
            </div>
            <h3 style="margin-bottom:8px; font-size:1.05rem;">${esc(s.name)}</h3>
            <p class="card-desc" style="flex:1; margin-bottom:16px;">${esc(s.description||'')}</p>
            <div style="font-size:0.8rem; color:var(--text-muted); margin-bottom:12px; background:var(--bg2); padding:6px 10px; border-radius:6px; font-family:'JetBrains Mono', monospace; word-break:break-all;">
                <strong style="color:var(--text)">${T('skills.lbl_input_schema')}</strong> ${s.commands && s.commands.length > 0 ? "['" + esc(s.commands.join("', '")) + "']" : T('skills.val_text_prompt')}
            </div>
            <div class="card-footer" style="padding-top:12px; border-top:1px solid var(--border); display:flex; gap:6px; flex-wrap:wrap;">
                ${actionsHtml}
            </div>
        </div>`;
    });
    
    html += '</div></div>';
    el.innerHTML = html;
}

function filterSkillsList() {
    const q = document.getElementById('skills-search-input').value.trim().toLowerCase();
    document.querySelectorAll('#skills-cards-grid .skill-item-card').forEach(card => {
        const name = card.dataset.name || '';
        const desc = card.dataset.desc || '';
        if (name.includes(q) || desc.includes(q)) {
            card.style.display = 'flex';
        } else {
            card.style.display = 'none';
        }
    });
}

async function deleteSkill(skillId) {
    if (!confirm('Bạn có chắc chắn muốn xóa Skill này? Hành động này không thể hoàn tác.')) return;
    try {
        const res = await apiDelete(`/api/v1/skills/${skillId}`);
        if (res && res.status === 'deleted') {
            // Reload list
            const body = document.getElementById('ext-detail-body');
            renderSkillsExt(body);
        } else {
            alert('Lỗi xóa skill: ' + (res?.message || res?.error || 'Unknown error'));
        }
    } catch(e) {
        alert('Lỗi kết nối: ' + e.message);
    }
}

function switchSkillCreateTab(tabName) {
    const manualBtn = document.getElementById('btn-tab-skill-manual');
    const aiBtn = document.getElementById('btn-tab-skill-ai');
    const manualPane = document.getElementById('tab-skill-manual');
    const aiPane = document.getElementById('tab-skill-ai');
    
    if (tabName === 'manual') {
        manualBtn.classList.add('active');
        aiBtn.classList.remove('active');
        manualPane.classList.add('active');
        aiPane.classList.remove('active');
    } else {
        manualBtn.classList.remove('active');
        aiBtn.classList.add('active');
        manualPane.classList.remove('active');
        aiPane.classList.add('active');
    }
}

function toggleManualSkillFields() {
    const type = document.getElementById('skill-type-select').value;
    const markdownGroup = document.getElementById('group-skill-markdown');
    if (type === 'Markdown' || type === 'Extension Skill' || type === 'Extension') {
        markdownGroup.style.display = 'block';
    } else {
        markdownGroup.style.display = 'none';
    }
}

function openCreateSkillModal() {
    document.getElementById('skill-modal-title').innerHTML = T('skills.create.title', '✨ Tạo Skill Mới');
    document.getElementById('skill-edit-id').value = '';
    
    document.getElementById('skill-name-input').value = '';
    document.getElementById('skill-type-select').value = 'Markdown';
    document.getElementById('skill-desc-input').value = '';
    document.getElementById('skill-trigger-input').value = '';
    document.getElementById('skill-markdown-input').value = '';
    document.getElementById('skill-input-hint').value = '';
    document.getElementById('skill-when-to-use').value = '';
    document.getElementById('skill-examples-input').value = '';
    
    document.getElementById('skill-ai-prompt').value = '';
    document.getElementById('skill-ai-name').value = '';
    document.getElementById('skill-ai-desc').value = '';
    document.getElementById('skill-ai-trigger').value = '';
    document.getElementById('skill-ai-markdown').value = '';
    
    document.getElementById('skill-ai-preview-container').style.display = 'none';
    document.getElementById('skill-ai-loading').style.display = 'none';
    
    toggleManualSkillFields();
    switchSkillCreateTab('manual');
    loadSkillAIModels();
    
    openModal('modal-create-skill');
}

function openEditSkillModal(skillId) {
    const skill = _loadedSkills.find(s => s.id === skillId);
    if (!skill) return;
    
    document.getElementById('skill-modal-title').textContent = '✏️ Chỉnh sửa Skill';
    document.getElementById('skill-edit-id').value = skill.id;
    
    document.getElementById('skill-name-input').value = skill.name || '';
    document.getElementById('skill-type-select').value = skill.skill_type || 'Markdown';
    document.getElementById('skill-desc-input').value = skill.description || '';
    document.getElementById('skill-trigger-input').value = (skill.commands || []).join(', ');
    document.getElementById('skill-markdown-input').value = skill.workflow_data?.markdown || skill.workflow_data?.sop || skill.workflow_data?.markdown_content || '';
    document.getElementById('skill-input-hint').value = skill.input_hint || '';
    document.getElementById('skill-when-to-use').value = skill.when_to_use || '';
    document.getElementById('skill-examples-input').value = (skill.examples || []).join('\n');
    
    document.getElementById('skill-ai-prompt').value = '';
    document.getElementById('skill-ai-name').value = '';
    document.getElementById('skill-ai-desc').value = '';
    document.getElementById('skill-ai-trigger').value = '';
    document.getElementById('skill-ai-markdown').value = '';
    
    document.getElementById('skill-ai-preview-container').style.display = 'none';
    document.getElementById('skill-ai-loading').style.display = 'none';
    
    toggleManualSkillFields();
    switchSkillCreateTab('manual');
    loadSkillAIModels();
    
    openModal('modal-create-skill');
}

async function loadSkillAIModels() {
    const provider = document.getElementById('skill-ai-provider').value;
    const modelSel = document.getElementById('skill-ai-model');
    if (!modelSel) return;
    
    modelSel.innerHTML = '<option value="">⏳ Đang tải các model...</option>';
    
    try {
        if (provider === 'ollama') {
            const ollama = await apiGet('/api/v1/ollama/models');
            if (ollama && ollama.models && ollama.models.length > 0) {
                modelSel.innerHTML = ollama.models.map(m => `<option value="${esc(m.name || m)}">${esc(m.name || m)}</option>`).join('');
            } else {
                modelSel.innerHTML = '<option value="qwen:latest">qwen:latest (Mặc định)</option><option disabled>⚠️ Ollama chưa chạy</option>';
            }
        } else if (provider === '9router') {
            const nrStatus = await apiGet('/api/v1/cloud-api/9router/status');
            if (nrStatus?.running && nrStatus.models && nrStatus.models.length > 0) {
                modelSel.innerHTML = nrStatus.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
            } else {
                modelSel.innerHTML = '<option value="deepseek-chat">deepseek-chat (Mặc định)</option><option disabled>⚠️ 9Router chưa chạy</option>';
            }
        } else {
            const cloud = await apiGet('/api/v1/cloud-api/providers');
            if (cloud && cloud.providers) {
                const mappedProv = provider === 'chatgpt' ? 'openai' : provider;
                const match = cloud.providers.find(p => p.id === mappedProv);
                if (match && match.models && match.models.length > 0) {
                    modelSel.innerHTML = match.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
                } else {
                    const fallbacks = {
                        'gemini': ['gemini-2.0-flash', 'gemini-2.0-pro-exp', 'gemini-1.5-pro', 'gemini-1.5-flash'],
                        'chatgpt': ['gpt-4o-mini', 'gpt-4o', 'o1-mini', 'gpt-3.5-turbo'],
                        'claude': ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest'],
                        'deepseek': ['deepseek-v4-flash', 'deepseek-v4-pro'],
                        'grok': ['grok-2-1212', 'grok-beta']
                    };
                    const models = fallbacks[provider] || ['default'];
                    modelSel.innerHTML = models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
                }
            } else {
                const fallbacks = {
                    'gemini': ['gemini-2.0-flash', 'gemini-2.0-pro-exp', 'gemini-1.5-pro', 'gemini-1.5-flash'],
                    'chatgpt': ['gpt-4o-mini', 'gpt-4o', 'o1-mini', 'gpt-3.5-turbo'],
                    'claude': ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest', 'claude-3-opus-latest'],
                    'deepseek': ['deepseek-v4-flash', 'deepseek-v4-pro'],
                    'grok': ['grok-2-1212', 'grok-beta']
                };
                const models = fallbacks[provider] || ['default'];
                modelSel.innerHTML = models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
            }
        }
    } catch(e) {
        console.warn('Failed to fetch models for provider:', provider, e);
        modelSel.innerHTML = '<option value="">Chọn model...</option>';
    }
}

async function generateSkillWithAI() {
    const prompt = document.getElementById('skill-ai-prompt').value.trim();
    if (!prompt) {
        alert('Vui lòng nhập yêu cầu thiết kế Skill.');
        return;
    }
    
    const provider = document.getElementById('skill-ai-provider').value;
    const model = document.getElementById('skill-ai-model').value;
    
    const loadingDiv = document.getElementById('skill-ai-loading');
    const previewContainer = document.getElementById('skill-ai-preview-container');
    const generateBtn = document.getElementById('btn-generate-skill-ai');
    
    loadingDiv.style.display = 'block';
    previewContainer.style.display = 'none';
    generateBtn.disabled = true;
    
    try {
        const payload = {
            prompt: prompt,
            provider: provider,
            model: model,
            api_key: '__CLOUD_API__'
        };
        
        const res = await apiPost('/api/v1/skills/generate-ai', payload);
        
        if (res && res.status === 'success' && res.skill) {
            const skill = res.skill;
            
            document.getElementById('skill-ai-name').value = skill.name || '';
            document.getElementById('skill-ai-type').value = skill.skill_type || 'Markdown';
            document.getElementById('skill-ai-desc').value = skill.description || '';
            document.getElementById('skill-ai-trigger').value = (skill.commands || []).join(', ');
            
            const groupMd = document.getElementById('group-skill-ai-markdown');
            const groupWf = document.getElementById('group-skill-ai-workflow');
            
            window._generatedAISkillWorkflow = skill.workflow_data || {};
            
            if (skill.skill_type === 'Markdown') {
                groupMd.style.display = 'block';
                groupWf.style.display = 'none';
                document.getElementById('skill-ai-markdown').value = skill.workflow_data?.markdown || '';
            } else {
                groupMd.style.display = 'none';
                groupWf.style.display = 'block';
                const nodeCount = (skill.workflow_data?.nodes || []).length;
                const connCount = (skill.workflow_data?.connections || []).length;
                document.getElementById('skill-ai-workflow-summary').innerHTML = 
                    `Số lượng Node: <strong style="color:var(--cyan);">${nodeCount}</strong> | Số lượng Kết nối: <strong style="color:var(--cyan);">${connCount}</strong>.`;
            }
            
            previewContainer.style.display = 'block';
        } else {
            alert('Lỗi thiết kế Skill: ' + (res?.error || res?.message || 'Không có kết quả trả về. Vui lòng kiểm tra API Key/Ollama.'));
        }
    } catch(e) {
        alert('Lỗi kết nối: ' + e.message);
    } finally {
        loadingDiv.style.display = 'none';
        generateBtn.disabled = false;
    }
}

async function saveCreatedSkill() {
    const isManual = document.getElementById('btn-tab-skill-manual').classList.contains('active');
    
    let id, name, description, trigger, skill_type, workflow_data;
    
    if (isManual) {
        id = document.getElementById('skill-edit-id').value;
        name = document.getElementById('skill-name-input').value.trim();
        skill_type = document.getElementById('skill-type-select').value;
        description = document.getElementById('skill-desc-input').value.trim();
        trigger = document.getElementById('skill-trigger-input').value.trim();
        
        if (!name) {
            alert(T('skills.create.alert_no_name', 'Vui lòng nhập Tên Skill.'));
            return;
        }
        
        let baseWfData = {};
        if (id) {
            const existing = _loadedSkills.find(s => s.id === id);
            if (existing && existing.workflow_data) {
                baseWfData = { ...existing.workflow_data };
            }
        }
        
        if (skill_type === 'Markdown' || skill_type === 'Extension Skill' || skill_type === 'Extension') {
            const markdown = document.getElementById('skill-markdown-input').value;
            workflow_data = { ...baseWfData };
            if (skill_type === 'Markdown') {
                workflow_data.markdown = markdown;
            } else {
                workflow_data.sop = markdown;
            }
            workflow_data.nodes = workflow_data.nodes || [];
            workflow_data.connections = workflow_data.connections || [];
        } else {
            let existingNodes = baseWfData.nodes || [];
            let existingConns = baseWfData.connections || [];
            
            if (existingNodes.length === 0) {
                const OFFSET = 25000;
                existingNodes = [
                    {
                        id: "node_1",
                        type: "text_input",
                        label: "Input Prompt",
                        x: OFFSET + 100,
                        y: OFFSET + 150,
                        config: { text: "" }
                    },
                    {
                        id: "node_2",
                        type: "output",
                        label: "Output",
                        x: OFFSET + 450,
                        y: OFFSET + 150,
                        config: {}
                    }
                ];
                existingConns = [
                    {
                        from_node_id: "node_1",
                        from_port_id: "content",
                        to_node_id: "node_2",
                        to_port_id: "data"
                    }
                ];
            }
            
            workflow_data = {
                ...baseWfData,
                nodes: existingNodes,
                connections: existingConns
            };
        }
    } else {
        const previewContainer = document.getElementById('skill-ai-preview-container');
        if (previewContainer.style.display === 'none') {
            alert('Vui lòng thực hiện thiết kế Skill bằng AI trước khi lưu.');
            return;
        }
        
        id = '';
        name = document.getElementById('skill-ai-name').value.trim();
        skill_type = document.getElementById('skill-ai-type').value;
        description = document.getElementById('skill-ai-desc').value.trim();
        trigger = document.getElementById('skill-ai-trigger').value.trim();
        
        if (!name) {
            alert(T('skills.create.alert_no_name', 'Vui lòng nhập Tên Skill.'));
            return;
        }
        
        if (skill_type === 'Markdown') {
            const markdown = document.getElementById('skill-ai-markdown').value;
            workflow_data = {
                markdown: markdown,
                nodes: [],
                connections: []
            };
        } else {
            workflow_data = window._generatedAISkillWorkflow || { nodes: [], connections: [], markdown: '' };
        }
    }
    
    const payload = {
        name: name,
        description: description,
        skill_type: skill_type,
        trigger: trigger,
        workflow_data: workflow_data
    };

    // skill_format drives the execution path server-side
    if (skill_type === 'Markdown') payload.skill_format = 'markdown';

    // AI-agent contract fields (manual tab only)
    if (isManual) {
        payload.input_hint = document.getElementById('skill-input-hint').value.trim();
        payload.when_to_use = document.getElementById('skill-when-to-use').value.trim();
        payload.examples = document.getElementById('skill-examples-input').value
            .split('\n').map(s => s.trim()).filter(Boolean);
    }

    const saveBtn = document.getElementById('btn-save-created-skill');
    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ Đang lưu...';
    
    try {
        let res;
        if (id) {
            res = await apiPut(`/api/v1/skills/${id}`, payload);
        } else {
            res = await apiPost('/api/v1/skills', payload);
        }
        
        if (res && (res.status === 'created' || res.status === 'updated')) {
            closeModal('modal-create-skill');
            const body = document.getElementById('ext-detail-body');
            renderSkillsExt(body);
        } else {
            alert('Lỗi lưu skill: ' + (res?.message || res?.error || 'Unknown error'));
        }
    } catch(e) {
        alert('Lỗi kết nối: ' + e.message);
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = '💾 Lưu Skill';
    }
}

function showSkillMarkdown(skillId) {
    const skill = _loadedSkills.find(s => s.id === skillId);
    if (!skill) return;
    
    document.getElementById('skill-md-name').textContent = skill.name;
    const cat = categorizeSkill(skill);
    
    const nodes = (skill.workflow_data?.nodes || []).map(n => 
        `### Node: ${n.label || n.id} (type: ${n.type})\n\`\`\`json\n${JSON.stringify(n.config || {}, null, 2)}\n\`\`\``
    ).join('\n\n');
    
    const connections = (skill.workflow_data?.connections || []).map(c => 
        `- ${c.from_node_id}.${c.from_port_id} ➜ ${c.to_node_id}.${c.to_port_id}`
    ).join('\n');
    
    let md = `# Schema / Tool Definition\n\n`;
    md += `**Tool Name:** \`${skill.name.replace(/[^a-zA-Z0-9_-]/g, '_')}\`\n`;
    md += `**Description:** ${skill.description}\n`;
    md += `**Type:** ${cat.label}\n`;
    md += `**Trigger Keywords:** ${(skill.commands || []).join(', ') || 'N/A'}\n\n`;
    md += `--- \n\n## Cấu trúc logic (Internal Workflow)\n`;
    if (skill.workflow_data?.sop) {
        md += `\n### Hướng dẫn thao tác (SOP)\n${skill.workflow_data.sop}\n`;
        if (skill.workflow_data.extension) {
            md += `\n**Extension:** ${skill.workflow_data.extension} | **Action:** ${skill.workflow_data.action || 'N/A'}\n`;
        }
    }
    if (nodes) {
        md += `\n${nodes}\n\n### Chuyển giao dữ liệu (Connections)\n${connections}`;
    } else if (!skill.workflow_data?.sop) {
        md += `\n*Không có workflow định nghĩa (Skill tĩnh/Prompt-based).*`;
    }
    
    document.getElementById('skill-md-content').textContent = md;
    openModal('modal-skill-markdown');
}

function openRunSkillModal(skillId, skillName) {
    document.getElementById('skill-run-name').textContent = skillName;
    document.getElementById('skill-run-id').value = skillId;
    document.getElementById('skill-run-input').value = '';
    
    document.getElementById('skill-run-result-container').style.display = 'none';
    document.getElementById('btn-execute-skill').disabled = false;
    document.getElementById('btn-execute-skill').innerHTML = T('skills.run.btn_execute', '🚀 Thực thi');
    
    openModal('modal-skill-run');
}

async function executeSkillRun() {
    const btn = document.getElementById('btn-execute-skill');
    const skillId = document.getElementById('skill-run-id').value;
    const inputVal = document.getElementById('skill-run-input').value.trim();
    const resultBox = document.getElementById('skill-run-result');
    const resultContainer = document.getElementById('skill-run-result-container');
    
    btn.disabled = true;
    btn.textContent = '⏳ Đang xử lý Workflow...';
    resultContainer.style.display = 'block';
    resultBox.innerHTML = '<span style="color:var(--cyan)">Đang gửi request cho API Server...</span>';
    
    try {
        const res = await fetch(`${API}/api/v1/skills/${skillId}/run?input_text=${encodeURIComponent(inputVal)}`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'}
        });
        
        const data = await res.json();
        
        if (res.ok) {
            btn.textContent = '✅ Xong';
            resultBox.textContent = JSON.stringify(data, null, 2);
        } else {
            throw new Error(data.detail || data.error || 'Server error');
        }
    } catch(err) {
        btn.textContent = '❌ Lỗi';
        resultBox.innerHTML = `<span style="color:var(--red)">Lỗi khi gọi skill:\n${err.message}</span>`;
    }
    
    setTimeout(() => {
        btn.disabled = false;
        btn.innerHTML = T('skills.run.btn_execute_again', '🚀 Thực thi lại');
    }, 2000);
}

// ── Market Ext ──
function renderMarketExt(el) {
    el.innerHTML = `<div class="market-search"><input id="market-search" placeholder="Search skills, extensions..." oninput="searchMarket()"></div>
    <div id="market-list" class="cards-grid">
        <div class="card"><div class="card-icon">🎬</div><h3>YouTube Uploader</h3><p class="card-desc">Auto upload videos with SEO</p><div class="card-footer"><span class="tag">community</span><button class="btn-sm">Install</button></div></div>
        <div class="card"><div class="card-icon">📱</div><h3>TikTok Poster</h3><p class="card-desc">Auto post to TikTok</p><div class="card-footer"><span class="tag">community</span><button class="btn-sm">Install</button></div></div>
        <div class="card"><div class="card-icon">📧</div><h3>Email Sender</h3><p class="card-desc">Batch email with templates</p><div class="card-footer"><span class="tag">community</span><button class="btn-sm">Install</button></div></div>
        <div class="card"><div class="card-icon">🕷️</div><h3>Web Scraper</h3><p class="card-desc">Extract data with CSS selectors</p><div class="card-footer"><span class="tag">official</span><button class="btn-sm">Install</button></div></div>
    </div>`;
}

// ── Cloud API Ext ──
// Real provider marks, drawn inline as SVG (no CDN — the dashboard must work
// offline). Each is the provider's own recognisable shape in its brand colour,
// replacing the emoji set (✨🤖🧠…) that identified nobody.
const PROVIDER_LOGOS = {
    // Official Google Gemini twinkle (simple-icons, CC0) + brand gradient.
    gemini: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><defs><linearGradient id="lg-gem" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4285F4"/><stop offset="100%" stop-color="#9B72CB"/></linearGradient></defs><path fill="url(#lg-gem)" d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"/></svg>`,
    // Official OpenAI knot (simple-icons v11, before its trademark removal); currentColor so it reads on both themes.
    openai: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="currentColor" d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>`,
    // Official Claude mark (simple-icons, CC0), brand #D97757.
    claude: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="#D97757" d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>`,
    // Official DeepSeek whale (simple-icons, CC0), brand #5786FE.
    deepseek: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="#5786FE" d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45"/></svg>`,
    // xAI Grok: the slashed X.
    grok: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><g fill="currentColor"><polygon points="3,3 6.4,3 21,21 17.6,21"/><polygon points="21,3 17.6,3 13.2,8.5 14.9,10.6"/><polygon points="3,21 6.4,21 10.8,15.5 9.1,13.4"/></g></svg>`,
    // Official OpenRouter mark (simple-icons, CC0).
    openrouter: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="#94A3B8" d="M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z"/></svg>`,
    // EverAI's real icon (everai.vn/static/img/icon.png), inlined as a data URI so it works offline.
    everai: `<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IB2cksfwAAAAlwSFlzAAALEwAACxMBAJqcGAAACORJREFUeJzlWv1P1VUYv39AW1trbf2eUytTU3kV0yGhw+lUppnaSoZl0zRfKtOVL4XrFc1E3oIviCjmC0ja1d2hORVJSGxKDE0kg0UqISpcnet0P+fe8/Xcc8/3/XuRrWd7dsVw3c/neTmf85zH44myde9UnrquKB/COwsVb8sm5ULTeuUfeONqhcDrVxT/e2ZJ8RW49/WiEwfnFWVXzS2Kg0f7+7luAMxAA/Af3yj3W79WyO9fKCQAngSAU+fB1y1VyOlFxdSPLwi6d34xOTCniPCEZKXlP/6o8UmNB921o6S5PUchzJ2Ah5fN+o4UpReSnBmFJHtawW+fTSlYCyIGDBk88JulD4G7Df6rqfnUN6blk7WT8tpXpuRueS0p5+kBA7y/wH+Qmkf9neRc8tb47U2zEvOW9zsRAM8DfyTgJ2wnb4zLIbMTc0h6wrZf+oUEFvWePSW3Bwp4+IyEvIDndiMbxscUP/Y/BB/09KTCB1EhAeBxpPHAnYLHz3Ubqknd6gpSuaDMMXjmafFFZEKsstc1EtwEj88rhYdJV8Nl0tN2g/TeuU8df77kayb7369SCbACfn5KMY0+wMOTYxV3SHAVfCDSAGpk9YeaLEd+2zofyZxeroKHJ8WUOCOB1bwb4C9u9tJIm7XWxnZKgpnIv5exn7S19RBfVRPJmFNJUibsouBjx5SSkaPLyIjRZV/aIsGthoc6NxN50QBo6eQC3Ya3YdEBcr6+g/4+CN6x+xIlgYGHDx1VfntwzP5My9F3q9uj3u0YAClbThs2PPjJY1dJ1qe1auQZAUNG7aYOEgaNP/akafBuiRxE34m1tVynaa4HHvW+9O2jJG3S92GRZ+CZBwhoNkWCXt3z4BkBekddx+E6RwTAls2t0AXPnAfvrWknTS23SOrUqiD4uCrqhqUgRp8BRxrj+AJ4OIDhZyORg6PNqaHD64EX0x7OjtdV6xpU8IMSf9TPArHr82nPIsnObnyy6OspPBkB6PClKyrJ1sX7whwNDY6uzjtfAlrgxbSfPvcIWbSylgxL3PcQfNLRAAHHyTPJtVlSEvjoizUP5w2EmJG3MgLsnPNmwIt1Hxb5EPiga2QBi76s4ckIMKPttQhwC7zY7Y3AB6LPPEsafa1uD8BIe3wyGQtlZ3Sx0SPALfBmI6+CT22IzAIQoAUezS6i4QXAQ90Z3eq0CHAj7RPHlqtd3hL4KY1k8MwLZGhGa1xY+kfjSisjAE0UJEDpmXEoOzHyaz46RSp/aCXblMv0yJs8z2cJPPzZhVezVQJw4YnGfR5AnRqv8BB5aH0oP5CAbo+jDkRYAT9kfgt5fvG1E2r6Ox1daw0z3CKAr3mkPaIO3Y8swHG388A1S+Dhz715NVgGSP9oTXLcJIA1O5ztZxpu0r+fvfAkJYEKHovgwwiI1hhLRgD0fdaqI1Jfs8IX5tD4aHZ8p0fEEX1W//jZDvhh73YE+0DouSoqMzwZAWhsVkUO3+lVdWex5kXwcNoHQm91lsHjpocuD/eWn6MkiAoPYI0IsAKeHXVjp/loBqD24WkL6i2Df2HNDTL84+4rntBDpeXII5V5g74XFZ4RAXblLcDzBhKsgg8jwE7ai1MeRgAvcmQE4AhzqvBEAiq8NyyDH7HhFhm56U6vx27NixmAa6uo8GQEwDDDM+vo9GLNywiwDP7zO9Q9dhuejABR3qI3ODXa5YWGJyPADvgXt94lHrvdXiQA8ztR24MUJwbZTGWu0O21CLAKnhKArQw7Rx0GG7wh3cWLDcZZVsbhoqEEhqf4Io46AOat5Gi3LfCj8ns7VQKcihxkhGx0jaZn16jGF8APS/uZXGz1h/3eRqXTMvjRRb1kjNJb68EKih2RU739VNiXQKTxOiOKHPZwYdXOnu8i8dN+ihA5yZlNEVmVufkvy+BVArB/Y+eVFnO8iIhpDDBxpbVSCpjoysDjqEO0RYtf1mYZPDzuSF+2B8tHIng4znW9h0q4CArpzoaY4jmfPrOS1J3p0CXi75v3qKgZ/nKNFDyiL6Z/TfM9W+BjKvpIzJ6+6ZQAMfKob3xRpLneAFM85vBvcKnREjm4y+Mej0sMygKA8YmI44JDz3wdbS+LPtLfFviAJ5zwP0FnAugDfNrzBOgNMBFtMaJohma0PS418anV1OkxZ3Cxmbm8JeL/hWywCz7uUF+jOhFCH+BrHp+ocRZ9vRmeTOzsKjjrzvQ2BF6W+nz0rYKPre4L1j8zlIGTtRSksmgQRiBA71bnBHxpvd82eEqAt2+iSgCWDrGEaHctBUedrLmh6aH52RldQ9khwjJy0fheWn9dF/ylzgf096TgA+mv1j8zbGCK4PE+jz6AlDZ6pcWISvZl0eTw31DrZsEj6lB7MlKRDUbgARrgkSUi+PgaP0k46V8S8TKELMAGJh95XsuDBKNJDkZY6OgyAzms02OgQSVuCDzU3bhXz5HZn/xJTwito9JM5PXSPgS+KyL6jACsn/Jpj8dK9mVwvJmZ5OCdHoNKPeOPPzg7EvUMet8peDian5QAGLYtsX7K1zwuNOIbvZkxFq6xdiSwaEh5J92eB59wyv+rJnhmWDR065UWZz1G1lploWdoYhA+ds95Ebxm7cuyALu3WuCh5uYc7KD3dDMDTNbwUPu43WGmL0t3/B2ijVTn1Z1r4M1EnycBu7dakcfrDOb1dkUOVJ1oaIDsRmdb22tHXt74jEoBIsfu6FrvqDMiwHXwZlJfNCwXgoRovM/rEeAmeMOub4YErJu6tpnBXWxkBLgNPrHOv9c2eJEEp2nPz+31CBhQ4EUS3AAPB1jRXsntGZjgeRKweIy1UyfgMbzUI8Bpw3NU82ZIwLYlI8HuK60WAW50+6iB5w0bVnTTyuYTtRYB/SJy3CQB2RBcObP2Pq9HgGVt319R1yMitH7abPaJGrc6aH3IXzj+PPHbu5autFGtdasWKgmVCDMPlSABoJmbGmNhkhOK+IABLxqIwPIR9m+wguJU3gI0oo0Z3oAFrWcggycEWxlwLCeID5V4qoIDMB4t+gPwf6sqESvhZ/EvAAAAAElFTkSuQmCC" width="34" height="34" alt="" style="border-radius:7px">`,
    // 9Router: the hub glyph on the brand-gradient tile, as its own site renders it — self-contained SVG, no icon font needed.
    '9router': `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><defs><linearGradient id="lg-9r" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7C3AED"/><stop offset="100%" stop-color="#3B82F6"/></linearGradient></defs><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="url(#lg-9r)"/><g stroke="#fff" stroke-width="1.6"><line x1="12" y1="12.2" x2="7.6" y2="7.4"/><line x1="12" y1="12.2" x2="16.4" y2="7.4"/><line x1="12" y1="12.2" x2="12" y2="17.4"/></g><g fill="#fff"><circle cx="12" cy="12.2" r="2.5"/><circle cx="7.2" cy="6.8" r="1.9"/><circle cx="16.8" cy="6.8" r="1.9"/><circle cx="12" cy="18" r="1.9"/></g></svg>`,
    // Official GitHub octocat (simple-icons, CC0); currentColor — the brand hex is near-black and would vanish on the dark theme.
    github: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>`,
    // Official Cloudflare mark (simple-icons, CC0), brand #F38020.
    cloudflare: `<svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><path fill="#F38020" d="M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727"/></svg>`,
};

async function renderCloudApiExt(el) {
    if (!el) return;
    const isPoller = el.querySelector('.cards-grid') || el.querySelector('.table-container') || el.querySelector('.text-muted');
    if (!isPoller) {
        el.innerHTML = `
            <div class="iframe-loader" style="position:relative; min-height:300px; background:transparent;">
                <div class="iframe-loader-spinner"></div>
                <div style="color:var(--text-muted); font-size: 0.9rem; font-weight: 500;">${typeof window.T === "function" ? T("chat.loading", "Loading...") : "Loading..."}</div>
            </div>
        `;
    }
    const [provData, keysData] = await Promise.all([apiGet('/api/v1/cloud-api/providers'), apiGet('/api/v1/cloud-api/keys')]);
    const providers = provData?.providers || [];
    const keys = keysData?.keys || {};
    // Cache the provider metadata so the add-key modal (dropdown, compound
    // fields, capability hint) reads from the same source these cards do.
    window._cloudProviders = providers;
    const provIcons = PROVIDER_LOGOS;
    // How each capability reads on a card — chat/deploy work, none is honest about it.
    const capBadge = {
        chat:   `<span class="tag" style="background:rgba(34,197,94,.15);color:var(--green)">${T('cloud_api.cap_chat')}</span>`,
        image:  `<span class="tag" style="background:rgba(82,118,235,.15);color:#5276EB">${T('cloud_api.cap_image')}</span>`,
        deploy: `<span class="tag" style="background:rgba(59,130,246,.15);color:var(--blue-ink)">${T('cloud_api.cap_deploy')}</span>`,
        none:   `<span class="tag" style="background:rgba(148,163,184,.15);color:var(--text-muted)">${T('cloud_api.cap_none')}</span>`,
    };
    let h = `<div style="margin-bottom:20px"><button class="btn-primary" onclick="showAddApiKey()">${T('cloud_api.add_key')}</button></div>`;
    // Provider cards
    h += '<div class="cards-grid" style="margin-bottom:28px">';
    providers.forEach(p => {
        // SVG mark first; p.icon (a backend emoji) only for a provider that has
        // no drawn mark yet — the emoji must not override the real logo.
        const icon = provIcons[p.id] || p.icon || '☁️';
        // A provider can serve several purposes — Cloudflare's one credential
        // backs both Workers AI chat and website_manager deploys — so show every
        // badge it earns, not just the first.
        const caps = (p.capabilities && p.capabilities.length) ? p.capabilities
                   : (p.capability && p.capability !== 'none' ? [p.capability] : []);
        // A provider with no consumer must not offer an Add button that pretends
        // its key will be used — that was the "Failed." trap on Cloudflare/GitHub.
        const addBtn = p.codex_session
            // Codex (ChatGPT): không có khoá — tài khoản đăng nhập trong trang Codex GPT (30/10/2026).
            ? `<a class="btn-sm btn-primary" href="/codex-gpt" target="_blank" rel="noopener" data-codex-open="1">${T('cloud_api.codex_open')}</a>`
            : p.browser_session
            // Muse: không có khoá để thêm — chọn hồ sơ trình duyệt đã đăng nhập muse.ai trong hộp ⚙.
            ? `<button class="btn-sm btn-primary" onclick="editProviderSettings('${esc(p.id)}', '${esc(p.models.join(','))}')">${T('cloud_api.muse_setup')}</button>`
            : !caps.length
            ? `<button class="btn-sm" disabled style="opacity:.5;cursor:not-allowed" title="${T('cloud_api.cap_none_hint')}">${T('cloud_api.cap_none')}</button>`
            : `<button class="btn-sm btn-primary" onclick="prefillAddKey('${esc(p.id)}')">${T('cloud_api.add')}</button>`;
        const keyTag = p.codex_session
            ? `<span class="tag ${p.has_key?'green':''}" data-codex-tag="1">${p.has_key ? esc(T('cloud_api.codex_accounts_tag', { n: p.accounts || 0 }))
                : (p.installed ? T('cloud_api.codex_no_account') : T('cloud_api.codex_not_installed'))}</span>`
            : p.browser_session
            ? `<span class="tag ${p.has_key?'green':''}">${p.has_key ? esc(T('cloud_api.muse_profile_tag', { profile: p.profile || '' })) : T('cloud_api.no_key')}</span>`
            : `<span class="tag ${p.has_key?'green':''}">${p.has_key?T('cloud_api.active'):T('cloud_api.no_key')} <span style="font-size:0.75rem;margin-left:4px">(${p.key_count || 0})</span></span>`;
        h += `<div class="card" style="text-align:center">
        <div class="card-icon" style="position:relative">${icon}
            <button class="btn-sm" style="position:absolute;top:0;right:0;padding:2px 6px;background:transparent;color:var(--text-muted);border:none" onclick="editProviderSettings('${esc(p.id)}', '${esc(p.models.join(','))}')" title="Edit Models">⚙️</button>
        </div>
        <h3>${esc(p.name)}</h3>
        <p class="card-desc" title="${esc(p.models.join(', '))}">${p.models.slice(0,3).join(', ')}${p.models.length>3?'...':''}</p>
        <div class="card-footer" style="justify-content:center;gap:6px;flex-wrap:wrap">
            ${caps.length ? caps.map(cv => capBadge[cv] || '').join('') : capBadge.none}
            ${keyTag}
            ${addBtn}
        </div>
        </div>`;
    });
    h += '</div>';
    // Keys table
    const allKeys = [];
    Object.entries(keys).forEach(([prov, labels]) => { Object.entries(labels).forEach(([label, info]) => { allKeys.push({provider:prov, label, ...info}); }); });
    h += `<h3 style="color:var(--cyan);margin-bottom:12px">${T('cloud_api.stored_keys')}</h3>`;
    if (allKeys.length > 0) {
        h += `<div class="table-container"><table class="data-table"><thead><tr><th>${T('cloud_api.provider')}</th><th>${T('cloud_api.label')}</th><th>${T('cloud_api.key')}</th><th>${T('cloud_api.status')}</th><th>${T('cloud_api.actions')}</th></tr></thead><tbody>`;
        allKeys.forEach(k => {
            // Three states, not two. A disabled key shows why; an active key
            // says whether it was actually verified or merely stored.
            let st;
            if (!k.active) {
                st = k.status_msg
                    ? `<span style="color:var(--red)">⚠️ ${esc(k.status_msg)}</span>`
                    : `<span style="color:var(--text-muted)">○ ${T('cloud_api.disabled')}</span>`;
            } else if (k.verified === true) {
                st = `<span style="color:var(--green)">● ${T('cloud_api.verified')}</span>`;
            } else {
                st = `<span style="color:var(--text-muted)" title="${T('cloud_api.unverified_hint')}">◐ ${T('cloud_api.unverified')}</span>`;
            }
            // A disabled key gets a "Bật lại" action; the endpoint that revives it
            // used to not exist, forcing users to hand-edit the JSON.
            const enableBtn = !k.active
                ? `<button class="btn-sm" style="background:var(--cyan);color:white;border:none;margin-right:4px;padding:2px 8px" onclick="enableApiKeyExt('${esc(k.provider)}','${esc(k.label)}')">${T('cloud_api.enable')}</button>`
                : '';
            h += `<tr><td style="font-weight:600;color:var(--cyan)">${esc(k.provider)}</td><td>${esc(k.label)}</td><td style="font-family:'JetBrains Mono',monospace;font-size:.8rem;color:var(--text-muted)">${esc(k.masked_key)}</td><td>${st}${_imageTestLine(k)}</td>
            <td style="white-space:nowrap">
                ${enableBtn}
                <button class="btn-sm" style="background:var(--green);color:white;border:none;margin-right:4px;padding:2px 8px" onclick="testApiKey('${esc(k.provider)}', '${esc(k.label)}')">▶ Test</button>
                ${_imageTestButton(k)}
                <button class="btn-danger btn-sm" style="padding:2px 8px" onclick="removeApiKeyExt('${esc(k.provider)}','${esc(k.label)}')">✕</button>
            </td></tr>`;
        });
        h += '</tbody></table></div>';
    } else h += `<p class="text-muted">${T('cloud_api.no_keys')}</p>`;
    el.innerHTML = h;
}

// ── 🖼 Test ảnh: vẽ thử bằng ĐÚNG khoá của dòng (không xoay khoá, không lùi nhà khác) — 17/9/2026 ──
const _IMAGE_KEY_PROVIDERS = ['cloudflare', 'gemini', '9router'];

function _imageTestButton(k) {
    if (!_IMAGE_KEY_PROVIDERS.includes(k.provider)) return '';
    return `<button class="btn-sm" style="background:#5276EB;color:white;border:none;margin-right:4px;padding:2px 8px" title="${esc(T('cloud_api.test_image_hint'))}" onclick="testImageKey('${esc(k.provider)}', '${esc(k.label)}', this)">🖼 ${esc(T('cloud_api.test_image'))}</button>`;
}

function _imageTestLine(k) {
    const it = k.image_test;
    if (!it || !_IMAGE_KEY_PROVIDERS.includes(k.provider)) return '';
    const txt = it.ok
        ? `🖼 ${T('cloud_api.image_ok')} · ${it.model || ''} · ${it.seconds}s`
        : `🖼 ${T('cloud_api.image_fail')}: ${it.message || it.kind || ''}`;
    return `<div style="font-size:.75rem;margin-top:2px;max-width:420px;white-space:normal;color:${it.ok ? 'var(--green)' : 'var(--red)'}" title="${esc(it.at || '')}">${esc(txt)}</div>`;
}

async function testImageKey(provider, label, btn) {
    const old = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ ' + esc(T('cloud_api.test_image_running')); }
    let r;
    try {
        r = await apiPost('/api/v1/cloud-api/keys/test-image', { provider, label });
    } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = old; }
    }
    _showImageTestResult(provider, label, r || {});
    renderCloudApiExt(_cloudExtBody());
}

function _showImageTestResult(provider, label, r) {
    let m = document.getElementById('modal-image-key-test');
    if (!m) {
        m = document.createElement('div');
        m.id = 'modal-image-key-test';
        m.className = 'modal hidden';
        document.body.appendChild(m);
    }
    const ok = !!r.ok;
    const meta = [r.model, r.seconds ? `${r.seconds}s` : '', r.width && r.height ? `${r.width}×${r.height}` : '']
        .filter(Boolean).join(' · ');
    const why = r.message || r.detail || r.error || '';
    m.innerHTML = `<div class="modal-content" style="max-width:520px">
        <div class="modal-header">
            <h2>🖼 ${esc(T('cloud_api.test_image_title'))}: ${esc(provider)} / ${esc(label)}</h2>
            <button class="btn-close" onclick="closeModal('modal-image-key-test')">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;margin-top:10px">
            <div style="font-weight:600;color:${ok ? 'var(--green)' : 'var(--red)'}">${ok ? '✅' : '❌'} ${esc(T(ok ? 'cloud_api.image_ok' : 'cloud_api.image_fail'))}</div>
            ${meta ? `<div class="text-muted" style="font-size:.82rem">${esc(meta)}</div>` : ''}
            ${ok && r.url ? `<img src="${esc(r.url)}?t=${Date.now()}" alt="" style="max-width:100%;border-radius:8px;border:1px solid var(--border)">` : ''}
            ${!ok && why ? `<div style="font-size:.85rem;white-space:pre-wrap;word-break:break-word">${esc(why)}</div>` : ''}
        </div>
    </div>`;
    m.classList.remove('hidden');
}

// Which container to re-render after a key mutation — the ext-detail body or
// the poller body, whichever is mounted.
function _cloudExtBody() {
    return document.getElementById('cloud-keys-ext-body') || document.getElementById('ext-detail-body');
}

// Build the add-key provider dropdown from the cached /providers metadata, so it
// can never fall out of sync with the registry (the bug behind the broken
// Cloudflare/GitHub Add buttons). Providers with no consumer are marked, not hidden.
function buildAddKeyProviderSelect(preferred) {
    const sel = document.getElementById('add-key-provider');
    if (!sel) return;
    const provs = (window._cloudProviders || []).filter(p => !p.browser_session && !p.codex_session);
    sel.innerHTML = provs.map(p => {
        const suffix = p.capability === 'none' ? ` — ${T('cloud_api.cap_none')}` : (p.compound ? ' — Cloudflare' : '');
        return `<option value="${esc(p.id)}">${esc(p.name)}${suffix}</option>`;
    }).join('');
    if (preferred && provs.some(p => p.id === preferred)) sel.value = preferred;
    onAddKeyProviderChange();
}

// Toggle the compound (Cloudflare) fields and the capability hint for the chosen provider.
function onAddKeyProviderChange() {
    const sel = document.getElementById('add-key-provider');
    const p = (window._cloudProviders || []).find(x => x.id === sel.value) || {};
    const compound = !!p.compound;
    document.getElementById('add-key-account-group').style.display = compound ? '' : 'none';
    document.getElementById('add-key-email-group').style.display = compound ? '' : 'none';
    const vLabel = document.getElementById('add-key-value-label');
    if (vLabel) vLabel.textContent = compound ? 'API Token / Global API Key' : T('add_key.key_label');
    // Capability hint
    const hint = document.getElementById('add-key-caphint');
    if (hint) {
        if (p.capability === 'none') {
            hint.style.display = ''; hint.style.background = 'rgba(148,163,184,.12)'; hint.style.color = 'var(--text-muted)';
            hint.textContent = T('cloud_api.cap_none_hint');
        } else if (compound) {
            hint.style.display = ''; hint.style.background = 'rgba(59,130,246,.12)'; hint.style.color = 'var(--blue-ink)';
            hint.textContent = T('add_key.cloudflare_hint');
        } else { hint.style.display = 'none'; }
    }
    const res = document.getElementById('add-key-result');
    if (res) res.style.display = 'none';
}

let currentEditProvider = '';
let currentEditModels = [];

function editProviderSettings(provider, currentModelsStr) {
    currentEditProvider = provider;
    currentEditModels = currentModelsStr ? currentModelsStr.split(',').map(m => m.trim()).filter(Boolean) : [];
    document.getElementById('edit-models-title').innerHTML = `⚙️ Models: <strong>${esc(provider.toUpperCase())}</strong>`;
    const inp = document.getElementById('add-model-input');
    inp.value = '';
    // The placeholder is an example for THIS provider — a static one showed
    // "gemini-3.7-flash" inside the OpenAI modal. The provider's own first
    // model is always a correct example of its naming shape.
    inp.placeholder = currentEditModels[0] ||
        ((window._cloudProviders || []).find(p => p.id === provider)?.models?.[0]) || 'model-id';
    document.getElementById('model-test-panel').style.display = 'none';
    _renderEndpointPanel();
    _renderMusePanel();
    _renderModelsSourceNote();
    renderEditModelsList();
    document.getElementById('modal-edit-models').classList.remove('hidden');
    setTimeout(() => document.getElementById('add-model-input').focus(), 100);
}

// Endpoint của provider tự host (9Router): mặc định cổng 20128 trên chính máy chủ, hoặc 9Router
// của máy khác qua tên miền tunnel — khi đó cần key của 9Router ấy. Lưu ở đây là mọi chỗ gọi
// 9Router trên máy chủ đều dùng (tubecli/core/ninerouter.py).
function _renderEndpointPanel() {
    const body = document.querySelector('#modal-edit-models .modal-body');
    if (!body) return;
    const meta = (window._cloudProviders || []).find(p => p.id === currentEditProvider) || {};
    let panel = document.getElementById('provider-endpoint-panel');
    if (!meta.base_url_editable) { if (panel) panel.style.display = 'none'; return; }
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'provider-endpoint-panel';
        panel.style.cssText = 'border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;';
        body.insertBefore(panel, body.firstChild);
    }
    panel.style.display = 'block';
    const def = meta.base_url_default || 'http://localhost:20128/v1';
    const hint = T('models.endpoint_hint', { def }) ||
        `Để trống = ${def} trên chính máy chủ. 9Router ở máy khác: dán tên miền của nó (vd abc-9router.tubecreate.com) rồi thêm key của 9Router đó.`;
    panel.innerHTML = `
        <div style="font-weight:600;font-size:.86rem;margin-bottom:4px;">${T('models.endpoint') || 'Endpoint'}</div>
        <div class="text-muted" style="font-size:.78rem;margin-bottom:8px;">${esc(hint)}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <input id="provider-endpoint-input" type="text" style="flex:1;min-width:220px;font-family:'JetBrains Mono',monospace;font-size:.82rem;" value="${esc(meta.base_url_custom ? (meta.base_url || '') : '')}" placeholder="${esc(def)}">
            <button class="btn-sm" type="button" onclick="window.testProviderEndpoint(this)">${T('models.endpoint_test') || 'Kiểm tra'}</button>
            <button class="btn-sm" type="button" style="background:#5276EB;color:#fff;border:none;" onclick="window.saveProviderEndpoint(this)">${T('models.endpoint_save') || 'Lưu endpoint'}</button>
        </div>
        <div id="provider-endpoint-result" style="font-size:.8rem;margin-top:6px;"></div>`;
}

// Muse (muse.ai): không có khoá — TubeCLI gõ vào muse.ai trong một hồ sơ trình duyệt đã đăng nhập
// (tubecli/core/muse.py). Hộp này chọn hồ sơ đó + số lượt dùng chung một chat phụ, kiểm đăng nhập, gọi thử.
async function _renderMusePanel() {
    const body = document.querySelector('#modal-edit-models .modal-body');
    if (!body) return;
    const meta = (window._cloudProviders || []).find(p => p.id === currentEditProvider) || {};
    let panel = document.getElementById('provider-muse-panel');
    if (!meta.browser_session) { if (panel) panel.style.display = 'none'; return; }
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'provider-muse-panel';
        panel.style.cssText = 'border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;';
        body.insertBefore(panel, body.firstChild);
    }
    panel.style.display = 'block';
    panel.innerHTML = `<div class="text-muted" style="font-size:.8rem">${esc(T('chat.loading'))}</div>`;
    let st = {};
    try { st = await apiGet('/api/v1/muse/settings') || {}; } catch (e) { st = {}; }
    const profiles = st.profiles || [];
    const cur = st.profile || '';
    const opts = [`<option value="">${esc(T('cloud_api.muse_pick'))}</option>`]
        .concat(profiles.map(n => `<option value="${esc(n)}" ${n === cur ? 'selected' : ''}>${esc(n)}</option>`));
    if (cur && !profiles.includes(cur)) opts.push(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`);
    // Tài khoản PHỤ: mỗi hồ sơ một tài khoản muse.ai khác — vẽ song song (5/10/2026).
    const extra = st.extra_profiles || [];
    const extraBoxes = profiles.concat(extra.filter(n => !profiles.includes(n))).map(n => `
        <label class="muse-extra-row" data-profile="${esc(n)}" style="display:${n === cur ? 'none' : 'inline-flex'};align-items:center;gap:4px;font-size:.78rem;margin-right:12px;">
            <input type="checkbox" class="muse-extra-cb" value="${esc(n)}" ${extra.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('');
    panel.innerHTML = `
        <div style="font-weight:600;font-size:.86rem;margin-bottom:4px;">🎨 ${esc(T('cloud_api.muse_title'))}</div>
        <div class="text-muted" style="font-size:.78rem;margin-bottom:8px;">${esc(T('cloud_api.muse_hint'))}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;">
            <label style="flex:1;min-width:180px;font-size:.78rem;">${esc(T('cloud_api.muse_profile'))}
                <select id="muse-profile-select" style="width:100%;margin-top:3px;">${opts.join('')}</select></label>
            <label style="width:170px;font-size:.78rem;" title="${esc(T('cloud_api.muse_turns_hint'))}">${esc(T('cloud_api.muse_turns'))}
                <input id="muse-turns-input" type="number" min="1" max="${st.max_turns_per_chat || 100}" value="${st.turns_per_chat || st.default_turns_per_chat || 10}" style="width:100%;margin-top:3px;"></label>
        </div>
        <div class="text-muted" style="font-size:.74rem;margin-top:4px;">${esc(T('cloud_api.muse_turns_hint'))}</div>
        <div style="margin-top:10px;font-size:.78rem;font-weight:600;">${esc(T('cloud_api.muse_extra'))}</div>
        <div class="text-muted" style="font-size:.74rem;margin:2px 0 4px;">${esc(T('cloud_api.muse_extra_hint'))}</div>
        <div id="muse-extra-list" style="display:flex;flex-wrap:wrap;row-gap:4px;">${extraBoxes}</div>
        <label style="display:block;width:220px;font-size:.78rem;margin-top:8px;" title="${esc(T('cloud_api.muse_lanes_hint'))}">${esc(T('cloud_api.muse_lanes'))}
            <input id="muse-lanes-input" type="number" min="1" max="${st.max_lanes || 3}" value="${st.lanes || 1}" style="width:100%;margin-top:3px;"></label>
        <div class="text-muted" style="font-size:.74rem;margin-top:4px;">${esc(T('cloud_api.muse_lanes_hint'))}</div>
        <div style="margin-top:10px;font-size:.78rem;font-weight:600;">${esc(T('cloud_api.muse_remotes'))}</div>
        <div class="text-muted" style="font-size:.74rem;margin:2px 0 4px;">${esc(T('cloud_api.muse_remotes_hint'))}</div>
        <textarea id="muse-remotes-input" rows="3" style="width:100%;font-family:monospace;font-size:.76rem;" placeholder="https://vps1.tubecreate.com | node key | 2&#10;https://vps2.tubecreate.com | node key | 3">${esc((st.remotes || []).map(r => `${r.base_url} | ${r.key || ''} | ${r.seats || 1}`).join('\n'))}</textarea>
        <div style="margin-top:8px;font-size:.78rem;font-weight:600;">${esc(T('cloud_api.muse_node_key'))}</div>
        <div class="text-muted" style="font-size:.74rem;margin:2px 0 4px;">${esc(T('cloud_api.muse_node_key_hint'))}</div>
        <div style="display:flex;gap:6px;align-items:center;">
            <input id="muse-node-key-input" type="text" placeholder="${st.node_key_set ? '…' + esc(st.node_key_tail || '') : ''}" style="flex:1;font-family:monospace;font-size:.76rem;">
            <button class="btn-sm" type="button" onclick="window.newMuseNodeKey(this)">${esc(T('cloud_api.muse_node_key_new'))}</button>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            <button class="btn-sm" type="button" style="background:#5276EB;color:#fff;border:none;" onclick="window.saveMuseSettings(this)">${esc(T('cloud_api.muse_save'))}</button>
            <button class="btn-sm" type="button" onclick="window.checkMuseStatus(this)">${esc(T('cloud_api.muse_check'))}</button>
            <button class="btn-sm" type="button" onclick="window.testMuseChat(this)">${esc(T('cloud_api.muse_test'))}</button>
        </div>
        <div id="muse-panel-result" style="font-size:.8rem;margin-top:6px;white-space:pre-wrap;word-break:break-word;"></div>`;
    // Hồ sơ chính không được là hồ sơ phụ của chính nó: đổi hồ sơ chính thì ẩn ô tương ứng.
    document.getElementById('muse-profile-select')?.addEventListener('change', (ev) => {
        panel.querySelectorAll('.muse-extra-row').forEach(row => {
            const mine = row.dataset.profile === ev.target.value;
            row.style.display = mine ? 'none' : 'inline-flex';
            if (mine) row.querySelector('input').checked = false;
        });
    });
}

function _museSay(ok, text) {
    const out = document.getElementById('muse-panel-result');
    if (!out) return;
    out.style.color = ok === null ? 'var(--text-muted)' : (ok ? 'var(--green)' : 'var(--red)');
    out.textContent = text;
}

window.saveMuseSettings = async function(btn) {
    const profile = document.getElementById('muse-profile-select')?.value || '';
    const turns = parseInt(document.getElementById('muse-turns-input')?.value || '0', 10) || null;
    const lanes = parseInt(document.getElementById('muse-lanes-input')?.value || '0', 10) || null;
    const extra_profiles = Array.from(document.querySelectorAll('#muse-extra-list .muse-extra-cb:checked'))
        .map(cb => cb.value).filter(n => n && n !== profile);
    // nút Muse từ xa: mỗi dòng «base_url | key | số chỗ» (khoá hiện «abc…xyz» thì giữ khoá cũ)
    const remotes = (document.getElementById('muse-remotes-input')?.value || '').split('\n')
        .map(l => l.split('|').map(x => x.trim())).filter(p => p[0])
        .map(p => ({ base_url: p[0], key: p[1] || '', seats: parseInt(p[2] || '1', 10) || 1 }));
    const nodeKeyEl = document.getElementById('muse-node-key-input');
    const node_key = nodeKeyEl && nodeKeyEl.value.trim() ? nodeKeyEl.value.trim() : null;
    btn.disabled = true;
    try {
        const body = { profile, turns_per_chat: turns, extra_profiles, lanes, remotes };
        if (node_key !== null) body.node_key = node_key;
        const r = await apiPut('/api/v1/muse/settings', body);
        if (r && r.profile !== undefined && !r.detail) {
            const more = (r.extra_profiles || []).length;
            _museSay(true, !r.profile ? T('cloud_api.muse_cleared')
                : more ? T('cloud_api.muse_saved_pool', { profile: r.profile, n: more })
                : T('cloud_api.muse_saved', { profile: r.profile }));
            const meta = (window._cloudProviders || []).find(p => p.id === currentEditProvider);
            if (meta) { meta.profile = r.profile; meta.has_key = !!r.profile; }
            renderCloudApiExt(_cloudExtBody());
        } else {
            _museSay(false, '❌ ' + ((r && (r.detail || r.message)) || 'save failed'));
        }
    } catch (e) { _museSay(false, '❌ ' + e.message); }
    btn.disabled = false;
};

window.newMuseNodeKey = async function(btn) {
    btn.disabled = true;
    try {
        const r = await apiPost('/api/v1/muse/node-key', {});
        const el = document.getElementById('muse-node-key-input');
        if (r && r.node_key) { if (el) el.value = r.node_key; _museSay(true, T('cloud_api.muse_node_key_made')); }
        else _museSay(false, '❌ ' + ((r && (r.detail || r.message)) || 'failed'));
    } catch (e) { _museSay(false, '❌ ' + e.message); }
    btn.disabled = false;
};

window.checkMuseStatus = async function(btn) {
    btn.disabled = true;
    _museSay(null, '⏳ ...');
    try {
        const r = await apiGet('/api/v1/muse/status') || {};
        const profile = r.profile || '';
        // Một dòng cho MỖI tài khoản (hồ sơ chính + phụ); server cũ không có `pool` thì chỉ hồ sơ chính.
        const rows = (r.pool && r.pool.length) ? r.pool : [r];
        const line = (x) => !x.running ? T('cloud_api.muse_closed', { profile: x.profile })
            : x.logged_in ? T('cloud_api.muse_ok', { profile: x.profile })
            : x.logged_in === false ? T('cloud_api.muse_not_signed', { profile: x.profile })
            : `${x.profile}: ${x.message || '?'}`;
        if (!r.configured) _museSay(false, T('cloud_api.muse_pick_first'));
        else if (rows.some(x => x.logged_in === false)) _museSay(false, rows.map(line).join('\n'));
        else if (rows.every(x => x.logged_in)) _museSay(true, rows.map(line).join('\n'));
        else _museSay(null, rows.map(line).join('\n') || profile);
    } catch (e) { _museSay(false, '❌ ' + e.message); }
    btn.disabled = false;
};

window.testMuseChat = async function(btn) {
    btn.disabled = true;
    _museSay(null, '⏳ ' + T('cloud_api.muse_test_running'));
    try {
        const r = await apiPost('/api/v1/muse/test', {}) || {};
        if (r.ok) _museSay(true, T('cloud_api.muse_test_ok', { s: r.seconds, reply: r.reply || '' }));
        else _museSay(false, '❌ ' + (r.message || r.detail || '?'));
    } catch (e) { _museSay(false, '❌ ' + e.message); }
    btn.disabled = false;
};

window.testProviderEndpoint = async function(btn) {
    const out = document.getElementById('provider-endpoint-result');
    const url = (document.getElementById('provider-endpoint-input')?.value || '').trim();
    const orig = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ ...';
    try {
        const r = await apiPost(`/api/v1/cloud-api/providers/${currentEditProvider}/test-endpoint`, { base_url: url });
        if (r && r.ok) {
            out.style.color = 'var(--green)';
            out.textContent = T('models.endpoint_ok', { url: r.base_url, n: r.model_count }) || `✅ ${r.base_url} — ${r.model_count} model`;
        } else {
            out.style.color = 'var(--red)';
            const why = (r && (r.error || r.detail || r.message)) || 'Không kết nối được';
            const needKey = r && r.status_code === 401 && !r.has_key;
            out.textContent = `❌ ${(r && r.base_url) || url}: ${why}` +
                (needKey ? (T('models.endpoint_need_key') || ' — thêm key của 9Router này trước (nút + Add trên thẻ).') : '');
        }
    } catch (e) { out.style.color = 'var(--red)'; out.textContent = '❌ ' + e.message; }
    btn.disabled = false; btn.textContent = orig;
};

window.saveProviderEndpoint = async function(btn) {
    const out = document.getElementById('provider-endpoint-result');
    const url = (document.getElementById('provider-endpoint-input')?.value || '').trim();
    btn.disabled = true;
    try {
        const r = await apiPut(`/api/v1/cloud-api/providers/${currentEditProvider}/settings`, { base_url: url });
        if (r && r.status === 'success') {
            out.style.color = 'var(--green)';
            out.textContent = r.custom
                ? (T('models.endpoint_saved', { url: r.base_url }) || `✓ Đã lưu — mọi lượt gọi 9Router dùng ${r.base_url}`)
                : (T('models.endpoint_reset', { url: r.base_url }) || `✓ Về mặc định ${r.base_url}`);
            const meta = (window._cloudProviders || []).find(p => p.id === currentEditProvider);
            if (meta) { meta.base_url = r.base_url; meta.base_url_custom = !!r.custom; }
            renderCloudApiExt(_cloudExtBody());
        } else {
            out.style.color = 'var(--red)';
            out.textContent = '❌ ' + ((r && (r.detail || r.message || r.error)) || 'Không lưu được endpoint');
        }
    } catch (e) { out.style.color = 'var(--red)'; out.textContent = '❌ ' + e.message; }
    btn.disabled = false;
};

// Say where the current list came from, so "why is this stale" answers itself:
// builtin = the shipped fallback (rots over time), api = fetched from the
// provider (with a date), custom = hand-edited.
function _renderModelsSourceNote() {
    const note = document.getElementById('models-source-note');
    if (!note) return;
    const meta = (window._cloudProviders || []).find(p => p.id === currentEditProvider) || {};
    if (meta.models_source === 'api' && meta.models_updated_at) {
        const when = new Date(meta.models_updated_at * 1000).toLocaleString();
        note.textContent = T('models.src_api', { when }) || `Danh sách lấy từ API lúc ${when}.`;
    } else if (meta.models_source === 'custom') {
        note.textContent = T('models.src_custom') || 'Danh sách do bạn tự chỉnh.';
    } else {
        note.textContent = T('models.src_builtin') || 'Danh sách mặc định đi kèm — có thể lỗi thời. Bấm "Lấy từ API" để cập nhật.';
    }
}

// Ask the provider itself which models exist right now. This is the cure for
// the hardcoded lists still saying gemini-2.5 while Google was already serving
// gemini-3.7 — the fallback rots, the provider's own /models endpoint does not.
window.refreshModelsFromApi = async function(btn) {
    const orig = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ ...';
    try {
        const r = await apiPost(`/api/v1/cloud-api/providers/${currentEditProvider}/refresh-models`, {});
        if (r && r.status === 'success' && Array.isArray(r.models)) {
            currentEditModels = r.models;
            renderEditModelsList();
            const note = document.getElementById('models-source-note');
            if (note) note.textContent = (T('models.refreshed', { n: r.models.length }) || `Đã lấy ${r.models.length} model từ API.`);
            renderCloudApiExt(_cloudExtBody());   // card descriptions update too
        } else {
            alert((r && (r.detail || r.message)) || 'Không lấy được danh sách model.');
        }
    } catch (e) { alert(String(e)); }
    btn.disabled = false; btn.textContent = orig;
};

window.addModelToList = function() {
    const input = document.getElementById('add-model-input');
    const val = input.value.trim();
    if (val && !currentEditModels.includes(val)) {
        currentEditModels.unshift(val); // Add to top
        input.value = '';
        renderEditModelsList();
    }
};

window.removeModelFromList = function(idx) {
    currentEditModels.splice(idx, 1);
    renderEditModelsList();
};

function renderEditModelsList() {
    const box = document.getElementById('edit-models-list');
    if (!box) return;
    if (currentEditModels.length === 0) {
        box.innerHTML = `<div class="text-muted" style="text-align:center;padding:22px 12px;font-size:.86rem">${T('models.empty') || 'Chưa có model nào — thêm ở trên, hoặc bấm "Lấy từ API".'}</div>`;
        return;
    }
    // Plain rows, not a table: the model id is DATA (monospace, normal text
    // colour), not a link — the old cyan made every row look clickable. Row
    // actions are quiet ghosts that only take colour on hover, so a 40-model
    // list reads as a list instead of forty green buttons.
    box.innerHTML = currentEditModels.map((m, i) => `
        <div class="model-row" style="display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--border);">
            <span style="flex:1;min-width:0;font-family:'JetBrains Mono',monospace;font-size:.82rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(m)}">${esc(m)}</span>
            <button class="btn-sm" style="background:transparent;border:1px solid var(--border);color:var(--text-muted);padding:2px 10px;border-radius:5px;flex-shrink:0;" onmouseover="this.style.color='var(--green)';this.style.borderColor='var(--green)'" onmouseout="this.style.color='var(--text-muted)';this.style.borderColor='var(--border)'" onclick="window.openModelTest('${esc(m)}')">${T('models.test') || 'Test'}</button>
            <button class="btn-sm" aria-label="${T('common.remove') || 'Xoá'} ${esc(m)}" style="background:transparent;border:none;color:var(--text-muted);padding:2px 6px;flex-shrink:0;font-size:.9rem;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--text-muted)'" onclick="window.removeModelFromList(${i})">✕</button>
        </div>`).join('');
    // The last row's divider closes the box's own border — drop it.
    const rows = box.querySelectorAll('.model-row');
    if (rows.length) rows[rows.length - 1].style.borderBottom = 'none';
}

window.openModelTest = function(model) {
    document.getElementById('model-test-panel').style.display = 'block';
    document.getElementById('test-model-name').textContent = model;
    document.getElementById('test-model-result').textContent = 'Dữ liệu trả về sẽ hiển thị ở đây...';
    document.getElementById('test-model-result').style.color = 'var(--text)';
    window.currentTestModel = model;
    window.updateCurlPreview();
    // Scroll to panel
    setTimeout(() => {
        const mb = document.querySelector('#modal-edit-models .modal-body');
        if(mb) mb.scrollTop = mb.scrollHeight;
    }, 50);
};

window.updateCurlPreview = function() {
    if(!window.currentTestModel) return;
    const model = window.currentTestModel;
    const provider = currentEditProvider;
    const prompt = document.getElementById('test-model-prompt').value;
    const safePrompt = prompt.replace(/'/g, "'\\''").replace(/\n/g, "\\n");
    
    let curl = '';
    if (provider === 'gemini') {
        curl = `curl -X POST "https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=$API_KEY" \\\n-H "Content-Type: application/json" \\\n-d '{"contents":[{"parts":[{"text":"${safePrompt}"}]}]}'`;
    } else if (provider === 'claude') {
        curl = `curl -X POST "https://api.anthropic.com/v1/messages" \\\n-H "x-api-key: $API_KEY" \\\n-H "anthropic-version: 2023-06-01" \\\n-H "content-type: application/json" \\\n-d '{"model":"${model}","max_tokens":1024,"messages":[{"role":"user","content":"${safePrompt}"}]}'`;
    } else if (/image|flux|stable-diffusion|sdxl|dall-e|imagen|phoenix|lucid-origin/i.test(model)) {
        // Model VẼ ẢNH: cổng /images/generations, không phải chat (25/9/2026 — test cx/gpt-image-2 luôn hỏng).
        const base = provider === '9router' ? '$9ROUTER_BASE_URL' : 'https://api.openai.com/v1';
        curl = `curl -X POST "${base}/images/generations" \\\n-H "Content-Type: application/json" \\\n-H "Authorization: Bearer $API_KEY" \\\n-d '{"model":"${model}","prompt":"${safePrompt}","n":1,"size":"1024x1024"}'`;
    } else {
        let baseUrl = provider === '9router' ? "$9ROUTER_BASE_URL/chat/completions" : "https://api.openai.com/v1/chat/completions";
        if (provider === 'deepseek') baseUrl = "https://api.deepseek.com/chat/completions";
        if (provider === 'grok') baseUrl = "https://api.x.ai/v1/chat/completions";
        curl = `curl -X POST "${baseUrl}" \\\n-H "Content-Type: application/json" \\\n-H "Authorization: Bearer $API_KEY" \\\n-d '{"model":"${model}","messages":[{"role":"user","content":"${safePrompt}"}]}'`;
    }
    document.getElementById('test-model-curl').textContent = curl;
};

window.runModelTest = async function() {
    if(!window.currentTestModel) return;
    const btn = document.getElementById('btn-run-model-test');
    const resBox = document.getElementById('test-model-result');
    btn.disabled = true;
    btn.textContent = '⏳ Đang gửi...';
    resBox.textContent = 'Đang gọi API...';
    resBox.style.color = 'var(--text-muted)';
    
    try {
        const r = await apiPost(`/api/v1/cloud-api/providers/${currentEditProvider}/test-model`, {
            model: window.currentTestModel,
            prompt: document.getElementById('test-model-prompt').value
        });
        
        if (r && r.status === 'success' && r.image) {
            // Model ảnh: hiện luôn tấm vừa vẽ + kích thước thật (khung vuông/ngang là điều người thử muốn biết).
            resBox.style.color = 'var(--green)';
            resBox.textContent = '';
            const cap = document.createElement('div');
            cap.textContent = `OK · ${r.size ? r.size.join('×') : ''} · ${Math.round((r.bytes || 0) / 1024)} KB`;
            const img = document.createElement('img');
            img.src = r.image;
            img.alt = window.currentTestModel;
            img.style.cssText = 'display:block;max-width:100%;max-height:320px;margin-top:8px;border-radius:6px';
            resBox.append(cap, img);
        } else if (r && r.status === 'success') {
            resBox.style.color = 'var(--green)';
            resBox.textContent = typeof r.response === 'string' ? r.response : JSON.stringify(r.response, null, 2);
        } else {
            resBox.style.color = 'var(--red)';
            resBox.textContent = r?.error || r?.message || JSON.stringify(r);
        }
    } catch (e) {
        resBox.style.color = 'var(--red)';
        resBox.textContent = 'Lỗi kết nối: ' + e.message;
    }
    btn.disabled = false;
    btn.textContent = '▶ Gửi Request 🚀';
};

window.saveProviderModels = function() {
    apiPut(`/api/v1/cloud-api/providers/${currentEditProvider}/settings`, {models: currentEditModels})
    .then(r => {
        if(r?.status === 'success') {
            closeModal('modal-edit-models');
            renderCloudApiExt(document.getElementById('cloud-keys-ext-body') || document.getElementById('ext-detail-body'));
        } else {
            alert(r.error || r.message || 'Lỗi khi lưu models.');
        }
    });
};

async function removeApiKeyExt(provider, label) { if (!confirm(`Remove "${label}" from ${provider}?`)) return; await apiDelete('/api/v1/cloud-api/keys', {provider,label}); renderCloudApiExt(document.getElementById('cloud-keys-ext-body') || document.getElementById('ext-detail-body')); }

// ── Ollama Ext ──
async function renderOllamaExt(el) {
    const [st, mdls, run] = await Promise.all([apiGet('/api/v1/ollama/status'), apiGet('/api/v1/ollama/models'), apiGet('/api/v1/ollama/running')]);
    const models = mdls?.models || [];
    const running = run?.running || [];
    const runNames = running.map(r => r.name);
    let h = `
    <div style="padding: 24px; max-width: 1200px; margin: 0 auto; box-sizing: border-box; width: 100%;">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom: 24px;">
            <h2 style="margin:0; color:var(--text); font-size:1.8rem; font-weight:700;">🧠 Ollama Manager</h2>
        </div>
        <div class="ext-info-grid" style="margin-bottom:24px">
        <div class="ext-info-card"><div class="info-value" style="font-size:1.6rem">${st?.running?'🟢':'🔴'}</div><div class="info-label" style="font-weight:600;color:var(--text)">${st?.running?T('status.online'):T('status.offline')}</div><div class="info-label">${esc(st?.base_url||'')}</div></div>
        <div class="ext-info-card"><div class="info-value">${models.length}</div><div class="info-label">${T('ollama.models')}</div></div>
        <div class="ext-info-card"><div class="info-value">${running.length}</div><div class="info-label">${T('ollama.loaded')}</div></div>
    </div>`;
    h += `<h3 style="color:var(--cyan);margin-bottom:12px">${T('ollama.models')}</h3>`;
    if (models.length > 0) {
        h += `<div class="table-container"><table class="data-table"><thead><tr><th>${T('ollama.model_col')}</th><th>${T('ollama.size_col')}</th><th>${T('ollama.modified_col')}</th><th>${T('ollama.status_col')}</th><th>${T('ollama.actions_col')}</th></tr></thead><tbody>`;
        models.forEach(m => { const loaded = runNames.some(r => r.startsWith(m.name.split(':')[0])); h += `<tr><td style="font-weight:600;color:var(--cyan)">${esc(m.name)}</td><td>${esc(m.size_human)}</td><td style="color:var(--text-muted)">${esc((m.modified_at||'').slice(0,10))}</td><td>${loaded?`<span style="color:var(--green)">${T('ollama.loaded')}</span>`:`💤 ${T('status.idle')}`}</td><td><button class="btn-danger" onclick="removeOllamaModel('${esc(m.name)}')">✕</button></td></tr>`; });
        h += '</tbody></table></div>';
    } else h += `<p class="text-muted">${st?.running?T('ollama.no_models'):T('ollama.not_running')}</p>`;
    h += `<div style="margin-top:16px;display:flex;gap:10px"><input id="ollama-pull-input" placeholder="e.g. qwen:latest" style="flex:1;padding:10px 14px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text)" autocomplete="off" spellcheck="false" data-lpignore="true"><button class="btn-primary" onclick="pullOllamaModel()">${T('ollama.pull')}</button><button class="btn-secondary" onclick="renderOllamaExt(document.getElementById('ext-detail-body'))">🔄</button></div>`;
    h += `</div>`; // Close padded container
    el.innerHTML = h;
}
async function pullOllamaModel() { const m = document.getElementById('ollama-pull-input')?.value.trim(); if(!m) return alert('Enter model name.'); alert(`Pulling "${m}"...`); const r = await apiPost('/api/v1/ollama/pull',{model:m}); if(r&&!r.error) { alert('Done!'); renderOllamaExt(document.getElementById('ext-detail-body')); } else alert('Failed: '+(r?.error||'?')); }
async function removeOllamaModel(name) { if(!confirm(`Remove "${name}"?`)) return; await apiDelete('/api/v1/ollama/models',{name}); renderOllamaExt(document.getElementById('ext-detail-body')); }

// ── Multi-Agents Ext ──
async function renderMultiAgentsExt(el) {
    const [td, ld] = await Promise.all([apiGet('/api/v1/multi-agents/teams'), apiGet('/api/v1/multi-agents/log')]);
    const teams = td?.teams || [];
    const log = ld?.log || [];
    let h = `<div style="margin-bottom:16px"><button class="btn-primary" onclick="showCreateTeamPrompt()">+ Create Team</button></div>`;
    h += '<h3 style="color:var(--cyan);margin-bottom:12px">👥 Teams</h3>';
    if (teams.length > 0) {
        h += '<div class="table-container"><table class="data-table"><thead><tr><th>Team</th><th>Strategy</th><th>Agents</th><th>Actions</th></tr></thead><tbody>';
        teams.forEach(t => { const si = t.strategy==='sequential'?'📋':t.strategy==='parallel'?'⚡':'👑'; h += `<tr><td style="font-weight:600;color:var(--cyan)">${esc(t.name)}</td><td>${si} ${esc(t.strategy)}</td><td>${t.agent_ids?.length||0}</td><td><button class="btn-danger" onclick="deleteTeam('${esc(t.id)}')">✕</button></td></tr>`; });
        h += '</tbody></table></div>';
    } else h += '<p class="text-muted">No teams.</p>';
    h += '<h3 style="color:var(--cyan);margin:24px 0 12px">📋 Delegation Log</h3>';
    if (log.length > 0) {
        h += '<div class="table-container"><table class="data-table"><thead><tr><th>Time</th><th>Team</th><th>Strategy</th><th>Task</th></tr></thead><tbody>';
        log.slice(-10).reverse().forEach(e => { h += `<tr><td style="color:var(--text-muted)">${esc((e.timestamp||'').slice(0,19))}</td><td style="color:var(--cyan)">${esc(e.team_name)}</td><td>${esc(e.strategy)}</td><td>${esc((e.task||'').slice(0,60))}</td></tr>`; });
        h += '</tbody></table></div>';
    } else h += '<p class="text-muted">No history.</p>';
    el.innerHTML = h;
}
async function showCreateTeamPrompt() { const n = prompt('Team name:'); if(!n) return; const a = prompt('Agent IDs (comma-separated):'); if(!a) return; const s = prompt('Strategy (sequential/parallel/lead-delegate):','sequential')||'sequential'; const r = await apiPost('/api/v1/multi-agents/teams',{name:n,agent_ids:a.split(',').map(s=>s.trim()),strategy:s}); if(r&&r.status==='created') { alert('Created!'); renderMultiAgentsExt(document.getElementById('ext-detail-body')); } }
async function deleteTeam(id) { if(!confirm('Delete team?')) return; await apiDelete('/api/v1/multi-agents/teams/'+id); renderMultiAgentsExt(document.getElementById('ext-detail-body')); }

// ═══ Install Extension ═══
function showInstallExtension() { document.getElementById('modal-install-ext').classList.remove('hidden'); document.getElementById('install-ext-url').value=''; const term = document.getElementById('install-ext-terminal'); if(term) { term.innerHTML=''; term.style.display='none'; } }
function installTermLog(msg, color = '#00ff00') { const term = document.getElementById('install-ext-terminal'); if (!term) return; term.style.display = 'block'; const div = document.createElement('div'); div.style.color = color; div.style.marginBottom = '4px'; div.textContent = '> ' + msg; term.appendChild(div); term.scrollTop = term.scrollHeight; }
async function installExtension() {
    const u = document.getElementById('install-ext-url').value.trim();
    if(!u) return alert('URL required.');
    const btn = document.getElementById('btn-install-ext');
    btn.disabled = true;
    btn.textContent = '⏳ Installing...';

    // Clear and show terminal
    const term = document.getElementById('install-ext-terminal');
    if(term) { term.innerHTML = ''; term.style.display = 'block'; }
    installTermLog('Initializing installation...', '#88aaff');

    const steps = [
        'Cloning Git repository (depth=1)...',
        'Validating tubecli-extension.json manifest...',
        'Resolving Python (PIP) dependencies if any...',
        'Resolving Node.js (NPM) dependencies if any...',
        'Loading extension module...'
    ];
    let stepIdx = 0;
    const termInterval = setInterval(() => {
        if (stepIdx < steps.length) {
            installTermLog(steps[stepIdx], '#aaaaaa');
            stepIdx++;
        }
    }, 1500);

    try {
        const r = await apiPost('/api/v1/market/items/install-git', {git_url: u});
        clearInterval(termInterval);

        if(r && r.status === 'success') {
            installTermLog('🎉 Installation Complete!', '#00ff00');
            if(r.message) installTermLog(r.message, '#00ff00');
            btn.textContent = '✅ Installed';
            btn.style.background = 'linear-gradient(135deg, #22c55e, #10b981)';
            setTimeout(() => {
                closeModal('modal-install-ext');
                loadExtensions();
                btn.disabled = false;
                btn.textContent = '🚀 Install';
                btn.style.background = '';
            }, 2000);
        } else {
            installTermLog('❌ Installation Failed: ' + (r?.message || 'Unknown error'), '#ff4444');
            btn.disabled = false;
            btn.textContent = '🚀 Install';
        }
    } catch(e) {
        clearInterval(termInterval);
        installTermLog('❌ Error: ' + e.message, '#ff4444');
        btn.disabled = false;
        btn.textContent = '🚀 Install';
    }
}

// ═══════════════════════════════════════════════════════════
// ═══ API MANAGER PAGE ═══
// ═══════════════════════════════════════════════════════════

// Group config: icon, label, description (vi/en)
const API_GROUPS = {
    'health': { icon: '💓', label: 'Health', desc_vi: 'Kiểm tra trạng thái server', desc_en: 'Server health check' },
    'agents': { icon: 'smart_toy', label: 'Agents', desc_vi: 'Quản lý AI agents, tạo, sửa, xóa, chat', desc_en: 'Manage AI agents — create, edit, delete, chat' },
    'skills': { icon: '⚡', label: 'Skills', desc_vi: 'Quản lý kỹ năng agent, chạy skill', desc_en: 'Manage agent skills, run skills' },
    'workflows': { icon: '🔄', label: 'Workflows', desc_vi: 'Tạo và quản lý workflow tự động', desc_en: 'Create and manage automated workflows' },
    'nodes': { icon: '🧩', label: 'Nodes', desc_vi: 'Danh sách node workflow khả dụng', desc_en: 'List available workflow nodes' },
    'extensions': { icon: '📦', label: 'Extensions', desc_vi: 'Quản lý extension: bật/tắt, cài đặt, cập nhật', desc_en: 'Manage extensions: enable/disable, install, update' },
    'system': { icon: '⚙️', label: 'System', desc_vi: 'Phiên bản, cập nhật hệ thống', desc_en: 'Version info, system updates' },
    'settings': { icon: '🔧', label: 'Settings', desc_vi: 'Cài đặt hệ thống (ngôn ngữ, proxy...)', desc_en: 'System settings (language, proxy...)' },
    'cloud-api': { icon: '☁️', label: 'Cloud API', desc_vi: 'Quản lý API key cho Gemini, OpenAI, Claude...', desc_en: 'Manage API keys for Gemini, OpenAI, Claude...' },
    'downloader': { icon: '📥', label: 'Downloader', desc_vi: 'Tải video TikTok & Douyin, quét kênh', desc_en: 'Download TikTok & Douyin videos, scan channels' },
    'ollama': { icon: '🧠', label: 'Ollama', desc_vi: 'Quản lý mô hình AI local', desc_en: 'Manage local AI models' },
    'other': { icon: '📡', label: 'Other', desc_vi: 'Các API khác', desc_en: 'Other APIs' },
};

// i18n description overrides for specific endpoints
const API_DESC_VI = {
    '/api/v1/health': 'Kiểm tra server đang chạy',
    '/api/v1/agents': { 'get': 'Danh sách tất cả agents', 'post': 'Tạo agent mới' },
    '/api/v1/agents/generate': 'Tạo agent bằng AI',
    '/api/v1/agents/{agent_id}': { 'get': 'Chi tiết một agent', 'put': 'Cập nhật agent', 'delete': 'Xóa agent' },
    '/api/v1/agents/{agent_id}/chat': 'Chat với agent',
    '/api/v1/skills': { 'get': 'Danh sách kỹ năng', 'post': 'Tạo kỹ năng mới' },
    '/api/v1/skills/{skill_id}': { 'get': 'Chi tiết kỹ năng', 'delete': 'Xóa kỹ năng' },
    '/api/v1/skills/{skill_id}/run': 'Chạy kỹ năng',
    '/api/v1/workflows': { 'get': 'Danh sách workflows' },
    '/api/v1/workflows/run': 'Chạy workflow',
    '/api/v1/workflows/save-as-skill': 'Lưu workflow thành skill',
    '/api/v1/extensions': 'Danh sách extension',
    '/api/v1/extensions/{name}/enable': 'Bật extension',
    '/api/v1/extensions/{name}/disable': 'Tắt extension',
    '/api/v1/extensions/install': 'Cài extension từ Git',
    '/api/v1/system/version': 'Phiên bản hiện tại',
    '/api/v1/system/check-update': 'Kiểm tra cập nhật',
    '/api/v1/system/update': 'Cập nhật hệ thống',
    '/api/v1/settings/language': { 'get': 'Lấy ngôn ngữ hiện tại', 'post': 'Đổi ngôn ngữ' },
};

let _apiSpec = null; // cached spec

async function loadApiManagerPage() {
    document.getElementById('api-base-display').textContent = API;
    const el = document.getElementById('api-endpoints-list');

    try {
        const resp = await fetch(API + '/openapi.json');
        _apiSpec = await resp.json();
        renderApiGroups(_apiSpec, el);
    } catch(e) {
        el.innerHTML = '<p class="text-muted" style="padding:20px">Cannot load API spec. Check if server is running.</p>';
    }
}

function renderApiGroups(spec, el) {
    const paths = spec.paths || {};
    const lang = (document.documentElement.lang || 'en').startsWith('vi') ? 'vi' : 'en';

    // Group endpoints by prefix
    const groups = {};
    Object.entries(paths).forEach(([path, methods]) => {
        Object.entries(methods).forEach(([method, info]) => {
            if (!['get','post','put','delete','patch'].includes(method)) return;
            // Determine group from path
            const parts = path.replace('/api/v1/', '').split('/');
            let groupKey = parts[0] || 'other';
            if (groupKey === '{name}' || groupKey === '{agent_id}' || groupKey === '{skill_id}') groupKey = 'other';

            if (!groups[groupKey]) groups[groupKey] = [];

            // Get description
            let desc = info.summary || info.description || '';
            const viDesc = API_DESC_VI[path];
            if (lang === 'vi' && viDesc) {
                desc = typeof viDesc === 'string' ? viDesc : (viDesc[method] || desc);
            }

            groups[groupKey].push({ path, method, desc, info, tags: info.tags || [] });
        });
    });

    // Render groups
    let html = '';
    const orderKeys = Object.keys(API_GROUPS);
    const allGroupKeys = [...new Set([...orderKeys.filter(k => groups[k]), ...Object.keys(groups)])];

    allGroupKeys.forEach(key => {
        const items = groups[key];
        if (!items || items.length === 0) return;
        const grp = API_GROUPS[key] || { icon: '📡', label: key.charAt(0).toUpperCase() + key.slice(1), desc_vi: '', desc_en: '' };
        const grpDesc = lang === 'vi' ? grp.desc_vi : grp.desc_en;

        html += `<div class="api-group open" data-group="${key}">
            <div class="api-group-header" onclick="this.parentElement.classList.toggle('open')">
                <span class="group-icon">${grp.icon}</span>
                <span class="group-title">${grp.label}</span>
                <span style="font-size:0.75rem;color:var(--text-muted)">${esc(grpDesc)}</span>
                <span class="group-count">${items.length}</span>
                <span class="group-arrow">▶</span>
            </div>
            <div class="api-group-body">`;

        items.forEach(ep => {
            html += `<div class="api-row" data-path="${esc(ep.path)}" data-method="${ep.method}" onclick="openApiTest('${esc(ep.method)}','${esc(ep.path)}','${esc(ep.desc.replace(/'/g,''))}')">
                <span class="method-badge method-${ep.method}">${ep.method}</span>
                <span class="api-path">${esc(ep.path)}</span>
                <span class="api-desc">${esc(ep.desc)}</span>
                <button class="btn-test">▶ Test</button>
            </div>`;
        });

        html += '</div></div>';
    });

    el.innerHTML = html;
}

function filterApiEndpoints() {
    const q = document.getElementById('api-search').value.toLowerCase().trim();
    document.querySelectorAll('.api-row').forEach(row => {
        const path = (row.dataset.path || '').toLowerCase();
        const method = (row.dataset.method || '').toLowerCase();
        const desc = (row.querySelector('.api-desc')?.textContent || '').toLowerCase();
        row.classList.toggle('hidden', q && !path.includes(q) && !method.includes(q) && !desc.includes(q));
    });
    document.querySelectorAll('.api-group').forEach(grp => {
        const visibleRows = grp.querySelectorAll('.api-row:not(.hidden)');
        grp.style.display = visibleRows.length > 0 ? '' : 'none';
        if (q && visibleRows.length > 0) grp.classList.add('open');
    });
}

// === API Test Runner (inline below clicked row) ===
let _testMethod = 'GET', _testPath = '';

function openApiTest(method, path, desc, event) {
    if (event) event.stopPropagation();
    _testMethod = method.toUpperCase();
    _testPath = path;

    // Remove any existing inline test panel
    const existing = document.getElementById('api-test-inline');
    if (existing) existing.remove();

    // Find the clicked row
    const rows = document.querySelectorAll('.api-row');
    let targetRow = null;
    rows.forEach(r => {
        if (r.dataset.path === path && r.dataset.method === method) targetRow = r;
    });
    if (!targetRow) return;

    // Build param inputs
    const pathParams = (path.match(/\{(\w+)\}/g) || []).map(p => p.slice(1,-1));
    
    let queryParams = [];
    if (typeof _apiSpec !== 'undefined' && _apiSpec?.paths?.[path]?.[method]) {
        const specParams = _apiSpec.paths[path][method].parameters || [];
        specParams.forEach(p => {
            if (p.in === 'query') queryParams.push(p.name);
        });
    }

    let phtml = '';
    pathParams.forEach(p => {
        phtml += `<div class="api-test-params-group">
            <label>${p}</label>
            <input type="text" id="param-path-${p}" placeholder="Enter ${p}...">
        </div>`;
    });
    
    queryParams.forEach(p => {
        phtml += `<div class="api-test-params-group">
            <label>${p} <span style="color:var(--text-muted);font-weight:normal;font-size:0.8rem;">(query)</span></label>
            <input type="text" id="param-query-${p}" data-query-param="${p}" placeholder="Enter ${p}...">
        </div>`;
    });

    // Add request body if POST/PUT with JSON example
    if (['POST','PUT','PATCH'].includes(_testMethod)) {
        let exBody = '{}';
        if (_apiSpec && _apiSpec.paths[path] && _apiSpec.paths[path][method]) {
            const rb = _apiSpec.paths[path][method].requestBody;
            if (rb) {
                const schema = rb.content?.['application/json']?.schema;
                if (schema) {
                    exBody = JSON.stringify(buildExample(schema, _apiSpec), null, 2);
                }
            }
        }
        phtml += `<div class="api-test-params-group">
            <label>Request Body (JSON)</label>
            <textarea id="param-body" rows="6" style="width:100%;padding:8px 12px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text);font-family:'JetBrains Mono',monospace;font-size:.82rem;">${esc(exBody)}</textarea>
        </div>`;
    }

    // Create inline panel
    const panel = document.createElement('div');
    panel.id = 'api-test-inline';
    panel.className = 'api-test-panel';
    panel.innerHTML = `
        <div class="api-test-header">
            <span class="method-badge method-${method}">${_testMethod}</span>
            <code style="flex:1;font-size:14px;">${esc(path)}</code>
            <button class="btn-sm" onclick="closeApiTest()" style="background:var(--red);">✕ Đóng</button>
        </div>
        <p style="color:var(--text-muted);font-size:13px;margin:8px 0;">${esc(desc)}</p>
        <div>${phtml}</div>
        <div style="display:flex;gap:8px;margin-top:12px;">
            <button class="btn-primary" onclick="runApiTest()" id="btn-run-test">▶ Run Test</button>
        </div>
        <div id="api-test-response" class="api-response hidden">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <span id="api-test-status" style="font-weight:700;"></span>
                <button class="btn-sm" onclick="copyApiResponse()">📋 Copy</button>
            </div>
            <pre id="api-test-body" style="max-height:400px;overflow:auto;font-size:12px;white-space:pre-wrap;"></pre>
        </div>`;

    // Insert right after the clicked row
    targetRow.insertAdjacentElement('afterend', panel);
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Build example JSON from OpenAPI schema
function buildExample(schema, spec) {
    if (!schema) return {};
    // Resolve $ref
    if (schema['$ref']) {
        const refPath = schema['$ref'].replace('#/', '').split('/');
        let resolved = spec;
        refPath.forEach(p => { resolved = resolved?.[p]; });
        return buildExample(resolved, spec);
    }
    // Handle anyOf (Pydantic Optional types)
    if (schema.anyOf) {
        const nonNull = schema.anyOf.find(s => s.type !== 'null');
        if (nonNull) return buildExample(nonNull, spec);
        return null;
    }
    if (schema.properties) {
        const obj = {};
        Object.entries(schema.properties).forEach(([k, v]) => {
            if (v['$ref']) {
                obj[k] = buildExample(v, spec);
            } else if (v.anyOf) {
                const nonNull = v.anyOf.find(s => s.type !== 'null');
                if (nonNull) {
                    obj[k] = buildExample(nonNull, spec);
                } else {
                    obj[k] = null;
                }
            } else if (v.type === 'array') {
                obj[k] = v.items ? [buildExample(v.items, spec)] : [];
            } else if (v.type === 'object') {
                obj[k] = v.properties ? buildExample(v, spec) : {};
            } else {
                obj[k] = v.default !== undefined ? v.default
                    : v.example !== undefined ? v.example
                    : v.type === 'string' ? (v.enum ? v.enum[0] : '')
                    : v.type === 'integer' || v.type === 'number' ? 0
                    : v.type === 'boolean' ? false : null;
            }
        });
        return obj;
    }
    // Handle primitive types directly
    if (schema.type === 'string') return schema.default !== undefined ? schema.default : '';
    if (schema.type === 'integer' || schema.type === 'number') return schema.default !== undefined ? schema.default : 0;
    if (schema.type === 'boolean') return schema.default !== undefined ? schema.default : false;
    return {};
}

function closeApiTest() {
    const panel = document.getElementById('api-test-inline');
    if (panel) panel.remove();
}

async function runApiTest() {
    const btn = document.getElementById('btn-run-test');
    btn.disabled = true; btn.textContent = '⏳ Running...';

    // Build URL with path and query params
    let url = _testPath;
    const pathParams = (_testPath.match(/\{(\w+)\}/g) || []).map(p => p.slice(1,-1));
    pathParams.forEach(p => {
        const val = document.getElementById('param-path-' + p)?.value || '';
        url = url.replace(`{${p}}`, encodeURIComponent(val));
    });

    const queryInputs = document.querySelectorAll('input[data-query-param]');
    if (queryInputs.length > 0) {
        const params = new URLSearchParams();
        queryInputs.forEach(inp => {
            if (inp.value && inp.value.trim() !== '') {
                params.append(inp.getAttribute('data-query-param'), inp.value);
            }
        });
        const qs = params.toString();
        if (qs) url += (url.includes('?') ? '&' : '?') + qs;
    }

    const fetchOpts = { method: _testMethod, headers: {} };
    if (['POST','PUT','PATCH'].includes(_testMethod)) {
        const bodyEl = document.getElementById('param-body');
        if (bodyEl) {
            let bodyText = bodyEl.value.trim();
            // Auto-fix common JSON mistakes: single quotes → double quotes
            if (bodyText) {
                // Replace single-quoted string values with double-quoted
                bodyText = bodyText.replace(/:\s*'([^']*)'/g, ': "$1"');
                // Remove trailing commas before } or ]
                bodyText = bodyText.replace(/,\s*([}\]])/g, '$1');
                bodyEl.value = bodyText;
            }
            // Validate JSON
            try {
                JSON.parse(bodyText);
            } catch(e) {
                const respDiv = document.getElementById('api-test-response');
                const statusEl = document.getElementById('api-test-status');
                const bodyPre = document.getElementById('api-test-body');
                statusEl.innerHTML = `<span style="color:var(--red)">❌ Invalid JSON</span>`;
                bodyPre.textContent = `JSON không hợp lệ: ${e.message}\n\nLưu ý: JSON phải dùng dấu nháy kép (") chứ không phải nháy đơn (')\n\nBody hiện tại:\n${bodyText}`;
                respDiv.classList.remove('hidden');
                btn.disabled = false; btn.textContent = '▶ Run Test';
                return;
            }
            fetchOpts.headers['Content-Type'] = 'application/json';
            fetchOpts.body = bodyText;
        }
    }

    const respDiv = document.getElementById('api-test-response');
    const statusEl = document.getElementById('api-test-status');
    const bodyEl = document.getElementById('api-test-body');

    try {
        const t0 = Date.now();
        const res = await fetch(url, fetchOpts);
        const elapsed = Date.now() - t0;
        const text = await res.text();
        let formatted = text;
        try { formatted = JSON.stringify(JSON.parse(text), null, 2); } catch(e) {}

        statusEl.innerHTML = `<span style="color:${res.ok?'var(--green)':'var(--red)'}"> ${res.status} ${res.statusText}</span> <span style="color:var(--text-muted);font-weight:400;font-size:.8rem;">(${elapsed}ms)</span>`;
        bodyEl.textContent = formatted;
        respDiv.classList.remove('hidden');
    } catch(e) {
        statusEl.innerHTML = `<span style="color:var(--red)">Error</span>`;
        bodyEl.textContent = e.message;
        respDiv.classList.remove('hidden');
    }
    btn.disabled = false; btn.textContent = '▶ Run Test';
}

function copyApiResponse() {
    const text = document.getElementById('api-test-body').textContent;
    navigator.clipboard.writeText(text).then(() => alert('Copied!'));
}

// ═══ API Key Management ═══
function _resetAddKeyModal() {
    document.getElementById('add-key-value').value = '';
    const acc = document.getElementById('add-key-account'); if (acc) acc.value = '';
    const em = document.getElementById('add-key-email'); if (em) em.value = '';
    document.getElementById('add-key-label').value = `key_${Math.floor(Date.now() / 1000)}`;
    const res = document.getElementById('add-key-result'); if (res) res.style.display = 'none';
}
function showAddApiKey() {
    _resetAddKeyModal();
    buildAddKeyProviderSelect();
    document.getElementById('modal-add-key').classList.remove('hidden');
}
function prefillAddKey(provider) {
    _resetAddKeyModal();
    buildAddKeyProviderSelect(provider);
    document.getElementById('modal-add-key').classList.remove('hidden');
}

function _showAddKeyResult(msg, kind) {
    const box = document.getElementById('add-key-result');
    if (!box) return;
    const colors = { ok:['rgba(34,197,94,.14)','var(--green)'], warn:['rgba(234,179,8,.14)','var(--yellow)'], err:['rgba(239,68,68,.14)','var(--red)'] };
    const [bg, fg] = colors[kind] || colors.warn;
    box.style.display = ''; box.style.background = bg; box.style.color = fg; box.textContent = msg;
}

// Save the key, then TEST it and report the real result inline — no more
// "Added!" alert on a key that was never checked, and no bare "Failed." that
// hides the backend's reason.
async function addApiKey() {
    const sel = document.getElementById('add-key-provider');
    const prov = sel.value;
    const meta = (window._cloudProviders || []).find(p => p.id === prov) || {};
    const key = document.getElementById('add-key-value').value.trim();
    const label = document.getElementById('add-key-label').value.trim() || 'default';
    if (!key) return _showAddKeyResult(T('add_key.key_required'), 'err');

    const btn = document.getElementById('add-key-save-btn');
    btn.disabled = true;
    _showAddKeyResult(T('add_key.saving'), 'warn');

    try {
        let addRes;
        if (meta.compound) {
            const account_id = document.getElementById('add-key-account').value.trim();
            const email = document.getElementById('add-key-email').value.trim();
            if (!account_id) { btn.disabled = false; return _showAddKeyResult(T('add_key.account_required'), 'err'); }
            addRes = await apiPost('/api/v1/cloud-api/cloudflare/profiles', { api_token: key, account_id, email, label });
        } else {
            addRes = await apiPost('/api/v1/cloud-api/keys', { provider: prov, api_key: key, label });
        }
        // apiPost surfaces backend HTTPException detail; show it rather than "Failed."
        if (!addRes || (addRes.status && addRes.status === 'error') || addRes.detail) {
            return _showAddKeyResult((addRes && (addRes.detail || addRes.message)) || T('add_key.failed'), 'err');
        }
        // Now verify it and report honestly.
        _showAddKeyResult(T('add_key.testing'), 'warn');
        const t = await apiPost('/api/v1/cloud-api/keys/test', { provider: prov, label });
        if (t && t.status === 'success') _showAddKeyResult('✅ ' + (t.message || T('add_key.verified')), 'ok');
        else if (t && t.status === 'info') _showAddKeyResult('◐ ' + (t.message || T('cloud_api.unverified')), 'warn');
        else _showAddKeyResult('⚠️ ' + ((t && (t.detail || t.message)) || T('add_key.test_failed')), 'err');
        renderCloudApiExt(_cloudExtBody());
    } catch (e) {
        _showAddKeyResult(String(e), 'err');
    } finally {
        btn.disabled = false;
    }
}

async function enableApiKeyExt(provider, label) {
    const r = await apiPost('/api/v1/cloud-api/keys/enable', { provider, label });
    if (r && r.status === 'success') renderCloudApiExt(_cloudExtBody());
    else alert((r && (r.detail || r.message)) || T('add_key.failed'));
}
async function testApiKey(provider, label = 'default') {
    const r = await apiPost('/api/v1/cloud-api/keys/test', {provider, label});
    if (r) {
        if (r.status === 'success') alert(`✅ ${r.message}`);
        else if (r.status === 'info') alert(`◐ ${r.message}`);   // stored, not verified
        else alert(`❌ ${r.detail || r.message || r.status}`);
    }
    // Reflect the new verified/active state in the table.
    renderCloudApiExt(_cloudExtBody());
}

// ═══════════════════════════════════════════════════════════
// ═══ AGENT CRUD (unchanged logic) ═══
// ═══════════════════════════════════════════════════════════
let currentChatAgentId = null;

async function openChatAgent(id, name) { currentChatAgentId = id; document.getElementById('chat-agent-name').textContent = name; document.getElementById('chat-input').value = ''; document.getElementById('modal-chat').classList.remove('hidden'); const d = await apiGet('/api/v1/agents/'+id); renderChatHistory(d?.history_log||[]); }
function renderChatHistory(history) { const c = document.getElementById('chat-history'); if(!history.length) { c.innerHTML='<p class="text-muted" style="text-align:center">Say hello!</p>'; return; } c.innerHTML = history.map(m => { const u=m.role==='user'; return `<div style="display:flex;justify-content:${u?'flex-end':'flex-start'};width:100%"><div style="background:${u?'var(--blue)':'var(--bg3)'};color:${u?'#fff':'var(--text)'};padding:10px 14px;border-radius:8px;max-width:80%;white-space:pre-wrap;font-size:.9rem">${esc(m.content)}${m.skill_used?`<div style="font-size:.75rem;color:var(--green);margin-top:4px">⚡ ${esc(m.skill_used)}</div>`:''}</div></div>`; }).join(''); c.scrollTop=c.scrollHeight; }
async function sendChatMessage() { if(!currentChatAgentId) return; const inp=document.getElementById('chat-input'); const msg=inp.value.trim(); if(!msg) return; inp.value=''; const c=document.getElementById('chat-history'); if(c.innerHTML.includes('Say hello')) c.innerHTML=''; c.innerHTML+=`<div style="display:flex;justify-content:flex-end;width:100%;margin-top:12px"><div style="background:var(--blue);color:#fff;padding:10px 14px;border-radius:8px;max-width:80%;white-space:pre-wrap;font-size:.9rem">${esc(msg)}</div></div><div id="chat-typing" style="display:flex;justify-content:flex-start;width:100%;margin-top:12px"><div style="background:var(--bg3);color:var(--text-muted);padding:10px 14px;border-radius:8px;font-size:.9rem">Typing...</div></div>`; c.scrollTop=c.scrollHeight; const r=await apiPost('/api/v1/agents/'+currentChatAgentId+'/chat',{message:msg}); document.getElementById('chat-typing')?.remove(); if(r) renderChatHistory(r.history); }

function showCreateAgent() {
    if (document.getElementById('btn-test-agent')) {
        document.getElementById('btn-test-agent').style.display = 'none';
    }
    const statusPanel = document.getElementById('schedule-status-panel');
    if (statusPanel) {
        statusPanel.style.display = 'none';
    }
    document.getElementById('agent-modal-title').textContent = T('agent_modal.create_title') || 'Create Agent';
    document.getElementById('agent-id').value='';
    document.getElementById('agent-id-visible').value='';
    document.getElementById('agent-id-row').style.display='none';
    document.getElementById('agent-name').value='';
    document.getElementById('agent-desc').value='';
    document.getElementById('agent-prompt').value='You are a helpful AI assistant.';
    document.getElementById('agent-icon').value='smart_toy';
    document.getElementById('agent-interests').value='';
    document.getElementById('agent-behavior').value='{\n  "dailyRoutine": {},\n  "workHabits": {}\n}';
    document.getElementById('agent-proxy-mode').value='none';
    document.getElementById('agent-proxy').value='';
    onProxyModeChange();
    document.getElementById('agent-schedule-enable').checked=false;
    document.getElementById('agent-timezone').value='Asia/Ho_Chi_Minh';
    if (document.getElementById('agent-language')) {
        document.getElementById('agent-language').value = 'auto';
    }
    document.getElementById('agent-schedule-repeat').value='daily';
    document.getElementById('agent-schedule-interval').value='60';
    document.getElementById('agent-schedule-start').value='08:00';
    document.getElementById('agent-schedule-end').value='22:00';
    document.getElementById('agent-schedule-max-runs').value='10';
    document.querySelectorAll('.agent-day-cb').forEach((cb,i)=>cb.checked=i<5);
    onScheduleRepeatChange();
    document.getElementById('agent-scraping-enable').checked=false;
    document.getElementById('agent-scraper-limit').value='10000';
    document.getElementById('agent-scraper-format').value='json';
    document.getElementById('agent-tg-token').value='';
    document.getElementById('agent-tg-chat').value='';
    document.getElementById('agent-ms-token').value='';
    document.getElementById('agent-ms-page').value='';
    document.getElementById('agent-ms-php').value='';
    document.getElementById('agent-ms-skill').value='';
    populateAgentProfiles([]);
    populateAgentSkills([]);
    document.querySelector('.agent-tab-btn[data-atab="identity"]').click();
    document.getElementById('modal-agent').classList.remove('hidden');
    // Load model dropdowns with global default (async, non-blocking)
    apiGet('/api/v1/settings').then(s => {
        const defaultModel = s?.default_model || 'qwen:latest';
        populateAgentModelDropdown('chatbot', defaultModel);
        populateAgentModelDropdown('browser', '');
        setTimeout(updateScraperSettingsAIInfo, 100);
    }).catch(() => {
        populateAgentModelDropdown('chatbot', 'qwen:latest');
        populateAgentModelDropdown('browser', '');
        setTimeout(updateScraperSettingsAIInfo, 100);
    });
}

async function openEditAgent(id, btn) {
    let originalHtml = '';
    if (btn) {
        btn.disabled = true;
        originalHtml = btn.innerHTML;
        btn.innerHTML = '<span class="spinner" style="width:12px;height:12px;border-width:2px;display:inline-block;margin-right:4px;"></span>' + (originalHtml.includes('span') ? '' : ' ') + originalHtml;
    }
    try {
        const d = await apiGet('/api/v1/agents/'+id);
        if (!d) return alert('Failed');
        document.getElementById('agent-modal-title').textContent = (T('agent_modal.edit_title') || 'Edit:') + ' ' + d.name;
        document.getElementById('agent-id').value=d.id;
        document.getElementById('agent-id-visible').value = d.id || '';
        document.getElementById('agent-id-row').style.display = d.id ? '' : 'none';
        document.getElementById('agent-name').value=d.name||'';
        document.getElementById('agent-desc').value=d.description||'';
        document.getElementById('agent-prompt').value=d.system_prompt||'';
        let iconVal = d.avatar_icon || 'smart_toy';
        if (iconVal === 'SMART_TOY' || iconVal === 'smart_toy') iconVal = 'smart_toy';
        document.getElementById('agent-icon').value = iconVal;
        const p=d.persona||{};
        document.getElementById('agent-interests').value=(p.interests||[]).join(', ');
        document.getElementById('agent-behavior').value=JSON.stringify({dailyRoutine:(d.routine||{}).dailyRoutine||{},workHabits:(d.routine||{}).workHabits||{}},null,2);
        // Load language
        const agentLangEl = document.getElementById('agent-language');
        if (agentLangEl) agentLangEl.value = d.language || 'auto';
        const pp=d.proxy_provider||{mode:'none'};
        document.getElementById('agent-proxy-mode').value=pp.mode||'none';
        document.getElementById('agent-proxy').value=d.proxy_config||'';
        onProxyModeChange();
        if (pp.mode === 'dynamic') {
            document.getElementById('agent-proxy-api').value = pp.api_url || '';
            document.getElementById('agent-proxy-api-key').value = pp.api_key || '';
            document.getElementById('agent-proxy-location').value = pp.location || '';
        }

        // Populate Automated Schedule fields
        const sched = d.schedule || {};
        const sched_enabled = (d.schedule_enabled !== undefined) ? d.schedule_enabled : (sched.enabled || false);
        document.getElementById('agent-schedule-enable').checked = sched_enabled;
        document.getElementById('agent-schedule-repeat').value = d.schedule_repeat || sched.repeat || 'daily';
        document.getElementById('agent-schedule-interval').value = sched.interval || '60';
        document.getElementById('agent-schedule-start').value = d.schedule_start_time || sched.start_time || '08:00';
        document.getElementById('agent-schedule-end').value = d.schedule_end_time || sched.end_time || '22:00';
        document.getElementById('agent-schedule-max-runs').value = d.schedule_max_runs || sched.max_runs || '10';
        onScheduleRepeatChange();
        
        // Active days
        const activeDays = d.schedule_active_days || sched.active_days || ['mon', 'tue', 'wed', 'thu', 'fri'];
        document.querySelectorAll('.agent-day-cb').forEach(cb => {
            cb.checked = activeDays.includes(cb.value);
        });

        // Populate scraper settings
        document.getElementById('agent-scraping-enable').checked = (d.enable_scraping !== undefined) ? d.enable_scraping : false;
        document.getElementById('agent-scraper-limit').value = d.scraper_text_limit || '10000';
        document.getElementById('agent-scraper-format').value = d.script_output_format || 'json';

        // Populate Telegram/Messenger settings
        document.getElementById('agent-tg-token').value = d.telegram_token || '';
        document.getElementById('agent-tg-chat').value = d.telegram_chat_id || '';
        document.getElementById('agent-ms-token').value = d.messenger_token || '';
        document.getElementById('agent-ms-page').value = d.messenger_page_id || '';
        document.getElementById('agent-ms-php').value = d.messenger_php_url || '';
        document.getElementById('agent-ms-skill').value = d.direct_trigger_skill_id || '';
        // Populate Automated Schedule Status Panel
        updateScheduleStatusPanel(d);
        updateScraperSettingsAIInfo();

        await populateAgentProfiles(d.allowed_profiles || []);
        await populateAgentSkills(d.allowed_skills || []);

        if (document.getElementById('btn-test-agent')) {
            document.getElementById('btn-test-agent').style.display = 'inline-block';
        }
        if (document.getElementById('btn-regen-kw-main')) {
            document.getElementById('btn-regen-kw-main').style.display = 'inline-block';
        }
        // Re-run whichever tab is open, for THIS agent.
        //
        // Tab content is fetched by the click handler and nowhere else, and this
        // path — unlike the create-agent path above — does not reset to the
        // first tab. So opening agent B while the Run Log tab was left open from
        // agent A swapped the title and left A's runs on screen underneath it,
        // which reads as one shared log for every agent. The data was never
        // shared: the panel was simply never told to reload.
        const openTab = document.querySelector('#modal-agent .agent-tab-btn.active');
        if (openTab && ['runlog', 'history'].includes(openTab.dataset.atab)) {
            if (openTab.dataset.atab === 'runlog') loadAgentRuns();
            else loadAgentHistory();
        }

        document.getElementById('modal-agent').classList.remove('hidden');
        // Load model dropdowns async (non-blocking, lazy)
        populateAgentModelDropdown('chatbot', d.model || 'qwen:latest');
        populateAgentModelDropdown('browser', d.browser_ai_model || '');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    }
}

async function regenerateKeywords() {
    const id = document.getElementById('agent-id').value;
    if (!id) return alert(T('agent_modal.save_first_test') || 'Save the agent first before regenerating keywords.');
    const btnTop = document.getElementById('btn-regen-keywords');
    const btnMain = document.getElementById('btn-regen-kw-main');
    const origTop = btnTop ? btnTop.innerHTML : '';
    const origMain = btnMain ? btnMain.innerHTML : '';
    if (btnTop) { btnTop.disabled = true; btnTop.innerHTML = '⏳ Đang tạo...'; }
    if (btnMain) { btnMain.disabled = true; btnMain.innerHTML = '⏳ Đang tạo...'; }
    try {
        // Save current agent state first (to persist current language)
        await saveAgent(true);
        // Trigger keyword regeneration
        const res = await apiPost('/api/v1/agents/' + id + '/regenerate_keywords', {});
        if (res && res.status === 'success') {
            // Show generating state in keyword display
            ['kw-morning-val','kw-afternoon-val','kw-evening-val','kw-night-val'].forEach(elId => {
                const el = document.getElementById(elId);
                if (el) el.innerHTML = '<span style="color:var(--cyan);font-style:italic">⏳ Đang tạo keyword mới...</span>';
            });
            // Refresh after ~15s to show new keywords
            setTimeout(async () => {
                const updated = await apiGet('/api/v1/agents/' + id);
                if (updated) updateScheduleStatusPanel(updated);
            }, 15000);
        } else {
            alert((T('agent_modal.regen_kw_failed') || 'Regeneration failed: ') + (res?.message || res?.detail || ''));
        }
    } catch(e) {
        alert('Error: ' + e.message);
    } finally {
        if (btnTop) { btnTop.disabled = false; btnTop.innerHTML = origTop; }
        if (btnMain) { btnMain.disabled = false; btnMain.innerHTML = origMain; }
    }
}

function updateScheduleStatusPanel(d) {
    const statusPanel = document.getElementById('schedule-status-panel');
    if (!statusPanel) return;
    statusPanel.style.display = 'block';

    // Keep data for the keyword editor and leave edit mode on re-render
    window._kwAgentData = d;
    _setKwEditMode(false);

    const schedule_enabled = (d.schedule_enabled !== undefined) ? d.schedule_enabled : (d.schedule && d.schedule.enabled) || false;

    // Next run countdown calculation
    if (schedule_enabled && d.schedule_next_run) {
        const nextRun = new Date(d.schedule_next_run);
        const now = new Date();
        const diffMs = nextRun - now;
        let timeStr = nextRun.toLocaleString(_lang || 'en');
        if (diffMs > 0) {
            const diffMins = Math.floor(diffMs / 60000);
            const hours = Math.floor(diffMins / 60);
            const mins = diffMins % 60;
            if (hours > 0) {
                timeStr += ' ' + T('agent_modal.in_hours_mins', {hours, mins});
            } else {
                timeStr += ' ' + T('agent_modal.in_mins', {mins});
            }
        } else {
            timeStr += ' ' + T('agent_modal.running_or_overdue');
        }
        document.getElementById('sched-next-run-val').textContent = timeStr;
        document.getElementById('sched-next-run-val').style.color = 'var(--green)';
    } else {
        document.getElementById('sched-next-run-val').textContent = T('agent_modal.not_scheduled') || 'Not scheduled';
        document.getElementById('sched-next-run-val').style.color = 'var(--text-muted)';
    }

    // Daily keywords check
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;

    const dk = d.routine?.daily_keywords;
    const isToday = dk && dk.date === todayStr;

    if (isToday) {
        const usedMeta = d.routine?.used_keywords_today;
        const usedToday = (usedMeta && usedMeta.date === todayStr) ? (usedMeta.used || {}) : {};

        const renderKwList = (period) => {
            const keywords = dk[period] || [];
            const usedList = usedToday[period] || [];
            if (!keywords.length) return `<span style="color:var(--text-muted)">${T('agent_modal.none') || 'None'}</span>`;
            return keywords.map(kw => {
                const isUsed = usedList.includes(kw);
                return isUsed
                    ? `<span style="text-decoration:line-through;opacity:0.45;margin-right:4px" title="Already used">${kw}</span><span style="font-size:10px;color:var(--green);margin-right:8px">✓</span>`
                    : `<span style="margin-right:8px;color:var(--text)">${kw}</span>`;
            }).join('');
        };

        document.getElementById('kw-morning-val').innerHTML = renderKwList('morning');
        document.getElementById('kw-afternoon-val').innerHTML = renderKwList('afternoon');
        document.getElementById('kw-evening-val').innerHTML = renderKwList('evening');
        document.getElementById('kw-night-val').innerHTML = renderKwList('night');
    } else {
        const placeholder = T('agent_modal.not_generated_today') || 'Not generated yet today';
        document.getElementById('kw-morning-val').textContent = placeholder;
        document.getElementById('kw-afternoon-val').textContent = placeholder;
        document.getElementById('kw-evening-val').textContent = placeholder;
        document.getElementById('kw-night-val').textContent = placeholder;
    }
}

// ── Manual keyword editing (Evolved Keywords) ──────────────────
const _KW_PERIODS = ['morning', 'afternoon', 'evening', 'night'];

function _setKwEditMode(on) {
    const editBtn = document.getElementById('btn-edit-keywords');
    const regenBtn = document.getElementById('btn-regen-keywords');
    const actions = document.getElementById('kw-edit-actions');
    if (editBtn) editBtn.style.display = on ? 'none' : 'flex';
    if (regenBtn) regenBtn.style.display = on ? 'none' : 'flex';
    if (actions) actions.style.display = on ? 'flex' : 'none';
}

function startEditKeywords() {
    const d = window._kwAgentData;
    if (!d) return;
    const dk = d.routine?.daily_keywords || {};
    _KW_PERIODS.forEach(p => {
        const el = document.getElementById('kw-' + p + '-val');
        if (!el) return;
        const kws = Array.isArray(dk[p]) ? dk[p] : [];
        el.innerHTML = `<textarea id="kw-edit-${p}" rows="3" style="width:100%;background:var(--ink-ghost-strong);border:1px solid var(--border);border-radius:6px;color:var(--text);font-size:0.8rem;padding:6px;resize:vertical" placeholder="${T('agent_modal.kw_edit_hint') || 'One keyword per line'}">${esc(kws.join('\n'))}</textarea>`;
    });
    _setKwEditMode(true);
}

async function saveEditKeywords() {
    const id = document.getElementById('agent-id').value;
    if (!id) return alert(T('agent_modal.save_first_test') || 'Save the agent first.');
    const payload = {};
    _KW_PERIODS.forEach(p => {
        const el = document.getElementById('kw-edit-' + p);
        payload[p] = (el?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
    });
    const res = await apiPut('/api/v1/agents/' + id + '/daily_keywords', payload);
    if (res && res.status === 'success' && res.agent) {
        updateScheduleStatusPanel(res.agent);
    } else {
        alert((T('agent_modal.save_error') || 'An error occurred: ') + (res?.error || res?.detail || res?.message || ''));
    }
}

function cancelEditKeywords() {
    if (window._kwAgentData) updateScheduleStatusPanel(window._kwAgentData);
    else _setKwEditMode(false);
}

async function populateAgentProfiles(allowed) { const d=await apiGet('/api/v1/browser/profiles'); const c=document.getElementById('agent-profiles-list'); if(!d?.profiles?.length) { c.innerHTML=`<p class="text-muted">${T('agent_modal.no_profiles') || 'No profiles.'}</p>`; return; } c.innerHTML=d.profiles.map(p=>`<label class="checkbox-item"><input type="checkbox" value="${esc(p.name)}" class="agent-profile-cb" ${allowed.includes(p.name)?'checked':''}>${esc(p.name)}</label>`).join(''); }
async function populateAgentSkills(allowed) {
    const d = await apiGet('/api/v1/skills');
    const c = document.getElementById('agent-skills-list');
    if (!d?.skills?.length) { c.innerHTML = `<p class="text-muted">${T('agent_modal.no_skills_found') || 'No skills found.'}</p>`; return; }

    // Type → color map for badges
    const typeColor = {
        'Skill': '#6366f1', 'Tool': '#0ea5e9', 'Automation': '#10b981',
        'Browser': '#f59e0b', 'API': '#8b5cf6', 'AI': '#ec4899',
    };
    // The same six hues darkened for the light palette. The badge writes the
    // type in its own hue over a 20% tint of that hue; those hues were picked
    // against #262626 and on a white card the pair collapses — Automation lands
    // at 2.1:1, Browser at 1.9 — while this badge is the only place the type is
    // written. Each value below clears 4.5:1 on its own tint. The stylesheet
    // picks between the two, so a theme flip under an open page repaints them.
    const typeColorLight = {
        'Skill': '#4338ca', 'Tool': '#075985', 'Automation': '#065f46',
        'Browser': '#92400e', 'API': '#6d28d9', 'AI': '#be185d',
    };
    // Type → icon
    const typeIcon = {
        'Skill': '⚡', 'Tool': '🔧', 'Automation': '🤖',
        'Browser': '🌐', 'API': '🔌', 'AI': '🧠',
    };

    c.innerHTML = d.skills.map(s => {
        const isSelected = allowed.includes(s.id);
        const color = typeColor[s.type] || '#6366f1';
        const colorLt = typeColorLight[s.type] || '#4338ca';
        const icon = typeIcon[s.type] || '⚡';
        return `
        <div class="skill-chip${isSelected ? ' selected' : ''}"
             data-skill-id="${esc(s.id)}"
             data-skill-name="${esc(s.name).toLowerCase()}"
             onclick="toggleSkillChip(this)"
             title="${esc(s.description || s.name)}"
             style="position:relative;display:inline-flex;align-items:center;gap:7px;padding:7px 13px;
                    border-radius:20px;cursor:pointer;font-size:.82rem;font-weight:500;
                    border:1.5px solid ${isSelected ? color : 'var(--border)'};
                    background:${isSelected ? color + '22' : 'var(--bg3)'};
                    color:${isSelected ? 'var(--text)' : 'var(--text-muted)'};
                    transition:all .18s ease;user-select:none">
            <span style="font-size:.9rem">${icon}</span>
            <span>${esc(s.name)}</span>
            <span class="skill-chip-type" style="--chip-lt:${colorLt};font-size:.7rem;padding:1px 6px;border-radius:10px;
                         background:${isSelected ? 'var(--hover-ghost-strong)' : color+'33'};
                         color:${isSelected ? 'var(--text)' : 'var(--chip-ink,' + color + ')'}">${esc(s.type)}</span>
            <input type="checkbox" class="agent-skill-cb" value="${esc(s.id)}" ${isSelected ? 'checked' : ''}
                   style="position:absolute;opacity:0;pointer-events:none">
        </div>`;
    }).join('');
    updateSkillCount();
}

function toggleSkillChip(el) {
    const cb = el.querySelector('input.agent-skill-cb');
    const selected = !cb.checked;
    cb.checked = selected;
    el.classList.toggle('selected', selected);
    // Get color from badge
    const badge = el.querySelector('span:last-of-type');
    if (selected) {
        const colorMatch = el.style.border.match(/#[0-9a-f]{6}/i) || ['', '#6366f1'];
        el.style.borderColor = colorMatch[0] || '#6366f1';
        el.style.background = (colorMatch[0] || '#6366f1') + '22';
        el.style.color = 'var(--text)';
        if (badge) badge.style.background = 'var(--hover-ghost-strong)', badge.style.color = 'var(--text)';
    } else {
        el.style.borderColor = 'var(--border)';
        el.style.background = 'var(--bg3)';
        el.style.color = 'var(--text-muted)';
        if (badge) { badge.style.background = ''; badge.style.color = ''; }
    }
    updateSkillCount();
}

function updateSkillCount() {
    const total = document.querySelectorAll('.agent-skill-cb').length;
    const selected = document.querySelectorAll('.agent-skill-cb:checked').length;
    const el = document.getElementById('agent-skills-count');
    if (el) el.textContent = selected === 0 ? T('agent_modal.skills_available', {total}) : T('agent_modal.skills_selected', {selected, total});
}

function filterSkillChips(query) {
    const q = (query || '').toLowerCase().trim();
    document.querySelectorAll('.skill-chip').forEach(chip => {
        const name = chip.dataset.skillName || '';
        chip.style.display = (!q || name.includes(q)) ? '' : 'none';
    });
}

// ─── Agent Model Selector Helpers ───────────────────────────────────────────
// type: 'chatbot' | 'browser'
// selId map: chatbot → 'agent-model', browser → 'agent-browser-model'

function _agentSelId(type) { return type === 'chatbot' ? 'agent-model' : 'agent-browser-model'; }
function _agentWarnId(type) { return type === 'chatbot' ? 'agent-model-warning' : 'agent-browser-model-warning'; }
function _agentFilterId(type) { return type === 'chatbot' ? 'agent-model-provider-filter' : 'agent-browser-model-provider-filter'; }

// Cache: avoid re-fetching Ollama/9Router within same modal session
const _agentModelCache = { cloudProviders: null, ollamaLoaded: {}, nrLoaded: {} };

async function _agentLoadOllama(sel) {
    let og = sel.querySelector('optgroup[label*="Ollama"]');
    if (og && og.querySelector('option:not([disabled])')) return; // already loaded
    let html = '';
    let ok = false;
    try {
        const r = await apiGet('/api/v1/ollama/models');
        if (r?.models?.length) {
            ok = true;
            html = '<optgroup label="🖥️ Ollama (Local)">' +
                r.models.map(m => `<option value="${esc(m.name||m)}">${esc(m.name||m)}</option>`).join('') +
                '</optgroup>';
        }
    } catch(e) {}
    if (!ok) html = '<optgroup label="🖥️ Ollama (Local)"><option disabled style="color:var(--text-muted)">⚠️ Ollama not running</option></optgroup>';
    if (og) { const tmp = document.createElement('div'); tmp.innerHTML = `<select>${html}</select>`; og.replaceWith(tmp.querySelector('optgroup')); }
    else sel.insertAdjacentHTML('afterbegin', html);
}

async function _agentLoad9Router(sel) {
    let og = sel.querySelector('optgroup[label*="9Router"]');
    if (og && og.querySelector('option:not([disabled])')) return; // already loaded
    let html = '';
    try {
        const nr = await apiGet('/api/v1/cloud-api/9router/status');
        if (nr?.running && nr.models?.length) {
            html = '<optgroup label="🔀 9Router (Local Proxy)">' +
                nr.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('') +
                '</optgroup>';
        }
    } catch(e) {}
    if (html) {
        if (og) { const tmp = document.createElement('div'); tmp.innerHTML = `<select>${html}</select>`; og.replaceWith(tmp.querySelector('optgroup')); }
        else { const ollamaOg = sel.querySelector('optgroup[label*="Ollama"]'); if(ollamaOg) ollamaOg.insertAdjacentHTML('afterend', html); else sel.insertAdjacentHTML('afterbegin', html); }
    }
}

function _agentRenderCloud(sel, cloudProviders) {
    if (!cloudProviders?.length) return;
    if (sel.querySelector('optgroup[label*="Gemini"], optgroup[label*="OpenAI"], optgroup[label*="Claude"]')) return;
    let html = '';
    cloudProviders.forEach(p => {
        if (!p.models?.length || p.id === '9router') return;
        const label = { gemini:'✨ Gemini', openai:'🤖 OpenAI', claude:'🧠 Claude', grok:'⚡ Grok', deepseek:'🔮 DeepSeek', openrouter:'🌐 OpenRouter' }[p.id] || p.id;
        html += `<optgroup label="☁️ ${esc(label)}">` + p.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('') + '</optgroup>';
    });
    if (html) sel.insertAdjacentHTML('beforeend', html);
}

function _agentEnsureOption(sel, model) {
    if (!model) return;
    const exists = Array.from(sel.options).some(o => o.value === model);
    if (!exists) sel.insertAdjacentHTML('afterbegin', `<option value="${esc(model)}" selected>${esc(model)}</option>`);
    sel.value = model;
}

/**
 * Populate agent model dropdown (lazy — only active provider loaded first).
 * @param {string} type - 'chatbot' | 'browser'
 * @param {string} selectedModel - model to pre-select
 */
async function populateAgentModelDropdown(type, selectedModel) {
    const sel = document.getElementById(_agentSelId(type));
    if (!sel) return;
    sel.innerHTML = '<option value="" disabled selected>⏳ Loading...</option>';

    // 1. Cloud providers (instant local call)
    let cloudProviders = _agentModelCache.cloudProviders;
    if (!cloudProviders) {
        try {
            const r = await apiGet('/api/v1/cloud-api/providers');
            cloudProviders = r?.providers || [];
            _agentModelCache.cloudProviders = cloudProviders;
        } catch(e) { cloudProviders = []; }
    }

    // 2. Detect provider of selectedModel
    const lower = (selectedModel || '').toLowerCase();
    const isCloud = cloudProviders.some(p => p.models?.includes(selectedModel));
    const is9R = lower.startsWith('9router') || lower.includes('9router');

    sel.innerHTML = ''; // clear loading placeholder

    // 3. Lazy-load: only active provider first
    if (isCloud) {
        _agentRenderCloud(sel, cloudProviders);
    } else if (is9R) {
        await _agentLoad9Router(sel);
        _agentRenderCloud(sel, cloudProviders);
    } else {
        // Default: Ollama
        await _agentLoadOllama(sel);
        _agentRenderCloud(sel, cloudProviders);
    }

    // 4. The browser picker must be able to show "nothing chosen". An agent
    //    without its own browser AI inherits the dashboard's Default Browser AI,
    //    and that state has to stay selectable — otherwise the first time anyone
    //    opens this dialog the agent is pinned to whatever happened to be in the
    //    box, and the fallback can never be reached again.
    if (type === 'browser') {
        sel.insertAdjacentHTML('afterbegin',
            `<option value="">↩️ ${esc(T('agent_modal.browser_model_inherit', 'Use the default browser AI'))}</option>`);
    }

    // 5. Pre-select (insert if not found)
    _agentEnsureOption(sel, selectedModel);
    if (type === 'browser' && !selectedModel) sel.value = '';
}

/**
 * Filter agent model dropdown by provider chip.
 * @param {string} type - 'chatbot' | 'browser'
 * @param {string} provider - 'all' | 'ollama' | 'cloud' | '9router'
 * @param {HTMLElement} chipEl
 */
async function agentModelFilter(type, provider, chipEl) {
    const filterId = _agentFilterId(type);
    const sel = document.getElementById(_agentSelId(type));
    if (!sel) return;

    // Activate chip
    document.querySelectorAll(`#${filterId} .ext-chip`).forEach(c => c.classList.remove('active'));
    if (chipEl) chipEl.classList.add('active');

    // Lazy-load on demand
    if (provider === 'ollama' || provider === 'all') await _agentLoadOllama(sel);
    if (provider === '9router' || provider === 'all') await _agentLoad9Router(sel);
    if ((provider === 'cloud' || provider === 'all') && _agentModelCache.cloudProviders) {
        _agentRenderCloud(sel, _agentModelCache.cloudProviders);
    }

    // Filter visibility
    const providerKeywords = { ollama:'Ollama', cloud:'☁️', '9router':'9Router' };
    sel.querySelectorAll('optgroup').forEach(og => {
        if (provider === 'all') {
            og.style.display = '';
            og.querySelectorAll('option').forEach(o => o.style.display = '');
        } else {
            const kw = providerKeywords[provider] || provider;
            const match = og.label && og.label.includes(kw);
            og.style.display = match ? '' : 'none';
            og.querySelectorAll('option').forEach(o => o.style.display = match ? '' : 'none');
        }
    });
    sel.querySelectorAll(':scope > option').forEach(o => {
        o.style.display = (provider === 'all') ? '' : 'none';
    });

    // If current selection hidden, move to first visible
    const cur = sel.options[sel.selectedIndex];
    if (cur && cur.style.display === 'none') {
        for (let i = 0; i < sel.options.length; i++) {
            if (sel.options[i].style.display !== 'none' && !sel.options[i].disabled) { sel.selectedIndex = i; break; }
        }
    }
}

/**
 * Check API key availability when a cloud model is selected (lazy, only on selection).
 * @param {string} type - 'chatbot' | 'browser'
 */
async function onAgentModelChange(type) {
    const sel = document.getElementById(_agentSelId(type));
    const warn = document.getElementById(_agentWarnId(type));
    if (!sel || !warn) return;
    const opt = sel.options[sel.selectedIndex];
    if (!opt) { warn.style.display = 'none'; return; }
    const og = opt.closest('optgroup');
    if (!og || !og.label.includes('☁️')) { warn.style.display = 'none'; return; }
    // Detect provider from optgroup label
    const providerMap = { Gemini:'gemini', OpenAI:'openai', Claude:'claude', Grok:'grok', DeepSeek:'deepseek', OpenRouter:'openrouter' };
    let provider = '';
    for (const [name, id] of Object.entries(providerMap)) { if (og.label.includes(name)) { provider = id; break; } }
    if (!provider) { warn.style.display = 'none'; return; }
    try {
        const data = await apiGet('/api/v1/cloud-api/keys');
        const pKeys = data?.keys?.[provider];
        if (pKeys && Object.keys(pKeys).length > 0) {
            const hasActive = Object.values(pKeys).some(k => k.active);
            if (hasActive) { warn.style.display = 'none'; }
            else {
                warn.style.display = 'block';
                const msg = T('agent_modal.model_key_expired') || '⚠️ All keys for {provider} expired.';
                warn.innerHTML = msg.replace('{provider}', `<b>${provider}</b>`);
            }
        } else {
            warn.style.display = 'block';
            const msg = T('agent_modal.model_no_key') || '⚠️ No API key for {provider}.';
            warn.innerHTML = msg.replace('{provider}', `<b>${provider}</b>`);
        }
    } catch(e) { warn.style.display = 'none'; }
    updateScraperSettingsAIInfo();
}

function detectProviderAndModel(modelName) {
    const model = (modelName || '').trim();
    const lower = model.toLowerCase();
    if (!model) {
        return { provider: 'Global Default', model: 'Mặc định' };
    }
    if (lower.includes('9router') || lower.startsWith('cx/') || lower.startsWith('ag/')) {
        return { provider: '🔀 9Router', model: model };
    }
    if (model.includes(':')) {
        return { provider: '🖥️ Ollama (Cục bộ)', model: model };
    }
    if (lower.includes('gemini') || lower.includes('gemma')) {
        return { provider: '✨ Gemini', model: model };
    }
    if (lower.includes('gpt') || lower.includes('chatgpt') || lower.startsWith('o1') || lower.startsWith('o3')) {
        return { provider: '🤖 OpenAI', model: model };
    }
    if (lower.includes('claude')) {
        return { provider: '🧠 Claude', model: model };
    }
    if (lower.includes('deepseek')) {
        return { provider: '🔮 DeepSeek', model: model };
    }
    if (lower.includes('grok')) {
        return { provider: '⚡ Grok', model: model };
    }
    return { provider: '🖥️ Ollama / Khác', model: model };
}

function updateScraperSettingsAIInfo() {
    const chatSel = document.getElementById('agent-model');
    const browserSel = document.getElementById('agent-browser-model');
    const chatModel = chatSel ? chatSel.value : '';
    const browserModel = browserSel ? browserSel.value : '';
    const activeModel = chatModel || browserModel || 'qwen:latest';
    const info = detectProviderAndModel(activeModel);
    const pVal = document.getElementById('scraper-provider-val');
    const mVal = document.getElementById('scraper-model-val');
    if (pVal) pVal.textContent = info.provider;
    if (mVal) {
        mVal.textContent = info.model;
        mVal.title = info.model;
    }
}

async function testScraperAI() {
    let sel = document.getElementById('agent-model');
    if (sel && (!sel.value || sel.value === '')) {
        sel = document.getElementById('agent-browser-model');
    }
    const resultDiv = document.getElementById('test-scraper-ai-result');
    const btn = document.getElementById('btn-test-scraper-ai');
    if (!sel || !resultDiv || !btn) return;
    const selectedOpt = sel.options[sel.selectedIndex];
    if (!selectedOpt || !selectedOpt.value) {
        resultDiv.style.display = 'block';
        resultDiv.textContent = `Vui lòng cấu hình model trước khi kiểm tra.`;
        resultDiv.style.color = 'var(--red)';
        resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
        return;
    }
    const model = selectedOpt.value;
    const optgroup = selectedOpt.closest('optgroup');
    resultDiv.style.display = 'block';
    resultDiv.textContent = 'Đang kiểm tra kết nối...';
    resultDiv.style.color = 'var(--text)';
    resultDiv.style.background = 'var(--bg-lighter)';
    btn.disabled = true;
    try {
        if (optgroup && optgroup.label.includes('Ollama')) {
            const resp = await fetch('http://localhost:11434/api/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: model, prompt: "Reply 'OK'", stream: false })
            });
            if (resp.ok) {
                resultDiv.textContent = `✅ Kết nối Ollama thành công!`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                resultDiv.textContent = `❌ Lỗi Ollama: ${resp.status}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else if (optgroup && optgroup.label.includes('☁️')) {
            const providerMap = { 'Gemini': 'gemini', 'OpenAI': 'openai', 'Claude': 'claude', 'Grok': 'grok', 'DeepSeek': 'deepseek', 'OpenRouter': 'openrouter' };
            let provider = '';
            for (const [name, id] of Object.entries(providerMap)) { if (optgroup.label.includes(name)) { provider = id; break; } }
            if (!provider) throw new Error("Không xác định được provider");
            const resp = await fetch(`/api/v1/cloud-api/providers/${provider}/test-model`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: model, prompt: "Reply 'Hello from API!'" })
            });
            const data = await resp.json();
            if (resp.ok && data.status === 'success') {
                resultDiv.textContent = `✅ Kết nối tốt! (${data.response?.substring(0, 30) || 'OK'})`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                let errText = data.detail || data.message || 'Unknown error';
                if (typeof errText === 'string' && errText.length > 100) errText = errText.substring(0, 100) + '...';
                resultDiv.textContent = `❌ Lỗi: ${errText}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else if (optgroup && optgroup.label.includes('9Router')) {
            resultDiv.textContent = 'Testing 9Router...';
            // Qua máy chủ chứ không gọi thẳng cổng 20128 từ trình duyệt: 9Router có thể ở máy
            // khác (endpoint trong Cloud API Keys), và mở dashboard qua tunnel thì "localhost" là
            // máy của người đang xem, không phải máy chủ.
            const resp = await fetch('/api/v1/cloud-api/providers/9router/test-model', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: model, prompt: "Reply 'Hello from 9Router!'" })
            });
            if (resp.ok) {
                const text = await resp.text();
                let reply = 'OK';
                try {
                    const data = JSON.parse(text);
                    reply = data?.response || data?.choices?.[0]?.message?.content || 'OK';
                } catch(e) {}
                resultDiv.textContent = `✅ Kết nối 9Router tốt! (${reply.substring(0, 30)})`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                resultDiv.textContent = `❌ Lỗi 9Router: ${resp.status}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else {
            resultDiv.textContent = `Đang gửi test prompt qua API server...`;
            const resp = await fetch(`/api/v1/cloud-api/providers/gemini/test-model`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: model, prompt: "Reply 'Hello'" })
            });
            const data = await resp.json();
            if (resp.ok && data.status === 'success') {
                resultDiv.textContent = `✅ Kết nối thành công!`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                const ollamaResp = await fetch('http://localhost:11434/api/generate', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ model: model, prompt: "Reply 'OK'", stream: false })
                });
                if (ollamaResp.ok) {
                    resultDiv.textContent = `✅ Kết nối Ollama thành công!`;
                    resultDiv.style.color = 'var(--green)';
                    resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
                } else {
                    resultDiv.textContent = `❌ Lỗi kết nối: Model không khả dụng hoặc chưa bắt đầu.`;
                    resultDiv.style.color = 'var(--red)';
                    resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
                }
            }
        }
    } catch(e) {
        resultDiv.textContent = `❌ Lỗi: ${e.message}`;
        resultDiv.style.color = 'var(--red)';
        resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
    } finally { btn.disabled = false; }
}
// Reset cloud provider cache when modal closes (so fresh data next open)
document.getElementById('modal-agent')?.addEventListener('click', e => {
    if (e.target.classList.contains('modal') || e.target.classList.contains('btn-close')) {
        _agentModelCache.cloudProviders = null;
    }
});


function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }
function onProxyModeChange() { const m=document.getElementById('agent-proxy-mode').value; document.getElementById('proxy-static-group').style.display=m==='static'?'block':'none'; document.getElementById('proxy-dynamic-group').style.display=m==='dynamic'?'block':'none'; }
function onScheduleRepeatChange() { document.getElementById('schedule-interval-group').style.display=document.getElementById('agent-schedule-repeat').value==='interval'?'block':'none'; }
document.getElementById('agent-schedule-repeat')?.addEventListener('change', onScheduleRepeatChange);

async function saveAgent(silent = false) {
    const name = document.getElementById('agent-name').value.trim();
    if (!name) return alert(T('agent_modal.name_required') || 'Name required');
    const id = document.getElementById('agent-id').value;
    const interests = document.getElementById('agent-interests').value.split(',').map(s => s.trim()).filter(s => s);
    let routine = {};
    try {
        const v = document.getElementById('agent-behavior').value;
        if (v) routine = JSON.parse(v);
    } catch (e) {
        return alert((T('agent_modal.invalid_json') || 'Invalid JSON: ') + e.message);
    }
    const pm = document.getElementById('agent-proxy-mode').value;
    const pp = { mode: pm };
    if (pm === 'dynamic') {
        pp.api_url = document.getElementById('agent-proxy-api')?.value || '';
        pp.api_key = document.getElementById('agent-proxy-api-key')?.value || '';
        pp.location = document.getElementById('agent-proxy-location')?.value || '';
    }

    const schedule_enabled = document.getElementById('agent-schedule-enable').checked;
    const schedule_repeat = document.getElementById('agent-schedule-repeat').value;
    const schedule_active_days = Array.from(document.querySelectorAll('.agent-day-cb:checked')).map(cb => cb.value);
    const schedule_start_time = document.getElementById('agent-schedule-start').value;
    const schedule_end_time = document.getElementById('agent-schedule-end').value;
    const schedule_max_runs = parseInt(document.getElementById('agent-schedule-max-runs').value) || 10;

    const payload = {
        name,
        description: document.getElementById('agent-desc').value,
        system_prompt: document.getElementById('agent-prompt').value,
        model: document.getElementById('agent-model').value,
        browser_ai_model: document.getElementById('agent-browser-model').value,
        avatar_icon: document.getElementById('agent-icon').value,
        persona: { interests },
        routine,
        proxy_config: pm === 'static' ? document.getElementById('agent-proxy').value : '',
        proxy_provider: pp,
        timezone: document.getElementById('agent-timezone').value,
        language: document.getElementById('agent-language')?.value || 'auto',

        // Include flat fields for backend API
        schedule_enabled,
        schedule_repeat,
        schedule_interval: parseInt(document.getElementById('agent-schedule-interval').value) || 60,
        schedule_active_days,
        schedule_start_time,
        schedule_end_time,
        schedule_max_runs,

        // Include nested schedule for backward compatibility / other uses
        schedule: {
            enabled: schedule_enabled,
            repeat: schedule_repeat,
            interval: parseInt(document.getElementById('agent-schedule-interval').value) || 60,
            active_days: schedule_active_days,
            start_time: schedule_start_time,
            end_time: schedule_end_time,
            max_runs: schedule_max_runs
        },

        enable_scraping: document.getElementById('agent-scraping-enable').checked,
        scraper_text_limit: parseInt(document.getElementById('agent-scraper-limit').value) || 10000,
        script_output_format: document.getElementById('agent-scraper-format').value,
        telegram_token: document.getElementById('agent-tg-token').value,
        telegram_chat_id: document.getElementById('agent-tg-chat').value,
        messenger_token: document.getElementById('agent-ms-token').value,
        messenger_page_id: document.getElementById('agent-ms-page').value,
        messenger_php_url: document.getElementById('agent-ms-php').value,
        direct_trigger_skill_id: document.getElementById('agent-ms-skill').value,
        allowed_profiles: Array.from(document.querySelectorAll('.agent-profile-cb:checked')).map(cb => cb.value),
        allowed_skills: Array.from(document.querySelectorAll('.agent-skill-cb:checked')).map(cb => cb.value)
    };

    let response;
    if (id) {
        response = await apiPut('/api/v1/agents/' + id, payload);
    } else {
        response = await apiPost('/api/v1/agents', payload);
    }

    if (response && (response.status === 'success' || response.status === 'updated' || response.status === 'created' || !response.error)) {
        if (!silent) {
            alert(T('agent_modal.save_success') || 'Saved successfully!');
        }
        // Update the id field if a new agent was created, so subsequent saves are updates
        if (!id && response.agent && response.agent.id) {
            document.getElementById('agent-id').value = response.agent.id;
            document.getElementById('agent-modal-title').textContent = (T('agent_modal.edit_title') || 'Edit:') + ' ' + response.agent.name;
        }
    } else {
        alert((T('agent_modal.save_error') || 'An error occurred: ') + (response?.error || T('agent_modal.cannot_save_agent') || 'Cannot save agent'));
    }

    renderAgentsExt(getAgentsBody());
}

async function testAgentRoutine() {
    const id = document.getElementById('agent-id').value;
    if (!id) return alert(T('agent_modal.save_first_test') || 'Save the agent first before testing.');
    const name = document.getElementById('agent-name').value.trim();
    if (!name) return alert(T('agent_modal.name_required') || 'Name required');
    const btn = document.getElementById('btn-test-agent');
    const originalText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = T('agent_modal.testing_btn') || 'Testing...';
    const interests = document.getElementById('agent-interests').value.split(',').map(s => s.trim()).filter(s => s);
    let routine = {};
    try {
        const v = document.getElementById('agent-behavior').value;
        if (v) routine = JSON.parse(v);
    } catch (e) {
        btn.disabled = false;
        btn.innerHTML = originalText;
        return alert((T('agent_modal.invalid_json') || 'Invalid JSON: ') + e.message);
    }
    const pm = document.getElementById('agent-proxy-mode').value;
    const pp = { mode: pm };
    if (pm === 'dynamic') {
        pp.api_url = document.getElementById('agent-proxy-api')?.value || '';
        pp.api_key = document.getElementById('agent-proxy-api-key')?.value || '';
        pp.location = document.getElementById('agent-proxy-location')?.value || '';
    }
    const payload = {
        name,
        description: document.getElementById('agent-desc').value,
        system_prompt: document.getElementById('agent-prompt').value,
        model: document.getElementById('agent-model').value,
        browser_ai_model: document.getElementById('agent-browser-model').value,
        avatar_icon: document.getElementById('agent-icon').value,
        persona: { interests },
        routine,
        proxy_config: pm === 'static' ? document.getElementById('agent-proxy').value : '',
        proxy_provider: pp,
        timezone: document.getElementById('agent-timezone').value,
        language: document.getElementById('agent-language')?.value || 'auto',
        schedule: {
            enabled: document.getElementById('agent-schedule-enable').checked,
            repeat: document.getElementById('agent-schedule-repeat').value,
            interval: parseInt(document.getElementById('agent-schedule-interval').value) || 60,
            active_days: Array.from(document.querySelectorAll('.agent-day-cb:checked')).map(cb => cb.value),
            start_time: document.getElementById('agent-schedule-start').value,
            end_time: document.getElementById('agent-schedule-end').value,
            max_runs: parseInt(document.getElementById('agent-schedule-max-runs').value) || 10
        },
        enable_scraping: document.getElementById('agent-scraping-enable').checked,
        scraper_text_limit: parseInt(document.getElementById('agent-scraper-limit').value) || 10000,
        script_output_format: document.getElementById('agent-scraper-format').value,
        telegram_token: document.getElementById('agent-tg-token').value,
        telegram_chat_id: document.getElementById('agent-tg-chat').value,
        messenger_token: document.getElementById('agent-ms-token').value,
        messenger_page_id: document.getElementById('agent-ms-page').value,
        messenger_php_url: document.getElementById('agent-ms-php').value,
        direct_trigger_skill_id: document.getElementById('agent-ms-skill').value,
        allowed_profiles: Array.from(document.querySelectorAll('.agent-profile-cb:checked')).map(cb => cb.value),
        allowed_skills: Array.from(document.querySelectorAll('.agent-skill-cb:checked')).map(cb => cb.value)
    };
    try {
        await apiPut('/api/v1/agents/' + id, payload);
        renderAgentsExt(getAgentsBody());
        const res = await apiPost('/api/v1/agents/' + id + '/test_routine', {});
        if (res && !res.error) {
            alert(T('agent_modal.test_triggered_bg') || 'Triggered routine test in background. Look for browser spawning!');
            // Refresh keywords immediately on UI
            const updatedAgent = await apiGet('/api/v1/agents/' + id);
            if (updatedAgent) {
                updateScheduleStatusPanel(updatedAgent);
            }
        } else {
            alert((T('agent_modal.test_failed') || 'Failed to launch routine: ') + (res?.error || T('agent_modal.unknown_error') || 'Unknown error'));
        }
    } catch (err) {
        alert((T('agent_modal.error_prefix') || 'Error') + ': ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
    }
}

function getHistoryCategory(url) {
    const urlLower = (url || '').toLowerCase();
    if (['facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'linkedin.com', 'tiktok.com', 'reddit.com', 'pinterest.com'].some(d => urlLower.includes(d))) {
        return T('agent_modal.category_social') || "Social";
    }
    if (['google.com/search', 'bing.com', 'yahoo.com', 'duckduckgo.com'].some(d => urlLower.includes(d))) {
        return T('agent_modal.category_search') || "Search";
    }
    if (['youtube.com', 'youtu.be', 'vimeo.com', 'twitch.tv', 'dailymotion.com', 'netflix.com'].some(d => urlLower.includes(d))) {
        return T('agent_modal.category_video') || "Video";
    }
    if (['cnn.com', 'bbc.co', 'nytimes.com', 'foxnews.com', 'reuters.com', 'bloomberg.com', 'news.google.com', 'vnexpress.net', 'dantri.com.vn', 'tuoitre.vn'].some(d => urlLower.includes(d))) {
        return T('agent_modal.category_news') || "News";
    }
    if (['github.com', 'gitlab.com', 'stackoverflow.com', 'slack.com', 'notion.so', 'trello.com', 'asana.com', 'docs.google.com'].some(d => urlLower.includes(d))) {
        return T('agent_modal.category_work') || "Work";
    }
    if (urlLower.includes('google.com')) {
        return T('agent_modal.category_search') || "Search";
    }
    return T('agent_modal.category_other') || "Other website";
}

let currentAgentHistory = [];
let currentHistoryPage = 1;
const historyPageSize = 10;
let historySearchQuery = '';

function getLocalDateString(scrapedAt) {
    if (!scrapedAt) return T('agent_modal.unknown_date') || 'Unknown Date';
    try {
        const d = new Date(scrapedAt);
        const today = new Date();
        const yesterday = new Date();
        yesterday.setDate(today.getDate() - 1);
        
        if (d.toDateString() === today.toDateString()) {
            return T('agent_modal.history_today') || 'Today';
        } else if (d.toDateString() === yesterday.toDateString()) {
            return T('agent_modal.history_yesterday') || 'Yesterday';
        } else {
            return d.toLocaleDateString(_lang || 'en', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        }
    } catch(e) {
        return T('agent_modal.unknown_date') || 'Unknown Date';
    }
}

function renderHistoryPage() {
    const listDiv = document.getElementById('agent-history-list');
    const paginationDiv = document.getElementById('agent-history-pagination');
    
    // Filter history based on search query
    let filtered = currentAgentHistory;
    if (historySearchQuery) {
        const q = historySearchQuery.toLowerCase();
        filtered = currentAgentHistory.filter(item => {
            const title = (item.title || '').toLowerCase();
            const url = (item.url || '').toLowerCase();
            const profile = (item._profile || '').toLowerCase();
            return title.includes(q) || url.includes(q) || profile.includes(q);
        });
    }
    
    if (!filtered || !filtered.length) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px 0;">${T('agent_modal.no_matching_history') || 'No matching history entries.'}</p>`;
        paginationDiv.style.display = 'none';
        return;
    }
    
    // Calculate pagination
    const totalItems = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / historyPageSize));
    if (currentHistoryPage > totalPages) {
        currentHistoryPage = totalPages;
    }
    if (currentHistoryPage < 1) {
        currentHistoryPage = 1;
    }
    
    const startIndex = (currentHistoryPage - 1) * historyPageSize;
    const endIndex = Math.min(startIndex + historyPageSize, totalItems);
    const pageItems = filtered.slice(startIndex, endIndex);
    
    // Render items grouped by date
    let lastDateGroup = null;
    let html = '';
    
    pageItems.forEach(item => {
        const title = item.title || 'Untitled';
        const url = item.url || '';
        const profile = item._profile || 'default';
        const dateGroup = getLocalDateString(item.scrapedAt);
        
        if (dateGroup !== lastDateGroup) {
            lastDateGroup = dateGroup;
            html += `
                <div class="history-date-group-header">
                    <span class="material-symbols-outlined" style="font-size:16px;">calendar_month</span>
                    <span>${esc(dateGroup)}</span>
                </div>
            `;
        }
        
        let timeStr = 'Unknown time';
        if (item.scrapedAt) {
            try {
                timeStr = new Date(item.scrapedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
            } catch (e) {}
        }
        const category = getHistoryCategory(url);
        
        let statusHtml = '';
        if (item.isScraped) {
            statusHtml = `
                <span style="color:var(--green); display:inline-flex; align-items:center; gap:4px; font-size:0.75rem;">
                    <span class="material-symbols-outlined" style="font-size:14px;">image</span> ${item.imageCount || 0}
                </span>
                <span style="color:var(--green); display:inline-flex; align-items:center; gap:4px; font-size:0.75rem; margin-left:8px;">
                    <span class="material-symbols-outlined" style="font-size:14px;">description</span> ${item.contentLength || 0}
                </span>
                <span class="history-item-status-scraped">${T('agent_modal.history_scraped') || 'Scraped'}</span>
                <button onclick="viewScrapedContent('${esc(profile)}', '${esc(url)}')" class="btn-sm" style="padding:2px 6px; font-size:0.7rem; background:rgba(59,130,246,0.1); border:1px solid rgba(59,130,246,0.2); color:var(--blue-ink); border-radius:4px; cursor:pointer; display:inline-flex; align-items:center; gap:2px; margin-left:8px;" title="Xem nội dung chi tiết">
                    <span class="material-symbols-outlined" style="font-size:12px;">visibility</span>
                    <span>Xem & Viết lại</span>
                </button>
            `;
        } else {
            const ip = item.ip || 'Unknown IP';
            statusHtml = `
                <span style="color:var(--text-muted); display:inline-flex; align-items:center; gap:4px; font-size:0.75rem;">
                    <span class="material-symbols-outlined" style="font-size:14px;">visibility</span> ${T('agent_modal.history_visited') || 'Visited'} | IP: ${esc(ip)}
                </span>
            `;
        }
        
        html += `
            <div class="history-item-card">
                <div class="history-item-title" title="${esc(title)}">
                    ${esc(title)}
                </div>
                <div class="history-item-meta">
                    <span class="history-item-profile">[${esc(profile)}]</span>
                    <a href="${esc(url)}" target="_blank" class="history-item-url" title="${esc(url)}">
                        ${esc(url)}
                    </a>
                </div>
                <div class="history-item-footer">
                    <div class="history-item-time-info">
                        <span class="material-symbols-outlined" style="font-size:14px;">schedule</span>
                        <span>${esc(timeStr)}</span>
                        <span class="history-item-category">
                            ${category}
                        </span>
                    </div>
                    <div style="display:flex; align-items:center; gap:10px;">
                        ${statusHtml}
                    </div>
                </div>
            </div>
        `;
    });
    
    listDiv.innerHTML = html;
    
    // Update pagination UI
    paginationDiv.style.display = 'flex';
    document.getElementById('agent-history-page-info').textContent = T('agent_modal.history_showing', {start: startIndex + 1, end: endIndex, total: totalItems});
    document.getElementById('agent-history-page-num').textContent = T('agent_modal.history_page_num', {page: currentHistoryPage, total: totalPages});
    
    const prevBtn = document.getElementById('agent-history-btn-prev');
    const nextBtn = document.getElementById('agent-history-btn-next');
    
    prevBtn.disabled = (currentHistoryPage === 1);
    nextBtn.disabled = (currentHistoryPage === totalPages);
    
    // Adjust visual states of prev/next buttons
    prevBtn.style.opacity = prevBtn.disabled ? '0.5' : '1';
    prevBtn.style.cursor = prevBtn.disabled ? 'not-allowed' : 'pointer';
    nextBtn.style.opacity = nextBtn.disabled ? '0.5' : '1';
    nextBtn.style.cursor = nextBtn.disabled ? 'not-allowed' : 'pointer';
}

function changeHistoryPage(dir) {
    currentHistoryPage += dir;
    renderHistoryPage();
}

function onHistorySearch() {
    const searchVal = document.getElementById('agent-history-search')?.value || '';
    historySearchQuery = searchVal;
    currentHistoryPage = 1;
    renderHistoryPage();
}

async function loadAgentHistory() {
    const id = document.getElementById('agent-id').value;
    const listDiv = document.getElementById('agent-history-list');
    const paginationDiv = document.getElementById('agent-history-pagination');
    
    if (!id) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px 0;">${T('agent_modal.save_agent_first') || 'Save agent first to view history.'}</p>`;
        paginationDiv.style.display = 'none';
        return;
    }
    
    listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px 0;">⏳ ${T('agent_modal.loading_history') || 'Loading history...'}</p>`;
    paginationDiv.style.display = 'none';
    
    // Reset page and search query on reload
    currentHistoryPage = 1;
    historySearchQuery = '';
    const searchInput = document.getElementById('agent-history-search');
    if (searchInput) searchInput.value = '';
    
    // Same stale-response guard as the run log: opening another agent while
    // this is in flight must not let the old reply paint over the new view.
    const requestedHistoryId = id;
    const res = await apiGet('/api/v1/agents/' + id + '/history');
    if (document.getElementById('agent-id').value !== requestedHistoryId) return;
    if (res && res.error) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px 0; color:var(--red);">❌ ${T('agent_modal.error_prefix') || 'Error'}: ${esc(res.error)}</p>`;
        return;
    }
    
    if (!res || !res.length) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:20px 0;">${T('agent_modal.no_history') || 'No history entries.'}</p>`;
        currentAgentHistory = [];
        return;
    }
    
    currentAgentHistory = res;
    renderHistoryPage();
}


// Run log. Distinct from the browser history above it: that lists pages the
// agent visited, this lists whether the agent ran at all — including the times
// it was due and declined, which is the question with no answer before now.
// Why the scheduler declined to run. Keyed by the code the backend stores, so
// the log file can stay English while this stays in the user's language.
const SKIP_REASONS = {
    tick_limit:     'Một agent khác vừa mở trình duyệt trong nhịp này',
    busy:           'Đang có phiên trình duyệt khác chạy (chạm trần đồng thời)',
    inactive_day:   'Hôm nay không nằm trong các ngày đã chọn',
    outside_window: 'Ngoài khung giờ đã đặt',
    daily_cap:      'Đã chạy đủ số lượt trong ngày',
};

const RUN_OUTCOMES = {
    completed:     ['Xong',                          'var(--green)'],
    error:         ['Lỗi',                           'var(--red)'],
    launch_failed: ['Không mở được trình duyệt',     'var(--red)'],
    failed:        ['Hỏng giữa chừng',               'var(--red)'],
    timeout_killed:['Hết giờ, đã dừng',              'var(--orange)'],
    interrupted:   ['Bị ngắt (máy chủ tắt giữa chừng)', 'var(--orange)'],
    never_started: ['Chưa kịp mở trình duyệt',       'var(--orange)'],
    running:       ['Đang chạy',                     '#06b6d4'],
    starting:      ['Đang khởi động',                '#06b6d4'],
};

function runWhen(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return esc(ts);
    return d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit',
        hour: '2-digit', minute: '2-digit' });
}

async function loadAgentRuns() {
    const id = document.getElementById('agent-id').value;
    const listDiv = document.getElementById('agent-runs-list');
    const summary = document.getElementById('agent-runs-summary');
    if (!listDiv) return;
    if (!id) {
        listDiv.innerHTML = '<p class="text-muted" style="text-align:center;padding:14px 0;margin:0;">Lưu agent trước đã.</p>';
        return;
    }

    // Clear the previous agent's rows before the request, not after it resolves.
    // Otherwise the old agent's runs stay on screen for the length of a network
    // round trip, under the new agent's name — which is exactly what makes the
    // log look shared when it is not.
    listDiv.innerHTML = `<p class="text-muted" style="text-align:center;padding:14px 0;margin:0;">${T('common.loading') || '...'}</p>`;
    if (summary) summary.textContent = '';

    // The id can change while this is in flight if the user opens another agent;
    // a slow reply for the previous one must not overwrite the current view.
    const requestedId = id;
    const res = await apiGet('/api/v1/agents/' + id + '/runs');
    if (document.getElementById('agent-id').value !== requestedId) return;
    if (!res || res.error) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center;padding:14px 0;margin:0;color:var(--red);">Không đọc được nhật ký: ${esc((res && res.error) || 'lỗi không rõ')}</p>`;
        return;
    }

    if (summary) {
        summary.textContent = res.scheduled
            ? `Đã bật lịch · hôm nay ${res.runs_today}/${res.max_runs} lượt` + (res.next_run ? ` · kế tiếp ${runWhen(res.next_run)}` : '')
            : 'Chưa bật lịch tự động';
    }

    const rows = res.entries || [];
    if (!rows.length) {
        // Say which of the two reasons it is — an empty list means something
        // different when scheduling was never switched on.
        listDiv.innerHTML = res.scheduled
            ? '<p class="text-muted" style="text-align:center;padding:14px 0;margin:0;">Chưa có lần chạy nào được ghi. Lịch đã bật — chờ tới giờ, hoặc bấm "Test Agent Behavior Now" ở tab Lên lịch.</p>'
            : '<p class="text-muted" style="text-align:center;padding:14px 0;margin:0;">Chưa bật lịch nên chưa có lần chạy nào.</p>';
        return;
    }

    listDiv.innerHTML = rows.map(r => {
        if (r.type === 'skip') {
            // The backend writes the detail in English so the run log matches
            // journalctl. Translate from the machine-readable `reason` code here
            // instead of showing that English to a Vietnamese dashboard; fall
            // back to the raw detail for a reason this build does not know.
            const why = SKIP_REASONS[r.reason] || r.detail || r.reason || '';
            return `<div style="display:flex;gap:10px;align-items:flex-start;padding:7px 9px;background:var(--panel-ghost);border-left:3px solid var(--text-muted);border-radius:4px;">
                <span style="font-size:0.72rem;color:var(--text-muted);white-space:nowrap;min-width:74px;">${runWhen(r.ts)}</span>
                <div style="flex:1;min-width:0;">
                    <div style="font-size:0.8rem;color:var(--text-muted);">Không chạy — ${esc(why)}</div>
                    ${r.next_attempt ? `<div style="font-size:0.72rem;color:var(--text-muted);opacity:.75;">Thử lại: ${runWhen(r.next_attempt)}</div>` : ''}
                </div></div>`;
        }
        const [label, colour] = RUN_OUTCOMES[r.outcome] || [r.outcome || 'Không rõ', 'var(--text-muted)'];
        const bits = [];
        if (r.profile) bits.push(esc(r.profile));
        if (r.duration_sec) bits.push(Math.round(r.duration_sec) + 's');
        if (r.trigger === 'test') bits.push('chạy thử');
        const detail = r.error || r.log_tail;
        return `<div style="display:flex;gap:10px;align-items:flex-start;padding:7px 9px;background:var(--panel-ghost);border-left:3px solid ${colour};border-radius:4px;">
            <span style="font-size:0.72rem;color:var(--text-muted);white-space:nowrap;min-width:74px;">${runWhen(r.ts)}</span>
            <div style="flex:1;min-width:0;">
                <div style="font-size:0.82rem;color:${colour};font-weight:600;">${esc(label)}</div>
                ${r.query ? `<div style="font-size:0.75rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">“${esc(r.query)}”</div>` : ''}
                ${bits.length ? `<div style="font-size:0.72rem;color:var(--text-muted);opacity:.75;">${bits.join(' · ')}</div>` : ''}
                ${detail ? `<details style="margin-top:4px;"><summary style="font-size:0.72rem;color:var(--text-muted);cursor:pointer;">Chi tiết lỗi</summary><pre style="font-size:0.68rem;white-space:pre-wrap;word-break:break-all;background:var(--bg3);padding:6px;border-radius:4px;margin:4px 0 0;max-height:160px;overflow:auto;">${esc(detail)}</pre></details>` : ''}
            </div></div>`;
    }).join('');
}


async function deleteAgent(id) { if(!confirm('Delete agent?')) return; await apiDelete('/api/v1/agents/'+id); }

// ═══ Generate Agent ═══
let AI_PROVIDERS = {
    "ollama": { models: ["deepseek-r1:latest", "llama3.2", "mistral-nemo"], needs_api: false },
    "gemini": { models: ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-pro"], needs_api: true },
    "chatgpt": { models: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo"], needs_api: true },
    "claude": { models: ["claude-sonnet-4-20250514", "claude-3-5-haiku-20241022"], needs_api: true },
    "grok": { models: ["grok-3", "grok-3-mini", "grok-2"], needs_api: true },
    "deepseek": { models: ["deepseek-v4-flash", "deepseek-v4-pro"], needs_api: true },
    "openrouter": { models: ["google/gemini-2.5-flash-lite", "openai/gpt-4o-mini", "deepseek/deepseek-r1"], needs_api: true },
    "9router": { models: ["deepseek-chat", "deepseek-reasoner"], needs_api: true }
};
window.provHasKey = {};

// Which provider a model name belongs to, as an AI_PROVIDERS key.
// detectProviderAndModel() answers the same question but returns a display
// label with an emoji in it, which cannot be assigned to a <select>. Same rules
// and the same ORDER — "deepseek-r1:latest" is an Ollama tag, not DeepSeek's
// cloud, so the colon test has to come first.
function providerIdForModel(modelName) {
    const model = (modelName || '').trim();
    const lower = model.toLowerCase();
    if (!model) return '';
    if (lower.includes('9router') || lower.startsWith('cx/') || lower.startsWith('ag/')) return '9router';
    if (model.includes(':')) return 'ollama';
    if (lower.includes('gemini') || lower.includes('gemma')) return 'gemini';
    if (lower.includes('gpt') || lower.includes('chatgpt') || lower.startsWith('o1') || lower.startsWith('o3')) return 'chatgpt';
    if (lower.includes('claude')) return 'claude';
    if (lower.includes('deepseek')) return 'deepseek';
    if (lower.includes('grok')) return 'grok';
    return '';
}

async function showGenerateAgent() {
    document.getElementById('agent-gen-name').value = '';
    document.getElementById('agent-gen-prefix').value = '';
    document.getElementById('agent-gen-desc').value = '';
    document.getElementById('agent-gen-prompt').value = '';
    // Was hardcoded to 'ollama', so a user running Gemini everywhere opened
    // this dialog on a local model they may not even have pulled, and the
    // first Generate failed on a connection error.
    document.getElementById('agent-gen-provider').value = 'ollama';
    document.getElementById('agent-gen-accounts').value = '';
    document.getElementById('agent-gen-preview').value = '';
    document.getElementById('agent-gen-status').textContent = '';
    document.getElementById('btn-apply-ai').style.display = 'none';
    document.getElementById('agent-gen-apikey').value = '';
    onGenProviderChange();
    const ni = document.getElementById('agent-gen-name');
    const nn = ni.cloneNode(true);
    ni.parentNode.replaceChild(nn, ni);
    nn.addEventListener('input', e => {
        document.getElementById('agent-gen-prefix').value = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/(^_|_$)/g, '');
    });
    document.getElementById('modal-generate-agent').classList.remove('hidden');

    // Follow the global default model, the same source the agent modal uses
    // for its "Mặc định từ Cài đặt Toàn cục" hint. Done after the modal is
    // shown so a slow settings call does not delay opening it.
    apiGet('/api/v1/settings').then(async s => {
        const preferred = s?.default_model || '';
        const pid = providerIdForModel(preferred);
        const sel = document.getElementById('agent-gen-provider');
        if (!pid || !sel || !Array.from(sel.options).some(o => o.value === pid)) return;
        sel.value = pid;
        await onGenProviderChange();          // repopulates the model list
        const modelSel = document.getElementById('agent-gen-model');
        // Only if the global model is actually offered by that provider; a
        // value the <select> does not contain would silently blank the field.
        if (modelSel && Array.from(modelSel.options).some(o => o.value === preferred)) {
            modelSel.value = preferred;
        }
    }).catch(() => {});

    apiGet('/api/v1/cloud-api/providers').then(res => {
        if (res && res.providers) {
            res.providers.forEach(p => {
                let id = p.id;
                if (id === 'openai') id = 'chatgpt';
                if (AI_PROVIDERS[id]) {
                    AI_PROVIDERS[id].models = p.models;
                }
                // Store has_key mapping
                window.provHasKey[id] = p.has_key;
            });
            onGenProviderChange();
        }
    });
}

async function onGenProviderChange() {
    const p = document.getElementById('agent-gen-provider').value;
    const i = AI_PROVIDERS[p] || AI_PROVIDERS.ollama;
    const modelSel = document.getElementById('agent-gen-model');
    const apiGroup = document.getElementById('agent-gen-apikey-group');
    const input = document.getElementById('agent-gen-apikey');
    
    apiGroup.style.display = i.needs_api ? 'block' : 'none';
    
    let backendProvId = p;
    if (backendProvId === 'chatgpt') backendProvId = 'openai';
    
    const hasSavedKey = window.provHasKey && window.provHasKey[backendProvId];
    if (hasSavedKey) {
        input.placeholder = T('gen.apikey_placeholder_saved') || 'Bỏ trống để dùng key đã lưu';
    } else {
        input.placeholder = T('gen.apikey_placeholder_new') || 'Nhập API Key mới để lưu và sử dụng';
    }
    
    if (p === '9router') {
        modelSel.innerHTML = '<option value="" disabled selected>⏳ Loading 9Router models...</option>';
        try {
            const nr = await apiGet('/api/v1/cloud-api/9router/status');
            if (nr && nr.running && nr.models && nr.models.length > 0) {
                AI_PROVIDERS['9router'].models = nr.models;
            }
        } catch(e) {
            console.warn('[Generate Agent] Failed to fetch 9Router models', e);
        }
    } else if (p === 'ollama') {
        modelSel.innerHTML = '<option value="" disabled selected>⏳ Loading Ollama models...</option>';
        try {
            const r = await apiGet('/api/v1/ollama/models');
            if (r && r.models && r.models.length > 0) {
                AI_PROVIDERS['ollama'].models = r.models.map(m => m.name || m);
            }
        } catch(e) {
            console.warn('[Generate Agent] Failed to fetch Ollama models', e);
        }
    }
    
    const activeInfo = AI_PROVIDERS[p] || AI_PROVIDERS.ollama;
    modelSel.innerHTML = activeInfo.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
}

async function generateAgentJSON() {
    const name = document.getElementById('agent-gen-name').value.trim();
    const desc = document.getElementById('agent-gen-desc').value.trim();
    // Optional: blank means "AI, write one"; filled means "use mine".
    const sysPrompt = document.getElementById('agent-gen-prompt')?.value?.trim() || '';
    if (!name || !desc) return alert('Name & Description required!');
    const btn = document.getElementById('btn-generate-ai');
    btn.disabled = true;
    document.getElementById('btn-apply-ai').style.display = 'none';
    const prov = document.getElementById('agent-gen-provider').value;
    const model = document.getElementById('agent-gen-model').value;
    const api_key = document.getElementById('agent-gen-apikey')?.value?.trim() || '';
    const st = document.getElementById('agent-gen-status');
    st.style.color = 'var(--text)';
    st.textContent = `🤖 Calling ${prov}/${model}...`;
    document.getElementById('agent-gen-preview').value = 'Generating...';
    
    if (api_key) {
        st.textContent = `🔑 Saving API Key for ${prov}...`;
        try {
            let backendProvId = prov;
            if (backendProvId === 'chatgpt') backendProvId = 'openai';
            await apiPost('/api/v1/cloud-api/keys', { provider: backendProvId, api_key: api_key, label: 'default' });
            if (window.provHasKey) window.provHasKey[backendProvId] = true;
        } catch(e) {
            console.warn('Failed to update cloud API key:', e);
        }
    }
    
    st.textContent = `🤖 Calling ${prov}/${model}...`;
    try {
        const r = await apiPost('/api/v1/agents/generate', { name, description: desc, system_prompt: sysPrompt, provider: prov, model, api_key });
        if (r?.status === 'success' && r.data) {
            document.getElementById('agent-gen-preview').value = JSON.stringify(r.data, null, 2);
            st.textContent = '✅ Done!';
            st.style.color = 'var(--green)';
            document.getElementById('btn-apply-ai').style.display = 'inline-block';
            window._lastGen = r.data;
        } else {
            st.textContent = '❌ Failed';
            st.style.color = 'var(--red)';
            document.getElementById('agent-gen-preview').value = JSON.stringify(r, null, 2);
        }
    } catch (e) {
        st.textContent = '❌ Error';
        st.style.color = 'var(--red)';
    }
    btn.disabled = false;
}
// Build a system prompt from the parts the generator DID return.
// Used when the model omits system_prompt — smaller local models drop fields
// from a long schema routinely. Without this the agent lands on the create
// form still carrying "You are a helpful AI assistant.", which is how a
// carefully generated persona ends up with none of it reaching conversation.
function systemPromptFromGenerated(gen) {
    const persona = gen.persona || {};
    const habits = (gen.routine || {}).workHabits || {};
    const bits = [];
    bits.push(`You are ${gen.name || 'an AI agent'}.` + (gen.description ? ` ${gen.description}` : ''));
    if ((persona.traits || []).length) bits.push(`Your character: ${persona.traits.join(', ')}.`);
    if ((persona.interests || []).length) bits.push(`You specialise in: ${persona.interests.join(', ')}.`);
    if ((habits.focusAreas || []).length) bits.push(`Focus areas: ${habits.focusAreas.join(', ')}.`);
    if ((habits.preferredSites || []).length) bits.push(`Prefer these sources when researching: ${habits.preferredSites.join(', ')}.`);
    bits.push('Answer within your expertise. Say plainly when something falls outside it rather than guessing.');
    return bits.join('\n\n');
}

function applyGeneratedAgent() {
    const gen = window._lastGen;
    if (!gen) return;
    showCreateAgent();
    document.getElementById('agent-name').value = gen.name || '';
    document.getElementById('agent-desc').value = gen.description || '';
    // The field the generator never used to fill. Everything else it produced
    // — traits, interests, focus areas — only ever reached the scheduled
    // keyword routine; conversation ran on the default placeholder.
    const prompt = (gen.system_prompt || '').trim();
    document.getElementById('agent-prompt').value = prompt || systemPromptFromGenerated(gen);
    const p = gen.persona || {};
    document.getElementById('agent-interests').value = (p.interests || []).join(', ');
    document.getElementById('agent-behavior').value = JSON.stringify({
        dailyRoutine: (gen.routine || {}).dailyRoutine || {},
        workHabits: (gen.routine || {}).workHabits || {},
    }, null, 2);
    closeModal('modal-generate-agent');
}

// ═══ Browser Profile CRUD ═══
async function showCreateProfile() { 
    // Check if any engine is installed first
    try {
        const r = await apiGet('/api/v1/browser/engine/versions');
        const versions = (r && r.success && r.versions) ? r.versions : [];
        // Trình duyệt gốc của máy (Chrome, Edge…, 18/12/2026) cũng là một nhân dùng được — không bắt tải ShardX/BAS.
        const hasInstalled = versions.some(v => v.downloaded) || ((r && r.local_browsers) || []).length > 0;
        
        if (!hasInstalled) {
            // No engine installed - show custom alert modal
            const latest = versions[0] || null;
            const latestName = latest ? latest.name : 'N/A';
            document.getElementById('engine-alert-latest').textContent = latestName;
            // Store latest version data for direct download
            window._latestEngineData = latest;
            document.getElementById('modal-engine-alert').classList.remove('hidden');
            return;
        }
    } catch(e) {
        console.warn('Failed to check engines:', e);
    }
    
    document.getElementById('modal-profile').classList.remove('hidden');
    mountProxySource('profile', { kho: '', rotate: 0 }); 
    // Fetch browser versions for dropdown
    const sel = document.getElementById('profile-version');
    if (sel) {
        await loadEngineVersionsDropdown('profile-version', 'default', { withLocal: true });
    }
}

// ─── Shared helper: always fetch & populate an engine version <select> ───
async function loadEngineVersionsDropdown(selId, currentVersion, opts = {}) {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prev = currentVersion || sel.value || 'default';
    sel.innerHTML = '<option value="default">⏳ ' + T('browser.loading', 'Loading...') + '</option>';
    try {
        const r = await apiGet('/api/v1/browser/engine/versions');
        // Trình duyệt gốc của máy (18/12/2026): giá trị «local:<id>» → createProfile gửi local_browser.
        const locals = (opts.withLocal && r && Array.isArray(r.local_browsers)) ? r.local_browsers : [];
        const localHtml = locals.length
            ? `<optgroup label="${esc(T('browser.local_browsers_group', 'Browsers installed on this computer'))}">` +
              locals.map(b => `<option value="local:${esc(b.id)}">${esc(b.label)}${b.version ? ' ' + esc(b.version) : ''}</option>`).join('') +
              '</optgroup>'
            : '';
        if (r && r.success && r.versions) {
            const installed = r.versions.filter(v => v.downloaded);
            if (installed.length === 0) {
                sel.innerHTML = `<option value="default">${T('browser.default_latest_no_engine', 'Default Latest (no engine installed)')}</option>` + localHtml;
                if (locals.length) sel.value = `local:${locals[0].id}`;
                return;
            }
            sel.innerHTML = `<option value="default">${T('browser.default_latest', 'Default Latest')}</option>` +
                installed.map(v => {
                    const nm  = typeof v === 'object' ? (v.browser_version || v.name) : v;
                    const bas = typeof v === 'object' ? v.bas_version : '';
                    const isShardX = typeof v === 'object' ? v.is_shardx : false;
                    
                    let label = nm;
                    if (isShardX) {
                        const verNum = nm.replace('ShardX', '').trim();
                        label = `${verNum} (ShardX)`;
                    } else if (bas) {
                        label = `${nm} (BAS)`;
                    }
                    return `<option value="${esc(nm)}">${esc(label)}</option>`;
                }).join('') + localHtml;
            // Restore previously selected version
            if (prev) {
                sel.value = prev;
                if (prev !== 'default' && (!sel.value || sel.value === 'default')) {
                    // Version not in list — add it
                    const opt = document.createElement('option');
                    opt.value = prev; opt.textContent = prev;
                    sel.insertBefore(opt, sel.options[1] || null);
                    sel.value = prev;
                }
            }
        } else {
            sel.innerHTML = `<option value="default">${T('browser.default_latest', 'Default Latest')}</option>`;
            if (prev) sel.value = prev;
        }
    } catch (e) {
        sel.innerHTML = `<option value="default">${T('browser.default_latest', 'Default Latest')}</option>`;
        if (prev) sel.value = prev;
        console.warn('[Engine dropdown] fetch failed:', e);
    }
}
async function showBrowserEnginesModal() {
    document.getElementById('modal-engines').classList.remove('hidden');
    const container = document.getElementById('engines-list-container');
    container.innerHTML = `<p class="text-muted">${T('browser.fetching_engines', 'Fetching available engines...')}</p>`;
    
    try {
        const r = await apiGet('/api/v1/browser/engine/versions');
        if (r && r.success && r.versions) {
            const keyMissing = (r.bas_key_configured === false);
            let rows = r.versions.map(v => {
                const name = typeof v === 'object' ? v.name : v;
                const installed = (typeof v === 'object' && v.downloaded);
                const path = (typeof v === 'object' && v.path) ? v.path : '-';
                const isBas = (typeof v === 'object' && v.is_bas_app);
                const downloadUrl = (typeof v === 'object' && (v.local_url || v.download_url)) ? (v.local_url || v.download_url) : '';
                
                // ShardX is free; BAS pulls fingerprints from a metered API,
                // so without a key its profiles cannot launch at all.
                const isShardx = (typeof v === 'object' && v.is_shardx);
                const needsKey = (typeof v === 'object' && v.requires_key);
                const pill = (bg, text, title) =>
                    `<span title="${esc(title)}" style="font-size:0.65rem;background:${bg};color:#fff;padding:1px 6px;border-radius:4px;margin-left:5px">${esc(text)}</span>`;
                // Bản ShardX đang phát hành: người dùng cần biết cài cái nào, danh
                // sách có cả bản cũ giữ lại nên chỉ số phiên bản là không đủ.
                const current = (typeof v === 'object' && v.is_current)
                    ? pill('var(--cyan)', T('browser.badge_latest', 'LATEST'),
                           T('browser.badge_latest_hint', 'Newest engine ShardX publishes'))
                    : '';
                const licence = isShardx
                    ? pill('var(--green)', T('browser.badge_free', 'FREE'),
                           T('browser.badge_free_hint', 'Open engine — no key needed')) + current
                    : (needsKey ? pill(keyMissing ? 'var(--red)' : 'var(--orange)',
                                       T('browser.badge_needs_key', 'NEEDS KEY'),
                                       T('browser.badge_needs_key_hint',
                                         'Requires a BAS Fingerprint API key'))
                                : '');

                return `<tr>
                    <td style="font-weight:600;color:var(--cyan)">
                        ${esc(name)}
                        ${licence}
                        ${isBas ? '<span style="font-size:0.65rem;background:var(--purple);color:white;padding:1px 4px;border-radius:4px;margin-left:5px">BAS APP</span>' : ''}
                        ${v.is_private ? '<span style="font-size:0.65rem;background:var(--green);color:white;padding:1px 4px;border-radius:4px;margin-left:5px">PRIVATE</span>' : ''}
                    </td>
                    <td style="color:${installed ? 'var(--green)' : 'var(--red)'}">${installed ? T('browser.installed', '✅ Installed') : T('browser.missing', '❌ Missing')}</td>
                    <td style="font-size:0.75rem;color:var(--text-muted);word-break:break-all">${esc(path)}</td>
                    <td style="text-align:right">
                        ${installed && !v.rebuild_available ? '' : `<button class="btn-install" style="padding:2px 10px;font-size:0.8rem" onclick="installEngineVersionProgress('${esc(v.bas_version || name)}', '${esc(downloadUrl)}')">${installed ? T('browser.btn_reinstall', 'Reinstall') : T('browser.btn_install', 'Install')}</button>`}
                    </td>
                </tr>`;
            }).join('');
            
            // The licence difference decides whether a profile can start at
            // all, so it belongs above the table, not buried in a tooltip.
            // Trạng thái nhân: bản ShardX đang phát hành so với bản đã cài. Không có
            // dòng này thì "có nhân mới chưa?" chỉ trả lời được bằng cách tự tra GitHub.
            const eu = r.engine_update || {};
            const euBox = (() => {
                if (!eu.latest) return '';
                const tone = eu.update_available ? 'var(--orange)' : 'var(--green)';
                const head = eu.rebuild_available
                    ? `⬆️ ${esc(T('browser.engine_rebuild_available', 'ShardX re-released this core with fixes — reinstall it'))}: <b>${esc(eu.latest)}</b>`
                    : eu.update_available
                    ? `⬆️ ${esc(T('browser.engine_update_available', 'A newer browser core is available'))}: <b>${esc(eu.latest)}</b>`
                    : `✅ ${esc(T('browser.engine_up_to_date', 'Browser core is up to date'))}: <b>${esc(eu.latest)}</b>`;
                const cur = eu.newest_installed
                    ? `${esc(T('browser.engine_installed_now', 'installed'))}: <b>${esc(eu.newest_installed)}</b>`
                    : esc(T('browser.engine_none_installed', 'no core installed yet'));
                const src = eu.manifest_ok
                    ? esc(T('browser.engine_src_manifest', 'source: ShardX manifest'))
                    : `<span style="color:var(--orange)">${esc(T('browser.engine_src_fallback', 'manifest unreachable — showing last known version'))}</span>`;
                const forced = eu.forced_by_env
                    ? ` · <span style="color:var(--orange)">${esc(T('browser.engine_forced', 'forced by SHARDX_ENGINE_VERSION'))}</span>`
                    : '';
                return `<div id="engine-update-box" style="background:var(--panel-ghost-4);border:1px solid ${tone};border-radius:8px;padding:9px 12px;margin-bottom:12px;font-size:0.82rem;line-height:1.6;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                    <span>${head} · ${cur}</span>
                    <span style="color:var(--text-muted);font-size:0.75rem">${src}${forced}</span>
                    <button class="btn-secondary" style="margin-left:auto;padding:2px 10px;font-size:0.78rem" onclick="checkEngineUpdate()">${esc(T('browser.btn_check_update', 'Check for update'))}</button>
                </div>`;
            })();
            const legend = `<div style="background:var(--panel-ghost-4);border:1px solid var(--border,#333);border-radius:8px;padding:9px 12px;margin-bottom:12px;font-size:0.82rem;line-height:1.55">
                <b style="color:var(--green)">ShardX</b> — ${esc(T('browser.legend_shardx', 'free and open: fingerprints are stored locally, no key required.'))}<br>
                <b style="color:var(--orange)">BAS</b> — ${esc(T('browser.legend_bas', 'needs a BAS Fingerprint API key: profiles fetch their fingerprint from a metered API and will not launch without one.'))}
            </div>`;
            const keyWarning = keyMissing ? `<div style="background:rgba(239,68,68,0.10);border:1px solid var(--red);border-radius:8px;padding:9px 12px;margin-bottom:12px;font-size:0.85rem">
                ⚠️ ${esc(T('browser.no_bas_key', 'No BAS Fingerprint API key is set, so BAS profiles cannot launch. Enter one in Settings, or use a ShardX engine — it is free.'))}
            </div>` : '';

            container.innerHTML = euBox + legend + keyWarning + `<table class="data-table">
                <thead><tr><th>${T('browser.hdr_version', 'Version')}</th><th>${T('browser.hdr_status', 'Status')}</th><th>${T('browser.hdr_path', 'Path')}</th><th style="text-align:right">${T('browser.hdr_action', 'Action')}</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>`;
            // Show warning if using fallback
            if (r.warning) {
                container.innerHTML = `<div style="background:rgba(255,165,0,0.1);border:1px solid var(--orange);border-radius:8px;padding:10px;margin-bottom:12px;font-size:0.85rem">⚠️ ${esc(r.warning)}</div>` + container.innerHTML;
            }
        } else {
            const errMsg = r?.error || r?.message || 'Unknown error';
            const errDetail = r?.detail ? `<br><small style="color:var(--text-muted)">${esc(r.detail.slice(0,200))}</small>` : '';
            container.innerHTML = `<p class="text-muted">Failed to load engines: ${esc(errMsg)}${errDetail}</p><p style="margin-top:10px"><button class="btn-secondary" onclick="showBrowserEnginesModal()">🔄 Retry</button></p>`;
        }
    } catch (e) {
        container.innerHTML = `<p class="text-muted">Error: ${esc(e.message)}</p>`;
    }
}

// Bỏ qua cache manifest 30 phút: người dùng bấm là muốn biết NGAY, không phải chờ
// hết hạn cache. Sau đó vẽ lại danh sách để badge "MỚI NHẤT" khớp kết quả vừa hỏi.
async function checkEngineUpdate() {
    const box = document.getElementById('engine-update-box');
    if (box) box.style.opacity = '0.55';
    try {
        const r = await apiGet('/api/v1/browser/engine/check-update?force=true');
        if (r && r.success) {
            if (typeof showToast === 'function') showToast(r.message, r.update_available ? 'warning' : 'success');
            else alert(r.message);
        } else {
            const m = (r && (r.message || r.error)) || 'Check failed';
            if (typeof showToast === 'function') showToast(m, 'error'); else alert(m);
        }
    } catch (e) {
        if (typeof showToast === 'function') showToast(e.message, 'error'); else alert(e.message);
    }
    await showBrowserEnginesModal();
}

let downloadCancelled = false;
let currentDownloadVersion = null;

async function cancelEngineDownload() {
    downloadCancelled = true;
    document.getElementById('download-overlay').classList.add('hidden');
    if (currentDownloadVersion) {
        await apiPost('/api/v1/browser/engine/cancel/' + currentDownloadVersion, {});
    }
}

async function downloadLatestEngineNow() {
    closeModal('modal-engine-alert');
    const data = window._latestEngineData;
    if (!data) {
        showBrowserEnginesModal();
        return;
    }
    const version = data.bas_version || data.name;
    const downloadUrl = data.local_url || data.download_url || '';
    installEngineVersionProgress(version, downloadUrl);
}

async function installEngineVersionProgress(version, downloadUrl = '') {
    currentDownloadVersion = version;
    const overlay = document.getElementById('download-overlay');
    const progressBar = document.getElementById('download-progress-bar');
    const percentText = document.getElementById('download-percent');
    const titleText = document.getElementById('download-title');
    const detailsText = document.getElementById('download-details');
    
    titleText.textContent = T('browser.installing_version', {version: version});
    progressBar.style.width = '0%';
    percentText.textContent = '0%';
    overlay.classList.remove('hidden');
    
    try {
        // Start download (version = bas_version like 29.7.0)
        const start = await apiPost('/api/v1/browser/engine/download/' + version, {
            download_url: downloadUrl,
            bas_version: version
        });
        if (start && start.status === 'already_downloading') {
            // Another tab already started this download - just poll progress
            titleText.textContent = T('browser.downloading_version_resume', {version: version});
        } else if (!start || start.error) {
            alert(T('browser.download_start_failed', 'Failed to start download: ') + (start?.error || 'Unknown error'));
            overlay.classList.add('hidden');
            return;
        }
        
        // Poll for progress
        let done = false;
        downloadCancelled = false;
        while (!done && !downloadCancelled) {
            await new Promise(r => setTimeout(r, 1000));
            const status = await apiGet('/api/v1/browser/engine/status/' + version);
            
            // Only a real failure aborts the poll. This used to `continue` on any
            // response carrying an `error` field, but the backend put every
            // informational line there too — so as soon as it said "Extracting...",
            // the bar stopped moving and completion was never detected. A long
            // extract was indistinguishable from a hang.
            if (!status) {
                console.warn('Status check failed', status);
                continue;
            }

            if (status.percent !== undefined) {
                const p = Math.min(100, Math.max(0, status.percent));
                progressBar.style.width = p + '%';
                percentText.textContent = Math.round(p) + '%';
            }

            // Show what it is actually doing, so "slow" is distinguishable from
            // "stuck" — bytes and speed while downloading, then extracting.
            if (status.message && detailsText) {
                detailsText.textContent = status.message;
            }
            
            if (status.status === 'completed') {
                done = true;
                progressBar.style.width = '100%';
                percentText.textContent = '100%';
                titleText.textContent = T('browser.install_complete', 'Installation Complete!');
                setTimeout(() => {
                    overlay.classList.add('hidden');
                    showBrowserEnginesModal(); // refresh list
                }, 1000);
            } else if (status.status === 'error') {
                done = true;
                alert(T('browser.install_failed', 'Installation failed: ') + (status.error || 'Unknown error'));
                overlay.classList.add('hidden');
            }
        }
    } catch (e) {
        alert(T('browser.request_failed', 'Request failed: ') + e.message);
        overlay.classList.add('hidden');
    }
}
async function createProfile() {
    const btn = document.getElementById('btn-create-profile-submit');
    const name = document.getElementById('profile-name').value.trim();
    if (!name) return;
    btn.disabled = true;
    btn.textContent = T('browser.creating', 'Creating...');
    const width  = parseInt(document.getElementById('profile-win-width')?.value)  || 1920;
    const height = parseInt(document.getElementById('profile-win-height')?.value) || 1080;
    const picked = document.getElementById('profile-version')?.value || 'default';
    const body = {
        name,
        tags: [document.getElementById('profile-os').value, document.getElementById('profile-browser').value],
        browser_version: picked,
        window_size: { width, height },
    };
    // «local:chrome» = chạy Chrome/Edge… thật của máy với thư mục hồ sơ riêng (không ShardX/BAS, không vân tay giả).
    if (picked.startsWith('local:')) { body.local_browser = picked.slice(6); body.browser_version = 'default'; }
    // Gắn kho (26/10/2026): lõi chọn proxy ít hồ sơ dùng nhất trong kho; nhập tay thì gửi chuỗi như cũ.
    const src = proxySourceValue('profile');
    if (src && src.kho) { body.proxy_kho = src.kho; body.proxy_rotate_minutes = src.rotate; }
    else body.proxy = document.getElementById('profile-proxy').value;
    const res = await apiPost('/api/v1/browser/profiles', body);
    btn.disabled = false;
    btn.textContent = T('browser.create_fetch', 'Create & Fetch Fingerprint');
    // Lỗi (kho rỗng, trùng tên…) giữ form mở và nói lý do — trước đây form đóng im lặng.
    if (!res || res.detail || res.error) {
        const why = res ? (typeof res.detail === 'string' ? res.detail : (res.error || JSON.stringify(res.detail))) : '';
        alert(T('browser.alert_error', 'Error: ') + why);
        return;
    }
    closeModal('modal-profile');
    document.getElementById('profile-name').value = '';
    document.getElementById('profile-proxy').value = '';
    const _ps = document.getElementById('profile-proxy-src');
    if (_ps) { _ps.value = ''; syncProxySource('profile'); }
    if (document.getElementById('profile-win-width'))  document.getElementById('profile-win-width').value  = '1920';
    if (document.getElementById('profile-win-height')) document.getElementById('profile-win-height').value = '1080';
    renderBrowserExt(getBrowserBody());
}
// The launcher spawns node and returns "running" straight away, but a profile
// can still die seconds later — a BAS profile with no key gives up after about
// ten. The old code polled three times over six seconds and then stopped, so
// that failure never reached the screen: the browser simply never appeared.
// Watch until the instance settles, then say what happened.
async function watchLaunch(name, btn) {
    const deadline = Date.now() + 45000;
    let seenRunning = false;
    while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 2000));
        await renderBrowserExt(getBrowserBody());
        let inst = null;
        try {
            const s = await apiGet('/api/v1/browser/status');
            const mine = (s?.instances || []).filter(i => i.profile === name);
            inst = mine.length ? mine[mine.length - 1] : null;
        } catch (e) { continue; }
        if (!inst) continue;
        if (inst.status === 'running') { seenRunning = true; continue; }
        if (inst.status === 'error' || inst.status === 'timeout_killed') {
            let why = '';
            try {
                const lg = await apiGet('/api/v1/browser/log/' + encodeURIComponent(name));
                why = launchFailureReason(lg?.log || '');
            } catch (e) { /* the log is a bonus, not a requirement */ }
            if (btn) { btn.disabled = false; btn.textContent = '▶'; }
            alert(T('browser.launch_died', 'The browser closed right after starting.') +
                  '\n\n' + (why || T('browser.err_unknown', 'Unknown error')) +
                  '\n\n' + T('browser.see_log', 'Full log: ') + (inst.log_file || '-'));
            return;
        }
        if (seenRunning) return;   // finished normally
    }
}

// Turn a launcher log into the one line that explains the failure.
function launchFailureReason(log) {
    if (!log) return '';
    if (/Query limit reached|Failed to fetch fingerprint after all attempts/i.test(log)) {
        return T('browser.err_bas_quota',
                 'The BAS fingerprint API refused the request (no key, or the quota is used up). ' +
                 'Enter a BAS Fingerprint API key in Settings, or use a ShardX engine — ShardX is free.');
    }
    if (/ENOENT|chrome\.exe.*not found|Engine not found/i.test(log)) {
        return T('browser.err_engine_missing',
                 'The browser engine for this profile is not installed. Open "Browser Engines" and install it.');
    }
    if (/proxy/i.test(log) && /ERR_|failed/i.test(log)) {
        return T('browser.err_proxy', 'The proxy refused the connection. Check the profile proxy settings.');
    }
    const lines = log.split('\n').map(s => s.trim())
        .filter(s => /^(!!!|Error|error:|\[Fingerprint\]|Failed)/.test(s));
    return lines.length ? lines[lines.length - 1].slice(0, 300) : '';
}

async function launchProfile(name,btn) {
    if (btn) { btn.disabled = true; btn.textContent = '🚀...'; }
    const r = await apiPost('/api/v1/browser/launch', {profile: name, manual: true});

    // A structured refusal from the server (BAS without a key) is actionable.
    const d = r && r.detail;
    if (d && typeof d === 'object' && d.code === 'BAS_KEY_REQUIRED') {
        if (btn) { btn.disabled = false; btn.textContent = '▶'; }
        if (confirm(d.message + '\n\n' + T('browser.open_settings_q', 'Open Settings now?'))) {
            navigateTo('settings');
            setTimeout(() => document.getElementById('set-bas-key')?.focus(), 400);
        }
        return;
    }

    if (r && !r.error && r.status !== 'error') { watchLaunch(name, btn); return; }

    if (btn) { btn.disabled = false; btn.textContent = '▶'; }
    let msg = T('browser.launch_failed', 'Failed to launch: ') +
        (r?.error || (typeof d === 'string' ? d : (d && d.message)) || T('browser.err_unknown', 'Unknown error'));
    if (r?.log_output) msg += '\n\n📋 Log output:\n' + r.log_output;
    if (r?.debug) { const dbg = r.debug; msg += '\n\n🔍 Debug info:'; msg += '\n• Node: ' + (dbg.node_available ? dbg.node_version : '❌ NOT FOUND'); msg += '\n• open.js: ' + (dbg.open_js_exists ? '✅' : '❌ NOT FOUND'); msg += '\n• node_modules: ' + (dbg.node_modules_exists ? '✅' : '❌ MISSING'); msg += '\n• Launcher dir: ' + (dbg.launcher_dir || '-'); if(dbg.launcher_dir_contents) msg += '\n• Dir contents: ' + dbg.launcher_dir_contents.join(', '); if(dbg.exit_code !== undefined) msg += '\n• Exit code: ' + dbg.exit_code; }
    alert(msg);
}
async function stopProfile(name,btn) { if(btn){btn.disabled=true;btn.textContent='...'} await apiPost('/api/v1/browser/stop',{profile:name}); setTimeout(()=>renderBrowserExt(getBrowserBody()),1000); }
// Opened in a window of its own, so nothing syncs it afterwards: the theme has
// to be on the URL for the page's pre-paint script to read.
function openWSProfile(name) { window.open(window.themedSrc('/browser/view?profile=' + encodeURIComponent(name)), '_blank'); }
async function deleteProfile(name) { if(!confirm(T('browser.delete_confirm_prompt', {name: name}))) return; await apiDelete('/api/v1/browser/profiles/'+name); }
async function viewProfileLog(name) { const r = await apiGet('/api/v1/browser/log/' + encodeURIComponent(name)); if (!r || r.error) { alert('No log available: ' + (r?.error || 'Unknown')); return; } let msg = '📋 Browser Log for: ' + name; msg += '\n\nStatus: ' + (r.status || '-'); msg += '\nCommand: ' + (r.command || '-'); msg += '\nLog file: ' + (r.log_file || '-'); if (r.debug) { const d = r.debug; if (d.node_version) msg += '\nNode: ' + d.node_version; if (d.open_js_exists !== undefined) msg += '\nopen.js: ' + (d.open_js_exists ? '✅' : '❌'); if (d.node_modules_exists !== undefined) msg += '\nnode_modules: ' + (d.node_modules_exists ? '✅' : '❌'); if (d.launcher_dir) msg += '\nLauncher: ' + d.launcher_dir; } msg += '\n\n─── LOG OUTPUT ───\n' + (r.log || '(empty)'); alert(msg); }

// ═══ Browser Command ═══
let _cmdProfile = '';
function showProfileCommand(name) { _cmdProfile = name; document.getElementById('cmd-profile-name').textContent = name; document.getElementById('cmd-input').value = ''; document.getElementById('modal-command').classList.remove('hidden'); setTimeout(() => document.getElementById('cmd-input').focus(), 100); }
function setCommand(cmd) { document.getElementById('cmd-input').value = cmd; document.getElementById('cmd-input').focus(); }
async function executeProfileCommand() { const cmd = document.getElementById('cmd-input').value.trim(); if (!cmd) return alert(T('browser.alert_enter_command', 'Please enter a command!')); const aiModel = document.getElementById('cmd-ai-model').value; const btn = document.getElementById('btn-run-command'); btn.disabled = true; btn.textContent = '⏳ ' + T('browser.running', 'Running...'); const r = await apiPost('/api/v1/browser/launch', { profile: _cmdProfile, prompt: cmd, manual: false, ai_model: aiModel }); btn.disabled = false; btn.textContent = '🚀 ' + T('browser.run_command', 'Run Command'); if (r && !r.error && r.status !== 'error') { closeModal('modal-command'); let n = 0; const iv = setInterval(async () => { await renderBrowserExt(getBrowserBody()); if (++n >= 3) clearInterval(iv); }, 2000); } else { let msg = T('browser.alert_error', 'Error: ') + (r?.error || r?.detail || T('browser.err_unknown', 'Unknown error')); if (r?.log_output) msg += '\n\n' + r.log_output; alert(msg); } }
function searchMarket() { const q=(document.getElementById('market-search')?.value||'').toLowerCase(); document.querySelectorAll('#market-list .card').forEach(c=>{ c.style.display=c.textContent.toLowerCase().includes(q)?'':'none'; }); }

// ═══ Global Settings ═══
// Apply settings data to UI (called by init with pre-fetched data)
async function applyGlobalSettings(s) {
    if (!s) return;
    if (s.api_port && document.getElementById('set-port')) document.getElementById('set-port').value = s.api_port;
    if (s.api_base_url && document.getElementById('set-api')) document.getElementById('set-api').value = s.api_base_url;
    if (s.telegram_bot_token && document.getElementById('set-tg-token')) document.getElementById('set-tg-token').value = s.telegram_bot_token;
    if (s.telegram_chat_id && document.getElementById('set-tg-chat')) document.getElementById('set-tg-chat').value = s.telegram_chat_id;
    if (s.bas_fingerprint_key !== undefined && document.getElementById('set-bas-key')) {
        document.getElementById('set-bas-key').value = s.bas_fingerprint_key;
    }
    if (s.max_scheduled_browsers && document.getElementById('set-max-browsers')) {
        document.getElementById('set-max-browsers').value = s.max_scheduled_browsers;
    }

    const notifyEnabled = s.ext_update_notifications !== undefined ? s.ext_update_notifications : false;
    if (document.getElementById('set-ext-update-notify')) {
        document.getElementById('set-ext-update-notify').checked = notifyEnabled;
    }
    localStorage.setItem('ext_update_notifications', notifyEnabled ? 'true' : 'false');

    const openMode = s.ext_open_mode || 'full_page';
    if (document.getElementById('set-ext-open-mode')) {
        document.getElementById('set-ext-open-mode').value = openMode;
    }
    localStorage.setItem('ext_open_mode', openMode);

    // Giao diện: localStorage là nguồn sự thật vì script tiền-vẽ đọc nó trước
    // khi có mạng; giá trị trên server chỉ để đồng bộ giữa các máy.
    const savedTheme = localStorage.getItem('tubecli_theme') || s.theme || 'system';
    if (document.getElementById('set-theme')) {
        document.getElementById('set-theme').value = savedTheme;
    }
    if (savedTheme !== localStorage.getItem('tubecli_theme')) {
        try { localStorage.setItem('tubecli_theme', savedTheme); } catch (e) {}
    }
    // Reconcile the document with the control, so Settings can never show a
    // theme the page is not wearing. Skipped when the URL asks for a theme:
    // ?theme= is the embedding canvas's instruction and outranks the stored
    // preference (it is also what the pre-paint script honoured first).
    try {
        if (!new URLSearchParams(location.search).get('theme')) window.applyTheme(savedTheme);
    } catch (e) {}

    globalExtensionGroups = s.extension_groups || [];
    renderExtensionGroupsSettings();
    
    // Show immediate loading state with the saved model to prevent user confusion
    const modelSel = document.getElementById('set-model');
    if (modelSel) {
        const savedModel = s.default_model || 'qwen:latest';
        modelSel.innerHTML = `<option value="${esc(savedModel)}" selected>⏳ ${esc(savedModel)} (Đang tải...)</option>`;
    }

    const browserAiSel = document.getElementById('set-browser-ai-model');
    if (browserAiSel) {
        browserAiSel.innerHTML = `<option value="" selected>⏳ ${esc(T('settings.loading_config', 'Loading...'))}</option>`;
    }

    // These are async but non-critical, run in background
    populateModelDropdown(s.default_model || 'qwen:latest');
    // '' is passed through rather than defaulted away: it means "not set", and
    // the picker has to be able to show that state back to the user.
    populateBrowserAiDropdown(s.browser_ai_model || '', s.default_model || '');
    loadCloudKeysInSettings();
    apiGet('/api/v1/settings/default-profile').then(bp => populateDefaultProfileDropdown(bp?.profile || 'default')).catch(() => {});
    populateDefaultCalendarDropdown(s.default_calendar_email || '').catch(() => {});
    populateDefaultStorageDropdown(s.default_storage_email || '').catch(() => {});
}

async function loadGlobalSettings() {
    try {
        const s = await apiGet('/api/v1/settings');
        await applyGlobalSettings(s);
    } catch(e) { console.warn('[Settings] Failed to load:', e); }
}

async function populateDefaultProfileDropdown(selectedProfile) {
    const sel = document.getElementById('set-default-profile');
    if (!sel) return;
    try {
        const d = await apiGet('/api/v1/browser/profiles');
        let html = `<option value="default">${T('settings.default_profile_ai', 'default (AI Default)')}</option>`;
        if (d && d.profiles && d.profiles.length > 0) {
            d.profiles.forEach(p => {
                if (p.name !== 'default') {
                    html += `<option value="${esc(p.name)}">${esc(p.name)}</option>`;
                }
            });
        }
        sel.innerHTML = html;
        if (selectedProfile) {
            sel.value = selectedProfile;
        }
    } catch (e) {
        console.warn('Profiles fetch failed:', e);
    }
}

async function changeDefaultProfile(val) {
    try {
        await apiPut('/api/v1/settings/default-profile', { profile: val });
        console.log("Default profile saved.");
    } catch (e) {
        console.error("Failed to save default profile", e);
    }
}

async function populateDefaultCalendarDropdown(selectedEmail) {
    const sel = document.getElementById('set-default-calendar');
    if (!sel) return;
    try {
        const d = await apiGet('/api/v1/calendar/credentials');
        let html = `<option value="">${T('settings.google_not_configured', 'Not configured / Leave empty')}</option>`;
        if (d && d.credentials && d.credentials.length > 0) {
            d.credentials.forEach(c => {
                if (c.email) {
                    html += `<option value="${esc(c.email)}">${esc(c.email)} (${esc(c.name)})</option>`;
                }
            });
        } else {
            html = `<option value="">${T('settings.google_no_calendar', '⚠️ No Calendar account in Auth Manager')}</option>`;
        }
        sel.innerHTML = html;
        if (selectedEmail) {
            const hasOption = Array.from(sel.options).some(opt => opt.value === selectedEmail);
            if (!hasOption && selectedEmail !== '') {
                sel.innerHTML += `<option value="${esc(selectedEmail)}">${esc(selectedEmail)} (${T('settings.google_lost_access', '⚠️ Saved but access lost')})</option>`;
            }
            sel.value = selectedEmail;
        }
    } catch (e) {
        console.warn('Calendar credentials fetch failed:', e);
    }
}

async function changeDefaultCalendar(val) {
    // This function is triggered on UI change. We rely on saveGlobalSettings() to actually persist it 
    // to the global_settings.json together with other general settings.
    console.log("Selected Default Calendar Email pending save:", val);
}

async function populateDefaultStorageDropdown(selectedEmail) {
    const sel = document.getElementById('set-default-storage');
    if (!sel) return;
    try {
        const d = await apiGet('/api/v1/auth-manager/tokens?provider=google');
        let html = `<option value="">${T('settings.google_not_configured', 'Not configured / Leave empty')}</option>`;
        if (d && d.tokens && d.tokens.length > 0) {
            d.tokens.forEach(t => {
                if (t.authorized_email) {
                    html += `<option value="${esc(t.authorized_email)}">${esc(t.authorized_email)} (${esc(t.credential_name || t.token_id)})</option>`;
                }
            });
        } else {
            html = `<option value="">${T('settings.google_no_storage', '⚠️ No Google account in Auth Manager')}</option>`;
        }
        sel.innerHTML = html;
        if (selectedEmail) {
            const hasOption = Array.from(sel.options).some(opt => opt.value === selectedEmail);
            if (!hasOption && selectedEmail !== '') {
                sel.innerHTML += `<option value="${esc(selectedEmail)}">${esc(selectedEmail)} (${T('settings.google_lost_access', '⚠️ Saved but access lost')})</option>`;
            }
            sel.value = selectedEmail;
        }
    } catch (e) {
        console.warn('Storage credentials fetch failed:', e);
    }
}

async function loadOllamaModels(selId = 'set-model') {
    const sel = document.getElementById(selId);
    if (!sel) return;
    
    // Check if already loaded
    let optgroup = sel.querySelector('optgroup[label*="Ollama"]');
    if (optgroup && optgroup.querySelector('option:not([disabled])')) {
        return; // Already loaded successfully
    }
    
    let html = '';
    let ollamaOnline = false;
    try {
        const ollama = await apiGet('/api/v1/ollama/models');
        if (ollama && ollama.models && ollama.models.length > 0) {
            ollamaOnline = true;
            html += '<optgroup label="🖥️ Ollama (Local)">';
            ollama.models.forEach(m => {
                const name = m.name || m;
                html += `<option value="${esc(name)}">${esc(name)}</option>`;
            });
            html += '</optgroup>';
        }
    } catch(e) { console.warn('[Settings] Ollama models fetch failed'); }
    
    if (!ollamaOnline) {
        html += '<optgroup label="🖥️ Ollama (Local)">';
        html += '<option disabled style="color:var(--text-muted)">⚠️ Ollama not running — start Ollama first</option>';
        html += '</optgroup>';
    }
    
    if (optgroup) {
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = `<select>${html}</select>`;
        const newOptgroup = tempDiv.querySelector('optgroup');
        optgroup.replaceWith(newOptgroup);
    } else {
        sel.insertAdjacentHTML('afterbegin', html);
    }
}

async function load9RouterModels(selId = 'set-model') {
    const sel = document.getElementById(selId);
    if (!sel) return;
    
    let optgroup = sel.querySelector('optgroup[label*="9Router"]');
    if (optgroup && optgroup.querySelector('option:not([disabled])')) {
        return; // Already loaded successfully
    }
    
    let html = '';
    try {
        const nrStatus = await apiGet('/api/v1/cloud-api/9router/status');
        if (nrStatus?.running && nrStatus.models && nrStatus.models.length > 0) {
            html += '<optgroup label="🔀 9Router (Local Proxy)">';
            nrStatus.models.forEach(m => {
                html += `<option value="${esc(m)}">${esc(m)}</option>`;
            });
            html += '</optgroup>';
        }
    } catch(e) { console.warn('[Settings] 9Router status fetch failed'); }
    
    if (html) {
        if (optgroup) {
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = `<select>${html}</select>`;
            const newOptgroup = tempDiv.querySelector('optgroup');
            optgroup.replaceWith(newOptgroup);
        } else {
            const ollamaGroup = sel.querySelector('optgroup[label*="Ollama"]');
            if (ollamaGroup) {
                ollamaGroup.insertAdjacentHTML('afterend', html);
            } else {
                sel.insertAdjacentHTML('afterbegin', html);
            }
        }
    }
}

function renderCloudModelsHTML(cloudProviders, selId = 'set-model') {
    const sel = document.getElementById(selId);
    if (!sel || !cloudProviders) return;
    
    // Avoid double rendering
    if (sel.querySelector('optgroup[label*="Gemini"], optgroup[label*="OpenAI"], optgroup[label*="Claude"]')) {
        return;
    }
    
    let html = '';
    cloudProviders.forEach(p => {
        if (!p.models || p.models.length === 0) return;
        if (p.id === '9router') return;
        const label = { gemini: '✨ Gemini', openai: '🤖 OpenAI', claude: '🧠 Claude', grok: '⚡ Grok', deepseek: '🔮 DeepSeek', openrouter: '🌐 OpenRouter', codex: '🧠 Codex (ChatGPT)' }[p.id] || p.id;
        html += `<optgroup label="☁️ ${esc(label)}">`;
        p.models.forEach(m => {
            html += `<option value="${esc(m)}">${esc(m)}</option>`;
        });
        html += '</optgroup>';
    });
    sel.insertAdjacentHTML('beforeend', html);
}

async function populateModelDropdown(selectedModel, selId = 'set-model') {
    const sel = document.getElementById(selId);
    if (!sel) return;
    
    // Clear dropdown and start loading
    sel.innerHTML = '';
    
    // 1. Fetch Cloud providers immediately (local API call, instant < 5ms)
    let cloudProviders = [];
    try {
        const cloud = await apiGet('/api/v1/cloud-api/providers');
        if (cloud && cloud.providers) {
            cloudProviders = cloud.providers;
        }
    } catch(e) { console.warn('[Settings] Cloud API models fetch failed'); }
    
    // 2. Identify the active provider of the selectedModel
    let isCloudModel = false;
    let is9RouterModel = false;
    
    if (selectedModel) {
        cloudProviders.forEach(p => {
            if (p.models && p.models.includes(selectedModel)) {
                isCloudModel = true;
            }
        });
        
        const lower = selectedModel.toLowerCase();
        if (lower.startsWith('9router') || lower.includes('9router')) {
            is9RouterModel = true;
        }
    }
    
    // 3. Populate only the active/selected provider first to ensure instant rendering (no delays!)
    if (isCloudModel) {
        // Cloud model: Only render cloud models, skip Ollama & 9Router entirely on startup
        renderCloudModelsHTML(cloudProviders, selId);
    } else if (is9RouterModel) {
        // 9Router model: Load 9Router only
        await load9RouterModels(selId);
        renderCloudModelsHTML(cloudProviders, selId);
    } else {
        // Ollama model (or others): Load Ollama only
        await loadOllamaModels(selId);
        renderCloudModelsHTML(cloudProviders, selId);
    }
    
    // 4. Ensure the selectedModel is selected (and insert it if not present)
    if (selectedModel) {
        const exists = Array.from(sel.options).some(o => o.value === selectedModel);
        if (exists) {
            sel.value = selectedModel;
        } else {
            sel.insertAdjacentHTML('afterbegin', `<option value="${esc(selectedModel)}" selected>${esc(selectedModel)}</option>`);
            sel.value = selectedModel;
        }
    }
}

/**
 * Fill the Default Browser AI picker in Settings.
 *
 * This is the model that drives a browser session when the agent running it has
 * not chosen one of its own. Its empty value is a real answer — "no global pick,
 * use the general default AI" — and must survive a round trip, which is why the
 * inherit row carries value="" rather than a model name: writing a name here
 * would record a choice the user never made, which is how every agent ended up
 * pointing at qwen:latest on a machine with no Ollama running.
 *
 * @param {string} selectedModel - the saved global browser AI, '' when unset
 * @param {string} fallbackModel - the general default AI it falls back to
 */
async function populateBrowserAiDropdown(selectedModel, fallbackModel) {
    const SEL_ID = 'set-browser-ai-model';
    const sel = document.getElementById(SEL_ID);
    if (!sel) return;

    // Which provider group renders first is decided by whatever model actually
    // drives the browser today — the explicit pick, or the default it inherits —
    // so the list opens on the right family in both cases.
    await populateModelDropdown(selectedModel || fallbackModel || '', SEL_ID);
    // Unlike the general picker this one carries no provider chips, so every
    // group is loaded up front; both calls no-op if their group is already there.
    await loadOllamaModels(SEL_ID);
    await load9RouterModels(SEL_ID);

    const inheritLabel = T('settings.browser_ai_inherit', 'Use the default AI model');
    const inherit = fallbackModel ? `${inheritLabel} (${fallbackModel})` : inheritLabel;
    sel.insertAdjacentHTML('afterbegin', `<option value="">↩️ ${esc(inherit)}</option>`);
    sel.value = selectedModel || '';
}

// Filter model dropdown by provider chip
async function filterModelsByProvider(provider, chipEl) {
    // Load on demand based on what provider chip is clicked
    if (provider === 'ollama' || provider === 'all') {
        await loadOllamaModels();
    }
    if (provider === '9router' || provider === 'all') {
        await load9RouterModels();
    }
    
    // Update active chip
    document.querySelectorAll('#provider-filter .ext-chip').forEach(c => c.classList.remove('active'));
    if (chipEl) chipEl.classList.add('active');
    
    const sel = document.getElementById('set-model');
    if (!sel) return;
    
    const providerKeywords = {
        'ollama': 'Ollama',
        'gemini': 'Gemini',
        'openai': 'OpenAI',
        'deepseek': 'DeepSeek',
        'claude': 'Claude',
        'grok': 'Grok',
        'openrouter': 'OpenRouter',
        '9router': '9Router',
    };
    
    const optgroups = sel.querySelectorAll('optgroup');
    
    optgroups.forEach(og => {
        if (provider === 'all') {
            og.style.display = '';
            og.querySelectorAll('option').forEach(o => o.style.display = '');
        } else {
            const keyword = providerKeywords[provider] || provider;
            if (og.label && og.label.includes(keyword)) {
                og.style.display = '';
                og.querySelectorAll('option').forEach(o => o.style.display = '');
            } else {
                og.style.display = 'none';
                og.querySelectorAll('option').forEach(o => o.style.display = 'none');
            }
        }
    });
    
    // Also handle standalone options (not in optgroup)
    sel.querySelectorAll(':scope > option').forEach(o => {
        o.style.display = (provider === 'all') ? '' : 'none';
    });
    
    // If current selection is hidden, select first visible option
    const selectedOpt = sel.options[sel.selectedIndex];
    if (selectedOpt && selectedOpt.style.display === 'none') {
        for (let i = 0; i < sel.options.length; i++) {
            if (sel.options[i].style.display !== 'none' && !sel.options[i].disabled) {
                sel.selectedIndex = i;
                break;
            }
        }
    }
}

// Check if selected model needs an API key
async function onModelSelectChange() {
    const sel = document.getElementById('set-model');
    const warn = document.getElementById('model-key-warning');
    if (!sel || !warn) return;
    const selectedOpt = sel.options[sel.selectedIndex];
    if (!selectedOpt) { warn.style.display = 'none'; return; }
    const optgroup = selectedOpt.closest('optgroup');
    if (!optgroup || !optgroup.label.includes('☁️')) {
        warn.style.display = 'none';
        return;
    }
    const providerMap = { 'Gemini': 'gemini', 'OpenAI': 'openai', 'Claude': 'claude', 'Grok': 'grok', 'DeepSeek': 'deepseek', 'OpenRouter': 'openrouter' };
    let provider = '';
    for (const [name, id] of Object.entries(providerMap)) {
        if (optgroup.label.includes(name)) { provider = id; break; }
    }
    if (!provider) { warn.style.display = 'none'; return; }
    try {
        const data = await apiGet('/api/v1/cloud-api/keys');
        const providerKeys = data?.keys?.[provider];
        if (providerKeys && Object.keys(providerKeys).length > 0) {
            const hasActive = Object.values(providerKeys).some(k => k.active);
            if (hasActive) {
                warn.style.display = 'none';
            } else {
                warn.style.display = 'block';
                warn.innerHTML = `⚠️ Tất cả API keys của <b>${provider}</b> đều hết hạn hoặc lỗi. Vui lòng thêm key mới ở phần <b>Cloud API Keys</b> bên dưới.`;
            }
        } else {
            warn.style.display = 'block';
            warn.innerHTML = `⚠️ Chưa có API key cho <b>${provider}</b>. Hãy thêm key ở phần <b>Cloud API Keys</b> bên dưới để sử dụng model này.`;
        }
    } catch(e) {
        warn.style.display = 'none';
    }
}

async function testDefaultAI() {
    const sel = document.getElementById('set-model');
    const resultDiv = document.getElementById('test-default-ai-result');
    const btn = document.getElementById('btn-test-default-ai');
    
    if (!sel || !resultDiv || !btn) return;
    
    const selectedOpt = sel.options[sel.selectedIndex];
    if (!selectedOpt) return;
    
    const model = selectedOpt.value;
    const optgroup = selectedOpt.closest('optgroup');
    
    if (!optgroup) {
        resultDiv.style.display = 'block';
        resultDiv.textContent = `Không hỗ trợ test cho model này.`;
        resultDiv.style.color = 'var(--red)';
        resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
        return;
    }
    
    resultDiv.style.display = 'block';
    resultDiv.textContent = 'Đang kiểm tra kết nối...';
    resultDiv.style.color = 'var(--text)';
    resultDiv.style.background = 'var(--bg-lighter)';
    btn.disabled = true;
    
    try {
        if (optgroup.label.includes('Ollama')) {
            const resp = await fetch('http://localhost:11434/api/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: model,
                    prompt: "Reply 'OK'",
                    stream: false
                })
            });
            if (resp.ok) {
                resultDiv.textContent = `✅ Thành công (Ollama: ${model})`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                resultDiv.textContent = `❌ Lỗi Ollama: ${resp.status}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else if (optgroup.label.includes('☁️')) {
            const providerMap = { 'Gemini': 'gemini', 'OpenAI': 'openai', 'Claude': 'claude', 'Grok': 'grok', 'DeepSeek': 'deepseek', 'OpenRouter': 'openrouter' };
            let provider = '';
            for (const [name, id] of Object.entries(providerMap)) {
                if (optgroup.label.includes(name)) { provider = id; break; }
            }
            if (!provider) throw new Error("Không xác định được provider");
            
            const resp = await fetch(`/api/v1/cloud-api/providers/${provider}/test-model`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: model,
                    prompt: "Reply 'Hello from API!'"
                })
            });
            
            const data = await resp.json();
            if (resp.ok && data.status === 'success') {
                resultDiv.textContent = `✅ Kết nối tốt! (${data.response?.substring(0, 50) || 'OK'})`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                let errText = data.detail || data.message || 'Unknown error';
                if (typeof errText === 'string' && errText.length > 100) errText = errText.substring(0, 100) + '...';
                resultDiv.textContent = `❌ Lỗi: ${errText}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else if (optgroup.label.includes('9Router')) {
            // Test 9Router directly via OpenAI-compatible API
            resultDiv.textContent = 'Testing 9Router...';
            // Qua máy chủ chứ không gọi thẳng cổng 20128 từ trình duyệt: 9Router có thể ở máy
            // khác (endpoint trong Cloud API Keys), và mở dashboard qua tunnel thì "localhost" là
            // máy của người đang xem, không phải máy chủ.
            const resp = await fetch('/api/v1/cloud-api/providers/9router/test-model', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: model, prompt: "Reply 'Hello from 9Router!'" })
            });
            if (resp.ok) {
                const text = await resp.text();
                let reply = 'OK';
                try {
                    const data = JSON.parse(text);
                    reply = data?.response || data?.choices?.[0]?.message?.content || 'OK';
                } catch(parseErr) {
                    console.log('[Settings] Failed to parse 9Router response as JSON, trying SSE stream format...', parseErr);
                    let content = '';
                    const lines = text.split('\n');
                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (trimmed.startsWith('data:')) {
                            const rawJson = trimmed.substring(5).trim();
                            if (rawJson === '[DONE]') continue;
                            try {
                                const parsedChunk = JSON.parse(rawJson);
                                const delta = parsedChunk?.choices?.[0]?.delta?.content || parsedChunk?.choices?.[0]?.text || '';
                                content += delta;
                            } catch(e) {}
                        }
                    }
                    if (content) {
                        reply = content;
                    } else {
                        throw parseErr;
                    }
                }
                resultDiv.textContent = `✅ 9Router OK! (${reply.substring(0, 60)})`;
                resultDiv.style.color = 'var(--green)';
                resultDiv.style.background = 'rgba(16, 185, 129, 0.1)';
            } else {
                const errData = await resp.json().catch(() => ({}));
                const errMsg = errData?.error?.message || `HTTP ${resp.status}`;
                resultDiv.textContent = `❌ 9Router Error: ${errMsg.substring(0, 80)}`;
                resultDiv.style.color = 'var(--red)';
                resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
            }
        } else {
            resultDiv.textContent = `Test not supported for this group.`;
        }
    } catch (e) {
        resultDiv.textContent = `❌ Lỗi: ${e.message}`;
        resultDiv.style.color = 'var(--red)';
        resultDiv.style.background = 'rgba(239, 68, 68, 0.1)';
    } finally {
        btn.disabled = false;
        setTimeout(() => {
            if (resultDiv.textContent.includes('Thành công') || resultDiv.textContent.includes('tốt')) {
                resultDiv.style.display = 'none';
            }
        }, 5000);
    }
}

// ═══ Auto-Save Individual Setting ═══
function showFieldIndicator(inputEl, type, text) {
    const field = inputEl.closest('.settings-field') || inputEl.closest('.form-group');
    if (!field) return;
    // Remove existing indicator
    const existing = field.querySelector('.save-indicator');
    if (existing) existing.remove();
    // Create new indicator
    const indicator = document.createElement('span');
    indicator.className = 'save-indicator ' + type;
    indicator.textContent = text;
    field.style.position = 'relative';
    field.appendChild(indicator);
    // Auto-remove after 2.5s
    if (type !== 'saving') {
        setTimeout(() => {
            indicator.style.animation = 'fadeOutSlide 0.3s forwards';
            setTimeout(() => indicator.remove(), 300);
        }, 2500);
    }
}

async function autoSaveSetting(key, value, inputEl) {
    if (inputEl) showFieldIndicator(inputEl, 'saving', '⏳ Saving...');
    
    // Only send the key that changed to avoid overwriting other values with loading/temporary states
    const payload = {};
    payload[key] = value;
    
    try {
        const r = await apiPut('/api/v1/settings', payload);
        if (r && r.status === 'success') {
            if (key === 'api_base_url' && value) localStorage.setItem('tubecli_api', value);
            if (key === 'ext_update_notifications') {
                localStorage.setItem('ext_update_notifications', value ? 'true' : 'false');
                updateSidebarBadgeVisibility();
            }
            if (key === 'ext_open_mode') {
                localStorage.setItem('ext_open_mode', value);
            }
            if (inputEl) showFieldIndicator(inputEl, 'success', '✓ Saved');
        } else {
            if (inputEl) showFieldIndicator(inputEl, 'error', '✗ Error');
        }
    } catch (e) {
        if (inputEl) showFieldIndicator(inputEl, 'error', '✗ ' + e.message);
    }
}

async function saveGlobalSettings() {
    const payload = {
        default_model: document.getElementById('set-model')?.value || 'qwen:latest',
        // No 'qwen:latest' fallback here on purpose — an empty value is the
        // setting's own "inherit the default AI" state, not a missing one.
        browser_ai_model: document.getElementById('set-browser-ai-model')?.value || '',
        api_port: document.getElementById('set-port')?.value || '5295',
        api_base_url: document.getElementById('set-api')?.value || window.location.origin,
        telegram_bot_token: document.getElementById('set-tg-token')?.value || '',
        telegram_chat_id: document.getElementById('set-tg-chat')?.value || '',
        default_calendar_email: document.getElementById('set-default-calendar')?.value || '',
        default_storage_email: document.getElementById('set-default-storage')?.value || '',
        ext_update_notifications: document.getElementById('set-ext-update-notify')?.checked || false,
        bas_fingerprint_key: document.getElementById('set-bas-key')?.value || '',
    };
    try {
        const r = await apiPut('/api/v1/settings', payload);
        if (r && r.status === 'success') {
            localStorage.setItem('ext_update_notifications', payload.ext_update_notifications ? 'true' : 'false');
            updateSidebarBadgeVisibility();
            if (payload.api_base_url) localStorage.setItem('tubecli_api', payload.api_base_url);
            const toast = document.createElement('div');
            toast.textContent = '✅ Settings saved!';
            toast.style.cssText = 'position:fixed;top:20px;right:20px;background:linear-gradient(135deg,#10b981,#06b6d4);color:#fff;padding:14px 28px;border-radius:10px;z-index:99999;font-weight:700;font-size:1rem;box-shadow:0 4px 20px rgba(0,0,0,0.3);animation:fadeIn .3s';
            document.body.appendChild(toast);
            setTimeout(() => toast.remove(), 3000);
        } else {
            alert('❌ Save failed: ' + JSON.stringify(r));
        }
    } catch (e) {
        alert('❌ Error: ' + e.message);
    }
}

async function testTelegramConnection() {
    const token = document.getElementById('set-tg-token')?.value?.trim();
    const chatId = document.getElementById('set-tg-chat')?.value?.trim();
    const resultEl = document.getElementById('tg-test-result');
    const btn = document.getElementById('btn-test-tg');
    if (!token || !chatId) {
        resultEl.innerHTML = '<span style="color:var(--red)">⚠️ Nhập Bot Token và Chat ID trước</span>';
        return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Đang gửi...';
    resultEl.innerHTML = '';
    try {
        const url = `https://api.telegram.org/bot${token}/sendMessage`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: '✅ TubeCLI kết nối thành công!\n🤖 Bot đã sẵn sàng nhận thông báo.',
                parse_mode: 'HTML'
            })
        });
        const data = await res.json();
        if (data.ok) {
            resultEl.innerHTML = '<span style="color:var(--green)">✅ Gửi thành công! Kiểm tra Telegram của bạn.</span>';
        } else {
            resultEl.innerHTML = `<span style="color:var(--red)">❌ Lỗi: ${esc(data.description || 'Unknown')}</span>`;
        }
    } catch(e) {
        resultEl.innerHTML = `<span style="color:var(--red)">❌ Lỗi kết nối: ${e.message}</span>`;
    }
    btn.disabled = false;
    btn.textContent = '📡 Test kết nối';
}

// ═══ Cloud API Keys in Settings ═══
async function loadCloudKeysInSettings() {
    const container = document.getElementById('settings-cloud-keys-list');
    if (!container) return;
    container.innerHTML = '<div style="display:flex;align-items:center;gap:8px;padding:16px;justify-content:center;color:var(--text-muted)"><span class="spinner" style="width:18px;height:18px;border:2px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:spin .6s linear infinite;display:inline-block"></span> Loading API keys...</div>';
    try {
        const data = await apiGet('/api/v1/cloud-api/keys');
        if (!data || !data.keys || Object.keys(data.keys).length === 0) {
            container.innerHTML = '<p style="color:var(--text-muted);font-size:.85rem;font-style:italic">Chưa có API key nào. Thêm key bên dưới để sử dụng mô hình Cloud.</p>';
            return;
        }
        const icons = { gemini: '✨', openai: '🤖', claude: '🧠', deepseek: '🔮', grok: '⚡', openrouter: '🌐', everai: '🎙️', github: '🐙', '9router': '🔀' };
        let html = '';
        let totalKeys = 0;
        for (const [provider, labelsObj] of Object.entries(data.keys)) {
            if (!labelsObj || typeof labelsObj !== 'object') continue;
            for (const [label, info] of Object.entries(labelsObj)) {
                totalKeys++;
                const maskedKey = info.masked_key || '••••••';
                const isActive = info.active !== false;
                const statusMsg = info.status_msg || '';
                const statusColor = isActive ? 'var(--green)' : 'var(--red)';
                const statusIcon = isActive ? '✅' : '⚠️';
                html += `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:10px 14px;background:var(--bg2);border:1px solid var(--border);border-radius:8px;">
                    <span style="font-size:1.1rem;display:flex;align-items:center;">${icons[provider] || '🔑'}</span>
                    <span style="font-weight:600;color:var(--text);min-width:70px;text-transform:capitalize">${esc(provider)}</span>
                    <code style="flex:1;min-width:100px;font-size:.8rem;color:var(--text-muted);background:var(--bg);padding:4px 8px;border-radius:4px;word-break:break-all">${esc(maskedKey)}</code>
                    <span class="tag" style="font-size:.7rem;white-space:nowrap">${esc(label)}</span>
                    <span style="font-size:.75rem;color:${statusColor};white-space:nowrap;display:flex;align-items:center;gap:4px;">${statusIcon} ${esc(statusMsg) || (isActive ? 'Active' : '')}</span>
                    <button onclick="removeCloudKeyFromSettings('${esc(provider)}','${esc(label)}')" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:1rem;padding:2px 6px;margin-left:auto" title="Xóa key">🗑️</button>
                </div>`;
            }
        }
        container.innerHTML = totalKeys > 0 ? html : '<p style="color:var(--text-muted);font-size:.85rem;font-style:italic">Chưa có API key nào.</p>';
    } catch(e) {
        console.warn('[Settings] Cloud keys load error:', e);
        container.innerHTML = '<p style="color:var(--text-muted);font-size:.85rem;font-style:italic">Chưa có API key nào. Thêm key bên dưới để sử dụng mô hình Cloud.</p>';
    }
}

async function addCloudKeyFromSettings() {
    const prov = document.getElementById('settings-add-key-provider').value;
    const key = document.getElementById('settings-add-key-value').value.trim();
    if (!key) return alert('Vui lòng nhập API key!');
    const label = 'key_' + Math.floor(Date.now() / 1000);
    const r = await apiPost('/api/v1/cloud-api/keys', { provider: prov, api_key: key, label });
    if (r && r.status === 'success') {
        document.getElementById('settings-add-key-value').value = '';
        loadCloudKeysInSettings();
        const currentModel = document.getElementById('set-model')?.value || 'qwen:latest';
        await populateModelDropdown(currentModel);
        await populateBrowserAiDropdown(document.getElementById('set-browser-ai-model')?.value || '', currentModel);
        const toast = document.createElement('div');
        toast.textContent = `✅ Đã thêm key ${prov}!`;
        toast.style.cssText = 'position:fixed;top:20px;right:20px;background:linear-gradient(135deg,#8b5cf6,#06b6d4);color:#fff;padding:12px 24px;border-radius:10px;z-index:99999;font-weight:700;box-shadow:0 4px 20px rgba(0,0,0,0.3);animation:fadeIn .3s';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2500);
    } else {
        alert('❌ Thêm key thất bại: ' + JSON.stringify(r));
    }
}

async function removeCloudKeyFromSettings(provider, label) {
    if (!confirm(`Xóa key "${label}" của ${provider}?`)) return;
    await apiDelete('/api/v1/cloud-api/keys', { provider, label });
    loadCloudKeysInSettings();
    const currentModel = document.getElementById('set-model')?.value || 'qwen:latest';
    await populateModelDropdown(currentModel);
    await populateBrowserAiDropdown(document.getElementById('set-browser-ai-model')?.value || '', currentModel);
}

// ═══ Version & Update ═══ (defined below at end of file)

// ═══ Extension Update (External) ═══
async function checkExtensionUpdate(name, btn) {
    btn.disabled = true; btn.textContent = '...';
    const d = await apiPost(`/api/v1/extensions/${name}/check-update`, {});
    if (d?.has_update) {
        btn.textContent = '⬆️ Update'; btn.disabled = false;
        btn.className = 'btn-ext-update';
        btn.onclick = () => updateExtension(name, btn);
    } else {
        btn.textContent = '✅'; btn.disabled = true;
        setTimeout(() => { btn.textContent = d?.message || 'Up to date'; }, 500);
    }
}

async function updateExtension(name, btn) {
    btn.disabled = true; btn.textContent = '⏳...';
    const d = await apiPost(`/api/v1/extensions/${name}/update`, {});
    if (d?.status === 'success') {
        btn.textContent = '✅ v' + (d.new_version || '?');
        alert(d.message || 'Updated! Restart API to apply.');
    } else {
        btn.textContent = '❌';
        alert('Update failed: ' + (d?.error || d?.detail || 'Unknown'));
        btn.disabled = false;
    }
}

// ═══ Sidebar Toggle ═══
// Menu bên (15/11/2026). Màn rộng: ba gạch thu / mở như cũ. Màn hẹp (≤ 720px — điện thoại) menu LUÔN là dải biểu tượng
// 68px; trước đây ba gạch ở đó không làm gì (CSS ép thu nhỏ bất kể lớp «collapsed»). Nay ba gạch mở menu ĐẦY ĐỦ đè
// lên trang (có nền mờ), bấm một mục / bấm ra ngoài / Esc thì đóng — dải biểu tượng vẫn giữ chỗ nên trang không giật.
const SIDEBAR_MOBILE = '(max-width: 720px)';
function sidebarIsMobile() { return !!(window.matchMedia && window.matchMedia(SIDEBAR_MOBILE).matches); }
function closeMobileSidebar() {
    const sb = document.getElementById('sidebar');
    if (sb) sb.classList.remove('mobile-open');
    const app = document.getElementById('app');
    if (app) app.classList.remove('sidebar-mobile-open');
    const shade = document.getElementById('sidebar-shade');
    if (shade) shade.remove();
}
function toggleSidebar() {
    const sb = document.getElementById('sidebar');
    if (!sb) return;
    if (!sidebarIsMobile()) { closeMobileSidebar(); sb.classList.toggle('collapsed'); return; }
    if (sb.classList.contains('mobile-open')) { closeMobileSidebar(); return; }
    sb.classList.add('mobile-open');
    document.getElementById('app').classList.add('sidebar-mobile-open');
    const shade = document.createElement('div');
    shade.id = 'sidebar-shade';
    shade.className = 'sidebar-shade';
    shade.addEventListener('click', closeMobileSidebar);
    document.body.appendChild(shade);
}
document.addEventListener('click', (e) => {
    // chọn một trang trong menu đang mở trên điện thoại → đóng menu để thấy trang
    const sb = document.getElementById('sidebar');
    if (sb && sb.classList.contains('mobile-open') && e.target.closest && e.target.closest('#sidebar .nav-item')) closeMobileSidebar();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMobileSidebar(); });
document.addEventListener('click', (e) => {
    // hộp cập nhật đang thu thành một biểu tượng trong dải → bấm = mở menu đầy đủ để thấy phiên bản + nút Update now
    const box = e.target.closest && e.target.closest('#sidebar-update');
    const sb = document.getElementById('sidebar');
    if (!box || !sb) return;
    const rail = sidebarIsMobile() ? !sb.classList.contains('mobile-open') : sb.classList.contains('collapsed');
    if (rail) toggleSidebar();
});
window.addEventListener('resize', () => { if (!sidebarIsMobile()) closeMobileSidebar(); });

// ═══ Utility ═══
function esc(s) { if(!s) return ''; const d=document.createElement('div'); d.textContent=s; return d.innerHTML; }

// ═══ Profile Settings & Cookies ═══
let _settingsProfileName = '';
let _settingsAccounts = { google: '', facebook: '', tiktok: '', x: '', discord: '', telegram: '' };
let _settingsActiveService = 'google';
let _loadedCookies = [];

function switchSettingsTab(tabId, btn) {
    // remove active class from all settings-tab-btn
    document.querySelectorAll('.settings-tab-btn').forEach(b => b.classList.remove('active'));
    // hide all settings-tab-pane
    document.querySelectorAll('.settings-tab-pane').forEach(p => p.classList.remove('active'));
    
    // add active class to clicked button
    if (btn) btn.classList.add('active');
    else {
        // Fallback: search for button by click text or target
        const buttons = document.querySelectorAll('.settings-tab-btn');
        for (const b of buttons) {
            if (b.getAttribute('onclick') && b.getAttribute('onclick').includes(`'${tabId}'`)) {
                b.classList.add('active');
                break;
            }
        }
    }
    
    // show target pane
    const targetPane = document.getElementById('settings-tab-' + tabId);
    if (targetPane) {
        targetPane.classList.add('active');
    }
}

async function loadProfileCookies(name) {
    const countEl = document.getElementById('settings-cookies-count');
    const dataEl = document.getElementById('settings-cookies-data');
    if (countEl) countEl.textContent = '⏳';
    if (dataEl) dataEl.value = T('browser.loading_cookies', 'Loading cookies...');
    
    _loadedCookies = [];
    try {
        const res = await apiGet(`/api/v1/browser/profiles/${name}/cookies`);
        if (res && Array.isArray(res.cookies)) {
            _loadedCookies = res.cookies;
        } else if (res && res.cookies && Array.isArray(res.cookies.cookies)) {
            _loadedCookies = res.cookies.cookies;
        }
    } catch (e) {
        console.error('Lỗi tải cookies:', e);
    }
    
    updateCookieCountDisplay();
    const formatSelect = document.getElementById('settings-cookies-format');
    const format = formatSelect ? formatSelect.value : 'json';
    displayCookies(format);
}

function updateCookieCountDisplay() {
    const countEl = document.getElementById('settings-cookies-count');
    if (countEl) {
        countEl.textContent = _loadedCookies ? _loadedCookies.length : 0;
    }
}

function displayCookies(format) {
    const textarea = document.getElementById('settings-cookies-data');
    if (!textarea) return;
    
    if (!_loadedCookies || _loadedCookies.length === 0) {
        textarea.value = '';
        return;
    }
    
    if (format === 'json') {
        textarea.value = JSON.stringify(_loadedCookies, null, 2);
    } else if (format === 'string') {
        const parts = _loadedCookies.map(c => `${c.name || c.key || ''}=${c.value || ''}`);
        textarea.value = parts.join('; ');
    }
}

function onCookieFormatChange() {
    const select = document.getElementById('settings-cookies-format');
    if (select) {
        displayCookies(select.value);
    }
}

async function importCookies() {
    const text = document.getElementById('settings-cookies-data').value.trim();
    let defaultDomain = document.getElementById('settings-cookies-domain').value.trim() || '.google.com';
    if (!text) {
        alert(T('browser.alert_empty_cookies', 'Please enter cookie content first!'));
        return;
    }
    
    let cookiesList = [];
    try {
        // Try parsing JSON first
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
            cookiesList = parsed;
        } else if (parsed && typeof parsed === 'object') {
            if (Array.isArray(parsed.cookies)) {
                cookiesList = parsed.cookies;
            } else {
                cookiesList = [parsed];
            }
        }
    } catch (e) {
        // Fallback to plain string parsing (name=value; name2=value2)
        const pairs = text.split(';');
        for (let pair of pairs) {
            pair = pair.trim();
            if (!pair) continue;
            const eqIdx = pair.indexOf('=');
            if (eqIdx === -1) continue;
            const name = pair.substring(0, eqIdx).trim();
            const value = pair.substring(eqIdx + 1).trim();
            if (name) {
                cookiesList.push({
                    name: name,
                    value: value,
                    domain: defaultDomain,
                    path: '/',
                    secure: true,
                    httpOnly: false
                });
            }
        }
    }
    
    if (cookiesList.length === 0) {
        alert(T('browser.alert_invalid_cookies', 'No valid cookies found to import!'));
        return;
    }
    
    // Normalize properties
    cookiesList = cookiesList.map(c => {
        if (c.key && !c.name) c.name = c.key;
        if (!c.name && c.Name) c.name = c.Name;
        if (!c.value && c.Value) c.value = c.Value;
        if (!c.domain && c.Domain) c.domain = c.Domain;
        if (!c.path && c.Path) c.path = c.Path;
        if (!c.secure && c.Secure !== undefined) c.secure = c.Secure;
        if (!c.httpOnly && c.HttpOnly !== undefined) c.httpOnly = c.HttpOnly;
        
        if (!c.name) c.name = '';
        if (!c.value) c.value = '';
        if (!c.domain) c.domain = defaultDomain;
        if (!c.path) c.path = '/';
        if (c.secure === undefined) c.secure = true;
        if (c.httpOnly === undefined) c.httpOnly = false;
        return c;
    }).filter(c => c.name);
    
    try {
        const result = await apiPost(`/api/v1/browser/profiles/${_settingsProfileName}/cookies`, cookiesList);
        if (result && result.status === 'imported') {
            alert(T('browser.alert_import_success', {count: result.count || cookiesList.length}));
            _loadedCookies = cookiesList;
            updateCookieCountDisplay();
            const formatSelect = document.getElementById('settings-cookies-format');
            displayCookies(formatSelect ? formatSelect.value : 'json');
            
            const el = getBrowserBody();
            if (el) renderBrowserExt(el);
        } else {
            alert(T('browser.alert_save_failed', 'Save failed: ') + JSON.stringify(result));
        }
    } catch (err) {
        console.error('Import cookie failed:', err);
        alert(T('browser.alert_error', 'Error: ') + err.message);
    }
}

function copyCookiesToClipboard() {
    const textarea = document.getElementById('settings-cookies-data');
    if (!textarea || !textarea.value.trim()) {
        alert(T('browser.alert_no_cookies_copy', 'No cookie data to copy!'));
        return;
    }
    navigator.clipboard.writeText(textarea.value).then(() => {
        const toast = document.createElement('div');
        toast.textContent = T('browser.alert_copied_clipboard', 'Cookies copied to clipboard!');
        toast.style.cssText = 'position:fixed;top:20px;right:20px;background:#22c55e;color:#fff;padding:12px 24px;border-radius:8px;z-index:99999;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.3);animation:fadeIn .3s';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2000);
    }).catch(err => {
        console.error('Copy failed:', err);
        alert(T('browser.alert_error', 'Error: ') + err.message);
    });
}

function downloadCookiesFile() {
    if (!_loadedCookies || _loadedCookies.length === 0) {
        alert(T('browser.alert_no_cookies_download', 'No cookie data to download!'));
        return;
    }
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(_loadedCookies, null, 2));
    const dlAnchorElem = document.createElement('a');
    dlAnchorElem.setAttribute("href", dataStr);
    dlAnchorElem.setAttribute("download", `${_settingsProfileName}_cookies.json`);
    dlAnchorElem.click();
}

async function clearProfileCookies() {
    if (!confirm(T('browser.confirm_clear_cookies', 'Are you sure you want to clear all cookies for this profile? This will delete cookies.json.'))) {
        return;
    }
    try {
        const result = await apiDelete(`/api/v1/browser/profiles/${_settingsProfileName}/cookies`);
        if (result && (result.status === 'deleted' || result.status === 'not_found')) {
            alert(T('browser.alert_clear_success', 'Cookies cleared successfully!'));
            _loadedCookies = [];
            updateCookieCountDisplay();
            const textarea = document.getElementById('settings-cookies-data');
            if (textarea) textarea.value = '';
            
            const el = getBrowserBody();
            if (el) renderBrowserExt(el);
        } else {
            alert(T('browser.alert_error', 'Error: ') + JSON.stringify(result));
        }
    } catch (err) {
        console.error('Clear cookies failed:', err);
        alert(T('browser.alert_error', 'Error: ') + err.message);
    }
}

async function showProfileSettings(name) {
    _settingsProfileName = name;
    document.getElementById('settings-profile-name').textContent = name;
    
    // Reset tab to general
    switchSettingsTab('general');
    
    // Reset fingerprint status
    const fpStatus = document.getElementById('settings-fp-status');
    if (fpStatus) fpStatus.textContent = T('browser.loading_fp', 'Loading fingerprint...');

    // Load profile data then populate dropdown with correct selection
    try {
        const data = await apiGet(`/api/v1/browser/profiles/${name}`);
        // Populate engine versions — always fresh, pre-select saved version
        // Hồ sơ trình duyệt gốc (local:<id>): hiện đúng tên, khoá ô — nhân của hồ sơ này là chính trình duyệt trên máy.
        const isLocal = String(data?.browser_version || '').startsWith('local:');
        await loadEngineVersionsDropdown('settings-version', data?.browser_version || 'default', { withLocal: isLocal });
        const verSel = document.getElementById('settings-version');
        if (verSel) verSel.disabled = isLocal;
        if (data) {
            document.getElementById('settings-proxy').value = data.proxy || '';
            mountProxySource('settings', { kho: data.proxy_kho || '', rotate: data.proxy_rotate_minutes || 0 });
            // Set fingerprint tags
            const tags = data.tags || ['Windows', 'Chrome'];
            const osEl = document.getElementById('settings-fp-os');
            const brEl = document.getElementById('settings-fp-browser');
            for (const t of tags) {
                if (['Windows','macOS','Linux','Android'].includes(t)) osEl.value = t;
                if (['Chrome','Firefox','Edge'].includes(t)) brEl.value = t;
            }
            // Window size
            const ws = data.window_size || { width: 1920, height: 1080 };
            if (document.getElementById('settings-win-width'))  document.getElementById('settings-win-width').value  = ws.width  || 1920;
            if (document.getElementById('settings-win-height')) document.getElementById('settings-win-height').value = ws.height || 1080;
            
            // Service accounts
            _settingsActiveService = 'google';
            const selectEl = document.getElementById('settings-account-service');
            if (selectEl) selectEl.value = 'google';

            const services = ['google', 'facebook', 'tiktok', 'x', 'discord', 'telegram'];
            services.forEach(s => {
                const acc = data[s + '_account'];
                if (acc && acc.email) {
                    const parts = [acc.email, acc.password || '', acc.recoveryEmail || '', acc.twoFactorCodes || ''];
                    let endIdx = parts.length - 1;
                    while (endIdx >= 0 && !parts[endIdx]) {
                        endIdx--;
                    }
                    _settingsAccounts[s] = parts.slice(0, endIdx + 1).join('|');
                } else {
                    _settingsAccounts[s] = '';
                }
            });

            const dataEl = document.getElementById('settings-account-data');
            if (dataEl) dataEl.value = _settingsAccounts.google;
            updateAccountServiceUI();

            // Fingerprint status
            if (fpStatus) fpStatus.textContent = data.has_fingerprint ? T('browser.fp_loaded_indicator', '✅ Fingerprint loaded') : T('browser.fp_missing_indicator', '⚠️ Fingerprint missing');
            
            // Default cookies domain based on OS/service or just default to .google.com
            const cookieDomainInput = document.getElementById('settings-cookies-domain');
            if (cookieDomainInput) {
                cookieDomainInput.value = '.google.com';
            }
            
            // Load cookies
            loadProfileCookies(name);
        }
    } catch (e) {
        console.error('Failed to load profile:', e);
        if (fpStatus) fpStatus.textContent = T('browser.err_loading_profile', '❌ Error loading profile');
    }
    
    openModal('modal-settings');
}

const ACCOUNT_TEMPLATES = {
    google: {
        placeholder_key: "browser.google_placeholder",
        placeholder: "email@gmail.com|password|recovery@gmail.com|2FA_secret",
        help: "browser.google_help",
        default_help: "Format: email|password|recovery_email|2FA_secret",
        preview: {
            email: "browser.google_lbl_email",
            default_email: "📧 Email:",
            pass: "browser.google_lbl_pass",
            default_pass: "🔑 Password:",
            recovery: "browser.google_lbl_recovery",
            default_recovery: "📩 Recovery Email:",
            twofa: "browser.google_lbl_2fa",
            default_twofa: "🔢 2FA Secret:"
        }
    },
    facebook: {
        placeholder_key: "browser.fb_placeholder",
        placeholder: "uid_or_email|password|recovery_email_or_empty|2FA_secret",
        help: "browser.facebook_help",
        default_help: "Format: UID/Email|Password|Recovery/Empty|2FA_secret",
        preview: {
            email: "browser.fb_lbl_email",
            default_email: "👤 UID / Email:",
            pass: "browser.fb_lbl_pass",
            default_pass: "🔑 Password:",
            recovery: "browser.fb_lbl_recovery",
            default_recovery: "📩 Email/Other:",
            twofa: "browser.fb_lbl_2fa",
            default_twofa: "🔢 2FA Secret:"
        }
    },
    tiktok: {
        placeholder_key: "browser.tiktok_placeholder",
        placeholder: "username_or_email|password|recovery_email_or_empty|2FA_secret",
        help: "browser.tiktok_help",
        default_help: "Format: Username/Email|Password|Recovery/Empty|2FA_secret",
        preview: {
            email: "browser.tiktok_lbl_email",
            default_email: "👤 Username / Email:",
            pass: "browser.tiktok_lbl_pass",
            default_pass: "🔑 Password:",
            recovery: "browser.tiktok_lbl_recovery",
            default_recovery: "📩 Email/Other:",
            twofa: "browser.tiktok_lbl_2fa",
            default_twofa: "🔢 2FA Secret:"
        }
    },
    x: {
        placeholder_key: "browser.x_placeholder",
        placeholder: "username_or_email|password|recovery_email_or_empty|2FA_secret",
        help: "browser.x_help",
        default_help: "Format: Username/Email|Password|Recovery/Empty|2FA_secret",
        preview: {
            email: "browser.x_lbl_email",
            default_email: "👤 Username / Email:",
            pass: "browser.x_lbl_pass",
            default_pass: "🔑 Password:",
            recovery: "browser.x_lbl_recovery",
            default_recovery: "📩 Recovery Email:",
            twofa: "browser.x_lbl_2fa",
            default_twofa: "🔢 2FA Secret:"
        }
    },
    discord: {
        placeholder_key: "browser.discord_placeholder",
        placeholder: "token_or_email|password|recovery_email_or_empty|2FA_secret",
        help: "browser.discord_help",
        default_help: "Format: Token or Email|Password|Recovery/Empty|2FA_secret",
        preview: {
            email: "browser.discord_lbl_email",
            default_email: "👤 Token / Email:",
            pass: "browser.discord_lbl_pass",
            default_pass: "🔑 Password (if using email):",
            recovery: "browser.discord_lbl_recovery",
            default_recovery: "📩 Email/Other:",
            twofa: "browser.discord_lbl_2fa",
            default_twofa: "🔢 2FA Secret:"
        }
    },
    telegram: {
        placeholder_key: "browser.tg_placeholder",
        placeholder: "phone_number|2fa_password|recovery_email_or_empty|2FA_secret",
        help: "browser.telegram_help",
        default_help: "Format: Phone number|2FA Password|Recovery/Empty|2FA_secret (if any)",
        preview: {
            email: "browser.tg_lbl_email",
            default_email: "📞 Phone Number:",
            pass: "browser.tg_lbl_pass",
            default_pass: "🔑 2FA Password:",
            recovery: "browser.tg_lbl_recovery",
            default_recovery: "📩 Email/Other:",
            twofa: "browser.tg_lbl_2fa",
            default_twofa: "🔢 2FA Secret (if any):"
        }
    }
};

function updateAccountServiceUI() {
    const select = document.getElementById('settings-account-service');
    const dataEl = document.getElementById('settings-account-data');
    const helpEl = document.getElementById('settings-account-help');
    
    if (!select || !dataEl) return;
    const service = select.value;
    const tpl = ACCOUNT_TEMPLATES[service] || ACCOUNT_TEMPLATES.google;
    
    dataEl.placeholder = T(tpl.placeholder_key, tpl.placeholder);
    if (helpEl) {
        helpEl.innerHTML = `${T('browser.separate_by', 'Separate using | or Tab.')} ${T(tpl.help, tpl.default_help)}`;
    }
    
    previewActiveAccount();
}

function switchAccountService() {
    const select = document.getElementById('settings-account-service');
    if (!select) return;
    const nextService = select.value;
    
    // Save current input to active service
    const dataEl = document.getElementById('settings-account-data');
    if (dataEl) {
        _settingsAccounts[_settingsActiveService] = dataEl.value.trim();
    }
    
    // Load next service data
    _settingsActiveService = nextService;
    if (dataEl) {
        dataEl.value = _settingsAccounts[nextService] || '';
    }
    updateAccountServiceUI();
}

function previewActiveAccount() {
    const select = document.getElementById('settings-account-service');
    const raw = document.getElementById('settings-account-data').value.trim();
    const previewEl = document.getElementById('settings-account-preview');
    if (!raw) { previewEl.style.display = 'none'; return; }
    
    const service = select ? select.value : 'google';
    const tpl = ACCOUNT_TEMPLATES[service] || ACCOUNT_TEMPLATES.google;
    const parts = raw.includes('|') ? raw.split('|') : raw.split('\t');
    
    const emailLbl = document.getElementById('preview-lbl-email');
    const passLbl = document.getElementById('preview-lbl-pass');
    const recoveryLbl = document.getElementById('preview-lbl-recovery');
    const twofaLbl = document.getElementById('preview-lbl-2fa');
    
    if (emailLbl) emailLbl.textContent = T(tpl.preview.email, tpl.preview.default_email);
    if (passLbl) passLbl.textContent = T(tpl.preview.pass, tpl.preview.default_pass);
    if (recoveryLbl) recoveryLbl.textContent = T(tpl.preview.recovery, tpl.preview.default_recovery);
    if (twofaLbl) twofaLbl.textContent = T(tpl.preview.twofa, tpl.preview.default_twofa);
    
    const emailSpan = document.getElementById('preview-email');
    const passSpan = document.getElementById('preview-pass');
    const recoverySpan = document.getElementById('preview-recovery');
    const twofaSpan = document.getElementById('preview-2fa');
    
    if (emailSpan) emailSpan.textContent = (parts[0] || '').trim() || T('browser.preview_empty', '(empty)');
    if (passSpan) passSpan.textContent = (parts[1] || '').trim() ? '••••••••' : T('browser.preview_empty', '(empty)');
    if (recoverySpan) recoverySpan.textContent = (parts[2] || '').trim() || T('browser.preview_none', '(none)');
    if (twofaSpan) twofaSpan.textContent = (parts[3] || '').trim() || T('browser.preview_none', '(none)');
    
    previewEl.style.display = 'block';
}

async function saveProfileSettings() {
    const proxy = document.getElementById('settings-proxy').value.trim();
    const os = document.getElementById('settings-fp-os').value;
    const browser = document.getElementById('settings-fp-browser').value;
    const browserVersion = document.getElementById('settings-version')?.value || 'default';
    const width  = parseInt(document.getElementById('settings-win-width')?.value)  || 1920;
    const height = parseInt(document.getElementById('settings-win-height')?.value) || 1080;
    
    // Save active service input to in-memory accounts first
    const dataEl = document.getElementById('settings-account-data');
    if (dataEl) {
        _settingsAccounts[_settingsActiveService] = dataEl.value.trim();
    }

    const payload = {
        tags: [os, browser],
        browser_version: browserVersion,
        window_size: { width, height },
    };
    // Nguồn proxy (26/10/2026): gắn kho → gửi proxy_kho, KHÔNG gửi chuỗi (ô proxy chỉ để xem, lõi tự chọn
    // trong kho). Ô chọn chưa sẵn sàng (src null) → gửi chuỗi như cũ, không đụng kho đang gắn.
    const src = proxySourceValue('settings');
    if (src && src.kho) { payload.proxy_kho = src.kho; payload.proxy_rotate_minutes = src.rotate; }
    else { payload.proxy = proxy; if (src) payload.proxy_kho = ''; }
    
    // Add all service accounts to payload
    const services = ['google', 'facebook', 'tiktok', 'x', 'discord', 'telegram'];
    services.forEach(s => {
        payload[s + '_account'] = _settingsAccounts[s] || '';
    });
    
    try {
        console.log('[Settings] Saving:', _settingsProfileName, payload);
        const result = await apiPut(`/api/v1/browser/profiles/${_settingsProfileName}`, payload);
        console.log('[Settings] Result:', result);
        if (result && result.status === 'updated') {
            closeModal('modal-settings');
            // Show inline toast
            const toast = document.createElement('div');
            toast.textContent = T('browser.alert_save_success', '✅ Settings saved!');
            toast.style.cssText = 'position:fixed;top:20px;right:20px;background:#22c55e;color:#fff;padding:12px 24px;border-radius:8px;z-index:99999;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.3);animation:fadeIn .3s';
            document.body.appendChild(toast);
            setTimeout(() => toast.remove(), 2500);
            // Refresh the browser extension view
            const el = getBrowserBody();
            if (el) renderBrowserExt(el);
        } else {
            alert(T('browser.alert_save_failed', 'Save failed: ') + JSON.stringify(result));
        }
    } catch (e) {
        console.error('[Settings] Error:', e);
        alert(T('browser.alert_error', 'Error: ') + e.message);
    }
}

async function refreshFingerprint() {
    const btn = document.getElementById('btn-refresh-fp');
    const fpStatus = document.getElementById('settings-fp-status');
    if (!_settingsProfileName) return;
    if (btn) { btn.disabled = true; btn.textContent = '⏳ ' + T('browser.loading', 'Loading...'); }
    if (fpStatus) fpStatus.textContent = '⏳ ' + T('browser.loading_fp', 'Loading fingerprint...');
    try {
        const result = await apiPost(`/api/v1/browser/profiles/${_settingsProfileName}/fingerprint/refresh`, {});
        if (result && result.status === 'refreshed') {
            if (fpStatus) fpStatus.textContent = T('browser.fp_refresh_success', '✅ New fingerprint fetched successfully!');
            const toast = document.createElement('div');
            toast.textContent = T('browser.fp_refreshed_toast', '🧬 Fingerprint refreshed!');
            toast.style.cssText = 'position:fixed;top:20px;right:20px;background:linear-gradient(135deg,#8b5cf6,#06b6d4);color:#fff;padding:12px 24px;border-radius:8px;z-index:99999;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.3);animation:fadeIn .3s';
            document.body.appendChild(toast);
            setTimeout(() => toast.remove(), 3000);
            // Refresh cards
            const el = getBrowserBody();
            if (el) renderBrowserExt(el);
        } else {
            if (fpStatus) fpStatus.textContent = T('browser.alert_error', 'Error: ') + JSON.stringify(result);
            alert(T('browser.fp_refresh_failed', '❌ Fingerprint refresh failed: ') + JSON.stringify(result));
        }
    } catch (e) {
        if (fpStatus) fpStatus.textContent = T('browser.fp_refresh_conn_error', '❌ Connection error: ') + e.message;
        alert(T('browser.alert_error', 'Error: ') + e.message);
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = T('browser.fp_refresh_label', '🔄 Refresh Fingerprint'); }
    }
}

// ═══ Connection Check ═══
async function checkConnection() { try { const r=await fetch(API+'/api/v1/health',{signal:AbortSignal.timeout(2000)}); if(!r.ok) throw 0; } catch { console.warn('API Offline'); } }

// ═══ Version & Update ═══
async function loadVersionInfo() {
    const badge = document.getElementById('version-badge');
    const hashEl = document.getElementById('version-hash');
    const branchEl = document.getElementById('version-branch');
    if (!badge) return;
    try {
        const info = await apiGet('/api/v1/version');
        if (!info || info.error) return;
        badge.textContent = '⚡ TubeCLI v' + (info.version || '?');
        if (hashEl && info.git_hash) hashEl.textContent = '#' + info.git_hash;
        if (branchEl && info.git_branch) branchEl.textContent = '🌿 ' + info.git_branch;
        // Auto-check update on startup (silent)
        checkForUpdate(true);
    } catch(e) { console.warn('[Version] Failed to load version info', e); }
}

async function checkForUpdate(silent = false) {
    const btn = document.getElementById('btn-check-update');
    const statusEl = document.getElementById('update-status');
    const changelogBox = document.getElementById('changelog-box');
    const changelogList = document.getElementById('changelog-list');
    const updateBtn = document.getElementById('btn-system-update');
    if (btn && !silent) { btn.disabled = true; btn.textContent = '🔍 Checking...'; }
    try {
        // force=true whenever a human pressed the button. The endpoint caches its
        // answer for 30 minutes, so without this the button did not check
        // anything — it re-displayed a stale verdict, which is worse than no
        // button at all: a user who has just published a release is told they
        // are up to date. The silent startup call keeps the cache.
        const data = await apiGet('/api/v1/version/check' + (silent ? '' : '?force=true'));
        if (!data || data.error) {
            if (!silent && statusEl) statusEl.innerHTML = `<span style="color:var(--yellow)">⚠️ ${data?.error || 'Could not check for updates'}</span>`;
            return;
        }
        
        if (statusEl) {
            if (data.has_update) {
                statusEl.innerHTML = `<span style="color:var(--yellow);font-weight:700">🆕 New version available: v${data.remote_version}</span>`;
                if (updateBtn) updateBtn.style.display = '';
                if (changelogBox) changelogBox.style.display = 'none'; // Changelog not available from this endpoint
            } else {
                if (!silent) statusEl.innerHTML = `<span style="color:var(--green)">✅ Up to date (v${data.current_version})</span>`;
                if (updateBtn) updateBtn.style.display = 'none';
                if (changelogBox) changelogBox.style.display = 'none';
            }
        }
    } catch(e) {
        if (!silent && statusEl) statusEl.innerHTML = `<span style="color:var(--red)">⚠️ Could not connect to update server</span>`;
        console.warn('[Update] Check failed:', e.message);
    }
    if (btn) { btn.disabled = false; btn.textContent = '🔍 Check for Update'; }
}

async function performSystemUpdate() {
    const btn = document.getElementById('btn-system-update');
    const statusEl = document.getElementById('update-status');
    if (!confirm('🚀 Bắt đầu cập nhật phiên bản mới?\n\nApp sẽ chạy git pull và tự động khởi động lại.')) return;
    if (btn) { btn.disabled = true; btn.textContent = '⬇️ Đang cập nhật...'; }
    if (statusEl) statusEl.innerHTML = '<span style="color:var(--cyan)">⏳ Đang tải bản cập nhật...</span>';
    try {
        const r = await apiPost('/api/v1/version/update', {});
        if (r.status === 'success') {
            if (r.restarting) {
                // Server will restart — show countdown and wait for reconnect
                if (statusEl) statusEl.innerHTML = '<span style="color:var(--green)">✅ Cập nhật xong! Đang khởi động lại server...</span>';
                if (btn) { btn.textContent = '🔄 Đang khởi động lại...'; }
                // Wait for server to come back up, then reload
                let attempts = 0;
                const maxAttempts = 30;
                const checkInterval = setInterval(async () => {
                    attempts++;
                    if (statusEl) statusEl.innerHTML = `<span style="color:var(--cyan)">⏳ Đang chờ server khởi động lại... (${attempts}s)</span>`;
                    try {
                        const healthResp = await fetch('/api/v1/health', { signal: AbortSignal.timeout(2000) });
                        if (healthResp.ok) {
                            clearInterval(checkInterval);
                            if (statusEl) statusEl.innerHTML = '<span style="color:var(--green)">✅ Server đã khởi động lại! Đang tải lại trang...</span>';
                            setTimeout(() => location.reload(), 1000);
                        }
                    } catch(e) {
                        // Server not ready yet, keep waiting
                    }
                    if (attempts >= maxAttempts) {
                        clearInterval(checkInterval);
                        if (statusEl) statusEl.innerHTML = '<span style="color:var(--orange)">⚠️ Server chưa sẵn sàng. Vui lòng tải lại trang thủ công hoặc chạy lại tubecli init.</span>';
                        if (btn) { btn.disabled = false; btn.textContent = '🔄 Reload'; btn.onclick = () => location.reload(); }
                    }
                }, 1000);
            } else {
                if (statusEl) statusEl.innerHTML = `<span style="color:var(--green)">✅ Cập nhật xong!<br><small style="color:var(--text-muted)">${esc(r.output)}</small></span>`;
                setTimeout(() => { if (confirm('✅ Cập nhật thành công! Tải lại trang ngay?')) location.reload(); }, 1500);
            }
        } else {
            if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">❌ Lỗi: ${esc(r.output)}</span>`;
            if (btn) { btn.disabled = false; btn.textContent = '⬆️ Update Now'; }
        }
    } catch(e) {
        if (statusEl) statusEl.innerHTML = `<span style="color:var(--red)">❌ Lỗi kết nối: ${e.message}</span>`;
        if (btn) { btn.disabled = false; btn.textContent = '⬆️ Update Now'; }
    }
}


// ═══ Extension Update Check System ═══
let _extUpdateCache = null;
let _extUpdateCacheTime = 0;
const EXT_UPDATE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

function getSkippedExtUpdates() {
    try { return JSON.parse(localStorage.getItem('tcf_skip_updates') || '[]'); } catch(e) { return []; }
}
function skipExtensionUpdate(name) {
    var list = getSkippedExtUpdates();
    var key = (name || '').toLowerCase().replace(/ /g, '_');
    if (!list.includes(key)) { list.push(key); localStorage.setItem('tcf_skip_updates', JSON.stringify(list)); }
}

async function checkExtensionUpdates(force) {
    if (!force && _extUpdateCache !== null && Date.now() - _extUpdateCacheTime < EXT_UPDATE_CACHE_TTL) {
        updateExtBadge(_extUpdateCache.length);
        return _extUpdateCache;
    }
    try {
        const result = await apiGet('/api/v1/market/check-updates');
        var allUpdates = result?.updates || [];
        var skipped = getSkippedExtUpdates();
        var updates = allUpdates.filter(function(u) {
            return !skipped.includes((u.name || '').toLowerCase().replace(/ /g, '_'));
        });
        _extUpdateCache = updates;
        _extUpdateCacheTime = Date.now();
        updateExtBadge(updates.length);
        return updates;
    } catch (e) {
        console.warn('[Updates] Check failed:', e);
        return [];
    }
}

function updateExtBadge(count) {
    const badge = document.getElementById('ext-update-badge');
    if (!badge) return;
    const notifyEnabled = localStorage.getItem('ext_update_notifications') === 'true';
    if (count > 0 && notifyEnabled) {
        badge.textContent = count;
        badge.style.display = 'inline-flex';
    } else {
        badge.style.display = 'none';
    }
}

function updateSidebarBadgeVisibility() {
    if (_extUpdateCache !== null) {
        updateExtBadge(_extUpdateCache.length);
    } else {
        checkExtensionUpdates(false);
    }
}

function dismissAllExtUpdates() {
    if (!confirm('T\u1eaft th\u00f4ng b\u00e1o c\u1eadp nh\u1eadt v\u0129nh vi\u1ec5n cho t\u1ea5t c\u1ea3 extension \u0111ang hi\u1ec3n th\u1ecb?\n\nB\u1ea1n v\u1eabn c\u00f3 th\u1ec3 b\u1eadt l\u1ea1i b\u1eb1ng c\u00e1ch x\u00f3a key "tcf_skip_updates" trong localStorage.')) return;
    if (_extUpdateCache) {
        _extUpdateCache.forEach(function(u) { skipExtensionUpdate(u.name); });
    }
    _extUpdateCache = null;
    _extUpdateCacheTime = 0;
    checkExtensionUpdates(true);
    loadExtensions();
}

// ═══ Chờ máy chủ khởi động lại ═══
// Cập nhật một extension đang chạy thì PHẢI khởi động lại: route bản cũ đã nằm
// trước trong bảng định tuyến nên luôn thắng route vừa nạp. Trước đây người dùng
// phải tự SSH gõ `systemctl restart tubecli`; giờ máy chủ tự thoát (systemd dựng
// lại) còn trang thì đứng đây đợi rồi tự tải lại.
async function awaitServerRestart(label, onStatus) {
    const say = onStatus || function (t) { showToast(t, 'info'); };
    say((label || 'Đang khởi động lại máy chủ') + '…');
    // Chờ một nhịp cho tiến trình cũ thoát hẳn, không thì lần hỏi đầu tiên trúng
    // ngay máy CŨ và ta tưởng đã xong.
    await new Promise(function (r) { setTimeout(r, 3000); });
    for (let i = 1; i <= 40; i++) {
        try {
            const r = await fetch('/api/v1/health', { cache: 'no-store',
                                                      signal: AbortSignal.timeout(2000) });
            if (r.ok) { say('Máy chủ đã lên, đang tải lại trang…'); return true; }
        } catch (e) { /* chưa lên, đợi tiếp */ }
        say((label || 'Đang khởi động lại máy chủ') + '… (' + i + 's)');
        await new Promise(function (r) { setTimeout(r, 1000); });
    }
    say('Máy chủ chưa lên lại sau 40 giây — tải lại trang thủ công giúp tôi.');
    return false;
}

// Tải lại khung (iframe) của MỘT extension sau khi nó được nạp nóng. Chỉ khung đã
// mở (có src) — khung chưa từng mở sẽ tự lấy bản mới lúc người dùng bấm vào.
function reloadExtensionFrames(name) {
    const raw = String(name || '');
    const slug = raw.toLowerCase().replace(/\s+/g, '_');
    const keys = [raw, raw.replace(/_/g, '-'), slug, slug.replace(/_/g, '-')];
    document.querySelectorAll('iframe.ext-iframe').forEach(function (f) {
        const src = f.getAttribute('data-src') || '';
        const hit = keys.some(function (k) {
            return k && (src === '/' + k || src.indexOf('/' + k + '?') === 0 || src.indexOf('/' + k + '/') === 0);
        });
        if (!hit || !f.getAttribute('src')) return;
        f.src = window.themedSrc(src) + '&t=' + Date.now();
    });
}

async function doExtensionUpdate(name, publicId, gitUrl, btn) {
    if (!confirm('Bạn có chắc chắn muốn cập nhật extension "' + name + '" lên phiên bản mới nhất không?')) {
        return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Updating...'; }
    try {
        let result;
        // Try local git update first (fastest)
        result = await apiPost('/api/v1/market/items/' + encodeURIComponent(name) + '/update-local', {});
        if (!result || result.status === 'error') {
            // Fallback: re-download from market
            if (publicId) {
                const detail = await apiGet('/api/v1/market/items/' + publicId);
                if (detail && detail.item) {
                    result = await apiPost('/api/v1/market/items/' + publicId + '/install', {
                        item_data: JSON.stringify(detail.item.item_data || {}),
                        item_name: name,
                        category: 'extension',
                        force_update: true,
                    });
                }
            }
        }
        if (result && result.status === 'success') {
            if (btn) { btn.textContent = '✅ Done!'; btn.style.background = 'var(--green)'; }
            _extUpdateCache = null;
            _extUpdateCacheTime = 0;
            if (result.reloaded) {
                // Nạp NÓNG: extension đã chạy mã mới mà KHÔNG khởi động lại máy chủ —
                // chỉ cần tải lại khung của chính extension này.
                if (btn) btn.textContent = '✅ Đã nạp bản mới';
                reloadExtensionFrames(name);
            } else if (result.restarting) {
                if (btn) btn.textContent = '🔄 Đang khởi động lại…';
                const ok = await awaitServerRestart('Đang khởi động lại máy chủ', function (t) {
                    if (btn) btn.textContent = t;
                });
                if (ok) { location.reload(); return; }
            } else if (result.restart_required) {
                alert('Đã cập nhật, nhưng máy chủ không tự khởi động lại được. '
                      + 'Chạy: systemctl restart tubecli');
            }
            setTimeout(function() {
                checkExtensionUpdates(true);
                loadExtensions();
            }, 1000);
        } else {
            var msg = (result && (result.message || result.detail)) || 'Update failed';
            if (btn) { btn.textContent = '❌ Error'; btn.style.background = 'var(--red)'; }
            alert('Update failed: ' + msg);
        }
    } catch (e) {
        if (btn) { btn.textContent = '❌ Error'; btn.style.background = 'var(--red)'; }
        alert('Update error: ' + e.message);
    } finally {
        setTimeout(function() {
            if (btn) { btn.disabled = false; btn.textContent = '⬆️ Update'; btn.style.background = ''; }
        }, 3000);
    }
}

// ── Extension Groups Settings ──
let globalExtensionGroups = [];
let allAvailableExtensions = [];

// Helper to get all active groupable extensions
function getGroupableExtensions() {
    const enabledSet = new Set(allAvailableExtensions.filter(e => e.enabled).map(e => e.name));
    const extApiMap = {};
    allAvailableExtensions.forEach(e => extApiMap[e.name] = e);

    const groupable = [];
    const seenExtIds = new Set();

    const isExcluded = (extId) => {
        return CORE_NAV_IDS.has(extId);
    };

    // Pool buttons (built-in/static)
    document.querySelectorAll('.nav-item[data-ext]').forEach(btn => {
        const extId = btn.dataset.ext;
        if (isExcluded(extId)) return;
        const isStatic = btn.dataset.extStatic === 'true';
        if (!isStatic && !enabledSet.has(extId)) return;
        if (seenExtIds.has(extId)) return;
        seenExtIds.add(extId);

        const reg = EXT_REGISTRY.find(r => r.id === extId) || {};
        const apiExt = extApiMap[extId] || {};
        groupable.push({
            id: extId,
            name: apiExt.display_name || reg.name || extId,
            icon: apiExt.icon || reg.icon || ''
        });
    });

    // Dynamic external extensions
    allAvailableExtensions.forEach(ext => {
        if (!ext.enabled || !ext.display_name) return;
        if (ext.extension_type !== 'external') return;
        if (isExcluded(ext.name)) return;
        if (seenExtIds.has(ext.name)) return;
        const reg = EXT_REGISTRY.find(r => r.id === ext.name) || {};
        if (reg.type === 'core' || reg.type === 'static') return;
        seenExtIds.add(ext.name);

        groupable.push({
            id: ext.name,
            name: ext.display_name || reg.name || ext.name,
            icon: ext.icon || reg.icon || ''
        });
    });

    return groupable;
}
window.getGroupableExtensions = getGroupableExtensions;

// Global helper to load new dynamic extensions, update sidebar & settings UI
async function loadDynamicExtensionsToSidebar() {
    try {
        const extData = await apiGet('/api/v1/extensions');
        allAvailableExtensions = extData?.extensions || [];
        // update sidebar
        buildSidebar(allAvailableExtensions, globalExtensionGroups);
        // update settings UI
        renderExtensionGroupsSettings();
    } catch (e) {
        console.error('loadDynamicExtensionsToSidebar failed', e);
    }
}
window.loadDynamicExtensionsToSidebar = loadDynamicExtensionsToSidebar;

// HTML5 Drag & Drop handlers
function handleDragStart(e, extId) {
    try {
        e.dataTransfer.setData('text/plain', extId);
    } catch (err) {
        console.warn('dataTransfer.setData failed, using fallback', err);
    }
    window._draggedExtId = extId;
    e.currentTarget.classList.add('dragging');
    document.body.classList.add('dragging-active');
}

function handleDragEnd(e) {
    e.currentTarget.classList.remove('dragging');
    document.body.classList.remove('dragging-active');
    document.querySelectorAll('.ext-group-card').forEach(el => el.classList.remove('drag-over'));
}

function handleDragOver(e) {
    e.preventDefault();
}

function handleDragEnter(e, el) {
    e.preventDefault();
    el.classList.add('drag-over');
}

function handleDragLeave(e, el) {
    el.classList.remove('drag-over');
}

function handleDrop(e, groupId) {
    e.preventDefault();
    const el = e.currentTarget;
    el.classList.remove('drag-over');
    document.body.classList.remove('dragging-active');
    const extId = e.dataTransfer.getData('text/plain') || window._draggedExtId;
    if (extId) {
        addExtToGroup(groupId, extId);
    }
}

function handleDropToDefault(e) {
    e.preventDefault();
    const el = e.currentTarget;
    el.classList.remove('drag-over');
    document.body.classList.remove('dragging-active');
    const extId = e.dataTransfer.getData('text/plain') || window._draggedExtId;
    if (extId) {
        let changed = false;
        globalExtensionGroups.forEach(g => {
            const oldLen = (g.extensions || []).length;
            g.extensions = (g.extensions || []).filter(eid => eid !== extId);
            if ((g.extensions || []).length !== oldLen) changed = true;
        });
        if (changed) {
            saveExtensionGroups();
        }
    }
}

window.handleDragStart = handleDragStart;
window.handleDragEnd = handleDragEnd;
window.handleDragOver = handleDragOver;
window.handleDragEnter = handleDragEnter;
window.handleDragLeave = handleDragLeave;
window.handleDrop = handleDrop;
window.handleDropToDefault = handleDropToDefault;

function renderGroupIcon(iconStr) {
    if (!iconStr) return '<span class="material-symbols-outlined" style="font-size:inherit;">folder_special</span>';
    if (/^[a-z0-9_]+$/.test(iconStr.trim())) {
        return `<span class="material-symbols-outlined" style="font-size:inherit;">${esc(iconStr.trim())}</span>`;
    }
    return esc(iconStr.trim());
}

function renderExtIcon(iconStr, size) {
    if (!iconStr) return '📦';
    const s = iconStr.trim();
    const px = size || 20;
    // Material Symbol name = lowercase letters/digits/underscores, must start with letter
    if (/^[a-z][a-z0-9_]+$/.test(s)) {
        return `<span class="material-symbols-outlined" style="font-size:${px}px;">${s}</span>`;
    }
    // Emoji / unicode — inject directly (esc() would break multi-byte emoji)
    return s;
}

async function renderExtensionGroupsSettings() {
    const listEl = document.getElementById('settings-ext-groups-list');
    if (!listEl) return;
    
    // Fetch extensions if not loaded
    if (allAvailableExtensions.length === 0) {
        try {
            const extData = await apiGet('/api/v1/extensions');
            allAvailableExtensions = extData?.extensions || [];
        } catch(e) { console.warn('Failed to load extensions for groups', e); }
    }
    
    const groupableExtensions = getGroupableExtensions();
    const alreadyGrouped = new Set(globalExtensionGroups.flatMap(grp => grp.extensions || []));
    const defaultExts = groupableExtensions.filter(ext => !alreadyGrouped.has(ext.id));
    
    let html = '';

    // 1. Render Default Group (Ungrouped Extensions) at the top
    let defaultChipsHtml = '';
    if (defaultExts.length === 0) {
        defaultChipsHtml = '<div style="color:var(--text-muted);font-size:0.8rem;padding:4px 8px;font-style:italic;">No ungrouped extensions. Drag here to reset.</div>';
    } else {
        defaultExts.forEach(ext => {
            const extIconHtml = renderExtIcon(ext.icon);
            defaultChipsHtml += `<span class="ext-chip draggable-chip" draggable="true" 
                ondragstart="handleDragStart(event, '${esc(ext.id)}')" 
                ondragend="handleDragEnd(event)"
                style="margin:2px; display:inline-flex; align-items:center; gap:6px; padding:4px 8px 4px 6px;">
                <span style="display:flex;align-items:center;">${extIconHtml}</span>
                <span>${esc(ext.name)}</span>
            </span>`;
        });
    }

    html += `
    <div class="ext-group-card default-group-card" 
         ondragover="handleDragOver(event)" 
         ondragenter="handleDragEnter(event, this)" 
         ondragleave="handleDragLeave(event, this)" 
         ondrop="handleDropToDefault(event)"
         style="padding:16px; border-radius:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <div style="font-weight:600; color:var(--text); display:flex; gap:8px; align-items:center;">
                <span class="material-symbols-outlined" style="font-size:20px;color:var(--text-muted);">folder_open</span>
                <span>Default Group (Ungrouped)</span>
            </div>
            <span style="font-size:0.75rem; color:var(--text-muted); font-weight:500; background:var(--bg2); padding:2px 8px; border-radius:10px;">
                ${defaultExts.length} extension${defaultExts.length !== 1 ? 's' : ''}
            </span>
        </div>
        <div style="font-size:0.75rem; color:var(--text-muted); margin-bottom:12px;">Extensions in this group appear directly in the sidebar (ungrouped).</div>
        <div style="display:flex; flex-wrap:wrap; gap:6px; min-height:40px; align-items:center;">
            ${defaultChipsHtml}
        </div>
    </div>`;

    // 2. Render Custom Groups
    if (globalExtensionGroups.length === 0) {
        html += '<div style="color:var(--text-muted);font-size:0.85rem;margin-top:8px;">No custom groups created.</div>';
    } else {
        globalExtensionGroups.forEach((g, idx) => {
            const icon = g.icon || 'folder_special';
            const name = g.name || 'Unnamed Group';
            const extIds = g.extensions || [];
            
            // Build custom dropdown items — only extensions visible in dynamic sidebar
            const hardcodedExtensions = [
                'web_crawler', 'sheets_manager', 'calendar_manager',
                'multi_agents', 'livestream', 'files', 'video_editor', 'douyin_downloader', 'video_downloader', 'video_manager', 'subtitle_extractor', 'ai_arena'
            ];
            let dropdownItemsHtml = '';
            allAvailableExtensions.forEach(ext => {
                const inGroup = globalExtensionGroups.some(grp => (grp.extensions||[]).includes(ext.name));
                if (inGroup) return; // already in a group
                
                const inRegistry = EXT_REGISTRY.some(e => e.id === ext.name);
                const isHardcoded = hardcodedExtensions.includes(ext.name);
                // Only list extensions that would appear in the dynamic sidebar
                if (!inRegistry && !isHardcoded && ext.extension_type === 'external' && ext.enabled) {
                    const extIconHtml = renderExtIcon(ext.icon);
                    const extDisplay = ext.display_name || ext.name;
                    dropdownItemsHtml += `
                    <div class="ext-group-dropdown-item" onclick="addExtToGroup('${esc(g.id)}', '${esc(ext.name)}'); this.closest('.ext-group-dropdown-wrapper').classList.remove('open');" style="display:flex;align-items:center;gap:8px;padding:7px 12px;cursor:pointer;border-radius:6px;" onmouseenter="this.style.background='var(--bg)'" onmouseleave="this.style.background='';">
                        <span style="display:flex;align-items:center;width:20px;">${extIconHtml}</span>
                        <span style="font-size:0.85rem;">${esc(extDisplay)}</span>
                    </div>`;
                }
            });
            
            const hasDropdownItems = dropdownItemsHtml.length > 0;
            
            // Build chips with icon+name (look up in API list AND EXT_REGISTRY)
            let chipsHtml = '';
            extIds.forEach(eid => {
                if (!eid) return;
                const apiInfo  = allAvailableExtensions.find(e => e.name === eid) || {};
                const regInfo  = EXT_REGISTRY.find(e => e.id === eid) || {};
                const displayName = apiInfo.display_name || regInfo.name || apiInfo.name || eid;
                const iconRaw     = apiInfo.icon || regInfo.icon || '';
                const extIconHtml = renderExtIcon(iconRaw);
                chipsHtml += `<span class="ext-chip draggable-chip" draggable="true"
                    ondragstart="handleDragStart(event, '${esc(eid)}')"
                    ondragend="handleDragEnd(event)"
                    style="margin:2px; display:inline-flex; align-items:center; gap:6px; padding:4px 8px 4px 6px;">
                    <span style="display:flex;align-items:center;">${extIconHtml}</span>
                    <span>${esc(displayName)}</span>
                    <button style="background:none;border:none;color:inherit;cursor:pointer;padding:0 0 0 2px;opacity:0.7;" onclick="removeExtFromGroup('${esc(g.id)}', '${esc(eid)}')">✕</button>
                </span>`;
            });
            
            html += `
            <div class="ext-group-card" 
                 ondragover="handleDragOver(event)" 
                 ondragenter="handleDragEnter(event, this)" 
                 ondragleave="handleDragLeave(event, this)" 
                 ondrop="handleDrop(event, '${esc(g.id)}')"
                 style="background:var(--bg3); padding:12px; border-radius:8px; border:1px solid var(--border); margin-top:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                    <div style="font-weight:600; color:var(--cyan); display:flex; gap:8px; align-items:center;">
                        <span style="display:flex;align-items:center;font-size:18px;">${renderGroupIcon(icon)}</span>
                        <span>${esc(name)}</span>
                    </div>
                    <button class="btn-danger" style="padding:4px 8px; font-size:0.75rem;" onclick="deleteExtensionGroup('${esc(g.id)}')">✕ Delete</button>
                </div>
                <div style="display:flex; gap:8px; align-items:flex-start; flex-wrap:wrap;">
                    ${hasDropdownItems ? `
                    <div class="ext-group-dropdown-wrapper">
                        <button class="btn-secondary" id="ext-group-btn-${esc(g.id)}" style="padding:4px 10px;font-size:0.82rem;display:flex;align-items:center;gap:4px;" onclick="openExtGroupDropdown('${esc(g.id)}', this)">
                            <span class="material-symbols-outlined" style="font-size:16px;">add</span> Add Extension
                            <span class="material-symbols-outlined" style="font-size:14px;opacity:0.6;">expand_more</span>
                        </button>
                    </div>` : ''}
                    <div style="display:flex; flex-wrap:wrap; gap:4px; min-height:30px; align-items:center;">${chipsHtml}</div>
                </div>
            </div>`;
        });
    }
    listEl.innerHTML = html;
}

// Build a single shared fixed dropdown menu (portaled to body)
function openExtGroupDropdown(groupId, btnEl) {
    let menu = document.getElementById('ext-group-fixed-menu');
    if (!menu) {
        menu = document.createElement('div');
        menu.id = 'ext-group-fixed-menu';
        menu.className = 'ext-group-dropdown-menu';
        document.body.appendChild(menu);
        document.addEventListener('click', e => {
            if (!e.target.closest('.ext-group-dropdown-wrapper') && !e.target.closest('#ext-group-fixed-menu')) {
                menu.classList.remove('open');
            }
        });
    }
    // If already open for same group, close it
    if (menu.dataset.groupId === groupId && menu.classList.contains('open')) {
        menu.classList.remove('open');
        return;
    }
    // Build items for this group
    const g = globalExtensionGroups.find(g => g.id === groupId);
    if (!g) return;
    // Build list: same rules as buildSidebar so both stay in sync
    const enabledSet = new Set(allAvailableExtensions.filter(e => e.enabled).map(e => e.name));
    const extApiMap  = {};
    allAvailableExtensions.forEach(e => extApiMap[e.name] = e);
    const alreadyGrouped = new Set(globalExtensionGroups.flatMap(grp => grp.extensions || []));

    // Helper to build one item row
    const makeItem = (extId, icon, displayName) => {
        if (alreadyGrouped.has(extId)) return ''; // already in a group
        if (CORE_NAV_IDS.has(extId)) return '';
        const iconHtml = renderExtIcon(icon);
        return `<div style="display:flex;align-items:center;gap:8px;padding:7px 12px;cursor:pointer;border-radius:6px;"
            onmouseenter="this.style.background='var(--bg3)'" onmouseleave="this.style.background='';"
            onclick="addExtToGroup('${esc(g.id)}', '${esc(extId)}'); document.getElementById('ext-group-fixed-menu').classList.remove('open');">
            <span style="display:flex;align-items:center;width:20px;">${iconHtml}</span>
            <span style="font-size:0.85rem;">${esc(displayName)}</span>
        </div>`;
    };

    let itemsHtml = '';
    const seenInDropdown = new Set();

    // Extension buttons (built-in + static + already loaded dynamic)
    document.querySelectorAll('.nav-item[data-ext]').forEach(btn => {
        const extId   = btn.dataset.ext;
        const isStatic = btn.dataset.extStatic === 'true';
        if (!isStatic && !enabledSet.has(extId)) return;
        if (seenInDropdown.has(extId)) return;
        seenInDropdown.add(extId);
        const reg = EXT_REGISTRY.find(r => r.id === extId) || {};
        const apiExt = extApiMap[extId] || {};
        const icon = apiExt.icon || reg.icon;
        const label = apiExt.display_name || reg.name || extId;
        itemsHtml += makeItem(extId, icon, label);
    });

    // Dynamic external extensions (same as buildSidebar step 4b)
    allAvailableExtensions.forEach(ext => {
        if (!ext.enabled || !ext.display_name) return;
        if (ext.extension_type !== 'external') return;
        if (CORE_NAV_IDS.has(ext.name)) return;
        if (seenInDropdown.has(ext.name)) return;
        const reg = EXT_REGISTRY.find(r => r.id === ext.name) || {};
        if (reg.type === 'core' || reg.type === 'static') return;
        seenInDropdown.add(ext.name);
        itemsHtml += makeItem(ext.name, ext.icon || reg.icon, ext.display_name || reg.name || ext.name);
    });

    if (!itemsHtml) itemsHtml = '<div style="padding:8px 12px;color:var(--text-muted);font-size:0.82rem;">No extensions available</div>';
    menu.innerHTML = itemsHtml;
    menu.dataset.groupId = groupId;
    // Position below button
    const rect = btnEl.getBoundingClientRect();
    menu.style.left = rect.left + 'px';
    menu.style.top = (rect.bottom + 4) + 'px';
    // Ensure it doesn't go off-screen bottom
    requestAnimationFrame(() => {
        const mh = menu.getBoundingClientRect().height;
        if (rect.bottom + 4 + mh > window.innerHeight - 8) {
            menu.style.top = (rect.top - mh - 4) + 'px';
        }
    });
    menu.classList.add('open');
}

// ═══ Icon Picker for Extension Groups ═══
const ICON_PICKER_LIST = [
    { icon: 'folder', label: 'Folder' },
    { icon: 'folder_special', label: 'Special' },
    { icon: 'computer', label: 'Computer' },
    { icon: 'smart_toy', label: 'Robot' },
    { icon: 'movie', label: 'Movie' },
    { icon: 'videocam', label: 'Video' },
    { icon: 'music_note', label: 'Music' },
    { icon: 'brush', label: 'Design' },
    { icon: 'code', label: 'Code' },
    { icon: 'terminal', label: 'Terminal' },
    { icon: 'language', label: 'Language' },
    { icon: 'public', label: 'Web' },
    { icon: 'cloud', label: 'Cloud' },
    { icon: 'storage', label: 'Storage' },
    { icon: 'analytics', label: 'Analytics' },
    { icon: 'monitoring', label: 'Monitor' },
    { icon: 'build', label: 'Tools' },
    { icon: 'settings', label: 'Settings' },
    { icon: 'extension', label: 'Extension' },
    { icon: 'widgets', label: 'Widgets' },
    { icon: 'image', label: 'Image' },
    { icon: 'photo_camera', label: 'Camera' },
    { icon: 'mic', label: 'Mic' },
    { icon: 'headphones', label: 'Audio' },
    { icon: 'download', label: 'Download' },
    { icon: 'upload', label: 'Upload' },
    { icon: 'schedule', label: 'Schedule' },
    { icon: 'notifications', label: 'Notify' },
    { icon: 'mail', label: 'Mail' },
    { icon: 'chat', label: 'Chat' },
    { icon: 'group', label: 'Team' },
    { icon: 'person', label: 'Person' },
    { icon: 'shopping_cart', label: 'Shop' },
    { icon: 'attach_money', label: 'Money' },
    { icon: 'trending_up', label: 'Trending' },
    { icon: 'auto_awesome', label: 'AI Magic' },
    { icon: 'psychology', label: 'Brain' },
    { icon: 'school', label: 'Learn' },
    { icon: 'science', label: 'Science' },
    { icon: 'biotech', label: 'Biotech' },
    { icon: 'security', label: 'Security' },
    { icon: 'vpn_key', label: 'Key' },
    { icon: 'palette', label: 'Palette' },
    { icon: 'sports_esports', label: 'Game' },
    { icon: 'rocket_launch', label: 'Rocket' },
    { icon: 'travel_explore', label: 'Explore' },
    { icon: 'hub', label: 'Hub' },
    { icon: 'dns', label: 'Server' },
];

let _iconPickerInit = false;

function toggleIconPicker() {
    const dropdown = document.getElementById('icon-picker-dropdown');
    if (!dropdown) return;

    if (!_iconPickerInit) {
        const grid = document.getElementById('icon-picker-grid');
        if (grid) {
            grid.innerHTML = ICON_PICKER_LIST.map(item => `
                <div class="icon-picker-item" title="${item.label}"
                    onclick="selectGroupIcon('${item.icon}')"
                    style="display:flex; align-items:center; justify-content:center;
                        padding:8px; border-radius:8px; cursor:pointer; transition:all 0.15s ease;
                        border:1px solid transparent;">
                    <span class="material-symbols-outlined" style="font-size:22px; color:var(--text-secondary)">${item.icon}</span>
                </div>
            `).join('');
        }
        _iconPickerInit = true;
    }

    const isOpen = dropdown.style.display !== 'none';
    dropdown.style.display = isOpen ? 'none' : 'block';

    if (!isOpen) {
        // Close when clicking outside
        setTimeout(() => {
            function closeHandler(e) {
                if (!dropdown.contains(e.target) && e.target.id !== 'set-ext-group-icon') {
                    dropdown.style.display = 'none';
                    document.removeEventListener('click', closeHandler);
                }
            }
            document.addEventListener('click', closeHandler);
        }, 10);
    }
}

function selectGroupIcon(iconName) {
    const input = document.getElementById('set-ext-group-icon');
    if (input) input.value = iconName;
    const dropdown = document.getElementById('icon-picker-dropdown');
    if (dropdown) dropdown.style.display = 'none';
}

let _agentIconPickerInit = false;

function toggleAgentIconPicker() {
    const dropdown = document.getElementById('agent-icon-picker-dropdown');
    if (!dropdown) return;

    if (!_agentIconPickerInit) {
        const grid = document.getElementById('agent-icon-picker-grid');
        if (grid) {
            grid.innerHTML = ICON_PICKER_LIST.map(item => `
                <div class="icon-picker-item" title="${item.label}"
                    onclick="selectAgentIcon('${item.icon}')"
                    style="display:flex; align-items:center; justify-content:center;
                        padding:8px; border-radius:8px; cursor:pointer; transition:all 0.15s ease;
                        border:1px solid transparent;">
                    <span class="material-symbols-outlined" style="font-size:22px; color:var(--text-secondary)">${item.icon}</span>
                </div>
            `).join('');
        }
        _agentIconPickerInit = true;
    }

    const isOpen = dropdown.style.display !== 'none';
    dropdown.style.display = isOpen ? 'none' : 'block';

    if (!isOpen) {
        // Close when clicking outside
        setTimeout(() => {
            function closeHandler(e) {
                const trigger = document.getElementById('agent-icon-trigger');
                if (!dropdown.contains(e.target) && (!trigger || !trigger.contains(e.target))) {
                    dropdown.style.display = 'none';
                    document.removeEventListener('click', closeHandler);
                }
            }
            document.addEventListener('click', closeHandler);
        }, 10);
    }
}

function selectAgentIcon(iconName) {
    const input = document.getElementById('agent-icon');
    if (input) input.value = iconName;
    const dropdown = document.getElementById('agent-icon-picker-dropdown');
    if (dropdown) dropdown.style.display = 'none';
}

function updateAgentIconPreview(val) {
    const preview = document.getElementById('agent-icon-preview');
    if (!preview) return;
    
    if (!val) {
        preview.className = 'material-symbols-outlined';
        preview.textContent = 'smart_toy';
        preview.style.fontSize = '24px';
    } else if (!/^[a-zA-Z_0-9-]+$/.test(val)) {
        // It's an emoji
        preview.className = '';
        preview.textContent = val;
        preview.style.fontSize = '22px';
    } else {
        // It's a Material Symbol
        preview.className = 'material-symbols-outlined';
        preview.textContent = val.toLowerCase();
        preview.style.fontSize = '24px';
    }
}

function createExtensionGroup() {
    const name = document.getElementById('set-ext-group-name').value.trim();
    const icon = document.getElementById('set-ext-group-icon').value.trim();
    if (!name) return alert('Please enter a group name');
    
    const newGroup = {
        id: 'group_' + Date.now().toString(36),
        name: name,
        icon: icon || 'folder_special',
        extensions: []
    };
    globalExtensionGroups.push(newGroup);
    document.getElementById('set-ext-group-name').value = '';
    document.getElementById('set-ext-group-icon').value = '';
    
    saveExtensionGroups();
}

function deleteExtensionGroup(id) {
    if(!confirm('Delete this group?')) return;
    globalExtensionGroups = globalExtensionGroups.filter(g => g.id !== id);
    saveExtensionGroups();
}

function addExtToGroup(groupId, extId) {
    const group = globalExtensionGroups.find(g => g.id === groupId);
    if (!group) return;
    
    // Remove from other groups first
    globalExtensionGroups.forEach(g => {
        g.extensions = (g.extensions || []).filter(e => e !== extId);
    });
    
    if (!group.extensions) group.extensions = [];
    if (!group.extensions.includes(extId)) group.extensions.push(extId);
    
    saveExtensionGroups();
}

function removeExtFromGroup(groupId, extId) {
    const group = globalExtensionGroups.find(g => g.id === groupId);
    if (!group) return;
    group.extensions = (group.extensions || []).filter(e => e !== extId);
    saveExtensionGroups();
}

async function saveExtensionGroups() {
    try {
        const r = await apiPut('/api/v1/settings', { extension_groups: globalExtensionGroups });
        if (r && r.status === 'success') {
            renderExtensionGroupsSettings();
            buildSidebar(allAvailableExtensions, globalExtensionGroups); // update sidebar immediately
        } else {
            alert('Failed to save groups');
        }
    } catch (e) {
        console.error('saveExtensionGroups failed', e);
        alert('Error saving groups');
    }
}
// ── End Extension Groups Settings ──

// ═══ Init ═══
document.addEventListener('DOMContentLoaded', async () => {
    // Setup getter/setter on #agent-icon for visual preview updates
    const agentIconEl = document.getElementById('agent-icon');
    if (agentIconEl) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        Object.defineProperty(agentIconEl, 'value', {
            get() {
                return descriptor.get.call(this);
            },
            set(val) {
                descriptor.set.call(this, val);
                updateAgentIconPreview(val);
            }
        });
        // Initial sync
        updateAgentIconPreview(agentIconEl.value);
    }

    await loadI18nFromApi();
    loadVersionInfo();
    // Parallel: fetch extensions + settings in one round trip
    const [extData, settingsData] = await Promise.all([
        apiGet('/api/v1/extensions'),
        apiGet('/api/v1/settings'),
    ]);
    // Apply settings
    globalExtensionGroups = settingsData?.extension_groups || [];
    if (settingsData) applyGlobalSettings(settingsData);
    // Build sidebar once — clean, no hardcode, no double fetch
    buildSidebar(extData?.extensions || [], globalExtensionGroups);
    // Restore form values
    const s = localStorage.getItem('tubecli_api');
    if (s) document.getElementById('set-api').value = s;
    if (document.getElementById('set-lang')) document.getElementById('set-lang').value = _lang;
    // Route
    handleRoute();
    // Non-blocking background tasks
    setTimeout(checkExtensionUpdates, 2000);
    _checkStatusesInBackground();
    // Close fixed dropdown on outside click
    document.addEventListener('click', e => {
        if (!e.target.closest('.ext-group-dropdown-wrapper') && !e.target.closest('#ext-group-fixed-menu')) {
            const m = document.getElementById('ext-group-fixed-menu');
            if (m) m.classList.remove('open');
        }
    });
});


// ── Scraper Content Generation and Rewrite Handlers ──
async function viewScrapedContent(profile, url) {
    const agentId = document.getElementById('agent-id').value;
    if (!agentId) return alert('Hãy chọn agent trước.');
    
    // Set parameters
    document.getElementById('scraped-detail-profile-hidden').value = profile;
    document.getElementById('scraped-detail-title').textContent = 'Đang tải...';
    document.getElementById('scraped-detail-url').href = url;
    document.getElementById('scraped-detail-url').textContent = url;
    document.getElementById('scraped-detail-content').value = 'Đang tải nội dung cào thô từ máy chủ...';
    
    openModal('modal-view-scraped-content');
    
    try {
        const res = await apiGet(`/api/v1/agents/${agentId}/scraped-article?profile=${encodeURIComponent(profile)}&url=${encodeURIComponent(url)}`);
        if (res && res.error) {
            document.getElementById('scraped-detail-content').value = '❌ Lỗi: ' + res.error;
            return;
        }
        document.getElementById('scraped-detail-title').textContent = res.title || 'Không có tiêu đề';
        document.getElementById('scraped-detail-content').value = res.content || 'Không có nội dung cào thô.';
    } catch (e) {
        document.getElementById('scraped-detail-content').value = '❌ Lỗi kết nối máy chủ: ' + e.message;
    }
}

async function rewriteSingleArticle() {
    const agentId = document.getElementById('agent-id').value;
    const profile = document.getElementById('scraped-detail-profile-hidden').value;
    const url = document.getElementById('scraped-detail-url').textContent;
    
    if (!agentId || !profile || !url) return alert('Thiếu thông tin để viết lại bài.');
    
    // Close detail modal and show loading in generated content modal
    closeModal('modal-view-scraped-content');
    
    document.getElementById('generated-content-textarea').value = '⏳ AI đang đọc và viết lại bài viết này, vui lòng đợi...\n(Tùy thuộc vào mô hình AI bạn cấu hình, quá trình có thể mất từ 15-60 giây)';
    openModal('modal-generated-content');
    
    try {
        const res = await apiPost(`/api/v1/agents/${agentId}/rewrite-article?profile=${encodeURIComponent(profile)}&url=${encodeURIComponent(url)}`);
        if (res && res.error) {
            document.getElementById('generated-content-textarea').value = '❌ Lỗi: ' + res.error;
            return;
        }
        if (res && res.content) {
            document.getElementById('generated-content-textarea').value = res.content;
        } else {
            document.getElementById('generated-content-textarea').value = '⚠️ Không nhận được kết quả từ AI.';
        }
    } catch (e) {
        document.getElementById('generated-content-textarea').value = '❌ Lỗi kết nối: ' + e.message;
    }
}

async function openGenerateContentSetup() {
    const agentId = document.getElementById('agent-id').value;
    if (!agentId) return alert('Hãy lưu hoặc chọn agent trước.');
    
    // Reset test scraper AI result
    const scraperRes = document.getElementById('test-scraper-ai-result');
    if (scraperRes) {
        scraperRes.style.display = 'none';
        scraperRes.textContent = '';
    }
    
    // Update active model & provider in the setup modal
    updateScraperSettingsAIInfo();
    
    const listDiv = document.getElementById('setup-scraped-articles-list');
    listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:15px 0;">⏳ Đang tải bài viết hôm nay...</p>`;
    
    openModal('modal-generate-content-setup');
    
    try {
        const res = await apiGet(`/api/v1/agents/${agentId}/history`);
        if (res && res.error) {
            listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:15px 0; color:var(--red);">❌ Lỗi: ${esc(res.error)}</p>`;
            return;
        }
        
        if (!res || !res.length) {
            listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:15px 0;">Không có bài viết nào được cào hôm nay.</p>`;
            return;
        }
        
        // Filter for scraped articles from today (local date)
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const todayLocalStr = `${yyyy}-${mm}-${dd}`;
        
        const todayArticles = res.filter(item => {
            if (!item.isScraped || !item.scrapedAt) return false;
            try {
                const d = new Date(item.scrapedAt);
                const y = d.getFullYear();
                const m = String(d.getMonth() + 1).padStart(2, '0');
                const day = String(d.getDate()).padStart(2, '0');
                return `${y}-${m}-${day}` === todayLocalStr;
            } catch(e) {
                return false;
            }
        });
        
        if (!todayArticles.length) {
            listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:15px 0;">Không có bài viết nào được cào hôm nay.</p>`;
            return;
        }
        
        listDiv.innerHTML = todayArticles.map(item => {
            const title = item.title || 'Untitled';
            const url = item.url || '';
            const timeStr = item.scrapedAt ? new Date(item.scrapedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
            return `
                <label style="display:flex; align-items:flex-start; gap:10px; cursor:pointer; padding:8px; border-radius:6px; background:var(--panel-ghost); border:1px solid var(--border); margin:0; text-align:left;">
                    <input type="checkbox" class="setup-article-cb" value="${esc(url)}" checked style="width:16px; height:16px; cursor:pointer; margin-top:2px; flex-shrink:0;">
                    <div style="flex:1; min-width:0; font-size:0.82rem;">
                        <div style="font-weight:600; color:var(--text); text-overflow:ellipsis; overflow:hidden; white-space:nowrap;" title="${esc(title)}">${esc(title)}</div>
                        <div style="font-size:0.75rem; color:var(--text-muted); text-overflow:ellipsis; overflow:hidden; white-space:nowrap; margin-top:2px;">
                            <span>${timeStr}</span> | <a href="${esc(url)}" target="_blank" onclick="event.stopPropagation();" style="color:var(--cyan); text-decoration:none;">${esc(url)}</a>
                        </div>
                    </div>
                </label>
            `;
        }).join('');
        
    } catch(e) {
        listDiv.innerHTML = `<p class="text-muted" style="text-align:center; padding:15px 0; color:var(--red);">❌ Lỗi kết nối: ${e.message}</p>`;
    }
}

function selectAllSetupArticles(select) {
    document.querySelectorAll('.setup-article-cb').forEach(cb => {
        cb.checked = select;
    });
}

async function submitGenerateContent() {
    const agentId = document.getElementById('agent-id').value;
    if (!agentId) return alert('Hãy lưu hoặc chọn agent trước.');
    
    const checkedCbs = Array.from(document.querySelectorAll('.setup-article-cb:checked'));
    const selectedUrls = checkedCbs.map(cb => cb.value);
    
    const maxLengthEl = document.getElementById('agent-generated-content-max-length');
    const maxLength = maxLengthEl ? parseInt(maxLengthEl.value) : 2000;
    
    closeModal('modal-generate-content-setup');
    
    document.getElementById('generated-content-textarea').value = '⏳ AI đang tổng hợp tất cả bài viết cào được trong ngày hôm nay để viết bài mới, vui lòng đợi...\n(Quá trình có thể mất từ 15-60 giây)';
    openModal('modal-generated-content');
    
    try {
        const res = await apiPost(`/api/v1/agents/${agentId}/generate-content-from-today`, {
            selected_urls: selectedUrls,
            max_length: maxLength
        });
        if (res && res.error) {
            document.getElementById('generated-content-textarea').value = '❌ Lỗi: ' + res.error;
            return;
        }
        if (res && res.content) {
            document.getElementById('generated-content-textarea').value = res.content;
        } else {
            document.getElementById('generated-content-textarea').value = '⚠️ Không có bài viết nào được cào trong hôm nay hoặc không nhận được kết quả từ AI.';
        }
    } catch (e) {
        document.getElementById('generated-content-textarea').value = '❌ Lỗi kết nối: ' + e.message;
    }
}

function copyGeneratedContent() {
    const txt = document.getElementById('generated-content-textarea').value;
    if (!txt) return;
    navigator.clipboard.writeText(txt).then(() => {
        alert('📋 Đã sao chép nội dung vào bộ nhớ tạm!');
    }).catch(e => {
        alert('Không thể sao chép tự động: ' + e);
    });
}

function downloadGeneratedContent() {
    const txt = document.getElementById('generated-content-textarea').value;
    if (!txt) return;
    
    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-generated-content-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}



// ── Clipboard that works on a plain-http origin ────────────────────────────
// navigator.clipboard is a secure-context API: present on localhost, ABSENT
// when the dashboard is reached by IP over http, which is how this server is
// normally used. Every Copy button that calls it directly throws
// "Cannot read properties of undefined (reading 'writeText')" and does nothing
// visible — the failure looks exactly like a button that was never wired up.
//
// execCommand('copy') is deprecated but is not gated on secure context, and it
// is the only thing that works there. Try the modern path, fall back, and
// report the outcome either way rather than failing silently.
async function copyText(text, btn) {
    let ok = false;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            ok = true;
        }
    } catch (e) { ok = false; }

    if (!ok) {
        // The textarea must be ON the page and visible to the engine —
        // display:none or visibility:hidden makes the selection empty and the
        // copy a no-op. Off-screen is the way to hide it.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        try {
            ta.select();
            ta.setSelectionRange(0, text.length);   // iOS ignores select() alone
            ok = document.execCommand('copy');
        } catch (e) { ok = false; }
        document.body.removeChild(ta);
    }

    if (btn) {
        const original = btn.textContent;
        btn.textContent = ok ? (T('common.copied') || 'Đã chép') : (T('common.copy_failed') || 'Bôi đen rồi Ctrl+C');
        btn.disabled = true;
        setTimeout(() => { btn.textContent = original; btn.disabled = false; }, 1600);
    }
    return ok;
}

function copyAgentId(btn) {
    const box = document.getElementById('agent-id-visible');
    if (!box || !box.value) return;
    box.select();          // leaves it selected, so Ctrl+C works if copy failed
    copyText(box.value, btn);
}

// ── Handover brief for another AI ──────────────────────────────────────────
// Fetched, never assembled here: the server knows which address this request
// arrived on and what its own endpoints accept, and a copy of that knowledge
// pasted into JavaScript would be stale the first time a parameter is renamed.
async function toggleScraperGuide() {
    const box = document.getElementById('scraper-guide-box');
    const area = document.getElementById('scraper-guide-text');
    if (!box || !area) return;

    if (box.style.display !== 'none') { box.style.display = 'none'; return; }

    const id = document.getElementById('agent-id').value;
    if (!id) {
        alert(T('agent_modal.ai_guide_save_first') || 'Lưu agent trước đã — chỉ dẫn cần Agent ID.');
        return;
    }
    box.style.display = '';
    area.value = T('common.loading') || 'Đang tải...';
    try {
        const d = await apiGet('/api/v1/agents/' + id + '/scraped-guide');
        // Report the failure instead of leaving "Đang tải..." sitting there
        // looking like a brief that is still on its way.
        area.value = (d && d.text) ? d.text
            : (T('agent_modal.ai_guide_failed') || 'Không lấy được chỉ dẫn từ máy chủ.');
    } catch (e) {
        area.value = (T('agent_modal.ai_guide_failed') || 'Không lấy được chỉ dẫn từ máy chủ.') + '\n' + e;
    }
}

function copyScraperGuide(btn) {
    const area = document.getElementById('scraper-guide-text');
    if (!area || !area.value) return;
    area.select();
    copyText(area.value, btn);
}

async function rotateScraperKey(btn) {
    if (!confirm(T('agent_modal.ai_guide_rotate_confirm') ||
        'Tạo khoá mới? Mọi chỉ dẫn đã gửi đi sẽ ngừng hoạt động ngay.')) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = T('common.loading') || 'Đang tải...';
    try {
        await apiPost('/api/v1/scraped/read-key/rotate', {});
        // Re-fetch rather than patching the textarea: the brief embeds the key
        // in five places, and a partial replace would leave a document that
        // half works.
        const box = document.getElementById('scraper-guide-box');
        if (box) box.style.display = 'none';
        await toggleScraperGuide();
    } catch (e) {
        alert((T('agent_modal.ai_guide_failed') || 'Không lấy được chỉ dẫn từ máy chủ.') + '\n' + e);
    }
    btn.disabled = false;
    btn.textContent = original;
}
