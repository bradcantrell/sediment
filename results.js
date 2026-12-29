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

// The result of a finished case, or null for a model with no result to open (the flume, for now).
async function make(model, dir) {
  if (model === 'coast') return xbeach(dir);
  if (model === 'river') return river(dir);
  return null;
}
module.exports = { make };
