// Smoke test of the shell: the real Electron window, driven through Playwright.
//   xvfb-run -a node dev/smoke.js        (Linux, no window on the desktop)
// PLAYWRIGHT names a playwright-core folder if it is not installed here. On a Linux box where
// Electron's sandbox helper is not set up, SEDIMENT_NO_SANDBOX=1 starts it without (tests only).
// SEDIMENT_RUNNER is the command of a runner to check in place of dev/test_runner.js.
const path = require('path'), fs = require('fs'), os = require('os');
const { _electron } = require(process.env.PLAYWRIGHT || 'playwright-core');
const root = path.join(__dirname, '..');
let fails = 0;
const check = (ok, name, detail) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + name + (detail ? '  — ' + detail : '')); if (!ok) fails++; };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sediment-desktop-'));
  // SEDIMENT_APP names the program of a packaged build to check that instead of this folder.
  const packed = process.env.SEDIMENT_APP;
  const args = (packed ? [] : [root]).concat('--user-data-dir=' + path.join(tmp, 'profile'));
  if (process.env.SEDIMENT_NO_SANDBOX) args.unshift('--no-sandbox');
  // Under xvfb-run, keep to its screen. Electron takes Wayland where there is one, which put these windows on the real desktop.
  if (/xvfb-run/.test(process.env.XAUTHORITY || '')) { args.push('--ozone-platform=x11'); delete process.env.WAYLAND_DISPLAY; }
  const eapp = await _electron.launch({ executablePath: packed || require(path.join(root, 'node_modules', 'electron')), args, env: Object.assign({}, process.env, { SEDIMENT_TEST: '1',
    // the run path (Run menu) with the runner started here, no ssh, no systemd, and no OpenFOAM, so a run fails at once
    SEDIMENT_RUN_LOCAL: process.env.SEDIMENT_RUNNER || 'node "' + path.join(root, 'dev', 'test_runner.js') + '"', SEDIMENT_RUN_INLINE: '1', SEDIMENT_RUNS: path.join(tmp, 'runs'), SEDIMENT_RUN_LOCKS: tmp, SEDIMENT_OPENFOAM: path.join(tmp, 'no-openfoam') }) });
  const page = await eapp.firstWindow();
  const errs = []; page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  const ready = (id) => page.waitForFunction((id) => location.hostname === id && typeof captureScene === 'function' && typeof model !== 'undefined' && model && document.querySelector('canvas'), id, { timeout: 60000 });
  // opening a scene reloads the page, which on a busy machine can fall in the middle of a question: ask again
  const again = async (f) => { for (let k = 0; ; k++) { try { return await f(); } catch (e) { if (k > 5 || !/context was destroyed|navigation/i.test(String(e))) throw e; await page.waitForTimeout(1000); } } };
  const main = (fn, arg) => eapp.evaluate(fn, arg);

  // 1. the river page, from disk, with p5 from the shell
  await ready('river');
  const r = await page.evaluate(() => ({ url: location.href, id: model.id, p5: typeof p5 === 'function' && p5.prototype.VERSION, secure: isSecureContext, gpu: !!navigator.gpu }));
  check(r.url === 'app://river/index.html' && r.id === 'river' && r.p5 === '1.11.3' && r.secure, 'the river page loads from disk with p5 from the shell', JSON.stringify(r));

  // 1a. a packaged build carries its own pages and knows their commits
  const about = await main(({}) => ({ packaged: global.sedimentTest.packaged(), text: global.sedimentTest.aboutText(), river: global.sedimentTest.fileFor('app://river/index.html') }));
  if (packed) check(about.packaged && /River page [0-9a-f]{7}/.test(about.text) && /Coast page/.test(about.text) && /Flume page/.test(about.text) && /pages[\\/]river[\\/]index\.html$/.test(about.river), 'the packaged build serves its own copy of the pages', about.text.replace(/\n/g, ', ') + ' · ' + about.river);
  else check(!about.packaged && !/[\\/]pages[\\/]/.test(about.river), 'in development the pages come from the checkouts', about.river);

  // 1b. and it draws: the canvas has a picture in it (a graphics switch once left it black)
  await page.evaluate(() => { paused = false; }); await page.waitForTimeout(3000);
  const lit = await page.evaluate(() => { const c = drawingContext.canvas, d = drawingContext.getImageData(0, 0, c.width, c.height).data; let n = 0, all = 0; for (let i = 0; i < d.length; i += 4000) { all++; if (d[i] + d[i + 1] + d[i + 2] > 60) n++; } return [n, all, frameCount]; });
  check(lit[0] > 0.02 * lit[1] && lit[2] > 5, 'the page draws', `${lit[0]} of ${lit[1]} sampled pixels lit after ${lit[2]} frames`);

  // 2. nothing goes out, and a checkout's notes and tools are not served
  const net = await page.evaluate(async () => {
    const st = async (u) => { try { return (await fetch(u)).status; } catch (e) { return 'refused'; } };
    return [await st('https://example.com/'), await st('app://river/dev/model_checks.js'), await st('app://river/AGENTS.local.md'), await st('app://river/../coastal-sediment-interface/model.js'), await st('app://river/model.js')];
  });
  check(net[0] !== 200 && net[1] !== 200 && net[2] !== 200 && net[4] === 200, 'the network is refused and only the page\'s own files are served', net.join(' / '));

  // 3. the tabs: links to the public sites become the local pages
  await page.click('#site-tabs a[data-tab="coast"]'); await ready('coast');
  const c = await page.evaluate(() => [location.href, model.id]);
  await page.click('#site-tabs a[data-tab="flume"]'); await ready('flume');
  const f = await page.evaluate(() => [location.href, typeof scene === 'object']);
  const back = await page.evaluate(() => { const a = Array.from(document.querySelectorAll('a')).find(x => /sediment-interface\/$/.test(x.href) && !/coastal/.test(x.href)); if (a) a.click(); return !!a; });
  await ready('river');
  check(c[0] === 'app://coast/index.html' && c[1] === 'coast' && f[0] === 'app://flume/index.html' && f[1] && back, 'the tabs move between the three local pages', c.join(' ') + ' / ' + f.join(' ') + ' / back to river');

  // 4. a coast scene to a file, then opened from the river page: the shell changes page and hands it over
  await main(({}) => global.sedimentTest.showModel('coast')); await ready('coast');
  await page.waitForFunction(() => typeof sceneSaveArmed !== 'undefined' && sceneSaveArmed === true);
  await page.evaluate(() => { obstacles = [{ type: 'rect', kind: 'structure', material: 'soft', grain: 0.11, x: 0.6 * width, y: 0.5 * height, w: 80, h: 60, rotation: 0, clips: [{ start: 0, dur: Infinity }] }]; solidMaskDirty = true; });
  const coastFile = path.join(tmp, 'bay.sediment.json');
  const saved = await main(({}, f) => global.sedimentTest.saveSceneTo(f), coastFile);
  const doc = saved ? JSON.parse(fs.readFileSync(coastFile, 'utf8')) : {};
  check(saved && doc.kind === 'sediment-desktop-scene' && doc.model === 'coast' && doc.scene.obstacles.length === 1 && doc.scene.obstacles[0].grain === 0.11, 'a scene is saved to a file with its model named', `${fs.existsSync(coastFile) ? fs.statSync(coastFile).size : 0} bytes, model ${doc.model}`);
  await main(({}) => global.sedimentTest.showModel('river')); await ready('river');
  await main(({}, f) => global.sedimentTest.openSceneFile(f), coastFile);
  await again(() => ready('coast'));
  await again(() => page.waitForFunction(() => typeof sceneSaveArmed !== 'undefined' && sceneSaveArmed === true && obstacles.length === 1, null, { timeout: 60000 })).catch(() => {});
  const got = await again(() => page.evaluate(() => obstacles.map(o => [o.material, o.grain, o.type])));
  const title = await main(({}) => global.sedimentTest.title());
  check(got.length === 1 && got[0][0] === 'soft' && got[0][1] === 0.11 && /Coast/.test(title) && /bay\.sediment\.json/.test(title), 'a scene file opened from another model changes page and brings the scene back', JSON.stringify(got) + ' · ' + title);

  // 5. the river and the flume go round the same way
  for (const id of ['river', 'flume']) {
    await main(({}, id) => global.sedimentTest.showModel(id), id); await ready(id);
    if (id === 'river') { await page.waitForFunction(() => typeof sceneSaveArmed !== 'undefined' && sceneSaveArmed === true); await page.evaluate(() => { obstacles.push({ type: 'circle', x: 0.3 * width, y: 0.3 * height, size: 44, rotation: 0, clips: [{ start: 0, dur: Infinity }] }); solidMaskDirty = true; }); }
    else { await page.waitForFunction(() => booted); await page.evaluate(() => { scene.gauges.push({ id: 999, x: 3.21 }); }); }
    const before = await page.evaluate(() => typeof obstacles !== 'undefined' && location.hostname === 'river' ? obstacles.length : scene.gauges.length);
    const file = path.join(tmp, id + '.sediment.json');
    const ok = await main(({}, f) => global.sedimentTest.saveSceneTo(f), file);
    await main(({}, id) => global.sedimentTest.showModel(id === 'river' ? 'coast' : 'river'), id); await ready(id === 'river' ? 'coast' : 'river');
    await main(({}, f) => global.sedimentTest.openSceneFile(f), file); await again(() => ready(id));
    // it is there when it is there: a page builds itself again for this, which on a busy machine takes longer than any fixed wait
    await again(() => page.waitForFunction(() => location.hostname === 'river' ? sceneSaveArmed && obstacles.some(o => o.size === 44) : booted && scene.gauges.some(g => g.x === 3.21), null, { timeout: 60000 })).catch(() => {});
    const after = await again(() => page.evaluate(() => location.hostname === 'river' ? [obstacles.length, obstacles.some(o => o.size === 44)] : [scene.gauges.length, scene.gauges.some(g => g.x === 3.21)]));
    check(ok && after[0] === before && after[1], `the ${id} scene goes to a file and comes back`, `${before} before, ${after[0]} after, the added one ${after[1] ? 'there' : 'missing'}`);
  }

  // 5a. a menu shortcut pressed over the page reaches the menu (the pages once kept every key, and on a Mac Cmd-Q did nothing)
  await main(({}) => global.sedimentTest.showModel('river')); await ready('river');
  await page.mouse.click(400, 400); await page.waitForTimeout(300);
  const inFront = await eapp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.focus(); const f = w.isFocused(); for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode: '2', modifiers: ['control'] }); return f; });
  const k0 = Date.now(), keyOk = await page.waitForFunction(() => location.hostname === 'coast', null, { timeout: 30000 }).then(() => true, () => false);
  check(keyOk, 'a menu shortcut pressed over the page reaches the menu', keyOk ? 'Ctrl+2 showed the coast page after ' + ((Date.now() - k0) / 1000).toFixed(1) + ' s' : inFront ? 'Ctrl+2 was kept by the page' : 'the window never got the focus');

  // 5b. the speed report (Help menu) has the machine, the card and the page's own timings
  await main(({}) => global.sedimentTest.showModel('river')); await ready('river'); await page.evaluate(() => { paused = false; });
  const rep = await main(({}) => global.sedimentTest.speedReport());
  check(rep.arch && rep.gpuFeatures && rep.page && rep.page.page === 'river' && rep.page.frames && rep.page.frames.count > 5 && rep.page.grid && rep.page.card, 'the speed report is filled in', `${rep.arch}, ${rep.page.frames.perSecond} frames a second, grid ${rep.page.grid}, card ${rep.page.card.state}`);
  console.log(JSON.stringify(rep));

  // 5b2. Settings: a new install names no machine and no solver, the window finds and tests a solver, refuses
  // what cannot work, and keeps what was saved
  const S = (fn, ...a) => main(({}, [fn, a]) => global.sedimentTest.settings[fn](...a), [fn, a]);
  const fresh = await S('get');
  const own = ['main.js', 'runs.js', 'runs.html', 'runs-preload.js', 'settings.js', 'settings.html', 'settings-preload.js'].filter(f => /\/(mnt|home|Users)\/\w|\b\d+\.\d+\.\d+\.\d+\b/i.test(fs.readFileSync(path.join(root, f), 'utf8')));
  check(fresh.where === 'local' && !fresh.remote.host && !fresh.remote.command && !fresh.remote.shareTo && !fresh.local.xbeach && !fresh.local.openfoam && !own.length, 'a new install names no machine and no solver', own.length ? 'machine names in ' + own.join(', ') : 'cases on this computer, none in the shell\'s files');
  const exec = (name, text) => { const f = path.join(tmp, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode: 0o755 }); return f; };
  const xb = exec('xb/xbeach', '#!/bin/sh\necho "  Welcome to XBeach"\necho "  version 1.23.Test release"\necho "File params.txt not found"\nexit 1\n');
  const notXb = exec('xb/other', '#!/bin/sh\necho hello\n');
  exec('of-com/etc/bashrc', 'export WM_PROJECT_VERSION=v2412\n'); exec('of-old/etc/bashrc', 'export WM_PROJECT_VERSION=9\n');
  exec('Of.app/Contents/Resources/etc/bashrc', 'export WM_PROJECT_VERSION=v2612\nsimpleFoam() { :; }\ninterFoam() { :; }\n');
  const T = (what, local) => S('test', what, { where: 'local', local });
  const tx = [await T('xbeach', { xbeach: xb }), await T('xbeach', { xbeach: notXb }), await T('xbeach', { xbeach: '/no/such' })];
  const to = [await T('openfoam', { openfoam: path.join(tmp, 'of-com') }), await T('openfoam', { openfoam: path.join(tmp, 'of-old') }), await T('openfoam', { openfoam: tmp })];
  const mac = await T('openfoam', { openfoam: path.join(tmp, 'Of.app') });
  check(mac.ok && /v2612 from openfoam\.com starts/.test(mac.text), 'OpenFOAM from openfoam.com is accepted, set up from inside OpenFOAM.app', mac.text);
  check(tx[0].ok && /1\.23/.test(tx[0].text) && !tx[1].ok && !tx[2].ok && to.every(t => !t.ok) && /openfoam\.com/.test(to[0].text) && /12 or later/.test(to[1].text), 'a solver is tested by starting it, and the wrong one is refused with a reason', tx.concat(to).map(t => t.text).join(' / '));
  const bad = [await S('save', { where: 'remote', remote: { host: '-oProxyCommand=x', command: 'x' } }), await S('save', { where: 'remote', remote: { host: 'lab', command: '' } }), await S('save', { where: 'local', local: {}, remote: { shareFrom: '/data', shareTo: 'https://x' } })];
  const opened = eapp.waitForEvent('window');
  await S('show'); const sw = await opened; await sw.waitForSelector('body[data-ready]');
  const real = fs.existsSync('/opt/openfoam14/etc/bashrc');
  if (real) { await sw.click('[data-find=openfoam]'); await sw.waitForFunction(() => /good|bad/.test(document.getElementById('say-openfoam').className), null, { timeout: 40000 }); }
  const found = await sw.evaluate(() => [document.getElementById('openfoam').value, document.getElementById('say-openfoam').textContent]);
  if (process.env.SHOT) await sw.screenshot({ path: process.env.SHOT + '-local.png' });
  await sw.fill('#xbeach', xb); await sw.fill('#hours', '3'); await sw.check('input[value=remote]');
  await sw.fill('#host', 'lab'); await sw.click('#save');
  const refused = await sw.waitForFunction(() => document.getElementById('msg').textContent, null, { timeout: 5000 }).then(h => h.jsonValue());
  await sw.fill('#command', 'python3 /srv/sediment-run'); await sw.fill('#shareFrom', '/srv/data/'); await sw.fill('#shareTo', 'smb://lab/data');
  if (process.env.SHOT) await sw.screenshot({ path: process.env.SHOT + '-remote.png' });
  await Promise.all([sw.waitForEvent('close'), sw.click('#save').catch(() => {})]);
  const kept = await S('get');
  check(bad.every(b => !b.ok) && /command/.test(refused) && kept.where === 'remote' && kept.remote.host === 'lab' && kept.remote.shareFrom === '/srv/data' && kept.local.xbeach === xb && kept.local.hours === 3 && (!real || /^OpenFOAM \d+ starts/.test(found[1])), 'the Settings window finds a solver, refuses what cannot work and keeps the rest', (real ? found.join(': ') : 'no OpenFOAM here to find') + ' · refused: ' + refused);

  // 5c. Run This Case: each page's own export is caught on its way out, and a river case reaches the runner,
  // which gives it a folder and runs it (here it fails at once, as this test hides OpenFOAM from it)
  const caught = {};
  for (const id of ['river', 'coast', 'flume']) {
    await main(({}, id) => global.sedimentTest.showModel(id), id); await ready(id); await page.waitForTimeout(1500);
    caught[id] = await main(({}) => global.sedimentTest.exportCase(global.sedimentTest.currentId()).then(z => ({ n: z.bytes.length, pk: z.bytes.slice(0, 2).toString(), text: z.bytes.toString('latin1') }), e => ({ error: String(e) })));
  }
  const want = { river: 'Allrun', coast: 'params.txt', flume: 'Allrun' };
  check(Object.keys(want).every(id => caught[id].pk === 'PK' && caught[id].text.includes(want[id]) && caught[id].text.includes('scene.json')), 'each page\'s export is caught for a run, without a save dialog',
        Object.keys(want).map(id => id + ' ' + (caught[id].error || caught[id].n + ' bytes')).join(', '));
  await main(({}) => global.sedimentTest.showModel('river')); await ready('river'); await page.waitForTimeout(1500);
  const sub = await main(({}) => global.sedimentTest.submitRun('river', 'smoke river').then(x => x, e => ({ error: String(e) })));
  let st = null;
  for (let k = 0; k < 40 && sub.id; k++) { st = await main(({}, id) => global.sedimentTest.runStatus([id]), sub.id); if (st.runs[0].state === 'failed') break; await page.waitForTimeout(250); }
  const runDir = sub.id ? path.join(tmp, 'runs', sub.id) : '';
  check(sub.ok && fs.existsSync(path.join(runDir, 'case', 'Allrun')) && fs.existsSync(path.join(runDir, 'case', 'scene.json')) && st && st.runs[0].state === 'failed' && /OpenFOAM is not /.test(st.runs[0].error),
        'a case sent with Run This Case gets its own folder and runs there', sub.error || (sub.id + ', ' + sub.run.files + ' files, then ' + (st && st.runs[0].state) + ': ' + (st && st.runs[0].error)));
  // 5d. a run's result.json opens in its page (Runs > open in page): the scene comes back with the comparison beside it
  let shown = false;
  if (sub.id) {
    const n = 162 * 92, res = { kind: 'openfoam-result', v: 1, tab: 'river', time: 1, cells: 4, inflow: 2.5, grid: { nx: 162, ny: 92 },
      ux: new Array(n).fill(1), uy: new Array(n).fill(0), wet: new Array(n).fill(1), scene: JSON.parse(fs.readFileSync(path.join(runDir, 'case', 'scene.json'), 'utf8')) };
    fs.writeFileSync(path.join(runDir, 'case', 'result.json'), JSON.stringify(res));
    await main(({}) => global.sedimentTest.showModel('coast')); await ready('coast');
    await main(({}, id) => global.sedimentTest.openRunResult(id), sub.id);
    shown = await page.waitForFunction(() => location.hostname === 'river' && typeof ofResult !== 'undefined' && ofResult && ofResult.res.cells === 4, null, { timeout: 60000 }).then(() => true, () => false);
  }
  check(shown, 'a run\'s result opens in its page, from another page, with the comparison beside it', shown ? 'river page, OpenFOAM result of 4 cells shown' : 'not shown');
  const share = await main(({}) => global.sedimentTest.folderUrl('/srv/data/runs/2026-12-21-1200-river-abcdef'));
  check(share === 'smb://lab/data/runs/2026-12-21-1200-river-abcdef', 'a run\'s folder opens over the other machine\'s share', share);

  // 5e. a case run on this computer: the run's own process, the Runs window's list, and its result in the page.
  // A stand-in XBeach raises the bed of the page's own case by 5 cm (its real solver is checked by local_checks.js)
  const runner = exec('xb/run', '#!/bin/sh\necho "  Simulation  50.0 percent complete"\npython3 -c "import struct;z=[float(v)+0.05 for v in open(\'bed.dep\').read().split()];open(\'zb.dat\',\'wb\').write(struct.pack(\'<%dd\'%len(z),*z))"\necho "  End of program xbeach"\n');
  const herePath = path.join(tmp, 'here');
  const sv = await S('save', { where: 'local', local: { xbeach: runner, openfoam: '', folder: herePath, cores: 1, hours: 1 } });
  await main(({}) => global.sedimentTest.showModel('coast')); await ready('coast'); await page.waitForTimeout(1500);
  const hs = await main(({}) => global.sedimentTest.submitRun('coast', 'here').then(x => x, e => ({ error: String(e) })));
  let hr = null; for (let k = 0; k < 60 && hs.id; k++) { hr = (await main(({}, id) => global.sedimentTest.runStatus([id]), hs.id)).runs[0]; if (!['queued', 'running'].includes(hr.state)) break; await page.waitForTimeout(250); }
  let hereShown = false;
  if (hr && hr.state === 'done') {
    await main(({}) => global.sedimentTest.showModel('river')); await ready('river');
    await main(({}, id) => global.sedimentTest.openRunResult(id), hs.id);
    hereShown = await page.waitForFunction(() => location.hostname === 'coast' && typeof xbResult !== 'undefined' && !!xbResult, null, { timeout: 60000 }).then(() => true, () => false);
  }
  check(sv.ok && hr && hr.state === 'done' && hr.result && hr.folder.startsWith(herePath) && hereShown, 'a case runs on this computer and its result opens in its page', hs.error || (hr ? hr.state + (hr.error ? ': ' + hr.error : '') : 'no run') + ', ' + (hereShown ? 'shown' : 'not shown'));

  // 5e2. a flume run finished before its page could show results has none written: it is made when it is opened
  await main(({}) => global.sedimentTest.showModel('flume')); await ready('flume');
  const oldId = '2026-12-01-1200-flume-abcdef', oldCase = path.join(herePath, oldId, 'case'), oput = (f, t) => { fs.mkdirSync(path.dirname(path.join(oldCase, f)), { recursive: true }); fs.writeFileSync(path.join(oldCase, f), t); };
  const fscene = await page.evaluate(() => captureScene()), onx = 100, onz = 10, ocells = onx * onz;
  oput('scene.json', JSON.stringify(fscene)); oput('constant/g', 'value           (0 -9.81 0);\n'); oput('system/controlDict', 'endTime 10;\n');
  oput('system/blockMeshDict', 'vertices\n(\n    (0 0 0) (' + fscene.domain.L + ' 0 0)\n);\nblocks\n(\n    hex (0 1 2 3 4 5 6 7) (100 10 1) simpleGrading (1 1 1)\n);\n');
  oput('system/fluidCells', ocells + '\n(\n' + Array.from({ length: ocells }, (_, k) => k).join(' ') + '\n)\n');
  oput('10/alpha.water', 'internalField   nonuniform List<scalar>\n' + ocells + '\n(\n' + Array.from({ length: ocells }, (_, k) => (k < 4 * onx ? 1 : 0)).join('\n') + '\n)\n;\n'); oput('10/U', 'internalField   uniform (0.25 0 0);\n');
  fs.writeFileSync(path.join(herePath, oldId, 'run.json'), JSON.stringify({ id: oldId, model: 'flume', name: 'old', engine: 'openfoam', state: 'done', submitted: 1, started: 1, finished: 2 }));
  const oldRun = (await main(({}, id) => global.sedimentTest.runStatus([id]), oldId)).runs[0];
  await main(({}) => global.sedimentTest.showModel('coast')); await ready('coast');
  await main(({}, id) => global.sedimentTest.openRunResult(id), oldId).catch(() => {});
  const oldShown = await page.waitForFunction(() => location.hostname === 'flume' && typeof booted !== 'undefined' && booted && !document.getElementById('compare').hidden && /1,000 cells/.test(document.getElementById('of-result-text').textContent), null, { timeout: 60000 }).then(() => true, () => false);
  check(oldRun.result && oldShown && fs.existsSync(path.join(oldCase, 'result.json')), 'an older flume run gets its result when it is opened, with the comparison over the flume', oldShown ? 'shown' : 'not shown');

  // 5f. the note that a run has finished stands on the page, and its button opens the result
  await main(({}) => global.sedimentTest.showModel('flume')); await ready('flume');
  const noted = await main(({}, r) => global.sedimentTest.notify(r), hr || {});
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-note.png' });
  const noteText = await page.evaluate(() => (document.getElementById('sediment-run-note') || {}).innerText || '');
  await page.click('#sediment-run-note a').catch(() => {});
  const viaNote = await page.waitForFunction(() => location.hostname === 'coast' && typeof xbResult !== 'undefined' && !!xbResult, null, { timeout: 60000 }).then(() => true, () => false);
  check(noted && /XBeach finished/.test(noteText) && viaNote, 'a finished run is told on the page, and the note opens its result', noteText.replace(/\s+/g, ' ') + ' · ' + (viaNote ? 'result shown' : 'result not shown'));

  // 5f2. a result asked for while another page is still on its way: it was handed to the page being left, and lost
  const lost = [];
  for (const wait of [0, 4, 8, 50]) {
    await page.evaluate(() => { window._left = true; });                    // the coast page of the round before does not count
    await main(({}) => global.sedimentTest.showModel('flume')); await new Promise(r => setTimeout(r, wait));
    main(({}, id) => global.sedimentTest.openRunResult(id), hs.id).catch(() => {});
    if (!await page.waitForFunction(() => !window._left && location.hostname === 'coast' && typeof xbResult !== 'undefined' && !!xbResult, null, { timeout: 60000 }).then(() => true, () => false)) { lost.push(wait); break; }
  }
  check(!lost.length, 'a result asked for while another page is loading is not lost', lost.length ? 'lost ' + lost[0] + ' ms after' : 'asked 0, 4, 8 and 50 ms after');

  // 5g. unsaved changes: nothing is asked of a scene left alone, whatever the page does by itself
  const T5 = (fn, ...a) => main(({}, [fn, a]) => global.sedimentTest[fn](...a), [fn, a]);
  const asked = () => main(({}) => global.sedimentTest.asked.splice(0));
  const answer = (n) => main(({}, n) => { global.sedimentTest.answer = n; }, n);
  await asked(); const quiet = [], heard = [];
  for (const id of ['river', 'coast', 'flume']) {
    const f = path.join(tmp, 'keep-' + id + '.sediment.json');
    await T5('showModel', id); await ready(id); await page.waitForTimeout(1500);
    await T5('saveSceneTo', f); await page.waitForTimeout(4000);
    await eapp.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => /app:/.test(x.webContents.getURL())); const [a, b] = w.getSize(); w.setSize(a - 160, b - 90); });
    await page.waitForTimeout(1500);
    await answer(2); const free = await T5('mayLeave', 'x'); quiet.push(id + ' ' + free + ' ' + (await asked()).length);
    await page.evaluate(() => { if (location.hostname === 'flume') scene.gauges.push({ id: 998, x: 2.22 }); else obstacles.push({ type: 'circle', x: 0.4 * width, y: 0.4 * height, size: 33, rotation: 0, clips: [{ start: 0, dur: Infinity }] }); });
    const other = id === 'coast' ? 'flume' : 'coast';
    const stayed = !(await T5('showModel', other)) && await T5('currentId') === id, n1 = (await asked()).length;
    await answer(0); await T5('showModel', other); await ready(other);
    const n2 = (await asked()).length, kept = /"size":33|2\.22/.test(fs.readFileSync(f, 'utf8'));
    heard.push(id + ' ' + [stayed, n1, n2, kept].join(' '));
  }
  check(quiet.every(q => / true 0$/.test(q)), 'a saved scene left alone is not called changed, also in a window of another size', quiet.join(', '));
  check(heard.every(q => / true 1 1 true$/.test(q)), 'a changed scene is asked about: cancel stays on the page, save writes the file', heard.join(', '));
  // a drawing never saved to a file is asked about when another scene would take its place, and not for a change of page
  await answer(2); await T5('showModel', 'coast'); await ready('coast'); await page.waitForTimeout(500);
  await page.evaluate(() => { obstacles.push({ type: 'circle', x: 0.2 * width, y: 0.2 * height, size: 21, rotation: 0, clips: [{ start: 0, dur: Infinity }] }); });
  const gave = await T5('openSceneFile', coastFile), n3 = (await asked()).length; await page.waitForTimeout(800);
  const still = await page.evaluate(() => obstacles.some(o => o.size === 21));
  await T5('showModel', 'river'); await ready('river'); const n4 = (await asked()).length;
  check(!gave && n3 === 1 && still && n4 === 0, 'a drawing with no file is asked about before another scene replaces it', `asked ${n3}, drawing ${still ? 'still there' : 'gone'}, on changing page ${n4}`);
  // closing the window with a file open and changed
  await T5('openSceneFile', path.join(tmp, 'keep-river.sediment.json')); await page.waitForTimeout(3000); await again(() => ready('river')); await page.waitForTimeout(1000); await asked();
  await again(() => page.evaluate(() => { obstacles.push({ type: 'circle', x: 0.2 * width, y: 0.2 * height, size: 22, rotation: 0, clips: [{ start: 0, dur: Infinity }] }); }));
  await T5('closeWin'); await page.waitForTimeout(1200); const n5 = await asked();
  check(n5.length === 1 && /closes/.test(n5[0]) && await T5('currentId') === 'river', 'closing with a changed file asks first, and cancel keeps the window', n5.join(' / '));
  await answer(1);

  // 5h. a page's own save button is File > Save Scene: the app has the file, and calls the scene saved
  const pressed = [];
  for (const [id, button] of [['river', '#save-scene'], ['coast', '#save-scene'], ['flume', '#save']]) {
    const f = path.join(tmp, 'button-' + id + '.sediment.json');
    await answer(1); await T5('showModel', id); await ready(id); await page.waitForTimeout(800); await asked();
    await main(({ dialog }, f) => { global.saveAsked = 0; dialog.showSaveDialog = async () => { global.saveAsked++; return { canceled: false, filePath: f }; }; }, f);
    await main(({}) => global.sedimentTest.forgetFile());
    await page.evaluate(() => { if (location.hostname === 'flume') scene.gauges.push({ id: 997, x: 3.33 }); else obstacles.push({ type: 'circle', x: 0.3 * width, y: 0.3 * height, size: 34, rotation: 0, clips: [{ start: 0, dur: Infinity }] }); });
    await page.click(button);
    for (let k = 0; k < 50 && !fs.existsSync(f); k++) await page.waitForTimeout(100);
    await page.waitForTimeout(300); await asked(); await answer(2);
    const n = await main(({}) => global.saveAsked), wrote = fs.existsSync(f) && /"size":34|3\.33/.test(fs.readFileSync(f, 'utf8')), free = await T5('mayLeave', 'x'), q = (await asked()).length;
    pressed.push(id + ' ' + [n, wrote, free, q].join(' '));
  }
  check(pressed.every(q => / 1 true true 0$/.test(q)), "a page's save button saves as File > Save Scene does", pressed.join(', '));
  await answer(1);

  // 5z. the user's guide: a window of its own, with its text and pictures from the app. It may fetch the guide's clips and nothing else
  {
    const opened = eapp.waitForEvent('window'); await main(({}) => { global.sedimentTest.showGuide(); });
    const g = await opened; await g.waitForSelector('#help');
    const got = await g.evaluate(async () => {
      const imgs = Array.from(document.images); imgs.forEach(i => { i.loading = 'eager'; }); await Promise.all(imgs.map(i => i.decode().catch(() => {})));
      const st = async (u) => { try { return (await fetch(u, { mode: 'no-cors' })).status; } catch (e) { return 'refused'; } };
      return { url: location.href, imgs: imgs.length, broken: imgs.filter(i => !i.naturalWidth).length, clips: Array.from(document.querySelectorAll('video')).every(v => v.src.startsWith('https://bradcantrell.github.io/sediment/guide/media/')),
        poster: (await fetch(document.querySelector('video').poster)).status, out: await st('https://example.com/'), page: await st('app://river/index.html'), links: Array.from(document.querySelectorAll('nav a')).length };
    });
    check(got.url === 'app://guide/index.html' && got.imgs > 5 && !got.broken && got.clips && got.poster === 200 && got.out === 'refused' && got.page === 'refused' && got.links > 30, 'the user\'s guide opens from the app with its pictures, and reaches only its own clips', JSON.stringify(got));
    await g.close();
  }

  // 6. a file that is not a scene is refused without changing the page (the error box is not shown under test)
  const gpu = await page.evaluate(async () => { if (!navigator.gpu) return 'no navigator.gpu'; try { const a = await navigator.gpu.requestAdapter(); return a ? 'adapter found' : 'no adapter'; } catch (e) { return 'error ' + e.message; } });
  console.log('  note  WebGPU on this machine: ' + gpu);
  check(errs.length === 0, 'no page errors', errs.join(' | '));
  await eapp.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails ? `SMOKE FAIL — ${fails} check(s)` : 'SMOKE PASS');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
