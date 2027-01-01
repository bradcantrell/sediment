// Runs on this computer: the same commands as a runner on another machine (runs.js),
// answered here, for a case and a solver on this computer.
//
// Each run is a folder of its own under the runs folder named in Settings:
//   <id>/run.json    what it is and how far it has got
//   <id>/job.json    the solver and limits it was sent with (Settings may change while it waits)
//   <id>/case/       the case as the page exported it, and everything the solver writes
//   <id>/runner.log  what the runner did
//   <id>/beat        touched every few seconds by the run's own process while it lives
//   <id>/cancel      there when a stop has been asked for
//
// The run is a process of its own (this file again, started with Electron as plain Node), so it goes
// on when Sediment is closed. One OpenFOAM and one XBeach run at a time: a run waits until no
// earlier one for the same solver is left. Nothing here is a daemon. When the last run ends, so
// does its process.

const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');

const ENGINE = { river: 'openfoam', flume: 'openfoam', coast: 'xbeach' };
const SOLVER = { openfoam: 'OpenFOAM', xbeach: 'XBeach' };
const ID = /^\d{4}-\d\d-\d\d-\d{4}-(river|coast|flume)-[0-9a-f]{6}$/;
const MAX_ZIP = 200 * 2 ** 20, MAX_FILES = 2000;
const BEAT = 5000, STALE = 60000;
const WIN = process.platform === 'win32';

const now = () => Date.now() / 1000;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
function writeJson(f, o) {
  const tmp = f + '.' + process.pid + '.part';
  fs.writeFileSync(tmp, JSON.stringify(o, null, 1) + '\n');
  // Windows refuses to replace a file another program has open for a moment: try again
  for (let k = 0; ; k++) { try { fs.renameSync(tmp, f); return; } catch (e) { if (k > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } }
}
function update(d, o) { const r = Object.assign(readJson(path.join(d, 'run.json')) || {}, o); writeJson(path.join(d, 'run.json'), r); return r; }
function note(d, m) { const t = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' '); fs.appendFileSync(path.join(d, 'runner.log'), t + ' ' + m + '\n'); }
const has = (...p) => fs.existsSync(path.join(...p));

// ------------------------------------------------------------------------------------ ZIP
// The pages' ZIPs are plain: stored or deflated, no encryption, no ZIP64. Every name is checked
// before a file is written, so nothing can land outside the case folder.
function unzip(b) {
  let e = b.length - 22; const stop = Math.max(0, e - 65535);
  while (e >= stop && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < stop || e < 0) throw new Error('that is not a ZIP');
  const count = b.readUInt16LE(e + 10); let at = b.readUInt32LE(e + 16), total = 0;
  const files = [];
  for (let k = 0; k < count; k++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('the ZIP is damaged');
    const flags = b.readUInt16LE(at + 8), how = b.readUInt16LE(at + 10), crc = b.readUInt32LE(at + 16), packed = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24);
    const nl = b.readUInt16LE(at + 28), xl = b.readUInt16LE(at + 30), cl = b.readUInt16LE(at + 32), head = b.readUInt32LE(at + 42);
    const name = b.toString('utf8', at + 46, at + 46 + nl); at += 46 + nl + xl + cl;
    if (/[\\/]$/.test(name)) continue;
    const parts = name.replace(/\\/g, '/').split('/').filter(p => p && p !== '.');
    if (!parts.length || parts.some(p => p === '..' || p.startsWith('~') || /[:*?"<>|\x00-\x1f]/.test(p))) throw new Error('the ZIP has a file outside its folder: ' + name);
    if (flags & 1 || (how !== 0 && how !== 8)) throw new Error('the ZIP is packed in a way Sediment does not read');
    total += size;
    if (total > 4 * MAX_ZIP || files.length >= MAX_FILES) throw new Error('the case is too large unpacked');
    if (b.readUInt32LE(head) !== 0x04034b50) throw new Error('the ZIP is damaged');
    const from = head + 30 + b.readUInt16LE(head + 26) + b.readUInt16LE(head + 28), raw = b.subarray(from, from + packed);
    const body = how === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : raw;
    if (body.length !== size || zlib.crc32(body) !== crc) throw new Error('the ZIP is damaged at ' + name);
    files.push({ parts, body });
  }
  if (!files.length) throw new Error('the ZIP is empty');
  // a single top folder (the flume's flume-case/) is dropped
  if (new Set(files.map(f => f.parts[0])).size === 1 && files.every(f => f.parts.length > 1)) for (const f of files) f.parts.shift();
  return files;
}

// ---------------------------------------------------------------------------------- submit
// s is Settings' `local` part. start(dir) starts the run's own process.
function submit(s, model, name, zip, start) {
  const engine = ENGINE[model];
  if (!engine) throw new Error('model must be river, coast or flume');
  if (!s[engine]) throw new Error('No ' + SOLVER[engine] + ' is chosen in Settings.');
  if (engine === 'openfoam' && /\s/.test(s.folder)) throw new Error('OpenFOAM cannot work in a folder with a space in its path. Choose another runs folder in Settings.');
  if (zip.length > MAX_ZIP) throw new Error('the case is over ' + (MAX_ZIP >> 20) + ' MB');
  const files = unzip(zip), names = new Set(files.map(f => f.parts.join('/')));
  const need = engine === 'openfoam' ? 'Allrun' : 'params.txt';
  if (!names.has(need)) throw new Error('the case has no ' + need);
  const t = new Date(), p = (n) => String(n).padStart(2, '0');
  const id = [t.getFullYear(), p(t.getMonth() + 1), p(t.getDate()), p(t.getHours()) + p(t.getMinutes()), model, require('crypto').randomBytes(3).toString('hex')].join('-');
  const d = path.join(s.folder, id);
  fs.mkdirSync(s.folder, { recursive: true });
  fs.mkdirSync(d);
  for (const f of files) { const to = path.join(d, 'case', ...f.parts); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.body); }
  writeJson(path.join(d, 'job.json'), { solver: s[engine], cores: s.cores, hours: s.hours });
  const r = { id, model, name: String(name || '').replace(/[^\p{L}\p{N} _.,()-]/gu, '').slice(0, 80).trim() || model, engine, machine: 'this computer', solver: SOLVER[engine],
    files: files.length, bytes: zip.length, state: 'queued', step: 'waiting its turn', submitted: now(), started: null, finished: null, error: null, progress: null, folder: d };
  writeJson(path.join(d, 'run.json'), r);
  note(d, 'received ' + files.length + ' files (' + zip.length + ' bytes) for ' + model);
  fs.writeFileSync(path.join(d, 'beat'), '');
  try { start(d); } catch (e) { update(d, { state: 'failed', error: 'could not start: ' + e.message, finished: now() }); throw e; }
  return { ok: true, id, run: r };
}

// ---------------------------------------------------------------------------------- status

const LIVE = new Set(['queued', 'running']);
// The run's process touches `beat` while it lives. After a restart of the computer nothing does.
function alive(d) { try { return Date.now() - fs.statSync(path.join(d, 'beat')).mtimeMs < STALE; } catch (e) { return false; } }

function tail(f, bytes) {
  try {
    const fd = fs.openSync(f, 'r');
    try { const n = fs.fstatSync(fd).size, k = Math.min(n, bytes), b = Buffer.alloc(k); fs.readSync(fd, b, 0, k, n - k); return b.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch (e) { return ''; }
}
const lastMatch = (text, rx) => { let m, x = null; while ((m = rx.exec(text))) x = m[1]; return x; };
const logsOf = (c) => { try { return fs.readdirSync(c).filter(n => n.startsWith('log.')).map(n => [n, fs.statSync(path.join(c, n)).mtimeMs]).sort((a, b) => a[1] - b[1]).map(x => x[0]); } catch (e) { return []; } };

const STEPS = { blockMesh: 'making the grid', snappyHexMesh: 'building the mesh', subsetMesh: 'cutting the mesh', setFields: 'filling the water', foamRun: 'running the flow', foamPostProcess: 'writing the cell positions' };
// Which step of the Allrun it is on, and the solver's time against the case's endTime.
function openfoamProgress(c) {
  const logs = logsOf(c); if (!logs.length) return {};
  const name = logs[logs.length - 1].slice(4), label = STEPS[name] || name;
  let steps = []; try { steps = [...fs.readFileSync(path.join(c, 'Allrun'), 'utf8').matchAll(/^(?:step|runApplication)\s+(\w+)/gm)].map(m => m[1]); } catch (e) {}
  const i = steps.indexOf(name), k = steps.indexOf('foamRun');
  if (i < 0 || k < 0) return { step: label, progress: null };
  const step = 'step ' + (i + 1) + ' of ' + steps.length + ', ' + label;
  if (i !== k) return { step, progress: i < k ? 0 : 1 };
  let end = null; try { const m = /^\s*endTime\s+([0-9.eE+-]+)\s*;/m.exec(fs.readFileSync(path.join(c, 'system', 'controlDict'), 'utf8')); end = m && Number(m[1]); } catch (e) {}
  const t = lastMatch(tail(path.join(c, 'log.foamRun'), 65536), /^Time = ([0-9.eE+-]+)/gm);
  return { step, progress: t != null && end ? Math.min(1, Number(t) / end) : 0 };
}
function describe(d) {
  const r = readJson(path.join(d, 'run.json')); if (!r) return null;
  const c = path.join(d, 'case');
  r.folder = d;                                 // where it is now, if the runs folder was moved
  if (r.state === 'running' && r.step !== 'making result.json') {
    if (r.engine === 'openfoam') Object.assign(r, openfoamProgress(c));
    else { const p = lastMatch(tail(path.join(c, 'xbeach.log'), 65536), /Simulation\s+([0-9]+(?:\.[0-9]+)?)\s*percent complete/g); r.progress = p == null ? null : Number(p) / 100; }
  }
  // Said here and not written down: a computer that slept looks the same for a few seconds.
  if (LIVE.has(r.state) && !alive(d)) { r.error = r.state === 'queued' ? 'the run never started' : 'the run stopped without finishing (was the computer restarted?)'; r.state = 'failed'; r.finished = r.finished || r.started || r.submitted; r.lost = true; }
  if (flumeDone(r)) r.result = true;
  r.now = now();
  return r;
}
// Flume runs from before the page could show their result have none written. It is made when it is asked for.
const flumeDone = (r) => !!r && r.model === 'flume' && r.state === 'done';
function runDir(folder, id) {
  if (!ID.test(id || '')) throw new Error('not a run id: ' + id);
  const d = path.join(folder, id);
  if (!has(d, 'run.json')) throw new Error('no such run: ' + id);
  return d;
}
function ids(folder) { try { return fs.readdirSync(folder).filter(n => ID.test(n)); } catch (e) { return []; } }
function status(folder, want, limit) {
  const list = want && want.length ? want.map(i => runDir(folder, i)) : ids(folder).sort().reverse().slice(0, limit || 30).map(i => path.join(folder, i));
  const runs = list.map(describe).filter(Boolean);
  if (!want || !want.length) runs.sort((a, b) => b.submitted - a.submitted);
  return { ok: true, runs, folder };
}
function log(folder, id, lines) {
  const d = runDir(folder, id), c = path.join(d, 'case'), r = readJson(path.join(d, 'run.json')) || {}, n = lines || 40;
  const logs = logsOf(c), f = r.engine === 'openfoam' && logs.length ? path.join(c, logs[logs.length - 1]) : has(c, 'xbeach.log') ? path.join(c, 'xbeach.log') : path.join(d, 'runner.log');
  return { ok: true, id, file: path.basename(f), lines: tail(f, 200 * n).split(/\r?\n/).slice(-n), runner: tail(path.join(d, 'runner.log'), 4000).split('\n').slice(-20) };
}
function result(folder, id) {
  const f = path.join(runDir(folder, id), 'case', 'result.json');
  if (!fs.existsSync(f) && flumeDone(readJson(path.join(folder, id, 'run.json')))) require('./results').flume(path.dirname(f));
  if (!fs.existsSync(f)) throw new Error('this run has no result.json');
  const x = readJson(f); if (!x) throw new Error('result.json could not be read');
  return { ok: true, id, result: x };
}
function cancel(folder, id) {
  const d = runDir(folder, id), r = readJson(path.join(d, 'run.json'));
  if (!LIVE.has(r.state)) return { ok: true, run: r };
  fs.writeFileSync(path.join(d, 'cancel'), '');
  note(d, 'stop asked');
  if (!alive(d)) return { ok: true, run: update(d, { state: 'cancelled', step: 'cancelled', finished: now() }) };
  return { ok: true, run: r };
}

// The run's own process: this file, with Electron's program standing in for Node.
function start(d) {
  const p = spawn(process.execPath, [__filename, 'worker', d], { detached: true, stdio: 'ignore', windowsHide: true, cwd: d,
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }) });
  p.on('error', (e) => { try { update(d, { state: 'failed', error: 'could not start: ' + e.message, finished: now() }); } catch (x) {} });
  p.unref();
}

// ---------------------------------------------------------------------------------- the run

class Stopped extends Error {}
const pause = (ms) => new Promise(r => setTimeout(r, ms));

// The solver and everything it started. On Windows a tree is stopped by its first process.
async function stopTree(p, done) {
  if (WIN) { spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); await Promise.race([done, pause(10000)]); return; }
  try { process.kill(-p.pid, 'SIGTERM'); } catch (e) {}
  await Promise.race([done, pause(15000)]);
  try { process.kill(-p.pid, 'SIGKILL'); } catch (e) {}
}
// Run a program with its output in a file, watching for a stop or the time limit.
async function run(d, cmd, args, opt, outFile, until, what) {
  const fd = fs.openSync(outFile, 'a');
  let p; const o = { code: null, error: null };
  p = spawn(cmd, args, Object.assign({ stdio: ['ignore', fd, fd], windowsHide: true, detached: !WIN }, opt));
  const done = new Promise(r => { p.on('error', (e) => { o.error = e; r(); }); p.on('close', (code, sig) => { o.code = code == null ? 'signal ' + sig : code; r(); }); });
  let ended = false; done.then(() => { ended = true; });
  try {
    while (!ended) {
      await Promise.race([done, pause(1000)]);
      if (ended) break;
      if (has(d, 'cancel')) { await stopTree(p, done); throw new Stopped(); }
      if (Date.now() > until) { await stopTree(p, done); throw new Error(what + ' ran past the time limit in Settings'); }
    }
  } finally { fs.closeSync(fd); }
  if (o.error) throw new Error(what + ' could not be started: ' + o.error.message);
  return o.code;
}

// OpenFOAM on several cores. The page's Allrun calls the solver once: foamRun, or with openfoam.com
// simpleFoam (river) or interFoam (flume). This stands in front of it on the
// PATH: it splits the case, runs the real one on every part, and joins the parts again.
const SPLIT = `#!/bin/sh
real=$(PATH=$SEDIMENT_PATH command -v "\${0##*/}")
{ cat > system/decomposeParDict <<END
FoamFile { format ascii; class dictionary; object decomposeParDict; }
numberOfSubdomains $SEDIMENT_CORES;
method scotch;
END
decomposePar -force; } > split.out 2>&1 || { echo "the case could not be split, see split.out"; exit 1; }
mpirun -np "$SEDIMENT_CORES" "$real" "$@" -parallel || exit 1
reconstructPar -newTimes > join.out 2>&1 || { echo "the parts could not be joined, see join.out"; exit 1; }
rm -rf processor[0-9]*
`;
// The file that sets OpenFOAM up in a shell: in the install's folder, or inside OpenFOAM.app on a Mac.
function openfoamRc(p) {
  const inApp = path.join(p, 'Contents', 'Resources', 'etc', 'bashrc');
  return fs.existsSync(inApp) ? inApp : path.join(p, 'etc', 'bashrc');
}
async function runOpenfoam(d, job, until) {
  const c = path.join(d, 'case'), cores = Math.max(1, Math.round(job.cores) || 1), rc = openfoamRc(job.solver);
  if (!fs.existsSync(rc)) throw new Error('OpenFOAM is not at ' + job.solver + ' any more. Choose it again in Settings.');
  const env = Object.assign({}, process.env, { SEDIMENT_CORES: String(cores), SEDIMENT_BIN: '',
    OMPI_MCA_rmaps_base_oversubscribe: '1', PRTE_MCA_rmaps_default_mapping_policy: ':oversubscribe' });
  for (const k of Object.keys(env)) if (/^(WM_|FOAM_|ELECTRON_RUN_AS_NODE$)/.test(k)) delete env[k];
  if (cores > 1) { const bin = path.join(d, 'bin'); fs.mkdirSync(bin, { recursive: true }); for (const name of ['foamRun', 'simpleFoam', 'interFoam']) fs.writeFileSync(path.join(bin, name), SPLIT, { mode: 0o755 }); env.SEDIMENT_BIN = bin; }
  const script = `. "$1" ParaView_TYPE=none >/dev/null 2>&1; export SEDIMENT_PATH="$PATH"; [ -n "$SEDIMENT_BIN" ] && PATH="$SEDIMENT_BIN:$PATH"; cd "$2" || exit 1
case "$WM_PROJECT_VERSION" in v[0-9]*) grep -q WM_PROJECT_VERSION Allrun || { echo "This case was exported before it could run with OpenFOAM from openfoam.com. Send it again from its page."; exit 1; };; esac
exec sh ./Allrun`;
  note(d, 'Allrun with ' + job.solver + ', the flow on ' + cores + (cores > 1 ? ' cores' : ' core'));
  const out = path.join(d, 'allrun.out'), code = await run(d, 'bash', ['-c', script, 'bash', rc, c], { cwd: c, env }, out, until, 'OpenFOAM');
  if (code !== 0) throw new Error('OpenFOAM stopped (exit ' + code + '): ' + tail(out, 2000).trim().split('\n').slice(-3).join(' / ').slice(-400));
}
async function runXbeach(d, job, until) {
  const c = path.join(d, 'case');
  if (!fs.existsSync(job.solver)) throw new Error('XBeach is not at ' + job.solver + ' any more. Choose it again in Settings.');
  note(d, 'XBeach with ' + job.solver);
  update(d, { step: 'running XBeach' });
  // a gfortran build keeps its output back when it goes to a file, and then no progress shows: write it at once
  const env = Object.assign({}, process.env, { GFORTRAN_UNBUFFERED_PRECONNECTED: '1' }); delete env.ELECTRON_RUN_AS_NODE;
  const code = await run(d, job.solver, [], { cwd: c, env }, path.join(c, 'xbeach.log'), until, 'XBeach');
  const text = tail(path.join(c, 'xbeach.log'), 20000);
  if (code !== 0) throw new Error('XBeach stopped (exit ' + code + '): ' + text.trim().split(/\r?\n/).slice(-3).map(s => s.trim()).join(' / ').slice(-400));
  if (!/End of program xbeach/i.test(text)) throw new Error('XBeach stopped before the end of the run. See the log.');
  if (!has(c, 'zb.dat')) throw new Error('XBeach wrote no bed (zb.dat). See the log.');
}

async function worker(d) {
  const folder = path.dirname(d), id = path.basename(d), beat = () => { try { fs.writeFileSync(path.join(d, 'beat'), String(process.pid)); } catch (e) {} };
  beat(); const timer = setInterval(beat, BEAT);
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) {}     // and so is everything it starts
  try {
    const me = update(d, { pid: process.pid }), job = readJson(path.join(d, 'job.json'));
    const before = () => ids(folder).some(i => {
      if (i === id) return false;
      const e = path.join(folder, i), r = readJson(path.join(e, 'run.json'));
      return r && r.engine === me.engine && LIVE.has(r.state) && (r.submitted < me.submitted || (r.submitted === me.submitted && i < id)) && alive(e);
    });
    for (;;) {
      if (has(d, 'cancel')) throw new Stopped();
      if (!before()) break;
      await pause(2000);
    }
    update(d, { state: 'running', step: 'starting', started: now() });
    note(d, 'started');
    const until = Date.now() + job.hours * 3600e3;
    if (me.engine === 'openfoam') await runOpenfoam(d, job, until); else await runXbeach(d, job, until);
    update(d, { step: 'making result.json' });
    const res = await require('./results').make(me.model, path.join(d, 'case'));
    note(d, res ? 'result.json made' : 'no result to open for the ' + me.model);
    update(d, { state: 'done', step: 'finished', progress: 1, finished: now(), result: !!res });
    note(d, 'done');
  } catch (e) {
    const s = e instanceof Stopped;
    try { update(d, s ? { state: 'cancelled', step: 'cancelled', finished: now() } : { state: 'failed', error: String(e && e.message || e).slice(0, 500), finished: now() }); note(d, s ? 'cancelled' : 'failed: ' + (e && e.message || e)); } catch (x) {}
  }
  clearInterval(timer);
}

module.exports = { submit, status, log, result, cancel, start, unzip, openfoamRc };
if (require.main === module && process.argv[2] === 'worker') worker(process.argv[3]).then(() => process.exit(0));
