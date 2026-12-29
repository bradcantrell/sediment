// Gather the three pages into pages/<id>/ for a packaged build.
//   node dev/collect_pages.js
// Each page is taken from the last commit of the checkout next to this folder (git archive), so
// work in progress, notes and untracked files never reach a build. Only what the shell serves is
// kept (the same rule as main.js), plus each page's LICENSE. pages/versions.json records the
// commit of each page.
const path = require('path'), fs = require('fs'), os = require('os');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const MODELS = [['river', 'sediment-interface'], ['coast', 'coastal-sediment-interface'], ['flume', 'flume-interface']];
const SERVED = new Set(['.html', '.js', '.css', '.json', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.ico', '.wasm', '.woff', '.woff2', '.ttf']);
const NOT_SERVED = new Set(['dev', 'research', 'node_modules', 'spike']);
const NOT_NEEDED = new Set(['package.json', 'package-lock.json']);   // served by extension, used by no page

const out = path.join(root, 'pages');
fs.rmSync(out, { recursive: true, force: true });
const versions = { shell: require(path.join(root, 'package.json')).version, built: new Date().toISOString(), pages: {} };
for (const [id, checkout] of MODELS) {
  const repo = path.join(root, '..', checkout);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { maxBuffer: 1 << 28 });
  const commit = git('rev-parse', 'HEAD').toString().trim();
  const dirty = git('status', '--porcelain', '--untracked-files=no').toString().trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sediment-pages-'));
  execFileSync('tar', ['-x', '-C', tmp], { input: git('archive', 'HEAD') });
  let n = 0, bytes = 0;
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(tmp, rel), { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) { if (!(rel === '' && NOT_SERVED.has(e.name))) walk(r); continue; }
      const keep = (SERVED.has(path.extname(e.name).toLowerCase()) && !(rel === '' && NOT_NEEDED.has(e.name))) || (rel === '' && e.name === 'LICENSE');
      if (!keep) continue;
      const to = path.join(out, id, r);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, fs.readFileSync(path.join(tmp, r)));
      n++; bytes += fs.statSync(to).size;
    }
  };
  walk('');
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!fs.existsSync(path.join(out, id, 'index.html'))) { console.error(id + ': no index.html in ' + repo); process.exit(1); }
  versions.pages[id] = { repo: checkout, commit };
  console.log(`${id}: ${checkout} ${commit.slice(0, 7)}, ${n} files, ${(bytes / 1024).toFixed(0)} KB` + (dirty ? '  (the checkout has uncommitted changes, which are not in the build)' : ''));
}
fs.writeFileSync(path.join(out, 'versions.json'), JSON.stringify(versions, null, 2) + '\n');
