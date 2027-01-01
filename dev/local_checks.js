// Checks of the runner for this computer (local.js) and the result maker (results.js), without the window.
//   node dev/local_checks.js [quick|xbeach|openfoam|split|flume ...]      no argument: all that can run here
// quick needs no solver. xbeach needs XBEACH=<program> and COAST=<an exported coast case folder>.
// openfoam and split (the flow on two cores) need RIVER=<an exported river case folder> and OpenFOAM in
// OPENFOAM (default /opt/openfoam14). They run a coarse copy of the case for a few iterations.
// flume needs FLUME=<an exported flume case folder> and runs it as it is, so export a short one with few cells.
// Each part keeps to its own temporary folder, so parts can run side by side. Python makes the ZIPs.
const fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const local = require(process.env.LOCAL_JS || '../local.js');     // LOCAL_JS: the one inside a packaged app.asar
const WIN = process.platform === 'win32', PY = WIN ? 'python' : 'python3';
const OPENFOAM = process.env.OPENFOAM || '/opt/openfoam14';
const can = { quick: true, xbeach: !!(process.env.XBEACH && process.env.COAST), openfoam: !!process.env.RIVER && fs.existsSync(OPENFOAM), split: !!process.env.RIVER && fs.existsSync(OPENFOAM), flume: !!process.env.FLUME && fs.existsSync(OPENFOAM) };
const parts = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(can).filter(k => can[k]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sediment-local-'));
let fails = 0;
const check = (ok, name, detail) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : '')); if (!ok) fails++; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const put = (f, t, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t, { mode: mode || 0o644 }); return f; };
let zips = 0;
function zip(files) {                       // { name: text } or a folder
  const out = path.join(tmp, 'z' + (++zips) + '.zip');
  const py = 'import sys,json,zipfile,os\nz=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED)\na=json.load(sys.stdin)\nfor k,v in a.items(): z.writestr(k,v)\nz.close()';
  execFileSync(PY, ['-c', py, out], { input: JSON.stringify(files) });
  return fs.readFileSync(out);
}
const readCase = (dir, keep) => { const o = {}; const walk = (r) => { for (const e of fs.readdirSync(path.join(dir, r), { withFileTypes: true })) { const p = r ? r + '/' + e.name : e.name; if (!keep(p)) continue; if (e.isDirectory()) walk(p); else o[p] = fs.readFileSync(path.join(dir, p), 'latin1'); } }; walk(''); return o; };
const S = (o) => Object.assign({ xbeach: '', openfoam: '', folder: path.join(tmp, 'runs'), cores: 1, hours: 1 }, o);
const threw = (f) => { try { f(); return ''; } catch (e) { return e.message; } };
async function until(folder, id, states, secs) { let r; for (const t = Date.now(); Date.now() - t < secs * 1000;) { r = local.status(folder, [id]).runs[0]; if (states.includes(r.state)) break; await sleep(200); } return r; }
// every number and word of the two results, except the time they were made
function sameResult(dir) {
  const f = path.join(dir, 'result.json'), a = JSON.parse(fs.readFileSync(f, 'utf8'));
  execFileSync(PY, ['make_result.py'], { cwd: dir });
  const b = JSON.parse(fs.readFileSync(f, 'utf8')); let n = 0, worst = 0, other = '';
  const walk = (x, y, p) => { if (typeof x === 'number' && typeof y === 'number') { n++; worst = Math.max(worst, Math.abs(x - y)); } else if (x && y && typeof x === 'object' && typeof y === 'object') for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { if (k !== 'made') walk(x[k], y[k], p + '.' + k); } else if (x !== y) other = other || p; };
  walk(a, b, ''); return { ok: worst <= 1.01e-4 && !other && n > 0, text: n + ' numbers, largest difference ' + worst + (other ? ', differs at ' + other : ''), res: a };
}

async function quick() {
  // the ZIP: names that would leave the case folder, damage, and the flume's top folder
  const evil = [zip({ '../x': 'a' }), zip({ 'a/../../x': 'a' }), zip({ 'C:/x': 'a' })].map(z => threw(() => local.unzip(z)));
  const good = zip({ 'flume-case/Allrun': 'hello '.repeat(200), 'flume-case/0/U': 'u' }), bad = Buffer.from(good); bad[60] ^= 0xff;
  const u = local.unzip(good);
  check(evil.every(m => /outside/.test(m)) && threw(() => local.unzip(bad)) && /not a ZIP/.test(threw(() => local.unzip(Buffer.from('hello')))) && u.length === 2 && u[0].parts.join('/') === 'Allrun', 'a ZIP is unpacked into its folder and nowhere else, and a damaged one is refused', evil[0]);
  const s = S(), start = local.start;
  check(/No XBeach/.test(threw(() => local.submit(s, 'coast', 'x', zip({ 'params.txt': '' }), start))) && /space/.test(threw(() => local.submit(S({ openfoam: OPENFOAM, folder: path.join(tmp, 'a b') }), 'river', 'x', zip({ Allrun: '' }), start))) && /no params/.test(threw(() => local.submit(S({ xbeach: 'x' }), 'coast', 'x', zip({ y: '' }), start))), 'a case that cannot run is refused before anything is written', String(fs.existsSync(s.folder)) + ' runs folder');
  if (WIN) return console.log('  note  the stand-in solver is a shell script: the rest of quick is for Linux and the Mac');

  // a stand-in XBeach: writes a bed, says how far it is, waits as long as its case says
  const xb = put(path.join(tmp, 'xb', 'xbeach'), '#!/bin/sh\n. ./how\necho $$ > pid\necho "  Simulation  42.0 percent complete"\nsleep $WAIT & wait\n[ "$FAIL" ] && { echo "computational time implodes"; exit $FAIL; }\n' + PY + ' -c "import struct;open(\'zb.dat\',\'wb\').write(struct.pack(\'<12d\',*range(12)))"\n[ "$SHORT" ] || echo "  End of program xbeach"\n', 0o755);
  const kase = (how) => zip({ 'params.txt': 'nx = 2\nny = 1\ndx = 5\ndy = 10\ntstop = 3600\nmorfac = 10\n', 'bed.dep': '1 2 3 4 5 6', 'scene.json': '{"tab":"coast"}', how });
  const x = S({ xbeach: xb }), F = x.folder, go = (how, o) => local.submit(Object.assign({}, x, o), 'coast', 'a <b> ünï', kase(how), start).id;
  const a = go('WAIT=2'), b = go('WAIT=0'), c = go('WAIT=0');
  const ra = await until(F, a, ['running'], 10); await sleep(1500);
  const mid = local.status(F, [a, b, c]).runs;
  local.cancel(F, c);
  const da = await until(F, a, ['done', 'failed'], 15), db = await until(F, b, ['done', 'failed'], 15), dc = await until(F, c, ['cancelled', 'done'], 15);
  check(ra.state === 'running' && mid[0].progress === 0.42 && mid[1].state === 'queued' && da.state === 'done' && db.state === 'done' && db.started >= da.finished - 0.01, 'runs of one solver take turns, and say how far they are', mid.map(r => r.state).join(', ') + ' then ' + da.state + ', ' + db.state);
  check(dc.state === 'cancelled' && !dc.started, 'a waiting run can be stopped', dc.state);
  const res = local.result(F, a).result;
  check(da.result === true && res.kind === 'xbeach-result' && res.outputs === 2 && res.zb.join() === '6,7,8,9,10,11' && res.H === null && da.name === 'a b ünï', 'a finished run has its result', JSON.stringify(res).slice(0, 90));
  // stop, time limit, failure, a run cut short, and one whose process is gone: side by side, each in its own runs folder
  const own = (n, how, o) => { const f = path.join(tmp, 'r-' + n); return { f, id: local.submit(Object.assign({}, x, { folder: f }, o), 'coast', n, kase(how), start).id }; };
  const k = own('stop', 'WAIT=60'), l = own('late', 'WAIT=60', { hours: 1 / 3600 }), m = own('fail', 'WAIT=0 FAIL=3'), h = own('short', 'WAIT=0 SHORT=1'), g = own('gone', 'WAIT=60');
  await until(k.f, k.id, ['running'], 10); await until(g.f, g.id, ['running'], 10); await sleep(1200);
  const pid = Number(fs.readFileSync(path.join(k.f, k.id, 'case', 'pid'), 'utf8'));
  local.cancel(k.f, k.id);
  const gr = local.status(g.f, [g.id]).runs[0]; process.kill(gr.pid, 'SIGKILL'); process.kill(-Number(fs.readFileSync(path.join(g.f, g.id, 'case', 'pid'), 'utf8')), 'SIGKILL');
  const old = new Date(Date.now() - 120e3); await sleep(300); fs.utimesSync(path.join(g.f, g.id, 'beat'), old, old);
  const [rk, rl, rm, rh] = await Promise.all([[k, 20], [l, 20], [m, 20], [h, 20]].map(([q, t]) => until(q.f, q.id, ['done', 'failed', 'cancelled'], t))), rg = local.status(g.f, [g.id]).runs[0];
  const dead = threw(() => process.kill(pid, 0));
  check(rk.state === 'cancelled' && /ESRCH/.test(dead), 'stopping a run stops its solver', rk.state + ', process ' + (dead ? 'gone' : 'still there'));
  check(rl.state === 'failed' && /time limit/.test(rl.error), 'a run past the time limit is stopped', rl.error);
  check(rm.state === 'failed' && /exit 3/.test(rm.error) && /implodes/.test(rm.error) && rh.state === 'failed' && /before the end/.test(rh.error), 'a solver that fails or stops short is a failed run, with its own words', rm.error + ' / ' + rh.error);
  check(rg.state === 'failed' && /restarted/.test(rg.error), 'a run whose process is gone is not shown as running', rg.error);
}

async function xbeach() {
  const inputs = new Set(['params.txt', 'bed.dep', 'ne_layer.dep', 'jonswap.txt', 'scene.json', 'make_result.py', 'waves.txt']);
  const files = readCase(process.env.COAST, p => inputs.has(p));
  const stop = process.env.TSTOP || '1800'; files['params.txt'] = files['params.txt'].replace(/^(tstop\s*=\s*).*$/m, '$1' + stop).replace(/^(tintg\s*=\s*).*$/m, '$1300');
  const s = S({ xbeach: process.env.XBEACH }), id = local.submit(s, 'coast', 'real xbeach', zip(files), local.start).id;
  let seen = 0, r; const t = Date.now();
  do { await sleep(300); r = local.status(s.folder, [id]).runs[0]; if (r.progress > 0 && r.progress < 1) seen++; } while (['queued', 'running'].includes(r.state) && Date.now() - t < 300e3);
  const same = r.state === 'done' ? sameResult(path.join(r.folder, 'case')) : { ok: false, text: r.error };
  check(r.state === 'done' && seen > 1 && same.ok, 'XBeach runs here, and its result is what make_result.py makes', Math.round((Date.now() - t) / 1000) + ' s, ' + same.text);
  if (same.res) { const dz = same.res.zb.map((z, k) => z - same.res.zb0[k]); console.log('  note  the bed moved between ' + Math.min(...dz).toFixed(3) + ' and ' + Math.max(...dz).toFixed(3) + ' m'); }
  // the same case made long, then stopped: XBeach itself has to be gone, not only the run's process
  files['params.txt'] = files['params.txt'].replace(/^(tstop\s*=\s*).*$/m, '$1360000');
  const id2 = local.submit(s, 'coast', 'stopped', zip(files), local.start).id, c2 = path.join(s.folder, id2, 'case');
  for (let k = 0; k < 100 && !(local.status(s.folder, [id2]).runs[0].progress > 0); k++) await sleep(200);
  local.cancel(s.folder, id2); const r2 = await until(s.folder, id2, ['cancelled', 'done', 'failed'], 25);
  const size = () => fs.statSync(path.join(c2, 'xbeach.log')).size, s1 = size(); await sleep(3000); const s2 = size();
  let free = true; try { fs.renameSync(c2, c2 + '-moved'); } catch (e) { free = false; }       // Windows refuses while a program works in it
  check(r2.state === 'cancelled' && s1 === s2 && free, 'stopping a run stops XBeach', r2.state + ', its log ' + (s1 === s2 ? 'at rest' : 'still growing') + (free ? '' : ', its folder still in use'));
  if (process.env.KEEP) fs.cpSync(path.join(r.folder, 'case', 'result.json'), process.env.KEEP);
}

// the river case on a quarter of its cells each way, for a few iterations
function coarse() {
  const files = readCase(process.env.RIVER, p => !/^(constant\/polyMesh|log\.|[1-9]|processor|result|0\/(cell|point)Level)/.test(p));
  files['system/blockMeshDict'] = files['system/blockMeshDict'].replace(/(hex\s*\([^)]*\)\s*\()\s*(\d+)\s+(\d+)\s+(\d+)/g, (m, h, a, b, c) => h + [a, b, c].map(n => Math.max(4, Math.round(n / 4))).join(' '));
  files['system/controlDict'] = files['system/controlDict'].replace(/^(endTime\s+)[^;]+/m, '$140').replace(/^(writeInterval\s+)[^;]+/m, '$120');
  return zip(files);
}
async function river(cores) {
  const s = S({ openfoam: OPENFOAM, cores, folder: path.join(tmp, 'of' + cores) }), t = Date.now(), id = local.submit(s, 'river', 'coarse river', coarse(), local.start).id;
  const steps = new Set(); let r;
  do { await sleep(300); r = local.status(s.folder, [id]).runs[0]; steps.add(r.step); } while (['queued', 'running'].includes(r.state) && Date.now() - t < 400e3);
  const c = path.join(s.folder, id, 'case'), same = r.state === 'done' ? sameResult(c) : { ok: false, text: r.error };
  check(r.state === 'done' && same.ok && [...steps].some(x => /running the flow/.test(x)) && !fs.readdirSync(c).some(n => /^processor/.test(n)), 'OpenFOAM runs the river here on ' + cores + (cores > 1 ? ' cores' : ' core'), Math.round((Date.now() - t) / 1000) + ' s, ' + (same.res ? same.res.cells + ' cells, ' : '') + same.text);
  if (process.env.KEEP && same.res) fs.writeFileSync(process.env.KEEP + '-' + cores + '.json', JSON.stringify(same.res));
  if (r.state !== 'done') console.log(local.log(s.folder, id, 25).lines.join('\n'));
}

// the flume on two cores, and its result
async function flume() {
  const files = readCase(process.env.FLUME, p => !/^(constant\/polyMesh|log\.|[1-9]|0\.|processor|postProcessing|result)/.test(p));
  const s = S({ openfoam: OPENFOAM, cores: 2, folder: path.join(tmp, 'fl') }), t = Date.now(), id = local.submit(s, 'flume', 'short flume', zip(files), local.start).id, r = await until(s.folder, id, ['done', 'failed'], 400);
  const c = path.join(s.folder, id, 'case'), same = r.state === 'done' ? sameResult(c) : { ok: false, text: r.error };
  check(r.state === 'done' && r.result && same.ok && same.res.saves === 0 && same.res.surface, 'OpenFOAM runs the flume here on 2 cores, averaged every step', Math.round((Date.now() - t) / 1000) + ' s, ' + same.text);
  // a run from before results: none written, no averages kept
  if (r.state !== 'done') return console.log(local.log(s.folder, id, 25).lines.join('\n'));
  fs.rmSync(path.join(c, 'result.json')); const f = path.join(s.folder, id, 'run.json'), run = JSON.parse(fs.readFileSync(f, 'utf8')); run.result = false; fs.writeFileSync(f, JSON.stringify(run));
  for (const e of fs.readdirSync(c)) if (/^[0-9.]+$/.test(e)) for (const n of fs.readdirSync(path.join(c, e))) if (/Mean/.test(n)) fs.rmSync(path.join(c, e, n));
  const listed = local.status(s.folder, [id]).runs[0].result, res = local.result(s.folder, id).result;
  check(listed && res.saves > 1 && same.res.cells === res.cells, 'an older flume run gets its result when it is asked for', res.saves + ' moments');
}

(async () => {
  for (const p of parts) { if (!can[p]) { check(false, p + ' cannot run here', 'see the top of this file'); continue; } await { quick, xbeach, openfoam: () => river(1), split: () => river(2), flume }[p](); }
  if (!process.env.LEAVE) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); else console.log('  note  left in ' + tmp);
  console.log(fails ? 'LOCAL FAIL — ' + fails + ' check(s)' : 'LOCAL PASS');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
