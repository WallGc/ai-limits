const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const START_DELAY_MS = 15 * 1000;

function createUpdates({ app, autoUpdater, onChange = () => {}, onDownloaded = () => {}, onBeforeInstall = () => {}, log = () => {}, platform = process.platform }) {
  const enabled = app.isPackaged && platform === 'win32';
  let state = { status: enabled ? 'idle' : 'disabled', version: null, percent: 0 };
  let startupTimer, intervalTimer;
  const getState = () => ({ ...state });
  const change = (next) => { state = { ...state, ...next }; onChange(getState()); };
  const failed = (error) => {
    log('update error', { message: String(error.message || error) });
    change({ status: 'error', percent: 0 });
  };

  if (enabled) {
    autoUpdater.setFeedURL({ provider: 'github', owner: 'WallGc', repo: 'ai-limits', private: false });
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('error', failed);
    autoUpdater.on('checking-for-update', () => change({ status: 'checking', percent: 0 }));
    autoUpdater.on('update-not-available', () => change({ status: 'current', version: null, percent: 0 }));
    autoUpdater.on('update-available', (info) => change({ status: 'downloading', version: info.version, percent: 0 }));
    autoUpdater.on('download-progress', (progress) => {
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent || 0)));
      if (percent !== state.percent) change({ status: 'downloading', percent });
    });
    autoUpdater.on('update-downloaded', (info) => {
      change({ status: 'downloaded', version: info.version, percent: 100 });
      log('update ready', { version: info.version });
      onDownloaded(info.version);
    });
  }

  async function check() {
    if (!enabled || ['checking', 'downloading', 'downloaded', 'installing'].includes(state.status)) return;
    change({ status: 'checking', percent: 0 });
    try {
      const result = await autoUpdater.checkForUpdates();
      // The automatic download runs separately from the release lookup.
      if (result && result.downloadPromise) result.downloadPromise.catch(failed);
    } catch (error) { failed(error); }
  }

  function start() {
    if (!enabled || startupTimer || intervalTimer) return;
    startupTimer = setTimeout(check, START_DELAY_MS);
    intervalTimer = setInterval(check, CHECK_INTERVAL_MS);
    startupTimer.unref?.(); intervalTimer.unref?.();
  }

  function install() {
    if (state.status !== 'downloaded') return;
    change({ status: 'installing' });
    onBeforeInstall();
    autoUpdater.quitAndInstall(false, true);
  }

  function stop() {
    clearTimeout(startupTimer); clearInterval(intervalTimer);
    startupTimer = null; intervalTimer = null;
  }

  return { getState, start, check, install, stop };
}

module.exports = { createUpdates };
