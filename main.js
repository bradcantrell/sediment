// Sediment desktop: a shell around the three sediment interfaces (river, coast, flume).
//
// The pages are loaded as they are, with no change to their files. The shell adds what a
// browser tab does not have: the pages come from disk, so nothing needs the network, and a
// scene can be saved to a file and opened from one.
//
// How the pages are left unchanged:
//   - Each page is served from its own folder under its own address, app://river/, app://coast/
//     and app://flume/. Each address is its own origin, so each page keeps its own saved scene in
//     the window's storage exactly as it does in a browser.
//   - The pages ask a CDN for p5.js. That one request is answered from vendor/p5.min.js.
//   - The tabs at the top of a page are links to the public sites. A click on one is turned into
//     the local page of the same model.
//   - Any other address is opened in the system's browser, never inside the shell.
//
// Where the pages come from: pages/<id>/ beside this file in a packaged build (gathered by
// dev/collect_pages.js from the last commit of each page), otherwise the checkouts next to this
// folder (development). SEDIMENT_PAGES can name another folder that holds river/, coast/ and flume/.

const { app, BrowserWindow, Menu, dialog, protocol, net, shell, session, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const runs = require('./runs');
const unsaved = require('./unsaved');
const settings = require('./settings');

const MODELS = [
  { id: 'river', label: 'River', checkout: 'sediment-interface', site: 'https://bradcantrell.github.io/sediment-interface/' },
  { id: 'coast', label: 'Coast', checkout: 'coastal-sediment-interface', site: 'https://bradcantrell.github.io/coastal-sediment-interface/' },
  { id: 'flume', label: 'Flume', checkout: 'flume-interface', site: 'https://bradcantrell.github.io/flume-interface/' },
];
const P5_URL = 'https://cdnjs.cloudflare.com/ajax/libs/p5.js/1.11.3/p5.min.js';
const SCENE_EXT = 'sediment.json';
const FILE_KIND = 'sediment-desktop-scene';

// What a page may load from its folder. Notes, tests and tools in a checkout are not served.
const SERVED = new Set(['.html', '.js', '.css', '.json', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.ico', '.wasm', '.woff', '.woff2', '.ttf']);
const NOT_SERVED = new Set(['dev', 'research', 'node_modules', 'spike']);

// The user's guide (docs/guide). The app carries its text and pictures. Its clips are large and play from the public site.
const GUIDE_SITE = 'https://bradcantrell.github.io/sediment/guide/';
const guideRoot = () => path.join(__dirname, 'docs', 'guide');

function pageRoot(id) {
  if (id === 'guide') return guideRoot();
  const m = MODELS.find(x => x.id === id);
  if (!m) return null;
  if (process.env.SEDIMENT_PAGES) return path.join(process.env.SEDIMENT_PAGES, id);
  if (app.isPackaged) return path.join(__dirname, 'pages', id);
  return path.join(__dirname, '..', m.checkout);
}

// app://<id>/<path> -> a file under that page's folder, or null.
function fileFor(url) {
  let u; try { u = new URL(url); } catch (e) { return null; }
  const root = pageRoot(u.hostname);
  if (!root) return null;
  let rel; try { rel = decodeURIComponent(u.pathname); } catch (e) { return null; }
  if (rel === '/' || rel === '') rel = '/index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '..' || p.startsWith('.')) || NOT_SERVED.has(parts[0])) return null;
  const ext = path.extname(parts[parts.length - 1]).toLowerCase();
  if (!SERVED.has(ext) && !(u.hostname === 'guide' && ext === '.obj')) return null;      // the guide's practice files
  const file = path.join(root, ...parts);
  if (!file.startsWith(path.resolve(root) + path.sep)) return null;
  return file;
}

// The model a public site address stands for, or null.
function modelForSite(url) {
  return MODELS.find(m => url === m.site || url.startsWith(m.site)) || null;
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// WebGPU for the river's flow step, which Chromium keeps behind a flag on Linux. Its Vulkan
// feature is not turned on by default: on one Linux box (2026-12-14, a virtual display, the NVIDIA driver
// out of step with its library) it left every 2D canvas black. SEDIMENT_GPU_FLAGS=webgpu,vulkan
// turns it on for a machine where the card needs it; SEDIMENT_GPU_FLAGS=none turns both off.
const GPU_FLAGS = (process.env.SEDIMENT_GPU_FLAGS || 'webgpu').split(',');
if (GPU_FLAGS.includes('webgpu')) app.commandLine.appendSwitch('enable-unsafe-webgpu');
if (GPU_FLAGS.includes('vulkan') && process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'Vulkan');

let win = null;
let sceneFile = null;            // the file the scene in the window was opened from or saved to
let going = null;                // the page on its way, until it is there. currentId() is still the one before it
let pending = null;              // a scene to hand to a page once it has loaded: { id, text, file }

function currentId() {
  if (!win) return null;
  try { const u = new URL(win.webContents.getURL()); return u.protocol === 'app:' ? u.hostname : null; } catch (e) { return null; }
}

function setTitle() {
  if (!win) return;
  const m = MODELS.find(x => x.id === currentId());
  win.setTitle('Sediment' + (m ? ' · ' + m.label : '') + (sceneFile ? ' · ' + path.basename(sceneFile) : ''));
}

// Another page. `asked` is true when the scene on this one has been dealt with already.
// Load a page, and see that it comes. One asked for just as another arrives is dropped (ERR_FAILED) and the other
// one stays, so when nothing is loading any more and the wrong page stands there, ask again.
let goings = 0;
async function goTo(id) {
  const mine = ++goings; going = id;
  for (let k = 0; k < 3; k++) {
    win.loadURL('app://' + id + '/index.html').catch(() => {});
    do { await new Promise(r => setTimeout(r, 250)); if (!win || mine !== goings || going !== id) return; } while (win.webContents.isLoadingMainFrame());
  }
  going = null;                                    // it does not come: leave things as they are
}

async function showModel(id, asked) {
  if (!win || !MODELS.some(m => m.id === id)) return false;
  if (currentId() !== id) {
    if (!asked && sceneFile && !await mayLeave('before you go to the ' + id + ' page')) return false;
    sceneFile = null;
  }
  if (win) goTo(id);
  return true;
}

// Whether the scene on the page may be left or replaced: at once if it is saved, otherwise the user says.
let asking = false;
async function mayLeave(when) {
  const id = currentId(), text = id && await readScene().catch(() => null);
  if (!text || !unsaved.changed(id, text)) return true;
  if (asking) return false;
  asking = true;
  try {
    const name = sceneFile ? path.basename(sceneFile) : 'this ' + id + ' scene';
    const r = await ask({ type: 'warning', title: 'Unsaved changes', buttons: ['Save', 'Don\'t Save', 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Save the changes to ' + name + ' ' + when + '?',
      detail: sceneFile ? 'The file is older than the drawing on the page.' : 'It has not been saved to a file, and another scene is about to take its place.' });
    if (r === 0) return await saveScene(false);
    return r === 1;
  } finally { asking = false; }
}
async function ask(o) {
  if (global.sedimentTest) { global.sedimentTest.asked.push(o.message); return global.sedimentTest.answer; }
  return (await dialog.showMessageBox(win, o)).response;
}

// The page has finished loading, with its scene in it. (The load event alone does not say so: that of a page
// left halfway can come after the next page has arrived and before it is built. The flume puts its own last scene
// up once the graphics card has started, over anything given to it before that: it says so with `booted`.)
async function whenReady(id) {
  for (let k = 0; k < 120 && win && currentId() === id; k++) {
    if (await win.webContents.executeJavaScript("location.hostname === '" + id + "' && document.readyState === 'complete' && (typeof sceneSaveArmed !== 'undefined' ? sceneSaveArmed : typeof booted !== 'undefined' ? booted : typeof captureScene === 'function')", true).catch(() => false)) return;
    await new Promise(r => setTimeout(r, 250));
  }
}
// Remember the scene now on the page as saved.
async function markSaved(id) {
  await whenReady(id);
  const text = win && currentId() === id && await readScene().catch(() => null);
  if (text) unsaved.mark(id, text);
}

// The scene as the page itself would save it. All three pages have captureScene().
async function readScene() {
  return win.webContents.executeJavaScript(
    "(() => { try { return typeof captureScene === 'function' ? JSON.stringify(captureScene()) : null; } catch (e) { return null; } })()", true);
}

async function saveSceneTo(file) {
  const id = currentId();
  const text = id && await readScene();
  if (!text) { dialog.showErrorBox('Not saved', 'The page has no scene to save yet.'); return false; }
  const doc = '{"kind":"' + FILE_KIND + '","v":1,"model":"' + id + '","saved":"' + new Date().toISOString() + '","scene":' + text + '}\n';
  try {
    const tmp = file + '.part';
    fs.writeFileSync(tmp, doc);
    fs.renameSync(tmp, file);            // the old file stays whole until the new one is complete
  } catch (e) { dialog.showErrorBox('Not saved', String(e && e.message || e)); return false; }
  sceneFile = file; setTitle(); unsaved.mark(id, text);
  return true;
}

async function saveScene(as) {
  if (!win) return false;
  if (sceneFile && !as) return saveSceneTo(sceneFile);
  const id = currentId() || 'scene';
  const r = await dialog.showSaveDialog(win, {
    title: 'Save scene', defaultPath: sceneFile || path.join(app.getPath('documents'), id + '-scene.' + SCENE_EXT),
    filters: [{ name: 'Sediment scene', extensions: [SCENE_EXT, 'json'] }],
  });
  if (r.canceled || !r.filePath) return false;
  return saveSceneTo(r.filePath);
}

// A scene file: the shell's own (which names its model), or a bare scene.json a page wrote
// into an exported case (the river and the coast name their tab in it).
function parseSceneFile(file) {
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { why: 'That file could not be read as a scene.' }; }
  return parseSceneDoc(doc);
}
// A run's result.json names its tab like a page's scene.json, so it goes the same way: the page's
// openSceneText() opens the scene in it and shows the result.
function parseSceneDoc(doc) {
  if (doc && doc.kind === FILE_KIND && doc.scene && MODELS.some(m => m.id === doc.model)) return { id: doc.model, text: JSON.stringify(doc.scene) };
  if (doc && typeof doc.tab === 'string' && MODELS.some(m => m.id === doc.tab)) return { id: doc.tab, text: JSON.stringify(doc) };
  if (doc && doc.app === 'flume-interface') return { id: 'flume', text: JSON.stringify(doc) };
  if (doc && typeof doc === 'object' && currentId()) return { id: currentId(), text: JSON.stringify(doc) };
  return { why: 'That file is not a scene.' };
}

// Hand a scene to the page that is showing. The pages' own openSceneText() checks it.
async function giveScene(p) {
  if (!await mayLeave('before ' + (p.file ? path.basename(p.file) : p.label || 'another scene') + ' opens')) return false;
  const ok = await win.webContents.executeJavaScript(
    '(() => { try { if (typeof openSceneText !== "function") return false; const r = openSceneText(' + JSON.stringify(p.text) + '); return r === true || !!(r && r.ok); } catch (e) { return false; } })()', true).catch(() => false);
  if (ok) { sceneFile = p.file; setTitle(); setTimeout(() => markSaved(p.id), 300); }     // the river and the coast load again with it
  else if (!going && win && currentId() === p.id) dialog.showErrorBox('Not opened', 'The ' + p.id + ' page did not accept the scene in ' + (p.file ? path.basename(p.file) : p.label || 'that run') + '.');
  return ok;
}

async function openSceneFile(file) {
  if (!win) return false;
  const p = parseSceneFile(file);
  if (p.why) { dialog.showErrorBox('Not opened', p.why); return false; }
  p.file = file;
  if (!going && currentId() === p.id) { await whenReady(p.id); return giveScene(p); }
  return goThenGive(p);
}

// A scene or a run's result that came from somewhere other than a file (Runs > open in page).
async function openSceneDoc(doc, label) {
  if (!win) return false;
  const p = parseSceneDoc(doc);
  if (p.why) { dialog.showErrorBox('Not opened', p.why); return false; }
  p.file = null; p.label = label;
  if (!going && currentId() === p.id) { await whenReady(p.id); return giveScene(p); }
  return goThenGive(p);
}
// The other model's page first, then the scene (see did-finish-load).
async function goThenGive(p) {
  if (sceneFile && !await mayLeave('before you go to the ' + p.id + ' page')) return false;
  pending = p;
  return showModel(p.id, true);
}

async function openScene() {
  if (!win) return;
  const r = await dialog.showOpenDialog(win, {
    title: 'Open scene', properties: ['openFile'],
    filters: [{ name: 'Sediment scene', extensions: [SCENE_EXT, 'json'] }],
  });
  if (!r.canceled && r.filePaths[0]) openSceneFile(r.filePaths[0]);
}

// Which shell and which commit of each page this is, for a problem report.
function aboutText() {
  const lines = ['Shell ' + app.getVersion() + ', Electron ' + process.versions.electron];
  try {
    const v = JSON.parse(fs.readFileSync(path.join(__dirname, 'pages', 'versions.json'), 'utf8'));
    for (const m of MODELS) if (v.pages && v.pages[m.id]) lines.push(m.label + ' page ' + String(v.pages[m.id].commit).slice(0, 7));
    if (v.built) lines.push('Built ' + String(v.built).slice(0, 10));
  } catch (e) { lines.push('Pages from the checkouts next to the shell'); }
  return lines.join('\n');
}
function showAbout() {
  dialog.showMessageBox(win, { type: 'info', title: 'About Sediment', message: 'Sediment', detail: aboutText(), buttons: ['OK'] });
}

// A speed report, for when the shell runs badly on a machine nobody else can look at: what the
// program is (and whether it runs translated), what Chromium does with the graphics card, and
// what the page itself measures over three seconds of frames. Text only, nothing is sent anywhere.
const PAGE_REPORT = `(async () => {
  const out = { page: location.hostname, window: innerWidth + 'x' + innerHeight, pixelRatio: devicePixelRatio };
  const g = (f) => { try { return f(); } catch (e) { return undefined; } };
  const c = document.querySelector('canvas'); if (c) out.canvas = c.width + 'x' + c.height;
  out.paused = g(() => paused);
  out.grid = g(() => NX + 'x' + NY); out.gridK = g(() => GRID_K); out.gridAuto = g(() => gridAuto); out.gridStepMs = g(() => +gridMs.toFixed(2));
  out.card = g(() => ({ want: riverGpu.want, state: riverGpu.state, active: riverGpuActive(), card: riverGpu.card, ms: +riverGpu.ms.toFixed(2), steps: riverGpu.steps, iters: riverGpu.iters }));
  out.grains = g(() => particles.length);
  out.site = g(() => !!terrain);
  out.webgpu = !navigator.gpu ? 'no navigator.gpu' : await navigator.gpu.requestAdapter().then(a => a ? [a.info && a.info.vendor, a.info && a.info.architecture, a.info && a.info.device].filter(Boolean).join(' ') || 'adapter found' : 'no adapter', e => 'error ' + e.message);
  const t = []; await new Promise(done => { const t0 = performance.now(); const f = (now) => { t.push(now); if (now - t0 < 3000) requestAnimationFrame(f); else done(); }; requestAnimationFrame(f); });
  const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b);
  if (d.length) out.frames = { count: d.length, perSecond: +(1000 * d.length / (t[t.length - 1] - t[0])).toFixed(1), medianMs: +d[d.length >> 1].toFixed(1), p95Ms: +d[Math.floor(0.95 * (d.length - 1))].toFixed(1), worstMs: +d[d.length - 1].toFixed(1), over33ms: d.filter(x => x > 33).length };
  out.p5FrameRate = g(() => +frameRate().toFixed(1));
  return out;
})()`;
async function speedReport() {
  const r = { shell: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, packaged: app.isPackaged,
              platform: process.platform, arch: process.arch, translated: !!app.runningUnderARM64Translation, system: process.getSystemVersion(),
              cpu: (require('os').cpus()[0] || {}).model, cores: require('os').cpus().length, memoryGB: Math.round(require('os').totalmem() / 2 ** 30),
              gpuFlags: GPU_FLAGS.join(','), about: aboutText().split('\n').slice(1) };
  try { r.gpuFeatures = app.getGPUFeatureStatus(); } catch (e) { r.gpuFeatures = String(e); }
  try { const i = await app.getGPUInfo('basic'); r.gpuDevices = (i.gpuDevice || []).map(d => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: d.active, driver: d.driverVendor })); r.gpuAux = i.auxAttributes && { glRenderer: i.auxAttributes.glRenderer, softwareRendering: i.auxAttributes.softwareRendering, displayType: i.auxAttributes.displayType }; } catch (e) { r.gpuDevices = String(e); }
  try { const { screen } = require('electron'); const d = screen.getDisplayMatching(win.getBounds()); r.display = { size: d.size.width + 'x' + d.size.height, scale: d.scaleFactor, hz: d.displayFrequency }; r.fullScreen = win.isFullScreen(); } catch (e) {}
  try { r.page = await win.webContents.executeJavaScript(PAGE_REPORT, true); } catch (e) { r.page = 'failed: ' + String(e && e.message || e); }
  return r;
}
async function showSpeedReport() {
  if (!win) return;
  const text = JSON.stringify(await speedReport(), null, 1);
  clipboard.writeText(text);
  const f = (r) => r.page && r.page.frames ? r.page.frames.perSecond + ' frames a second, worst frame ' + r.page.frames.worstMs + ' ms' : 'no frames measured';
  dialog.showMessageBox(win, { type: 'info', title: 'Speed report', message: 'The speed report is on the clipboard', detail: f(JSON.parse(text)) + '. Paste it where you report the problem. It holds this machine\'s chip, graphics card and system version, and the page\'s timings.', buttons: ['OK'] });
}

function buildMenu() {
  const mac = process.platform === 'darwin';
  const prefs = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => settings.show(win) };
  const template = [
    ...(mac ? [{ role: 'appMenu', submenu: [
      { role: 'about' }, { type: 'separator' }, prefs, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] }] : []),
    { label: 'File', submenu: [
      { label: 'Open Scene…', accelerator: 'CmdOrCtrl+O', click: openScene },
      { label: 'Save Scene', accelerator: 'CmdOrCtrl+S', click: () => saveScene(false) },
      { label: 'Save Scene As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => saveScene(true) },
      { type: 'separator' },
      ...(mac ? [{ role: 'close' }] : [prefs, { type: 'separator' }, { role: 'quit' }]),
    ] },
    { label: 'Model', submenu: MODELS.map((m, k) => ({ label: m.label, accelerator: 'CmdOrCtrl+' + (k + 1), click: () => showModel(m.id) })) },
    { label: 'Run', submenu: [
      { label: 'Run This Case…', accelerator: 'CmdOrCtrl+Shift+R', click: () => runs.runCase() },
      { label: 'Runs', accelerator: 'CmdOrCtrl+Shift+J', click: () => runs.showRuns() },
    ] },
    { label: 'View', submenu: [
      { role: 'togglefullscreen' }, { role: 'reload' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'toggleDevTools' },
    ] },
    { role: 'windowMenu' },
    { label: 'Help', submenu: [{ label: 'User\'s Guide', accelerator: 'F1', click: showGuide }, { type: 'separator' }, { label: 'About Sediment', click: showAbout }, { label: 'Copy Speed Report', click: showSpeedReport }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 1000, minWidth: 900, minHeight: 600, backgroundColor: '#0a0c14', title: 'Sediment',
    icon: process.platform === 'linux' ? path.join(__dirname, 'build', 'icon.png') : undefined,      // the others take it from the app
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const wc = win.webContents;

  // A tab is a link to a public site: show the local page of that model instead. Anything
  // else that is not one of the pages goes to the system's browser.
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('app://')) return;
    e.preventDefault();
    if (runs.notice(url)) return;                   // a button on the notice that a run has finished
    const m = modelForSite(url);
    if (m) showModel(m.id);
    else if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    const m = modelForSite(url);
    if (m) showModel(m.id);
    else if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('did-navigate', () => { if (currentId() === going) going = null; });
  wc.on('did-finish-load', () => {
    setTitle();
    const id = currentId();
    if (pending && pending.id === id) { const p = pending; pending = null; whenReady(id).then(() => giveScene(p)); }
    else if (id && !unsaved.known(id)) markSaved(id);
  });
  wc.on('page-title-updated', (e) => e.preventDefault());     // the shell's title, not the page's
  // A scene file that is open and older than the drawing: ask first. Then close again, so the page still
  // gets to keep its own copy as it always does.
  let sure = false;
  win.on('close', (e) => {
    if (sure || !sceneFile) return;
    e.preventDefault();
    const quitting = quit; quit = false;
    mayLeave('before Sediment closes').then((ok) => { if (!ok || !win) return; sure = true; if (quitting) app.quit(); else win.close(); });
  });
  win.on('closed', () => { win = null; });

  const first = MODELS.some(m => m.id === process.env.SEDIMENT_MODEL) ? process.env.SEDIMENT_MODEL : 'river';
  showModel(first);
}

// Help > User's Guide: a window of its own, with a session of its own. The pages' session never reaches the
// network. This one may ask for the guide's clips on the public site and for nothing else.
let guideWin = null;
function showGuide() {
  if (guideWin) { guideWin.show(); guideWin.focus(); return guideWin; }
  const ses = session.fromPartition('guide');             // in memory: nothing is kept
  if (!ses.protocol.isProtocolHandled('app')) {
    ses.protocol.handle('app', serve);
    ses.webRequest.onBeforeRequest((d, done) => {
      const ok = d.url.startsWith('app://guide/') || d.url.startsWith(GUIDE_SITE + 'media/') || /^(data|blob|devtools):/.test(d.url);
      done({ cancel: !ok });
    });
  }
  guideWin = new BrowserWindow({ width: 1240, height: 900, minWidth: 420, minHeight: 400, title: 'Sediment user\'s guide',
    webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = guideWin.webContents;
  const out = (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); };
  wc.on('will-navigate', (e, url) => { if (url.startsWith('app://guide/')) return; e.preventDefault(); out(url); });
  wc.setWindowOpenHandler(({ url }) => { out(url); return { action: 'deny' }; });
  guideWin.on('closed', () => { guideWin = null; });
  guideWin.loadURL('app://guide/index.html');
  return guideWin;
}

function serve(req) {
  const file = fileFor(req.url);
  if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 });
  return net.fetch(pathToFileURL(file).toString());
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => new URL(req.url).hostname === 'guide' ? new Response('not found', { status: 404 }) : serve(req));
  // The one outside file the pages ask for, from disk. Every other request to the network is
  // refused: the shell works with no connection and sends nothing out.
  session.defaultSession.protocol.handle('https', (req) => {
    if (req.url === P5_URL) return net.fetch(pathToFileURL(path.join(__dirname, 'vendor', 'p5.min.js')).toString());
    return new Response('the desktop shell does not use the network', { status: 403 });
  });
  session.defaultSession.protocol.handle('http', () => new Response('the desktop shell does not use the network', { status: 403 }));

  runs.init({ win: () => win, currentId, openSceneDoc, label: (id) => (MODELS.find(m => m.id === id) || { label: id }).label,
              saveScene: () => saveScene(false),
              saved: async (id) => { const t = await readScene().catch(() => null); if (t && currentId() === id) unsaved.mark(id, t); },
              sceneName: () => (sceneFile ? path.basename(sceneFile).replace(/\.sediment\.json$|\.json$/, '') : null) });
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

let quit = false; app.on('before-quit', () => { quit = true; });      // Quit, or only the window
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// For the checks (dev/smoke.js): the same paths the menu takes, without the file dialogs.
if (process.env.SEDIMENT_TEST) {
  global.sedimentTest = { asked: [], answer: 1, forgetFile: () => { sceneFile = null; }, showModel, showGuide, mayLeave, notify: runs.notify, closeWin: () => win.close(), currentId, saveSceneTo, openSceneFile, fileFor, aboutText, speedReport, packaged: () => app.isPackaged, title: () => (win ? win.getTitle() : ''),
                          submitRun: (id, name) => runs.submit(id, name), exportCase: (id) => runs.exportCase(id), openRunResult: (id) => runs.openResult(id), runStatus: (ids) => runs.call('status', { ids }), showRuns: runs.showRuns, folderUrl: runs.folderUrl, settings };
}
