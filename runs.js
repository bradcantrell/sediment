// Runs: a case exported by the page, run on this computer or sent to another machine and run there.
//
// The shell presses the page's own export button and catches the ZIP it downloads, so the case is
// exactly the one the page exports. The ZIP goes to a runner, which unpacks it into a folder of its own,
// runs it, and keeps it there with its results. On this computer the runner is local.js. On another
// machine it is the one named in Settings, reached over ssh (dev/test_runner.js shows its commands). Both take the
// same commands and give the same answers. Only this computer connects: it asks how the runs are going.
//
// The connection is this computer's own ssh with its own settings, never a password: BatchMode makes
// it fail at once rather than ask. Where cases run, and how, is in settings.js.
// For the checks, SEDIMENT_RUN_LOCAL is a runner's command to start here instead, without ssh.

const { app, BrowserWindow, dialog, ipcMain, shell, session, Notification } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const settings = require('./settings');
const local = require('./local');

// Each page's export button, and the solver its case is for.
const PAGES = {
  river: { button: 'export-btn', solver: 'OpenFOAM', key: 'openfoam' },
  coast: { button: 'export-xb', solver: 'XBeach', key: 'xbeach' },
  flume: { button: 'of-export', solver: 'OpenFOAM', key: 'openfoam' },
};

let hooks = null;          // { win(), currentId(), openSceneDoc(doc, label), label(id), sceneName() } from main.js
let runsWin = null;
let capture = null;        // the export being caught: { resolve, reject, timer }
const watched = new Map(); // runs started from this shell and not finished: id -> 'local' or 'remote'

const isRemote = () => settings.get().where === 'remote';

const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

// One call to the runner: its arguments, optionally a body on stdin; resolves with its JSON.
function remote(args, input, timeoutMs, given) {
  const s = (given || settings.get()).remote;
  let cmd, argv;
  if (process.env.SEDIMENT_RUN_LOCAL) { cmd = 'sh'; argv = ['-c', process.env.SEDIMENT_RUN_LOCAL + ' ' + args.map(shq).join(' ')]; }
  else {
    cmd = 'ssh';
    argv = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '--', s.host, s.command + ' ' + args.map(shq).join(' ')];
  }
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
    let so = '', se = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('no answer from ' + s.host + ' within ' + Math.round((timeoutMs || 60000) / 1000) + ' s')); }, timeoutMs || 60000);
    p.stdout.on('data', (d) => { so += d; });
    p.stderr.on('data', (d) => { se += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(new Error('could not start ' + cmd + ': ' + e.message)); });
    p.on('close', (code) => {
      clearTimeout(timer);
      const line = so.trim().split('\n').pop();
      let j = null; try { j = JSON.parse(line); } catch (e) {}
      if (j && j.ok) return resolve(j);
      if (j && j.error) return reject(new Error(j.error));
      const why = se.trim().split('\n').filter(l => !/post-quantum|store now, decrypt later|upgraded|openssh\.com/i.test(l)).slice(-2).join(' ');
      reject(new Error(code === 255 ? 'could not reach ' + s.host + (why ? ': ' + why : '') : (why || 'the runner did not answer (exit ' + code + ')')));
    });
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

// The same command, to whichever runner is meant: the one here, or the one on the other machine.
async function call(cmd, o, where) {
  o = o || {};
  if ((where || settings.get().where) === 'remote') {
    if (cmd === 'submit') return remote(['submit', '--model', o.model, '--name', o.name], o.zip, 180000);
    if (cmd === 'status') return remote(['status'].concat(o.ids || []), null, 60000);
    return remote([cmd, o.id], null, cmd === 'result' ? 120000 : 60000);
  }
  const s = settings.get().local;
  if (cmd === 'submit') return local.submit(s, o.model, o.name, o.zip, local.start);
  if (cmd === 'status') return local.status(s.folder, o.ids);
  return local[cmd](s.folder, o.id);
}

// The page's export, caught on its way to the Downloads folder.
function catchDownloads() {
  session.defaultSession.on('will-download', (e, item) => {
    // A page's own save button: the same as File > Save Scene, so the app knows the scene is saved and where.
    if (!capture && hooks.saveScene && /^(\w+-)?scene\.json$/.test(item.getFilename())) { e.preventDefault(); hooks.saveScene(); return; }
    if (!capture) return;                          // an ordinary export: the usual save dialog
    const c = capture; capture = null; clearTimeout(c.timer);
    const file = path.join(app.getPath('temp'), 'sediment-run-' + process.pid + '-' + Date.now() + '.zip');
    item.setSavePath(file);
    item.once('done', (ev, state) => {
      if (state !== 'completed') return c.reject(new Error('the export did not finish (' + state + ')'));
      try { const b = fs.readFileSync(file); fs.unlinkSync(file); c.resolve({ bytes: b, name: item.getFilename() }); }
      catch (err) { c.reject(err); }
    });
  });
}

async function exportCase(id) {
  const win = hooks.win();
  const got = new Promise((resolve, reject) => {
    capture = { resolve, reject, timer: setTimeout(() => { capture = null; reject(new Error('the page did not export a case within 60 s')); }, 60000) };
  });
  const pressed = await win.webContents.executeJavaScript(
    '(() => { const b = document.getElementById(' + JSON.stringify(PAGES[id].button) + '); if (!b) return false; b.click(); return true; })()', true);
  if (!pressed) { clearTimeout(capture && capture.timer); capture = null; throw new Error('this page has no export button'); }
  return got;
}

async function submit(id, name) {
  const zip = await exportCase(id);
  const where = settings.get().where, r = await call('submit', { model: id, name, zip: zip.bytes }, where);
  watched.set(r.id, where); keepWatched();
  if (hooks.saved) hooks.saved(id);                // the run keeps this scene in its case
  ensurePolling();
  return r;
}

// Run menu: Run This Case…
async function runCase() {
  const win = hooks.win(), id = hooks.currentId();
  if (!win || !PAGES[id]) return;
  const p = PAGES[id];
  const s = settings.get(), here = s.where === 'local';
  if (here && (!settings.support()[p.key] || !s.local[p.key])) return offerZip(id);
  const name = hooks.sceneName() || hooks.label(id) + ' case';
  const r = await dialog.showMessageBox(win, {
    type: 'question', title: 'Run this case', buttons: ['Run', 'Cancel'], defaultId: 0, cancelId: 1,
    message: 'Run this ' + hooks.label(id).toLowerCase() + ' case with ' + p.solver + '?',
    detail: (here ? 'The case is exported as it is now and runs on this computer, in a folder of its own that also keeps its results. A run can take minutes or hours, and stops if the computer is shut down. '
                  : 'The case is exported as it is now and sent to ' + s.remote.host + '. It runs there and stays there with its results, in a folder of its own. ') +
            'You can close Sediment while it runs. Runs (in the Run menu) shows how far it has got.\n\nName: ' + name,
  });
  if (r.response !== 0) return;
  try {
    const res = await submit(id, name);
    showRuns();
    return res;
  } catch (e) {
    dialog.showErrorBox('Not sent', String(e && e.message || e));
  }
}

// No solver to run it with: the case as a ZIP, or on to Settings.
async function offerZip(id) {
  const win = hooks.win(), p = PAGES[id], can = settings.support()[p.key];
  const r = await dialog.showMessageBox(win, {
    type: 'info', title: 'Run this case', buttons: ['Save as a ZIP…', 'Settings…', 'Cancel'], defaultId: can ? 1 : 0, cancelId: 2,
    message: can ? 'Sediment does not know where ' + p.solver + ' is' : 'Sediment does not run ' + p.solver + ' on this system',
    detail: (can ? 'Choose it in Settings and this case can run here. ' : '') + 'The case can also be saved as a ZIP and run by hand' + (can ? '' : ' on a system that has ' + p.solver) + ', or sent to another machine that is set up for runs, named in Settings.',
  });
  if (r.response === 1) return settings.show(win);
  if (r.response !== 0) return;
  try {
    const zip = await exportCase(id);
    const to = await dialog.showSaveDialog(win, { title: 'Save case', defaultPath: path.join(app.getPath('documents'), zip.name || id + '-case.zip'), filters: [{ name: 'ZIP', extensions: ['zip'] }] });
    if (!to.canceled && to.filePath) fs.writeFileSync(to.filePath, zip.bytes);
  } catch (e) { dialog.showErrorBox('Not saved', String(e && e.message || e)); }
}

// Runs in the background: a notice when one started here finishes.
let pollTimer = null;
function ensurePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(look, 15000);
}
let looking = false;
async function look() {
  if (!watched.size) { clearInterval(pollTimer); pollTimer = null; return; }
  if (looking) return;                            // a slow answer from the other machine: not twice
  looking = true;
  const found = [];
  for (const where of ['local', 'remote']) {
    const ids = [...watched.keys()].filter(i => watched.get(i) === where);
    if (ids.length) try { found.push(...((await call('status', { ids }, where)).runs || [])); } catch (e) {}
  }
  for (const r of found) {
    if (!r || !['done', 'failed', 'cancelled'].includes(r.state)) continue;
    watched.delete(r.id); keepWatched();
    notify(r);
    if (runsWin) runsWin.webContents.send('runs-changed');
  }
  looking = false;
}

// The runs not finished yet, kept in a file: one that ends while Sediment is closed is told at the next start.
const watchFile = () => path.join(app.getPath('userData'), 'watched-runs.json');
function keepWatched() { try { fs.writeFileSync(watchFile(), JSON.stringify([...watched])); } catch (e) {} }
function readWatched() { try { for (const [id, where] of JSON.parse(fs.readFileSync(watchFile(), 'utf8'))) if (/^[\w-]+$/.test(id) && (where === 'local' || where === 'remote')) watched.set(id, where); } catch (e) {} }

// A run has finished: a note over the page with a button for its result, and the system's own notice, which
// a Mac may not show for an app that is not signed. The note's buttons are links that notice() catches.
function notify(r) {
  const what = r.state === 'done' ? r.solver + ' finished.' : r.state === 'failed' ? 'The run failed. ' + (r.error || '') : 'The run was stopped.';
  if (Notification.isSupported()) {
    const n = new Notification({ title: 'Sediment: ' + r.name, body: what });
    n.on('click', () => { const w = hooks.win(); if (w) { w.show(); w.focus(); } showRuns(); });
    n.show();
  }
  if (app.dock && !BrowserWindow.getFocusedWindow()) app.dock.bounce('informational');
  const w = hooks.win(); if (!w) return;
  const links = (r.state === 'done' && r.result ? [['open the result', 'sediment-run://result/' + r.id]] : []).concat([['show runs', 'sediment-run://runs/']]);
  return w.webContents.executeJavaScript('(' + function (title, text, links) {
    const id = 'sediment-run-note', old = document.getElementById(id); if (old) old.remove();
    const box = document.createElement('div'); box.id = id; box.setAttribute('role', 'status');
    box.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-60%);z-index:99999;max-width:340px;padding:12px 14px;background:#141a26;color:#cfd8e6;border:1px solid #8cc8ff;font:12px "Courier New",monospace;line-height:1.5;box-shadow:0 6px 24px rgba(0,0,0,.5)';
    const h = document.createElement('b'); h.textContent = title; h.style.color = '#8cc8ff';
    const p = document.createElement('div'); p.textContent = text; p.style.margin = '4px 0 8px';
    box.append(h, p);
    const css = 'display:inline-block;margin-right:8px;padding:3px 9px;background:#0a0c14;color:#cfd8e6;border:1px solid #2a3346;font:inherit;text-decoration:none;cursor:pointer';
    for (const [label, href] of links) { const a = document.createElement('a'); a.textContent = label; a.href = href; a.style.cssText = css; a.addEventListener('click', () => setTimeout(() => box.remove(), 0)); box.append(a); }
    const x = document.createElement('button'); x.textContent = 'close'; x.style.cssText = css; x.onclick = () => box.remove(); box.append(x);
    for (const e of ['pointerdown', 'mousedown', 'touchstart', 'wheel']) box.addEventListener(e, (v) => v.stopPropagation());      // not a stroke on the drawing under it
    document.body.append(box);
    return true;
  }.toString() + ')(' + [String(r.name), what.trim().slice(0, 300), links].map(v => JSON.stringify(v)).join(',') + ')', true).catch(() => false);
}
function notice(url) {
  const m = /^sediment-run:\/\/(result|runs)\/([\w-]*)$/.exec(url);
  if (!m) return false;
  if (m[1] === 'runs') showRuns();
  else openResult(m[2]).catch((e) => dialog.showErrorBox('Not opened', String(e && e.message || e)));
  return true;
}

function folderUrl(folder) {
  const s = settings.get().remote;
  if (!folder || !s.shareFrom || !s.shareTo || !folder.startsWith(s.shareFrom + '/')) return null;
  return s.shareTo + folder.slice(s.shareFrom.length).split('/').map(encodeURIComponent).join('/');
}

function showRuns() {
  if (runsWin) { runsWin.show(); runsWin.webContents.send('runs-changed'); return; }
  runsWin = new BrowserWindow({
    width: 820, height: 520, minWidth: 560, minHeight: 300, title: 'Runs', backgroundColor: '#0a0c14',
    webPreferences: { preload: path.join(__dirname, 'runs-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  runsWin.setMenuBarVisibility(false);
  runsWin.loadFile(path.join(__dirname, 'runs.html'));
  runsWin.on('closed', () => { runsWin = null; });
}

// A finished run's result.json, into its page: the page opens the scene in it and shows the result.
async function openResult(id) {
  const r = await call('result', { id });
  const w = hooks.win();
  if (w) w.focus();
  return hooks.openSceneDoc(r.result, 'the result of ' + id);
}

function init(h) {
  hooks = h;
  catchDownloads();
  readWatched(); if (watched.size) { ensurePolling(); setTimeout(look, 6000); }
  settings.init((s) => remote(['status', '--limit', '1'], null, 30000, s));
  ipcMain.handle('runs:list', async () => {
    const s = settings.get(), r = await call('status');
    if (s.where === 'local') { r.host = 'this computer'; r.shared = true; }
    else { r.host = s.remote.host; r.shared = !!(s.remote.shareFrom && s.remote.shareTo); }
    return r;
  });
  ipcMain.handle('runs:settings', () => settings.show(hooks.win()));
  ipcMain.handle('runs:log', (e, id) => call('log', { id: String(id) }));
  ipcMain.handle('runs:cancel', async (e, id) => {
    const r = await dialog.showMessageBox(runsWin, { type: 'warning', buttons: ['Stop the run', 'Keep it running'], defaultId: 1, cancelId: 1, message: 'Stop this run?', detail: 'What it has written so far stays in its folder.' });
    if (r.response !== 0) return { ok: false };
    return call('cancel', { id: String(id) });
  });
  ipcMain.handle('runs:result', (e, id) => openResult(String(id)));
  ipcMain.handle('runs:open', (e, folder) => {
    if (!isRemote()) {                             // only a run's own folder, never another path
      const s = settings.get().local, id = path.basename(String(folder));
      try { shell.openPath(local.status(s.folder, [id]).runs[0].folder); return true; } catch (err) { return false; }
    }
    const u = folderUrl(String(folder));
    if (!u) return false;
    if (process.platform === 'win32' && /^smb:/i.test(u)) shell.openPath(decodeURIComponent(u.slice(4)).replace(/\//g, '\\'));     // \\\\machine\\share
    else shell.openExternal(u);
    return true;
  });
}

module.exports = { init, runCase, showRuns, submit, call, exportCase, openResult, notify, notice, folderUrl, PAGES };
