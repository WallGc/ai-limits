const native = require('./native');
const i18n = require('./i18n');
const { createUpdates } = require('./updates');
const { app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeImage, shell, safeStorage, Notification } = require('electron');
const { execFile } = require('child_process');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Light UI — no GPU process needed. Saves memory/CPU, avoids transparent-window flicker.
app.disableHardwareAcceleration();

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------
const CHIP_W = 196;      // taskbar part, DIP
const FLY_W = 372;       // popup window incl. 6px shadow margin on each side
const FLY_MARGIN = 6;
const DEFAULT_LEFT_OFFSET = 184; // leave room for Windows Widgets / weather
const REFRESH_MS = 90 * 1000;

const OAUTH = {
  claude: {
    authorize: 'https://claude.ai/oauth/authorize',
    tokens: ['https://platform.claude.com/v1/oauth/token', 'https://console.anthropic.com/v1/oauth/token'],
    clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    scope: 'org:create_api_key user:profile user:inference',
    port: 0,                 // any free port
    cbPath: '/callback'
  },
  gpt: {
    authorize: 'https://auth.openai.com/oauth/authorize',
    tokens: ['https://auth.openai.com/oauth/token'],
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
    scope: 'openid profile email offline_access',
    port: 1455,              // fixed, registered for this client
    cbPath: '/auth/callback'
  }
};

let chip, fly, accounts, tray, updates;
let quitting = false;
let last = { claude: null, gpt: null, at: 0 };
const pending = {};          // running login flows

// ---------------------------------------------------------------------------
// settings + encrypted token store
// ---------------------------------------------------------------------------
const file = (n) => path.join(app.getPath('userData'), n);
let settings = { showWidget: true, attach: true, firstRunDone: false, lang: 'auto', notify: true, leftOffset: DEFAULT_LEFT_OFFSET };
// current UI language + translator (filled after app is ready)
let LANG = 'en', D = i18n.dict('en');
const t = (k, p) => i18n.tr(D, k, p);
function applyLang() { LANG = i18n.pick(settings.lang, app.getLocale()); D = i18n.dict(LANG); }
function loadSettings() { try { Object.assign(settings, JSON.parse(fs.readFileSync(file('settings.json'), 'utf8'))); } catch {} }
function saveSettings() { try { fs.writeFileSync(file('settings.json'), JSON.stringify(settings, null, 2)); } catch {} }

let auth = {};
function loadAuth() {
  try {
    const raw = fs.readFileSync(file('auth.bin'));
    auth = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8'));
  } catch { auth = {}; }
}
function saveAuth() {
  try {
    const s = JSON.stringify(auth);
    // atomic write: never leave a half-written file if the app is closed by an update
    const tmp = file('auth.bin.tmp');
    fs.writeFileSync(tmp, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s) : s);
    fs.renameSync(tmp, file('auth.bin'));
  } catch {}
}

// On Windows the query must use the same args as the registration, otherwise it always says "off".
const LOGIN_ARGS = ['--hidden'];
function autostartOn() {
  if (!app.isPackaged) return false;
  const s = app.getLoginItemSettings({ path: process.execPath, args: LOGIN_ARGS });
  return !!(s.openAtLogin || s.executableWillLaunchAtLogin) || !!settings.autostart;
}
function setAutostart(on) {
  settings.autostart = !!on; saveSettings();
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on, path: process.execPath, args: LOGIN_ARGS, enabled: !!on });
}

// ---------------------------------------------------------------------------
// tiny log file (AppData\Roaming\AI Limits\ai-limits.log) for troubleshooting
// ---------------------------------------------------------------------------
function log(msg, data) {
  try {
    const line = `${new Date().toISOString()} ${msg} ${data ? JSON.stringify(data, (k, v) => typeof v === 'bigint' ? v.toString() : v) : ''}\n`;
    const f = file('ai-limits.log');
    try { if (fs.statSync(f).size > 200 * 1024) fs.writeFileSync(f, ''); } catch {}
    fs.appendFileSync(f, line);
  } catch {}
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (t) => { try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')); } catch { return {}; } };

async function fetchJson(url, opts = {}, timeoutMs = 15000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, retryAfter: Number(r.headers.get('retry-after')) || 0 };
  } finally { clearTimeout(t); }
}

// ---------------------------------------------------------------------------
// OAuth login in the user's own browser (PKCE + localhost callback)
// ---------------------------------------------------------------------------
const donePage = (ok, name) => `<!doctype html><meta charset="utf-8"><title>AI Limits</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#111;color:#fff;font:16px 'Segoe UI',system-ui,sans-serif">
<div style="text-align:center"><div style="font-size:44px">${ok ? '✓' : '×'}</div>
<h2 style="font-weight:600;margin:10px 0 6px">${ok ? t('page_ok', { name }) : t('page_fail')}</h2>
<p style="color:#999;margin:0">${ok ? t('page_ok_sub') : t('page_fail_sub')}</p></div>
<script>${ok ? 'setTimeout(()=>window.close(),1500)' : ''}</script></body>`;

function login(svc) {
  const cfg = OAUTH[svc];
  if (pending[svc]) { shell.openExternal(pending[svc].url); return; }   // already waiting — just reopen the page

  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(24));
  const name = svc === 'claude' ? 'Claude' : 'ChatGPT';

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname !== cfg.cbPath) { res.writeHead(404); return res.end(); }
    const code = u.searchParams.get('code');
    let ok = false;
    if (code && u.searchParams.get('state') === state) {
      ok = await exchange(svc, code, verifier, state, redirectUri).catch(() => false);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(donePage(ok, name));
    finish();
    if (ok) refresh(true);
    broadcast();
  });

  let redirectUri = '';
  const finish = () => { clearTimeout(timer); server.close(); delete pending[svc]; broadcast(); };
  const timer = setTimeout(finish, 10 * 60 * 1000);

  server.on('error', () => { finish(); });
  server.listen(cfg.port, '127.0.0.1', () => {
    const port = server.address().port;
    redirectUri = `http://localhost:${port}${cfg.cbPath}`;
    const q = new URLSearchParams({
      ...(svc === 'claude' ? { code: 'true' } : {}),
      response_type: 'code',
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      scope: cfg.scope,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      ...(svc === 'gpt' ? { id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'codex_cli_rs' } : {})
    });
    const url = `${cfg.authorize}?${q}`;
    pending[svc] = { url, server };
    shell.openExternal(url);
    broadcast();
  });
}

async function postToken(svc, body) {
  const cfg = OAUTH[svc];
  for (const url of cfg.tokens) {
    const opts = svc === 'claude'
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() };
    try {
      const r = await fetchJson(url, opts);
      if (r.status === 200 && r.json && r.json.access_token) return r.json;
    } catch {}
  }
  return null;
}

function storeTokens(svc, t, prev = {}) {
  const access = t.access_token;
  const exp = t.expires_in ? Date.now() + t.expires_in * 1000 : (jwt(access).exp ? jwt(access).exp * 1000 : null);
  const rec = { access, refresh: t.refresh_token || prev.refresh, expiresAt: exp };
  if (svc === 'gpt') {
    const claims = jwt(t.id_token || '')['https://api.openai.com/auth'] || jwt(access)['https://api.openai.com/auth'] || {};
    rec.accountId = claims.chatgpt_account_id || prev.accountId;
    rec.plan = claims.chatgpt_plan_type || prev.plan;
  }
  auth[svc] = rec; saveAuth();
}

async function exchange(svc, code, verifier, state, redirectUri) {
  const cfg = OAUTH[svc];
  const body = svc === 'claude'
    ? { grant_type: 'authorization_code', code, state, client_id: cfg.clientId, redirect_uri: redirectUri, code_verifier: verifier }
    : { grant_type: 'authorization_code', code, client_id: cfg.clientId, redirect_uri: redirectUri, code_verifier: verifier };
  const t = await postToken(svc, body);
  if (!t) return false;
  storeTokens(svc, t);
  return true;
}

async function refreshToken(svc) {
  const a = auth[svc];
  if (!a || !a.refresh) return false;
  const t = await postToken(svc, { grant_type: 'refresh_token', refresh_token: a.refresh, client_id: OAUTH[svc].clientId });
  if (!t) return false;
  storeTokens(svc, t, a);
  return true;
}

async function validToken(svc) {
  const a = auth[svc];
  if (!a) return null;
  if (a.expiresAt && Date.now() > a.expiresAt - 60 * 1000) await refreshToken(svc);
  return auth[svc] && auth[svc].access;
}

function logout(svc) {
  if (pending[svc]) { pending[svc].server.close(); delete pending[svc]; }
  delete auth[svc]; saveAuth();
  gate[svc].good = null;
  refresh(true);
}

// ---------------------------------------------------------------------------
// usage: Claude
// ---------------------------------------------------------------------------
function normClaude(d, plan, source) {
  const w = (x) => x && typeof x.utilization === 'number'
    ? { used: x.utilization, resetsAt: x.resets_at ? Date.parse(x.resets_at) : null } : null;
  return { ok: true, source, plan: plan || null, session: w(d.five_hour), weekly: w(d.seven_day) };
}

const claudeUsage = (token) => fetchJson('https://api.anthropic.com/api/oauth/usage', {
  headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'anthropic-version': '2023-06-01' }
});

let claudePlan = null, claudePlanTried = 0;
async function claudeProfile(token) {
  if (claudePlan || Date.now() - claudePlanTried < 60 * 60 * 1000) return claudePlan;   // at most once an hour
  claudePlanTried = Date.now();
  const r = await fetchJson('https://api.anthropic.com/api/oauth/profile', {
    headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' }
  }).catch(() => null);
  const o = r && r.json && r.json.organization;
  claudePlan = o ? (o.organization_type || o.rate_limit_tier || '').replace(/^claude_|^default_claude_/, '') || null : null;
  return claudePlan;
}

async function getClaude() {
  try {
    let token = await validToken('claude');
    if (token) {
      let r = await claudeUsage(token);
      if (r.status === 401 && await refreshToken('claude')) r = await claudeUsage(token = auth.claude.access);
      if (r.status === 200) return normClaude(r.json || {}, await claudeProfile(token), 'app');
      if (r.status === 429) return { ok: false, rateLimited: true, retryAfter: r.retryAfter };
      if (r.status === 401) return { ok: false, errKey: 'err_expired' };
      return { ok: false, errKey: 'err_server', errParams: { name: 'Claude', status: r.status } };
    }
    // fallback: Claude Code already logged in on this PC
    const j = readJson(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json'));
    const o = j && (j.claudeAiOauth || j);
    if (o && o.accessToken) {
      const r = await claudeUsage(o.accessToken);
      if (r.status === 200) return normClaude(r.json || {}, o.subscriptionType, 'cli');
      if (r.status === 429) return { ok: false, rateLimited: true, retryAfter: r.retryAfter };
    }
    return { ok: false, connected: false };
  } catch { return { ok: false, errKey: 'err_offline' }; }
}

// ---------------------------------------------------------------------------
// usage: ChatGPT / Codex
// ---------------------------------------------------------------------------
function normGpt(d, plan, source) {
  const rl = d.rate_limit || d.rate_limits || {};
  const conv = (x) => {
    if (!x || typeof x.used_percent !== 'number') return null;
    let resetsAt = null;
    if (x.reset_at) resetsAt = x.reset_at * 1000;
    else if (typeof x.reset_after_seconds === 'number') resetsAt = Date.now() + x.reset_after_seconds * 1000;
    return { used: x.used_percent, resetsAt, len: x.limit_window_seconds || 0 };
  };
  const all = [rl.primary_window || rl.primary, rl.secondary_window || rl.secondary].map(conv).filter(Boolean).sort((a, b) => a.len - b.len);
  let session = null, weekly = null;
  if (all.length > 1) { session = all[0]; weekly = all[all.length - 1]; }
  else if (all[0]) (all[0].len && all[0].len <= 6 * 3600 ? (session = all[0]) : (weekly = all[0]));
  return { ok: true, source, plan: d.plan_type || plan || null, session, weekly };
}

const gptUsage = (token, accountId) => fetchJson('https://chatgpt.com/backend-api/wham/usage', {
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'codex_cli_rs',
    ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}) }
});

async function getGpt() {
  try {
    let token = await validToken('gpt');
    if (token) {
      let r = await gptUsage(token, auth.gpt.accountId);
      if ((r.status === 401 || r.status === 403) && await refreshToken('gpt')) r = await gptUsage(auth.gpt.access, auth.gpt.accountId);
      if (r.status === 200) return normGpt(r.json || {}, auth.gpt.plan, 'app');
      if (r.status === 429) return { ok: false, rateLimited: true, retryAfter: r.retryAfter };
      if (r.status === 401 || r.status === 403) return { ok: false, errKey: 'err_expired' };
      return { ok: false, errKey: 'err_server', errParams: { name: 'ChatGPT', status: r.status } };
    }
    // fallback: Codex CLI already logged in on this PC
    const j = readJson(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json'));
    const t = j && j.tokens;
    if (t && t.access_token) {
      const r = await gptUsage(t.access_token, t.account_id);
      if (r.status === 200) return normGpt(r.json || {}, null, 'cli');
    }
    return { ok: false, connected: false };
  } catch { return { ok: false, errKey: 'err_offline' }; }
}

// ---------------------------------------------------------------------------
// refresh + broadcast
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// polite polling: Claude's usage endpoint is strict about request rate.
// Claude every 3 min, ChatGPT every 90 s; on HTTP 429 back off (3 → 6 → 12 → 20 min)
// and keep showing the last good numbers instead of an error.
// ---------------------------------------------------------------------------
const POLL_MS = { claude: 3 * 60 * 1000, gpt: 90 * 1000 };
const gate = { claude: { next: 0, backoff: 0, good: null }, gpt: { next: 0, backoff: 0, good: null } };
const hhmm = (ts) => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

async function poll(svc, fn, force) {
  const g = gate[svc], now = Date.now();
  if (!force && now < g.next && last[svc]) return last[svc];
  const r = await fn();
  if (r.ok) {
    g.good = { ...r, fetchedAt: now }; g.backoff = 0; g.next = now + POLL_MS[svc];
    return g.good;
  }
  if (r.rateLimited) {
    g.backoff = Math.min(Math.max(g.backoff * 2, 3 * 60 * 1000), 20 * 60 * 1000);
    g.next = now + Math.max(g.backoff, (r.retryAfter || 0) * 1000);
    log('429', { svc, retryAt: new Date(g.next).toISOString() });
    if (g.good) return { ...g.good, stale: true, retryAt: g.next };
    const name = svc === 'claude' ? 'Claude' : 'ChatGPT';
    return { ok: false, rateLimited: true, retryAt: g.next, errKey: 'err_ratelimit', errParams: { name, time: hhmm(g.next) } };
  }
  g.next = now + 60 * 1000;                                  // other problems: try again in a minute
  if (g.good && r.errKey === 'err_offline') return { ...g.good, stale: true };
  if (r.connected === false) g.good = null;
  return r;
}

let refreshing = null;
function refresh(force = false) {
  if (refreshing) return refreshing;
  refreshing = Promise.all([poll('claude', getClaude, force), poll('gpt', getGpt, force)]).then(([claude, gpt]) => {
    last = { claude, gpt, at: Date.now() };
    track('claude', claude); track('gpt', gpt);
    last.claude = withPace('claude', claude); last.gpt = withPace('gpt', gpt);
    broadcast(); updateTray();
  }).finally(() => { refreshing = null; });
  return refreshing;
}

// ---------------------------------------------------------------------------
// usage history → pace forecast ("at this pace runs out at 16:20") + notifications
// ---------------------------------------------------------------------------
const hist = { claude: [], gpt: [] };          // [{t, used}] inside the current 5-hour window
const notified = { claude: {}, gpt: {} };     // which alerts were already shown for the current window
const NAMES = { claude: 'Claude', gpt: 'ChatGPT' };

function track(svc, x) {
  if (!x || !x.ok || !x.session || x.stale) return;
  const h = hist[svc], now = Date.now(), used = x.session.used;
  const prev = h[h.length - 1];
  // a new window started (reset passed or usage dropped) → start over
  if (prev && (used < prev.used - 1 || (prev.resetsAt && x.session.resetsAt && Math.abs(x.session.resetsAt - prev.resetsAt) > 10 * 60 * 1000))) {
    if (notified[svc].low && 100 - used >= 50) notify(t('n_reset', { name: NAMES[svc] }), t('n_reset_body'));
    h.length = 0; notified[svc] = {};
  }
  h.push({ t: now, used, resetsAt: x.session.resetsAt });
  while (h.length > 200 || (h.length && now - h[0].t > 5 * 3600 * 1000)) h.shift();

  const left = Math.max(0, Math.round(100 - used));
  const at = x.session.resetsAt ? hhmm(x.session.resetsAt) : '—';
  for (const lim of [20, 5]) {
    if (left <= lim && !notified[svc]['l' + lim]) {
      notified[svc]['l' + lim] = true; notified[svc].low = true;
      if (lim === 5 || !notified[svc].l5) notify(t('n_low', { name: NAMES[svc], p: left }), t('n_low_body', { time: at }));
      break;
    }
  }
}

// usage speed over the last ~45 min of samples → when would 100% be reached
function withPace(svc, x) {
  if (!x || !x.ok || !x.session || !x.session.resetsAt) return x;
  const h = hist[svc], now = Date.now();
  const pts = h.filter((p) => now - p.t <= 45 * 60 * 1000);
  if (pts.length < 2) return x;
  const a = pts[0], b = pts[pts.length - 1];
  const mins = (b.t - a.t) / 60000;
  if (mins < 8) return x;                       // too little data yet
  const rate = (b.used - a.used) / mins;        // % per minute
  if (rate <= 0.02) return { ...x, pace: { ok: true } };
  const eta = now + ((100 - x.session.used) / rate) * 60000;
  return { ...x, pace: eta < x.session.resetsAt ? { ok: false, eta } : { ok: true } };
}

function notify(title, body) {
  if (!settings.notify || !Notification.isSupported()) return;
  try { new Notification({ title, body, icon: appIcon(), silent: false }).show(); } catch {}
  log('notify', { title });
}

function state() {
  return {
    ...last,
    lang: LANG, t: D, langs: i18n.LANGS,
    waiting: { claude: !!pending.claude, gpt: !!pending.gpt },
    settings: { ...settings, autostart: autostartOn(), canAutostart: app.isPackaged },
    version: app.getVersion()
  };
}
function broadcast() {
  const s = state();
  for (const w of [chip, fly, accounts]) if (w && !w.isDestroyed()) w.webContents.send('state', s);
}

// ---------------------------------------------------------------------------
// geometry
// ---------------------------------------------------------------------------
function tbGeometry() {
  const d = screen.getPrimaryDisplay();
  const px = native.taskbarRect();
  if (px && px.height > 0) {
    const dip = screen.screenToDipRect ? screen.screenToDipRect(null, px)
      : { x: px.x / d.scaleFactor, y: px.y / d.scaleFactor, width: px.width / d.scaleFactor, height: px.height / d.scaleFactor };
    return { px, dip, scale: d.scaleFactor };
  }
  const b = d.bounds, wa = d.workArea;
  const gap = (b.y + b.height) - (wa.y + wa.height);
  const h = gap > 20 ? gap : 48;
  return { px: null, dip: { x: b.x, y: b.y + b.height - h, width: b.width, height: h }, scale: d.scaleFactor };
}

function chipRect(g = tbGeometry()) {
  const offset = Number.isFinite(settings.leftOffset) ? settings.leftOffset : DEFAULT_LEFT_OFFSET;
  const left = Math.max(0, Math.min(Math.round(offset), g.dip.width - CHIP_W));
  return { x: Math.round(g.dip.x + left), y: Math.round(g.dip.y), width: CHIP_W, height: Math.round(g.dip.height) };
}

const inside = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.width + pad && p.y >= r.y - pad && p.y <= r.y + r.height + pad;

// ---------------------------------------------------------------------------
// theme (taskbar = "system" theme)
// ---------------------------------------------------------------------------
let theme = 'dark';
function readTheme() {
  if (process.platform !== 'win32') return sendTheme();
  execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'SystemUsesLightTheme'],
    { windowsHide: true }, (err, out) => { theme = !err && /0x1\b/.test(out) ? 'light' : 'dark'; sendTheme(); });
}
function sendTheme() { for (const w of [chip, fly]) if (w && !w.isDestroyed()) w.webContents.send('theme', theme); }

// ---------------------------------------------------------------------------
// taskbar chip — embedded INTO the taskbar, so it never hides behind it
// ---------------------------------------------------------------------------

function createChip() {
  chip = new BrowserWindow({
    width: CHIP_W, height: 48,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, hasShadow: false, focusable: false, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false, backgroundThrottling: false }
  });
  chip.loadFile(path.join(__dirname, 'chip.html'));
  chip.webContents.on('did-finish-load', () => { layoutChip(); sendTheme(); broadcast(); });
  chip.on('closed', () => {
    chip = null; ownerHwnd = 0n;
    if (!quitting) setTimeout(createChip, 1500);
  });
}

let ownerHwnd = 0n;      // taskbar hwnd our chip is attached to (as owner)
let attaching = false;

async function layoutChip() {
  if (!chip || chip.isDestroyed()) return;
  const g = tbGeometry();
  chip.webContents.send('layout', { h: g.dip.height });
  if (!settings.showWidget) { chip.hide(); return; }

  if (!chip.isAlwaysOnTop()) chip.setAlwaysOnTop(true, 'screen-saver');
  const want = chipRect(g);
  const cur = chip.getBounds();
  if (cur.x !== want.x || cur.y !== want.y || cur.width !== want.width || cur.height !== want.height) chip.setBounds(want);
  if (!chip.isVisible() && !guardHidden) chip.showInactive();

  // attach to the taskbar as owner so it can never cover us
  if (settings.attach && native.available && !attaching) {
    const tb = native.taskbar();
    if (tb && tb !== ownerHwnd) {
      attaching = true;
      const ok = await native.own(chip, tb);
      attaching = false;
      ownerHwnd = ok ? tb : 0n;
      log('attach', { ok, taskbar: g.px, scale: g.scale });
    }
  }
}

function watchdog() {
  if (!chip || chip.isDestroyed() || !settings.showWidget) return;
  if (settings.attach && native.available) {
    if (ownerHwnd && (!native.alive(ownerHwnd) || native.taskbar() !== ownerHwnd)) { ownerHwnd = 0n; layoutChip(); }  // Explorer restarted
    else if (!ownerHwnd) layoutChip();
  }
}

// ---------------------------------------------------------------------------
// z-order guard: keep the chip above other windows (Telegram viewer, popups…),
// hide it together with the taskbar when a real fullscreen app is in front.
// Event-driven (foreground changes) + light 300 ms check. Never blocks.
// ---------------------------------------------------------------------------
let guardBusy = false, guardHidden = false;

async function guard() {
  if (guardBusy || !chip || chip.isDestroyed() || !settings.showWidget || !native.available) return;
  guardBusy = true;
  try {
    const d = screen.getPrimaryDisplay();
    const monitor = screen.dipToScreenRect ? screen.dipToScreenRect(null, d.bounds)
      : { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor, width: d.bounds.width * d.scaleFactor, height: d.bounds.height * d.scaleFactor };
    const me = screen.dipToScreenRect ? screen.dipToScreenRect(chip, chip.getBounds()) : chip.getBounds();
    const st = await native.zstate(chip, [fly], monitor, me);
    if (!chip || chip.isDestroyed()) return;

    // Windows itself says "a fullscreen app / game / presentation is running" → the taskbar is hidden, hide too.
    // A game busy enough to time out our checks also counts, as long as Windows reported it before.
    const busy = st ? st.fullscreen : guardHidden;
    if (busy) {
      if (!guardHidden) { guardHidden = true; closeFly(); chip.hide(); log('hide: fullscreen', { cls: st && st.cls, why: st && st.why }); }
      return;
    }
    if (guardHidden) {
      guardHidden = false;
      chip.showInactive();
      await native.raise(chip);
      log('show: fullscreen app gone');
      return;
    }
    if (st && st.covered) await native.raise(chip);
  } finally { guardBusy = false; }
}

// run now and twice more shortly after (the shell re-stacks the taskbar a moment later)
function guardSoon() { guard(); setTimeout(guard, 60); setTimeout(guard, 250); }

function setWidgetVisible(on) {
  settings.showWidget = on; saveSettings();
  if (!on) closeFly();
  layoutChip();
  broadcast(); updateTray();
}

function setAttach(on) {
  settings.attach = on; saveSettings();
  ownerHwnd = 0n;
  if (chip && !chip.isDestroyed()) chip.destroy();   // recreated clean in 'closed'
  updateTray();
}

// ---------------------------------------------------------------------------
// flyout popup — shown on hover, closes as soon as the cursor leaves
// ---------------------------------------------------------------------------
let flyOpen = false, flyH = 420, hideT = null;
let hoverSince = 0, outSince = 0, suppressed = false;

function createFly() {
  fly = new BrowserWindow({
    width: FLY_W, height: flyH,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, hasShadow: false, focusable: false, show: false, alwaysOnTop: true, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }
  });
  fly.setAlwaysOnTop(true, 'pop-up-menu');
  fly.loadFile(path.join(__dirname, 'flyout.html'));
  fly.webContents.on('did-finish-load', () => { sendTheme(); broadcast(); });
}

function flyBounds() {
  const c = chipRect();
  return { x: Math.round(c.x - FLY_MARGIN), y: Math.round(c.y - flyH - 4), width: FLY_W, height: flyH };
}

function openFly() {
  if (!fly || fly.isDestroyed() || flyOpen) return;
  clearTimeout(hideT);
  flyOpen = true; outSince = 0;
  fly.setBounds(flyBounds());
  fly.showInactive();
  fly.moveTop();
  fly.webContents.send('open', true);
  chip && !chip.isDestroyed() && chip.webContents.send('open', true);
}

function closeFly() {
  if (!flyOpen) return;
  flyOpen = false; hoverSince = 0;
  fly && !fly.isDestroyed() && fly.webContents.send('open', false);
  chip && !chip.isDestroyed() && chip.webContents.send('open', false);
  hideT = setTimeout(() => { if (!flyOpen && fly && !fly.isDestroyed()) fly.hide(); }, 140);
}

// Hover is detected HERE from the real cursor position, not from page events —
// works on the whole plate, with other windows focused, and with no delay.
function hoverTick() {
  if (!chip || chip.isDestroyed() || !settings.showWidget || guardHidden || !chip.isVisible()) { if (flyOpen) closeFly(); return; }
  const p = screen.getCursorScreenPoint();
  const c = chip.getBounds();
  const overChip = inside(p, c);
  const now = Date.now();

  if (!flyOpen) {
    if (!overChip) { hoverSince = 0; suppressed = false; return; }
    if (suppressed) return;
    if (!hoverSince) hoverSince = now;
    else if (now - hoverSince >= 40) openFly();          // tiny debounce so a mouse passing by doesn't flash it
    return;
  }

  const fb = fly.getBounds();
  const card = { x: fb.x + FLY_MARGIN, y: fb.y + FLY_MARGIN, width: fb.width - 2 * FLY_MARGIN, height: fb.height - FLY_MARGIN };
  const bridge = { x: Math.min(c.x, card.x), y: card.y + card.height, width: Math.max(c.width, card.width), height: Math.max(0, c.y - (card.y + card.height)) + 2 };
  if (overChip || inside(p, card) || inside(p, bridge)) { outSince = 0; return; }
  if (!outSince) outSince = now;
  else if (now - outSince >= 100) closeFly();
}

// ---------------------------------------------------------------------------
// accounts / settings window (destroyed on close to free memory)
// ---------------------------------------------------------------------------
function openAccounts() {
  closeFly();
  if (accounts && !accounts.isDestroyed()) { accounts.show(); accounts.focus(); return; }
  accounts = new BrowserWindow({
    width: 440, height: 704, useContentSize: true, resizable: false, maximizable: false, title: 'AI Limits',
    icon: appIcon(), autoHideMenuBar: true, show: false, backgroundColor: '#202020',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), spellcheck: false }
  });
  accounts.loadFile(path.join(__dirname, 'accounts.html'));
  accounts.once('ready-to-show', () => { accounts.show(); broadcast(); });
  accounts.on('closed', () => { accounts = null; });
}

// ---------------------------------------------------------------------------
// tray
// ---------------------------------------------------------------------------
function appIcon() {
  const ico = path.join(__dirname, 'icon.ico');
  return nativeImage.createFromPath(fs.existsSync(ico) ? ico : path.join(__dirname, 'icon.png'));
}

function trayMenu() {
  const update = updates ? updates.getState() : { status: 'disabled' };
  const updateLabel = { checking: 'update_checking', downloading: 'update_downloading', downloaded: 'update_restart', installing: 'update_installing', current: 'update_current', error: 'update_retry' }[update.status] || 'update_check';
  return Menu.buildFromTemplate([
    { label: t('menu_accounts'), click: openAccounts },
    { type: 'separator' },
    { label: t('menu_show'), type: 'checkbox', checked: settings.showWidget, click: (i) => setWidgetVisible(i.checked) },
    ...(native.available ? [{ label: t('menu_attach'), type: 'checkbox', checked: settings.attach, click: (i) => setAttach(i.checked) }] : []),
    { label: t('menu_autostart'), type: 'checkbox', checked: autostartOn(), enabled: app.isPackaged,
      click: (i) => { setAutostart(i.checked); broadcast(); } },
    { type: 'separator' },
    { label: t('menu_notify'), type: 'checkbox', checked: settings.notify, click: (i) => setSetting('notify', i.checked) },
    { label: t('menu_log'), click: () => shell.openPath(file('ai-limits.log')) },
    { label: t(updateLabel, { p: update.percent, version: update.version }),
      enabled: !['disabled', 'checking', 'downloading', 'installing'].includes(update.status),
      click: () => update.status === 'downloaded' ? updates.install() : updates.check() },
    { label: t('menu_page', { name: 'Claude' }), click: () => shell.openExternal('https://claude.ai/settings/usage') },
    { label: t('menu_page', { name: 'ChatGPT' }), click: () => shell.openExternal('https://chatgpt.com/codex/settings/usage') },
    { type: 'separator' },
    { label: t('menu_quit'), click: () => { quitting = true; app.quit(); } }
  ]);
}

let trayKey = '';
function updateTray() {
  if (!tray) return;
  const f = (x) => x && x.ok && x.session ? Math.max(0, 100 - Math.round(x.session.used)) + '%' : '—';
  tray.setToolTip(`${t('tooltip')}\nClaude: ${f(last.claude)}   ChatGPT: ${f(last.gpt)}`);
  const key = JSON.stringify([settings.showWidget, settings.attach, settings.notify, LANG, autostartOn(), updates && updates.getState()]);
  if (key !== trayKey) { trayKey = key; tray.setContextMenu(trayMenu()); }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.on('chipClick', () => { if (flyOpen) { suppressed = true; closeFly(); } else { suppressed = false; openFly(); } });
ipcMain.on('flyH', (_e, h) => {
  h = Math.max(120, Math.min(800, Math.round(h)));
  if (h === flyH) return;
  flyH = h;
  if (fly && !fly.isDestroyed()) fly.setBounds(flyBounds());
});
ipcMain.on('menu', () => trayMenu().popup());
ipcMain.on('login', (_e, svc) => { if (OAUTH[svc]) { closeFly(); login(svc); } });
ipcMain.on('logout', (_e, svc) => OAUTH[svc] && logout(svc));
ipcMain.on('accounts', () => openAccounts());
ipcMain.on('set', (_e, { key, value }) => {
  if (key === 'showWidget') setWidgetVisible(!!value);
  if (key === 'autostart') { setAutostart(!!value); broadcast(); updateTray(); }
  if (key === 'notify' || key === 'lang') setSetting(key, value);
  if (key === 'leftOffset' && typeof value === 'number' && Number.isFinite(value)) {
    settings.leftOffset = Math.max(0, Math.min(10000, Math.round(value)));
    saveSettings(); layoutChip();
    if (flyOpen && fly && !fly.isDestroyed()) fly.setBounds(flyBounds());
    broadcast();
  }
});

function setSetting(key, value) {
  if (key === 'notify') settings.notify = !!value;
  if (key === 'lang') { settings.lang = i18n.S[value] || value === 'auto' ? value : 'auto'; applyLang(); }
  saveSettings(); broadcast(); updateTray();
}
ipcMain.on('quit', () => { quitting = true; app.quit(); });
ipcMain.handle('state', () => state());

// ---------------------------------------------------------------------------
// app lifecycle
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', () => openAccounts());
  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('dev.artflow.ailimits');
    loadSettings(); loadAuth(); applyLang();
    log('start', { version: app.getVersion(), lang: LANG, native: native.available, attach: settings.attach, show: settings.showWidget });
    if (!settings.firstRunDone) { settings.firstRunDone = true; setAutostart(true); }
    else if (settings.autostart) setAutostart(true);      // keep registration valid after updates

    tray = new Tray(appIcon());
    updates = createUpdates({ app, autoUpdater: require('electron-updater').autoUpdater, log,
      onChange: updateTray,
      onDownloaded: (version) => notify(t('update_ready'), t('update_ready_body', { version })),
      onBeforeInstall: () => { quitting = true; }
    });
    tray.on('click', openAccounts);
    updateTray();
    updates.start();

    createFly();
    createChip();
    const relayout = () => { layoutChip(); if (flyOpen) fly.setBounds(flyBounds()); };
    screen.on('display-metrics-changed', relayout);
    screen.on('display-added', relayout);
    screen.on('display-removed', relayout);
    setInterval(watchdog, 2000);
    setInterval(hoverTick, 50);
    setInterval(guard, 300);
    if (native.onForeground(guardSoon)) log('foreground hook on');
    setInterval(readTheme, 60 * 1000);
    setInterval(refresh, REFRESH_MS);
    readTheme();

    await refresh();
    const nothing = !last.claude.ok && !last.gpt.ok;
    if (!process.argv.includes('--hidden') || nothing) openAccounts();
  });
  app.on('window-all-closed', () => { /* keep running in tray */ });
  app.on('before-quit', () => { quitting = true; if (updates) updates.stop(); });
}
