// A finished case turned into the result.json its page opens, without Python.
//
// Each page's export carries a make_result.py that does this for someone running the case by hand.
// This is the same sum in the shell, since most Windows machines have no Python. The two have to
// agree: dev/local_checks.js runs both on the same output and compares every number.

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
const scene = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8')); } catch (e) { return null; } };
const write = (dir, res) => { const f = path.join(dir, 'result.json'); fs.writeFileSync(f + '.part', JSON.stringify(res)); fs.renameSync(f + '.part', f); return res; };

// The coast: the last bed and wave height XBeach wrote, with the bed it started from.
function xbeach(dir) {
  const params = fs.readFileSync(path.join(dir, 'params.txt'), 'utf8');
  const param = (name) => { const m = new RegExp('^[ \\t]*' + name + '[ \\t]*=[ \\t]*([^\\s%]+)', 'm').exec(params); return m ? Number(m[1]) : null; };
  const nx = param('nx'), ny = param('ny'), n = (nx + 1) * (ny + 1);
  if (!(nx > 0 && ny > 0)) throw new Error('params.txt has no grid in it');
  const last = (name) => {
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) return [0, null];
    const count = Math.floor(fs.statSync(f).size / (8 * n));
    if (!count) return [0, null];
    const b = Buffer.alloc(8 * n), fd = fs.openSync(f, 'r');
    try { fs.readSync(fd, b, 0, 8 * n, (count - 1) * 8 * n); } finally { fs.closeSync(fd); }
    return [count, Array.from({ length: n }, (_, k) => r4(b.readDoubleLE(8 * k)))];
  };
  const [outputs, zb] = last('zb.dat');
  if (!zb) throw new Error('XBeach wrote no bed (zb.dat)');
  const zb0 = fs.readFileSync(path.join(dir, 'bed.dep'), 'utf8').trim().split(/\s+/).map(v => r4(Number(v)));
  if (zb0.length !== n) throw new Error('bed.dep does not have (nx+1) x (ny+1) values');
  const tstop = param('tstop'), morfac = param('morfac') || 1;
  return write(dir, { kind: 'xbeach-result', v: 1, tab: 'coast', solver: 'XBeach', made: stamp(), nx, ny, dx: param('dx'), dy: param('dy'),
    tstop, morfac, morphDays: tstop * morfac / 86400, outputs, zb0, zb, H: last('H.dat')[1], scene: scene(dir) });
}

// The values of the internalField of an OpenFOAM field written as text, a line at a time: a case can
// have millions of cells, so no field is ever held whole.
async function* field(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  let at = 0;                                   // 0 looking for the field, 1 its count, 2 its bracket, 3 its values
  try {
    for await (const line of rl) {
      if (at === 3) {
        if (line.charCodeAt(0) === 41) return;  // )
        yield line;
      } else if (at === 0) {
        if (!line.startsWith('internalField')) continue;
        if (!line.includes('nonuniform')) throw new Error(path.basename(file) + ' is uniform: is this a solved case?');
        at = 1;
      } else at++;
    }
  } finally { rl.close(); }
  throw new Error(path.basename(file) + ' ends before its field does');
}
const vec = (line) => line.replace(/[()]/g, '').trim().split(/\s+/).map(Number);

// The river: OpenFOAM's flow averaged over the depth onto the grid of the page. The size of the domain
// and of the grid are the page's to say, so they are read from the case's make_result.py.
async function river(dir) {
  const py = fs.readFileSync(path.join(dir, 'make_result.py'), 'utf8');
  const a = /^W, H = ([0-9.]+), ([0-9.]+)/m.exec(py), b = /^GX, GY = (\d+), (\d+)/m.exec(py);
  if (!a || !b) throw new Error('make_result.py does not say how large the domain is');
  const W = Number(a[1]), H = Number(a[2]), GX = Number(b[1]), GY = Number(b[2]), n = GX * GY;
  const times = fs.readdirSync(dir).filter(d => /^[0-9]+(\.[0-9]+)?(e[+-]?[0-9]+)?$/.test(d) && Number(d) > 0 && fs.existsSync(path.join(dir, d, 'U')));
  if (!times.length) throw new Error('the solver wrote no solution');
  const t = times.reduce((x, y) => (Number(y) > Number(x) ? y : x));
  for (const f of ['C', 'Vc']) if (!fs.existsSync(path.join(dir, t, f))) throw new Error(t + '/' + f + ' is missing');
  const su = new Float64Array(n), sv = new Float64Array(n), sw = new Float64Array(n);
  const C = field(path.join(dir, t, 'C')), V = field(path.join(dir, t, 'Vc')), U = field(path.join(dir, t, 'U'));
  let cells = 0;
  for (;;) {
    const [c, v, u] = [await C.next(), await V.next(), await U.next()];
    if (c.done || v.done || u.done) { if (!(c.done && v.done && u.done)) throw new Error('C, Vc and U do not have the same number of cells'); break; }
    const p = vec(c.value), vol = Number(v.value), q = vec(u.value);
    const i = Math.min(GX - 1, Math.max(0, Math.trunc(p[0] / W * GX))), j = Math.min(GY - 1, Math.max(0, Math.trunc((1 - p[1] / H) * GY))), k = j * GX + i;
    su[k] += vol * q[0]; sv[k] -= vol * q[1]; sw[k] += vol;        // y runs down on the page
    cells++;
  }
  let inflow = 0;                               // the fastest fixed velocity on the edges of the domain
  for (const m of fs.readFileSync(path.join(dir, '0', 'U'), 'utf8').matchAll(/type\s+fixedValue;\s*value\s+uniform\s+\(([^)]*)\)/g)) inflow = Math.max(inflow, Math.hypot(...m[1].trim().split(/\s+/).map(Number)));
  const mean = (s) => Array.from(s, (x, k) => (sw[k] > 0 ? r4(x / sw[k]) : 0));
  return write(dir, { kind: 'openfoam-result', v: 1, tab: 'river', solver: 'OpenFOAM', made: stamp(), time: Number(t), cells,
    domain: { w: W, h: H }, grid: { nx: GX, ny: GY }, inflow: r4(inflow), ux: mean(su), uy: mean(sv), wet: Array.from(sw, w => (w > 0 ? 1 : 0)), scene: scene(dir) });
}

// The flume: OpenFOAM's water, its velocity and its surface, on the cells of the page. A case exported before
// the averaging was in it has only the moments it saved, and those are averaged instead.
function flume(dir) {
  const at = (...p) => path.join(dir, ...p), text = (...p) => fs.readFileSync(at(...p), 'utf8'), has = (...p) => fs.existsSync(at(...p));
  const r5 = (x) => Math.round(x * 1e5) / 1e5;
  const mesh = text('system', 'blockMeshDict'), hex = /hex\s*\([^)]*\)\s*\((\d+)\s+(\d+)\s+1\)/.exec(mesh), len = /\(0 0 0\)\s*\(([0-9.e+-]+) 0 0\)/.exec(mesh);
  if (!hex || !len) throw new Error('system/blockMeshDict does not say how large the flume is');
  const NX = Number(hex[1]), NZ = Number(hex[2]), DX = Number(len[1]) / NX;
  const ids = text('system', 'fluidCells'), fluid = ids.slice(ids.lastIndexOf('\n(') + 2, ids.lastIndexOf(')')).trim().split(/\s+/).map(Number), n = fluid.length;
  const wave = has('constant', 'waveProperties'), up = /value\s*\(0 0 -/.test(text('constant', 'g')) ? 2 : 1;     // openfoam.com turns waves to z up
  const times = fs.readdirSync(dir).filter(d => /^[0-9]+(\.[0-9]+)?(e[+-]?[0-9]+)?$/.test(d) && Number(d) > 0 && has(d, 'U')).sort((a, b) => a - b);
  if (!times.length) throw new Error('OpenFOAM wrote no solution');
  const last = times[times.length - 1], m = /fieldAverage;[^}]*?(?:startTime|timeStart)\s+([0-9.eE+-]+)\s*;/.exec(text('system', 'controlDict')), start = m ? Number(m[1]) : Number(last) / 2;
  // the internalField of a field, binary or text, as one flat list
  const cells = (t, name, parts) => {
    const b = fs.readFileSync(at(t, name)), i = b.indexOf('internalField'), head = b.toString('latin1', i, b.indexOf('\n', i));
    if (i < 0) throw new Error(name + ' has no field in it');
    if (!head.includes('nonuniform')) { const v = head.split('uniform')[1].replace(/[();]/g, ' ').trim().split(/\s+/).map(Number); return Float64Array.from({ length: n * parts }, (_, k) => v[k % parts]); }
    const open = b.indexOf('(', i), count = Number(/(\d+)\s*$/.exec(b.toString('latin1', i, open))[1]);
    if (count !== n) throw new Error(name + ' has ' + count + ' cells, the case has ' + n);
    if (/format\s+binary/.test(b.toString('latin1', 0, i))) return new Float64Array(new Uint8Array(b.subarray(open + 1, open + 1 + 8 * n * parts)).buffer);
    return Float64Array.from(b.toString('latin1', open + 1, b.indexOf(';', open)).replace(/[()]/g, ' ').trim().split(/\s+/), Number);
  };
  let water = new Float64Array(n), s2 = new Float64Array(n), saves = 0; const qx = new Float64Array(n), qz = new Float64Array(n);
  const mean = ['alphaMean.water', 'alpha.waterMean'].find(f => has(last, f));
  if (mean && has(last, 'waterUMean') && has(last, 'waterSpeedSquaredMean')) {
    water = cells(last, mean, 1); s2 = cells(last, 'waterSpeedSquaredMean', 1);
    const q = cells(last, 'waterUMean', 3); for (let c = 0; c < n; c++) { qx[c] = q[3 * c]; qz[c] = q[3 * c + up]; }
  } else {
    const use = times.filter(t => Number(t) >= start - 1e-9); saves = use.length;
    for (const t of use) {
      const a = cells(t, 'alpha.water', 1), q = cells(t, 'U', 3);
      for (let c = 0; c < n; c++) { const w = a[c] / saves, x = q[3 * c], y = q[3 * c + 1], z = q[3 * c + 2]; water[c] += w; qx[c] += w * x; qz[c] += w * (up === 2 ? z : y); s2[c] += w * (x * x + y * y + z * z); }
    }
  }
  // the surface in each column: the water above the floor, with whatever solid stands in or under it
  const label = new Int32Array(NX * NZ).fill(-1), eta = []; fluid.forEach((f, c) => { label[f] = c; });
  for (let i = 0; i < NX; i++) {
    let top = -1, deep = 0, solid = 0;
    for (let k = 0; k < NZ; k++) { const c = label[i + NX * k]; if (c >= 0) { deep += Math.min(Math.max(water[c], 0), 1); if (water[c] >= 0.5) top = k; } }
    for (let k = 0; k <= top; k++) if (label[i + NX * k] < 0) solid++;
    eta.push(top >= 0 ? r5((deep + solid) * DX) : -1);
  }
  // maps of at most 480 by 160 blocks of cells
  const BX = Math.ceil(NX / 480), BZ = Math.ceil(NZ / 160), MX = Math.ceil(NX / BX), MZ = Math.ceil(NZ / BZ), N = MX * MZ;
  const count = new Float64Array(N), A = new Float64Array(N), X = new Float64Array(N), Z = new Float64Array(N), Q = new Float64Array(N);
  for (let c = 0; c < n; c++) { const b = Math.floor(fluid[c] % NX / BX) + MX * Math.floor(Math.floor(fluid[c] / NX) / BZ); count[b]++; A[b] += water[c]; X[b] += qx[c]; Z[b] += qz[c]; Q[b] += s2[c]; }
  const over = (v, root) => Array.from(v, (x, k) => (!count[k] || A[k] < 1e-3 * count[k] ? 0 : r4(root ? Math.sqrt(Math.max(x, 0) / A[k]) : x / A[k])));
  // the surface at the points along the flume over the same time, at most every fiftieth of a second
  let surface = null; const pp = at('postProcessing', 'surface');
  const runs = fs.existsSync(pp) ? fs.readdirSync(pp).filter(d => has('postProcessing', 'surface', d, 'height.dat')).sort((a, b) => a - b) : [];
  if (runs.length) {
    const x = [], t = [], h = [], every = Math.max(0.02, (Number(last) - start) / 600); let due = start;
    for (const line of text('postProcessing', 'surface', runs[runs.length - 1], 'height.dat').split('\n')) {
      if (line[0] === '#') { const p = /Location\s+\d+\s*:\s*(?:x = )?\(?\s*([0-9.eE+-]+)/.exec(line); if (p) x.push(r4(Number(p[1]))); continue; }
      const v = line.trim().split(/\s+/).map(Number); if (v.length < 3 || v[0] < due - 1e-9) continue;
      t.push(Math.round(v[0] * 1000) / 1000); h.push(v.filter((_, k) => k >= 2 && k % 2 === 0).map(r5));
      while (due <= v[0] + 1e-9) due += every;
    }
    if (t.length && h.every(a => a.length === x.length)) surface = { x, t, eta: h };
  }
  // the still water it started from: [from, to, level] along the flume
  const still = [...(has('system', 'setFieldsDict') ? text('system', 'setFieldsDict') : '').matchAll(/box\s*\((\S+) (\S+) \S+\)\s*\((\S+) (\S+) \S+\)/g)].map(b => [r4(Math.max(Number(b[1]), 0)), r4(Math.min(Number(b[3]), NX * DX)), r4(Number(b[4]))]);
  return write(dir, { kind: 'openfoam-result', v: 1, tab: 'flume', solver: 'OpenFOAM', made: stamp(), flow: wave ? 'wave' : 'river', time: Number(last), from: start, still, saves, cells: n,
    grid: { nx: NX, nz: NZ, dx: DX }, map: { nx: MX, nz: MZ, bx: BX, bz: BZ }, water: Array.from(A, (a, k) => (count[k] ? r4(a / count[k]) : -1)), ux: over(X), uz: over(Z), speed: over(Q, true), eta, surface, scene: scene(dir) });
}

// The result of a finished case, or null for a model that has none.
async function make(model, dir) {
  if (model === 'coast') return xbeach(dir);
  if (model === 'river') return river(dir);
  if (model === 'flume') return flume(dir);
  return null;
}
module.exports = { make, flume };
