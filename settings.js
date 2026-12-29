// Settings: where Run This Case runs, and where each solver is on this computer.
//
// Kept in <userData>/settings.json. A new install knows no machine and no solver: cases run on this
// computer once a solver is chosen, or on another machine reached with this computer's own ssh.
// The Settings window (settings.html) edits a copy. Nothing changes until Save, and Save checks it.
//
// Which solver is offered on which system is SUPPORT below: XBeach on Windows and Linux, OpenFOAM on
// the Mac and Linux. A page whose solver is not offered can still save its case as a ZIP.

const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { openfoamRc } = require('./local');

const SUPPORT = { win32: { xbeach: true, openfoam: false }, darwin: { xbeach: false, openfoam: true }, linux: { xbeach: true, openfoam: true } };
const support = () => SUPPORT[process.platform] || { xbeach: false, openfoam: false };

function defaults() {
  return {
    v: 1,
    where: 'local',                                              // 'local' or 'remote'
    local: { xbeach: '', openfoam: '', folder: path.join(app.getPath('documents'), 'Sediment-Runs'), cores: Math.max(1, Math.floor(os.cpus().length / 4)), hours: 12 },
    remote: { host: '', command: '', shareFrom: '', shareTo: '' },
  };
}
const file = () => path.join(app.getPath('userData'), 'settings.json');

// Only the settings this version knows, each of the right type: a file edited by hand or imported
// cannot bring in anything else.
function tidy(s) {
  const d = defaults(), o = s && typeof s === 'object' ? s : {};
  const str = (x, y) => (typeof x === 'string' ? x.trim().slice(0, 1000) : y);
  const num = (x, y, lo, hi, whole) => { const n = Number(x); return x === '' || x == null || !isFinite(n) ? y : Math.min(hi, Math.max(lo, whole ? Math.round(n) : n)); };
  const l = o.local || {}, r = o.remote || {};
  return {
    v: 1,
    where: o.where === 'remote' ? 'remote' : 'local',
    local: { xbeach: str(l.xbeach, ''), openfoam: str(l.openfoam, ''), folder: str(l.folder, '') || d.local.folder,
             cores: num(l.cores, d.local.cores, 1, os.cpus().length, true), hours: num(l.hours, d.local.hours, 0.1, 240, false) },
    remote: { host: str(r.host, ''), command: str(r.command, ''), shareFrom: str(r.shareFrom, '').replace(/\/+$/, ''), shareTo: str(r.shareTo, '').replace(/\/+$/, '') },
  };
}

function get() {
  try { return tidy(JSON.parse(fs.readFileSync(file(), 'utf8'))); } catch (e) { return defaults(); }
}

// What is wrong with these settings, in words, or null. The host goes to ssh as an argument, so it
// may not look like an option, and the share is opened by the system, so only file shares are taken.
function problem(s) {
  if (s.where === 'remote') {
    if (!s.remote.host) return 'Give the name of the other machine, as you would type it after ssh.';
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.@:%-]*$/.test(s.remote.host)) return 'The machine name can hold only letters, digits and . _ - @ : %';
    if (!s.remote.command) return 'Give the command that starts the runner on the other machine.';
    if (/[\r\n]/.test(s.remote.command)) return 'The runner command has to be one line.';
  }
  if (!!s.remote.shareFrom !== !!s.remote.shareTo) return 'The shared folder needs both of its addresses, or neither.';
  if (s.remote.shareTo && !/^(smb|afp|nfs):\/\//i.test(s.remote.shareTo)) return 'The shared folder\'s address here has to start with smb://.';
  if (s.where === 'local' && s.local.openfoam && support().openfoam && /\s/.test(s.local.folder)) return 'OpenFOAM cannot work in a folder with a space in its path. Choose another runs folder.';
  if (!path.isAbsolute(s.local.folder)) return 'The runs folder has to be a full path.';
  return null;
}

function save(input) {
  const s = tidy(input), why = problem(s);
  if (why) return { ok: false, error: why };
  try {
    const tmp = file() + '.part';
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1) + '\n');
    fs.renameSync(tmp, file());
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  return { ok: true, settings: s };
}

// ------------------------------------------------------------------------------------ find

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return []; } };

// xbeach on the PATH, then in folders named after it in the usual places, a few levels down.
function findXbeach() {
  const exe = process.platform === 'win32' ? 'xbeach.exe' : 'xbeach', home = app.getPath('home'), env = process.env;
  const out = [];
  const add = (p) => { if (isFile(p) && !out.includes(p)) out.push(p); };
  for (const d of (env.PATH || '').split(path.delimiter)) if (path.isAbsolute(d)) add(path.join(d, exe));
  const places = process.platform === 'win32'
    ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), 'C:\\', 'D:\\', home, path.join(home, 'Documents'), path.join(home, 'Downloads'), path.join(home, 'Desktop')]
    : ['/usr/local/bin', '/opt', '/usr/local', home, path.join(home, '.local', 'bin'), path.join(home, 'src'), path.join(home, 'Downloads')];
  const walk = (d, depth) => {
    for (const e of list(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth > 0 && e.name !== '.git' && e.name !== 'node_modules') walk(p, depth - 1); }
      else if (e.name.toLowerCase() === exe) add(p);
    }
  };
  for (const place of places.filter(Boolean)) {
    add(path.join(place, exe));
    for (const e of list(place)) if (e.isDirectory() && /xbeach|deltares/i.test(e.name)) walk(path.join(place, e.name), 4);
  }
  return out;
}

// OpenFOAM: a folder with etc/bashrc in it (Linux), or OpenFOAM.app (Mac).
function findOpenfoam() {
  const home = app.getPath('home'), out = [];
  const add = (p) => { if (openfoamKind(p) && !out.includes(p)) out.push(p); };
  if (process.env.WM_PROJECT_DIR) add(process.env.WM_PROJECT_DIR);
  const places = process.platform === 'darwin' ? ['/Applications', path.join(home, 'Applications')] : ['/opt', '/usr/lib/openfoam', path.join(home, 'OpenFOAM')];
  const found = [];
  for (const d of places) for (const e of list(d)) if (/^openfoam/i.test(e.name)) found.push(path.join(d, e.name));
  found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).forEach(add);      // the newest first
  return out;
}
function openfoamKind(p) {
  if (isFile(path.join(p, 'Contents', 'Resources', 'etc', 'bashrc'))) return 'app';
  if (isFile(path.join(p, 'etc', 'bashrc'))) return 'folder';
  return null;
}

// ------------------------------------------------------------------------------------ test

// Run a program for a moment and give back what it printed. Never through a shell of our own making:
// the program and its arguments are passed as they are.
function brief(cmd, args, opt, ms) {
  return new Promise((resolve) => {
    let text = '', p, done = false;
    const end = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(Object.assign({ text }, r)); } };
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} end({ late: true }); }, ms);
    try { p = spawn(cmd, args, Object.assign({ stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }, opt)); } catch (e) { return end({ error: e }); }
    const more = (d) => { if (text.length < 100000) text += d; };
    p.stdout.on('data', more); p.stderr.on('data', more);
    p.on('error', (e) => end({ error: e }));
    p.on('close', (code) => end({ code }));
  });
}

// XBeach started in an empty folder prints its name and version, then stops for want of a params.txt.
async function testXbeach(p) {
  if (!support().xbeach) return { ok: false, text: 'XBeach is not used on this system.' };
  if (!p) return { ok: false, text: 'Choose the XBeach program first.' };
  if (!path.isAbsolute(p) || !isFile(p)) return { ok: false, text: 'There is no file at that path.' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sediment-xbeach-'));
  let r;
  try { r = await brief(p, [], { cwd: dir }, 20000); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} }
  if (/Welcome to XBeach/i.test(r.text)) {
    const v = /version\s+(\d+(?:\.\d+)*)/i.exec(r.text);
    return { ok: true, text: 'XBeach' + (v ? ' ' + v[1] : '') + ' starts.' };
  }
  if (r.error) return { ok: false, text: r.error.code === 'EACCES' ? 'That file is not a program this account may run.' : 'It could not be started: ' + r.error.message };
  if (r.late) return { ok: false, text: 'It started but said nothing XBeach would say within 20 seconds.' };
  if (!r.text.trim()) return { ok: false, text: 'It stopped without a word' + (r.code ? ' (exit ' + r.code + ')' : '') + '. A library it needs may be missing. Keep the program in the folder it came in.' };
  return { ok: false, text: 'That program does not say it is XBeach.' };
}

// The two OpenFOAM families number themselves differently: openfoam.org 12, 13, 14 and openfoam.com
// v2412, v2512 (OpenFOAM.app is that one). The cases run with both: foamRun in the first, simpleFoam and
// interFoam in the second.
function judgeOpenfoam(version, hasFoamRun, hasCom) {
  if (/^v?\d{4}$/.test(version)) {
    const y = Number(version.replace('v', '')), name = 'OpenFOAM ' + version + ' from openfoam.com';
    if (y < 2412) return { ok: false, family: 'com', text: 'This is ' + name + '. The cases need v2412 or later.' };
    if (!hasCom) return { ok: false, family: 'com', text: 'This is ' + name + ', but its solvers do not start.' };
    return { ok: true, family: 'com', text: name + ' starts.' + (y === 2512 ? '' : ' The cases are checked with v2512.') };
  }
  const n = parseInt(version, 10);
  if (version === 'dev' && hasFoamRun) return { ok: true, family: 'org', text: 'OpenFOAM dev starts. The cases are checked with 14.' };
  if (!(n >= 12) || !hasFoamRun) return { ok: false, family: 'org', text: 'This is OpenFOAM ' + (version || 'of an unknown version') + '. The cases need version 12 or later from openfoam.org.' };
  return { ok: true, family: 'org', text: 'OpenFOAM ' + version + ' starts.' + (n === 14 ? '' : ' The cases are checked with 14.') };
}
async function testOpenfoam(p) {
  if (!support().openfoam) return { ok: false, text: 'OpenFOAM is not used on this system.' };
  if (!p) return { ok: false, text: 'Choose the OpenFOAM folder first.' };
  const kind = path.isAbsolute(p) ? openfoamKind(p) : null;
  if (!kind) return { ok: false, text: process.platform === 'darwin' ? 'That is not OpenFOAM.app.' : 'That folder has no etc/bashrc in it, so it is not an OpenFOAM install.' };
  const script = '. "$1" ParaView_TYPE=none >/dev/null 2>&1; echo "VERSION=$WM_PROJECT_VERSION"; foamRun -help >/dev/null 2>&1 && echo FOAMRUN; simpleFoam -help >/dev/null 2>&1 && interFoam -help >/dev/null 2>&1 && echo COMFOAM';
  const env = Object.assign({}, process.env); for (const k of Object.keys(env)) if (/^(WM_|FOAM_)/.test(k)) delete env[k];
  // OpenFOAM.app opens its disk image first, and macOS checks it the first time, so give it a while
  const r = await brief('bash', ['-c', script, 'bash', openfoamRc(p)], { env }, 90000);
  if (r.error || r.late) return { ok: false, text: 'It did not start' + (r.error ? ': ' + r.error.message : ' within 90 seconds') + '.' };
  const v = /VERSION=(\S*)/.exec(r.text);
  return judgeOpenfoam(v ? v[1] : '', /FOAMRUN/.test(r.text), /COMFOAM/.test(r.text));
}

// ---------------------------------------------------------------------------------- window

let win = null, testRemote = null;

function show(parent) {
  if (win) { win.show(); win.focus(); return; }
  win = new BrowserWindow({
    width: 700, height: 720, minWidth: 560, minHeight: 420, title: 'Settings', backgroundColor: '#0a0c14', parent: parent || undefined,
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'settings.html'));
  win.on('closed', () => { win = null; });
}

const CHOOSE = {
  xbeach: () => ({ title: 'Choose the XBeach program', properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : [] }),
  openfoam: () => (process.platform === 'darwin' ? { title: 'Choose OpenFOAM.app', properties: ['openFile'], filters: [{ name: 'Applications', extensions: ['app'] }] } : { title: 'Choose the OpenFOAM folder', properties: ['openDirectory'] }),
  folder: () => ({ title: 'Choose where runs are kept', properties: ['openDirectory', 'createDirectory'] }),
};

// remoteTest(settings) asks the other machine's runner for its runs (runs.js has the ssh).
function init(remoteTest) {
  testRemote = remoteTest;
  // only the Settings window may call these
  const on = (name, f) => ipcMain.handle('settings:' + name, (e, ...a) => { if (!win || e.sender !== win.webContents) throw new Error('not allowed'); return f(...a); });
  on('get', () => ({ settings: get(), support: support(), platform: process.platform, cpus: os.cpus().length }));
  on('save', (s) => save(s));
  on('close', () => { win.close(); });
  on('choose', async (what) => {
    if (!Object.prototype.hasOwnProperty.call(CHOOSE, what)) return null;
    const r = await dialog.showOpenDialog(win, CHOOSE[what]());
    return r.canceled ? null : r.filePaths[0] || null;
  });
  on('find', (what) => (what === 'xbeach' ? findXbeach() : findOpenfoam()));
  on('test', (what, s) => test(what, s));
  on('import', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Load settings from a file', properties: ['openFile'], filters: [{ name: 'Sediment settings', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readImport(r.filePaths[0]);
  });
}
// A settings file someone was given (a lab's shared machine): it fills in the window, and still has to be saved.
function readImport(f) {
  try {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!s || typeof s !== 'object' || (!s.local && !s.remote)) return { error: 'That file holds no Sediment settings.' };
    const now = get();
    return { settings: tidy({ where: s.where || now.where, local: Object.assign({}, now.local, s.local), remote: Object.assign({}, now.remote, s.remote) }) };
  } catch (e) { return { error: 'That file could not be read as settings.' }; }
}
async function test(what, input) {
  const s = tidy(input);
  if (what === 'xbeach') return testXbeach(s.local.xbeach);
  if (what === 'openfoam') return testOpenfoam(s.local.openfoam);
  s.where = 'remote';
  const why = problem(s);
  if (why) return { ok: false, text: why };
  try { const r = await testRemote(s); return { ok: true, text: s.remote.host + ' answers. Runs are kept in ' + r.folder + '.' }; }
  catch (e) { return { ok: false, text: String(e && e.message || e) }; }
}

module.exports = { get, save, defaults, support, show, init, test, find: (w) => (w === 'xbeach' ? findXbeach() : findOpenfoam()), readImport, judgeOpenfoam, file };
