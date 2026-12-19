const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdates } = require('../updates');

function setup(options = {}) {
  const autoUpdater = new EventEmitter();
  let checks = 0, installs = 0, beforeInstall = 0;
  autoUpdater.setFeedURL = (feed) => { autoUpdater.feed = feed; };
  autoUpdater.checkForUpdates = async () => {
    checks++;
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('update-not-available');
    return null;
  };
  autoUpdater.quitAndInstall = (silent, restart) => {
    assert.equal(silent, false); assert.equal(restart, true); installs++;
  };
  const changes = [], downloads = [];
  const updates = createUpdates({ app: { isPackaged: true }, autoUpdater, platform: 'win32',
    onChange: (s) => changes.push(s), onDownloaded: (v) => downloads.push(v),
    onBeforeInstall: () => { beforeInstall++; }, ...options });
  return { updates, autoUpdater, changes, downloads, checks: () => checks, installs: () => installs, beforeInstall: () => beforeInstall };
}

test('uses only the public fork, stable releases and automatic downloads', async () => {
  const x = setup();
  assert.deepEqual(x.autoUpdater.feed, { provider: 'github', owner: 'WallGc', repo: 'ai-limits', private: false });
  assert.equal(x.autoUpdater.autoDownload, true);
  assert.equal(x.autoUpdater.autoInstallOnAppQuit, true);
  assert.equal(x.autoUpdater.allowPrerelease, false);
  assert.equal(x.autoUpdater.allowDowngrade, false);
  await x.updates.check();
  assert.equal(x.checks(), 1);
  assert.equal(x.updates.getState().status, 'current');
});

test('does not check or install in development or on other platforms', async () => {
  for (const options of [{ app: { isPackaged: false } }, { platform: 'linux' }]) {
    const x = setup(options);
    x.updates.start(); await x.updates.check(); x.updates.install();
    assert.equal(x.updates.getState().status, 'disabled');
    assert.equal(x.autoUpdater.feed, undefined);
    assert.equal(x.checks(), 0); assert.equal(x.installs(), 0);
  }
});

test('checks after startup and every six hours, and stops on exit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const x = setup();
  x.updates.start(); x.updates.start();
  t.mock.timers.tick(14999); assert.equal(x.checks(), 0);
  t.mock.timers.tick(1); await Promise.resolve(); assert.equal(x.checks(), 1);
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 15000);
  await Promise.resolve(); assert.equal(x.checks(), 2);
  x.updates.stop();
  t.mock.timers.tick(12 * 60 * 60 * 1000); assert.equal(x.checks(), 2);
});

test('does not start concurrent checks or install an incomplete download', async () => {
  const x = setup();
  let finish;
  x.autoUpdater.checkForUpdates = () => new Promise((resolve) => { finish = resolve; });
  const first = x.updates.check();
  await x.updates.check();
  x.updates.install(); assert.equal(x.installs(), 0);
  x.autoUpdater.emit('update-available', { version: '1.6.4' });
  await x.updates.check();
  x.autoUpdater.emit('download-progress', { percent: 42.6 });
  assert.deepEqual(x.updates.getState(), { status: 'downloading', version: '1.6.4', percent: 43 });
  x.autoUpdater.emit('update-downloaded', { version: '1.6.4' });
  assert.deepEqual(x.downloads, ['1.6.4']);
  finish(null); await first;
  await x.updates.check();
  x.updates.install(); x.updates.install();
  assert.equal(x.beforeInstall(), 1); assert.equal(x.installs(), 1);
});

test('recovers from release lookup failures so a later check can retry', async () => {
  const x = setup();
  x.autoUpdater.checkForUpdates = async () => { throw new Error('offline'); };
  await x.updates.check();
  assert.equal(x.updates.getState().status, 'error');
  x.autoUpdater.checkForUpdates = async () => { x.autoUpdater.emit('update-not-available'); return null; };
  await x.updates.check();
  assert.equal(x.updates.getState().status, 'current');
});

test('handles asynchronous download failures without an unhandled rejection', async () => {
  const x = setup();
  x.autoUpdater.checkForUpdates = async () => {
    x.autoUpdater.emit('update-available', { version: '1.6.4' });
    return { downloadPromise: Promise.reject(new Error('download failed')) };
  };
  await x.updates.check(); await Promise.resolve();
  assert.equal(x.updates.getState().status, 'error');
  x.updates.install(); assert.equal(x.installs(), 0);
});

test('reports updater errors even outside a release check', () => {
  const x = setup();
  x.autoUpdater.emit('error', new Error('checksum mismatch'));
  assert.equal(x.updates.getState().status, 'error');
  assert.equal(x.downloads.length, 0);
});
