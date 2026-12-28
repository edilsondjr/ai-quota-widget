// Web access through the Electron Chromium (real cookies + TLS). Electron is loaded
// lazily so the providers can be imported in tests, outside the app.
const electron = () => require('electron');

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

function partitionFor(id) {
  return `persist:qw-${id}`;
}

const hardened = new Set();
const isHttps = (url) => {
  try {
    return new URL(url).protocol === 'https:';
  } catch (_) {
    return false;
  }
};

const secureWebPreferences = (partition) => ({
  partition,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: false,
});

function hardenSession(id) {
  if (hardened.has(id)) return;
  const ses = electron().session.fromPartition(partitionFor(id));
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler(() => false);
  }
  hardened.add(id);
}

function hardenWebContents(webContents, { allowHttpsPopups = false, partition } = {}) {
  webContents.setWindowOpenHandler(({ url }) => {
    if (!allowHttpsPopups || !isHttps(url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: secureWebPreferences(partition) },
    };
  });
  const guard = (event, url) => {
    if (!isHttps(url)) event.preventDefault();
  };
  webContents.on('will-navigate', guard);
  webContents.on('will-redirect', guard);
  webContents.on('will-attach-webview', (event) => event.preventDefault());
  webContents.on('did-create-window', (child) => {
    hardenWebContents(child.webContents, { allowHttpsPopups: false, partition });
  });
}

const uaDone = new Set();
function cleanUA(id) {
  if (uaDone.has(id)) return;
  const { session, app } = electron();
  const ses = session.fromPartition(partitionFor(id));
  const ua = ses
    .getUserAgent()
    .replace(/\s?Electron\/\S+/, '')
    .replace(new RegExp('\\s?' + esc(app.getName()) + '\\/\\S+'), '');
  ses.setUserAgent(ua);
  uaDone.add(id);
}

// ---------- fetch inside a real page ----------
const hidden = new Map();

async function getHidden(id, origin) {
  let win = hidden.get(id);
  if (win && !win.isDestroyed()) return win;
  cleanUA(id);
  hardenSession(id);
  const { BrowserWindow } = electron();
  win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: secureWebPreferences(partitionFor(id)),
  });
  hardenWebContents(win.webContents, { partition: partitionFor(id) });
  hidden.set(id, win);
  try {
    await win.loadURL(origin + '/robots.txt');
  } catch (_) {
    /* even on a load error the origin context may still work */
  }
  return win;
}

async function pageFetch(id, origin, url, headers = {}, opts = {}) {
  const win = await getHidden(id, origin);
  const method = opts.method || 'GET';
  const body = opts.body != null ? JSON.stringify(opts.body) : null;
  const js = `(async () => {
    try {
      const init = { credentials: 'include', headers: ${JSON.stringify(headers)}, method: ${JSON.stringify(method)} };
      ${body !== null ? `init.body = ${JSON.stringify(body)};` : ''}
      const r = await fetch(${JSON.stringify(url)}, init);
      const t = await r.text();
      return { status: r.status, url: r.url, text: t };
    } catch (e) { return { status: 0, error: String(e) }; }
  })()`;
  return win.webContents.executeJavaScript(js);
}

async function pageEval(id, origin, js) {
  const win = await getHidden(id, origin);
  return win.webContents.executeJavaScript(js);
}

function dropHidden(id) {
  const win = hidden.get(id);
  if (win && !win.isDestroyed()) win.destroy();
  hidden.delete(id);
}

async function clearSession(id) {
  dropHidden(id);
  await electron().session.fromPartition(partitionFor(id)).clearStorageData();
}

// fetch using the Electron network stack (for API-key endpoints, no cookies)
const netFetch = (...args) => electron().net.fetch(...args);

module.exports = { partitionFor, cleanUA, hardenSession, hardenWebContents, pageFetch, pageEval, clearSession, dropHidden, netFetch };
