// Minimal Win32 bridge: embed a window into the Windows taskbar (like TrafficMonitor).
// Calls that talk to Explorer run on a worker thread with a timeout, so a busy Explorer
// can never freeze the app. If anything fails, the app falls back to a normal topmost window.
let api = null;

try {
  if (process.platform === 'win32') {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    koffi.struct('AIL_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    koffi.struct('AIL_POINT', { x: 'int32', y: 'int32' });
    const WinEventProc = koffi.proto('void __stdcall AIL_WinEventProc(intptr hook, uint32 event, intptr hwnd, int32 idObject, int32 idChild, uint32 thread, uint32 time)');
    api = {
      FindWindowW: user32.func('intptr __stdcall FindWindowW(str16 cls, str16 name)'),
      SetParent: user32.func('intptr __stdcall SetParent(intptr child, intptr parent)'),
      GetWindowLongPtrW: user32.func('intptr __stdcall GetWindowLongPtrW(intptr hwnd, int idx)'),
      SetWindowLongPtrW: user32.func('intptr __stdcall SetWindowLongPtrW(intptr hwnd, int idx, intptr val)'),
      SetWindowPos: user32.func('bool __stdcall SetWindowPos(intptr hwnd, intptr after, int x, int y, int cx, int cy, uint flags)'),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(intptr hwnd, _Out_ AIL_RECT *rect)'),
      IsWindow: user32.func('bool __stdcall IsWindow(intptr hwnd)'),
      GetParent: user32.func('intptr __stdcall GetParent(intptr hwnd)'),
      ShowWindow: user32.func('bool __stdcall ShowWindow(intptr hwnd, int cmd)'),
      GetForegroundWindow: user32.func('intptr __stdcall GetForegroundWindow()'),
      GetWindow: user32.func('intptr __stdcall GetWindow(intptr hwnd, uint32 cmd)'),
      GetAncestor: user32.func('intptr __stdcall GetAncestor(intptr hwnd, uint32 flags)'),
      GetClassNameW: user32.func('int __stdcall GetClassNameW(intptr hwnd, _Out_ void *buf, int max)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(intptr hwnd)'),
      SetWinEventHook: user32.func('intptr __stdcall SetWinEventHook(uint32 min, uint32 max, intptr mod, AIL_WinEventProc *cb, uint32 pid, uint32 tid, uint32 flags)'),
      koffi, WinEventProc
    };
    try {
      const shell32 = koffi.load('shell32.dll');
      api.SHQueryUserNotificationState = shell32.func('int32 __stdcall SHQueryUserNotificationState(_Out_ int32 *state)');
    } catch {}
    try {
      const dwm = koffi.load('dwmapi.dll');
      api.DwmGetWindowAttribute = dwm.func('int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ uint32 *val, uint32 size)');
    } catch {}
  }
} catch (e) {
  api = null;
}

const GWL_STYLE = -16;
const WS_POPUP = 0x80000000n;
const WS_CHILD = 0x40000000n;
const WS_CAPTION = 0x00C00000n;
const WS_THICKFRAME = 0x00040000n;
const SWP_NOACTIVATE = 0x0010;
const SWP_SHOWWINDOW = 0x0040;
const SWP_FRAMECHANGED = 0x0020;

const big = (v) => (typeof v === 'bigint' ? v : BigInt(v || 0));
const hwndOf = (win) => {
  const b = win.getNativeWindowHandle();
  return b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0));
};

// run a koffi function on a worker thread, give up after `ms`
function callAsync(fn, args, ms = 3000) {
  return new Promise((resolve) => {
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; resolve({ timeout: true }); } }, ms);
    try {
      fn.async(...args, (err, res) => {
        if (done) return;
        done = true; clearTimeout(t);
        resolve(err ? { error: err } : { value: res });
      });
    } catch (error) { done = true; clearTimeout(t); resolve({ error }); }
  });
}

function taskbar() {
  if (!api) return 0n;
  try { return big(api.FindWindowW('Shell_TrayWnd', null)); } catch { return 0n; }
}

function taskbarRect() {
  const tb = taskbar();
  if (!tb) return null;
  const r = {};
  try { if (!api.GetWindowRect(tb, r)) return null; } catch { return null; }
  return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, hwnd: tb };
}

// Make `win` a child of the taskbar. Resolves to the taskbar hwnd, or 0n on failure/timeout.
async function embed(win) {
  if (!api) return 0n;
  try {
    const tb = taskbar();
    if (!tb) return 0n;
    const h = hwndOf(win);
    let style = big(api.GetWindowLongPtrW(h, GWL_STYLE));
    style = (style & ~(WS_POPUP | WS_CAPTION | WS_THICKFRAME)) | WS_CHILD;
    const a = await callAsync(api.SetWindowLongPtrW, [h, GWL_STYLE, style]);
    if (a.timeout || a.error) return 0n;
    const b = await callAsync(api.SetParent, [h, tb]);
    if (b.timeout || b.error) return 0n;
    return big(api.GetParent(h)) === tb ? tb : 0n;
  } catch { return 0n; }
}

// Position in physical pixels, relative to the taskbar's top-left.
async function place(win, x, y, w, h) {
  if (!api) return false;
  try {
    const r = await callAsync(api.SetWindowPos, [hwndOf(win), 0n, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED]);
    return !!r.value;
  } catch { return false; }
}

function alive(hwnd) {
  if (!api || !hwnd) return false;
  try { return !!api.IsWindow(hwnd); } catch { return false; }
}

async function hide(win) {
  if (!api) return false;
  const r = await callAsync(api.ShowWindow, [hwndOf(win), 0]);   // SW_HIDE
  return !r.timeout && !r.error;
}

// Make the taskbar the OWNER of `win` (not its parent). Owned windows always stay above their
// owner, so clicking the taskbar can no longer cover us — and the window still paints normally.
async function own(win, owner) {
  if (!api || !owner) return false;
  try {
    const h = hwndOf(win);
    const r = await callAsync(api.SetWindowLongPtrW, [h, -8 /* GWLP_HWNDPARENT */, owner]);
    if (r.timeout || r.error) return false;
    return big(api.GetWindowLongPtrW(h, -8)) === owner;
  } catch { return false; }
}

// ---- z-order state, computed on a worker thread (never blocks the app) ----
const A = async (fn, ...args) => { const r = await callAsync(fn, args, 600); if (r.timeout || r.error) throw new Error('slow'); return r.value; };
const rectOf = async (h) => { const r = {}; await A(api.GetWindowRect, h, r); return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }; };
const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
// shell surfaces that cover the screen but are NOT fullscreen apps (desktop, taskbar, Start, Search, tray flyouts)
const SHELL = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'XamlExplorerHostIslandWindow',
  'Windows.UI.Core.CoreWindow', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland', 'ForegroundStaging', 'MultitaskingViewFrame', 'XamlWindow']);

async function classAsync(h) {
  const buf = Buffer.alloc(512);
  const n = await A(api.GetClassNameW, h, buf, 256);
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
}
async function cloaked(h) {
  if (!api.DwmGetWindowAttribute) return false;
  const v = [0];
  try { await A(api.DwmGetWindowAttribute, h, 14 /* DWMWA_CLOAKED */, v, 4); } catch { return false; }
  return !!v[0];
}

// Windows' own "is a fullscreen app running?" flag — the same one it uses to mute notifications.
// 2 = fullscreen app / presentation, 3 = Direct3D exclusive fullscreen (games), 4 = presentation mode,
// 7 = fullscreen Store app. Cheap and doesn't message other windows.
async function fullscreenFlag() {
  if (!api || !api.SHQueryUserNotificationState) return null;
  const v = [0];
  const r = await callAsync(api.SHQueryUserNotificationState, [v], 600);
  if (r.timeout || r.error || r.value !== 0) return null;
  return [2, 3, 4, 7].includes(v[0]) ? v[0] : 0;
}

// { fullscreen, covered, cls, why } or null if Windows didn't answer in time
async function zstate(win, ignore, monitor, me) {
  if (!api) return null;
  const flag = await fullscreenFlag().catch(() => null);
  if (flag) return { fullscreen: true, covered: false, why: 'quns' + flag };
  try {
    const self = hwndOf(win);
    const skip = new Set([self, ...ignore.filter(Boolean).map(hwndOf)]);
    // 1) the active window is a fullscreen app (borderless game, video, photo viewer…)
    //    → the taskbar is hidden under it, hide too. Never put ourselves above it.
    const fg = big(await A(api.GetForegroundWindow));
    if (fg && !skip.has(fg)) {
      const cls = await classAsync(fg);
      if (!SHELL.has(cls)) {
        const r = await rectOf(fg);
        const T = 2;
        const coversAll = r.x <= monitor.x + T && r.y <= monitor.y + T &&
          r.x + r.width >= monitor.x + monitor.width - T && r.y + r.height >= monitor.y + monitor.height - T;
        // Only a window that really reaches the screen bottom counts. A maximized window stops at the
        // taskbar (its rect pokes a few px past the work area, but never down to the screen edge).
        // Exclusive-fullscreen games in another resolution are caught by fullscreenFlag() above.
        if (coversAll) return { fullscreen: true, covered: false, cls, why: 'rect' };
      }
    }
    // 2) is some other visible window stacked above us and overlapping us? (popups, Telegram previews…)
    let w = big(await A(api.GetWindow, self, 3 /* GW_HWNDPREV */));
    for (let i = 0; w && i < 40; i++) {
      if (!skip.has(w) && w !== fg && await A(api.IsWindowVisible, w)) {
        const r = await rectOf(w);
        if (r.width > 0 && r.height > 0 && hit(r, me) && !(await cloaked(w))) return { fullscreen: false, covered: true, cls: await classAsync(w) };
      }
      w = big(await A(api.GetWindow, w, 3));
    }
    return { fullscreen: false, covered: false };
  } catch { return null; }
}

// Put our window back on top of the topmost band without activating it (no flicker, no focus steal)
async function raise(win) {
  if (!api) return false;
  const r = await callAsync(api.SetWindowPos, [hwndOf(win), -1n /* HWND_TOPMOST */, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010]);
  return !!r.value;
}

// Call `fn` every time the foreground window changes (instant, event-driven)
let hookCb = null;
function onForeground(fn) {
  if (!api || hookCb) return false;
  try {
    hookCb = api.koffi.register(() => { try { fn(); } catch {} }, api.koffi.pointer(api.WinEventProc));
    const events = [[0x0003, 0x0003] /* FOREGROUND */, [0x0016, 0x0017] /* MINIMIZESTART..END */];
    return events.every(([a, b]) => !!big(api.SetWinEventHook(a, b, 0n, hookCb, 0, 0, 0x0002 /* OUTOFCONTEXT|SKIPOWNPROCESS */)));
  } catch { return false; }
}

module.exports = { available: !!api, hwndOf, taskbar, taskbarRect, embed, place, hide, alive, own, zstate, raise, onForeground };
