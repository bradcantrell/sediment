// Whether the scene on the page is saved anywhere but in the page.
//
// The pages keep their own scene between visits, so closing Sediment loses nothing. Two things can: a scene
// file that is open and older than the drawing, and opening another scene over a drawing that was never
// saved. So a mark is kept for each page (<userData>/saved.json): what its scene was when it was last saved
// to a file, opened from one, or sent with a run. A page with no mark yet is taken as saved.

const { app } = require('electron');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const file = () => path.join(app.getPath('userData'), 'saved.json');
let marks = null;
function read() {
  if (!marks) { try { marks = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch (e) {} if (!marks || typeof marks !== 'object') marks = {}; }
  return marks;
}

// What was drawn and set, without how it is looked at. The river and the coast stretch a scene with the
// window, so lengths are taken as shares of the canvas. An object's own size is left out, as it follows the canvas
// in its own way: sizeOf keeps it apart, to be compared only when the canvas is the same.
function drawn(text) {
  let s; try { s = JSON.parse(text); } catch (e) { return null; }
  if (!s) return null;
  const hash = (o) => crypto.createHash('sha1').update(JSON.stringify(o, (k, v) => (typeof v === 'number' ? Number(v.toPrecision(4)) : v))).digest('hex');
  if (s.app === 'flume-interface') return { what: hash([s.domain, s.bed, s.shapes, s.gauges, s.model]), size: '', canvas: '' };
  const W = s.width || 1, H = s.height || 1, share = (v, of) => (typeof v === 'number' ? Math.round(v / of * 1000) : v);
  const obs = (s.obstacles || []).map(o => [o.type, o.kind, o.material, o.grain, o.top, share(o.x, W), share(o.y, H), Math.round(o.rotation || 0), o.clips, (o.points || []).length]);
  const m = (s.view && s.view.model) || {};
  return { what: hash([obs, (s.bedPoints || []).length, (s.bedXSections || []).length, s.controls, m.terrain, m.site]),
           size: hash([(s.obstacles || []).map(o => [o.w, o.h, o.size, o.points]), s.bedPoints, s.bedXSections]), canvas: W + 'x' + H };
}
const same = (a, b) => a.what === b.what && (a.canvas !== b.canvas || a.size === b.size);

function mark(id, text) {
  const d = drawn(text); if (!d) return;
  read()[id] = d;
  try { fs.writeFileSync(file() + '.part', JSON.stringify(marks)); fs.renameSync(file() + '.part', file()); } catch (e) {}
}
function changed(id, text) {
  const d = drawn(text), m = read()[id];
  return !!(d && m && !same(d, m));
}
module.exports = { mark, changed, known: (id) => !!read()[id], drawn, same };
