const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

// Config — DEMO=1 shortens timers so reviewers see the full flow in ~15s
const DEMO = process.env.DEMO === '1';
const CAPTURE_INTERVAL_MS = 1000;
const PRIVACY_TIMEOUT_MS = DEMO ? 15 * 1000 : 60 * 60 * 1000;
const SNOOZE_DURATION_MS = DEMO ? 10 * 1000 : 30 * 60 * 1000;
const LOG_DIR = path.join(__dirname, 'logs');
const OVERLAY_WIDTH = 248;
const OVERLAY_HEIGHT = 56;

// State
let overlayWindow = null;
let alertWindow = null;
let isPrivate = false;
let captureInterval = null;
let privacyTimeout = null;
let privacyEndTime = null;
let logStream = null;
let nudgeCount = 0;
let logEntryCount = 0;
let sessionStartTime = null;

// osascript args to grab frontmost app + window title (macOS)
const CAPTURE_ARGS = [
  '-e', 'tell application "System Events"',
  '-e', '  set frontApp to name of first application process whose frontmost is true',
  '-e', '  try',
  '-e', '    set frontTitle to name of front window of (first application process whose frontmost is true)',
  '-e', '  on error',
  '-e', '    set frontTitle to ""',
  '-e', '  end try',
  '-e', '  if frontTitle is not "" then',
  '-e', '    return frontApp & " — " & frontTitle',
  '-e', '  else',
  '-e', '    return frontApp',
  '-e', '  end if',
  '-e', 'end tell',
];

function elapsed() {
  if (!sessionStartTime) return '00:00:00.000';
  const ms = Date.now() - sessionStartTime;
  const s = Math.floor(ms / 1000) % 60;
  const m = Math.floor(ms / 60000) % 60;
  const h = Math.floor(ms / 3600000);
  const frac = String(ms % 1000).padStart(3, '0');
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${frac}`;
}

function openLogSession() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
  const now = new Date();
  sessionStartTime = Date.now();
  const fname = `session_${now.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.log`;
  logStream = fs.createWriteStream(path.join(LOG_DIR, fname), { flags: 'a' });
  logEntryCount = 0;
  const bar = '═'.repeat(64);
  logStream.write(`${bar}\n`);
  logStream.write(`  PointOne — Activity Session Log\n`);
  logStream.write(`  Started: ${now.toISOString()}\n`);
  logStream.write(`  Capture Interval: ${CAPTURE_INTERVAL_MS}ms\n`);
  logStream.write(`  Mode: Always-On Monitoring (Privacy toggle available)\n`);
  logStream.write(`${bar}\n\n`);
}

function logEvent(type, detail) {
  if (!logStream) return;
  const icons = {
    MONITORING: '▶', CAPTURE: '📋', PRIVACY_ON: '🔒',
    PRIVACY_OFF: '🔓', NUDGE: '🔔', SNOOZED: '💤', SESSION_END: '■'
  };
  const line = `[${elapsed()}] ${icons[type] || '•'} ${type}${detail ? ': ' + detail : ''}`;
  logStream.write(line + '\n');
  console.log(line);
  logEntryCount++;
}

function closeLogSession() {
  if (!logStream) return;
  logStream.write(`\n${'═'.repeat(64)}\n`);
  logStream.write(`  Session Ended — ${logEntryCount} entries logged\n`);
  logStream.write(`${'═'.repeat(64)}\n`);
  logStream.end();
  logStream = null;
}

// Captures the frontmost app via osascript. Skips silently during privacy mode.
let captureErrLogged = false;
function captureActiveWindow() {
  if (isPrivate) return;
  execFile('osascript', CAPTURE_ARGS, (err, stdout) => {
    if (err) {
      if (!captureErrLogged) {
        console.error('[PointOne] osascript error:', err.message);
        captureErrLogged = true;
      }
      return;
    }
    const info = stdout.trim();
    if (!info) return;
    logEvent('CAPTURE', info);
  });
}

function startMonitoring() {
  if (captureInterval) return;
  captureInterval = setInterval(captureActiveWindow, CAPTURE_INTERVAL_MS);
  logEvent('MONITORING', 'Active — capturing every ' + CAPTURE_INTERVAL_MS + 'ms');
}

function stopMonitoring() {
  if (!captureInterval) return;
  clearInterval(captureInterval);
  captureInterval = null;
}

// Hard-kill: halt all capture, arm the countdown
function engagePrivacy() {
  if (isPrivate) return;
  isPrivate = true;
  nudgeCount = 0;
  stopMonitoring();
  logEvent('PRIVACY_ON', 'Hard-Kill engaged — all capture halted');
  privacyEndTime = Date.now() + PRIVACY_TIMEOUT_MS;
  privacyTimeout = setTimeout(() => fireNudge(), PRIVACY_TIMEOUT_MS);
  sendOverlayState();
}

// Resume: restart capture, cancel countdown
function resumeTracking() {
  if (!isPrivate) return;
  isPrivate = false;
  clearTimeout(privacyTimeout);
  privacyTimeout = null;
  privacyEndTime = null;
  nudgeCount = 0;
  logEvent('PRIVACY_OFF', 'Privacy disengaged — monitoring resumed');
  startMonitoring();
  sendOverlayState();
  if (alertWindow && !alertWindow.isDestroyed()) alertWindow.close();
}

function fireNudge() {
  nudgeCount++;
  logEvent('NUDGE', `${nudgeCount * 60} min in privacy mode — awaiting response`);
  showAlertWindow();
}

function snoozeNudge() {
  logEvent('SNOOZED', `30 min snooze extension (#${nudgeCount})`);
  if (alertWindow && !alertWindow.isDestroyed()) alertWindow.close();
  privacyEndTime = Date.now() + SNOOZE_DURATION_MS;
  privacyTimeout = setTimeout(() => fireNudge(), SNOOZE_DURATION_MS);
  sendOverlayState();
}

function sendOverlayState() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('state-changed', { isPrivate, privacyEndTime });
  }
}

function createOverlayWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  overlayWindow = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    x: workArea.x + workArea.width - OVERLAY_WIDTH - 16,
    y: workArea.y + 12,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // screen-saver level keeps it above all other windows on macOS
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));

  overlayWindow.on('blur', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    }
  });
}

function showAlertWindow() {
  if (alertWindow && !alertWindow.isDestroyed()) { alertWindow.focus(); return; }
  const { workArea } = screen.getPrimaryDisplay();
  const aw = 440, ah = 280;
  alertWindow = new BrowserWindow({
    width: aw, height: ah,
    x: Math.round(workArea.x + (workArea.width - aw) / 2),
    y: Math.round(workArea.y + (workArea.height - ah) / 2),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    hasShadow: false,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  alertWindow.setAlwaysOnTop(true, 'screen-saver');
  alertWindow.loadFile(path.join(__dirname, 'renderer', 'alert.html'));
  alertWindow.webContents.on('did-finish-load', () => {
    if (alertWindow && !alertWindow.isDestroyed()) {
      alertWindow.webContents.send('nudge-data', { totalPrivacyMin: nudgeCount * 60, nudgeCount });
    }
  });
}

// IPC
ipcMain.handle('toggle-privacy', (_, engage) => {
  if (engage) engagePrivacy(); else resumeTracking();
  return { isPrivate };
});
ipcMain.handle('nudge-response', (_, action) => {
  if (action === 'resume') resumeTracking();
  else if (action === 'snooze') snoozeNudge();
});
ipcMain.handle('open-logs', () => {
  const { shell } = require('electron');
  shell.openPath(LOG_DIR);
});

// Lifecycle — monitoring starts on launch
app.whenReady().then(() => {
  createOverlayWindow();
  openLogSession();
  startMonitoring();
});
app.on('window-all-closed', () => {
  stopMonitoring();
  logEvent('SESSION_END', 'Application closed');
  closeLogSession();
  app.quit();
});
app.on('before-quit', () => {
  stopMonitoring();
  clearTimeout(privacyTimeout);
});
