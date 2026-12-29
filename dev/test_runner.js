#!/usr/bin/env node
// A stand-in for a runner on another machine, for dev/smoke.js: local.js behind the commands the shell sends
// over ssh. It also shows what a runner has to answer, for anyone who writes one for their own machine.
//   test_runner.js submit --model river|coast|flume [--name NAME] < case.zip
//   test_runner.js status [ID ...]
//   test_runner.js log|result|cancel ID
// Each answers with one line of JSON: { ok: true, ... } or { ok: false, error }.
// SEDIMENT_RUNS is the runs folder. SEDIMENT_OPENFOAM and SEDIMENT_XBEACH are the solvers.
const fs = require('fs'), path = require('path'), os = require('os');
const local = require('../local.js');
const [cmd, ...rest] = process.argv.slice(2);
const folder = process.env.SEDIMENT_RUNS || path.join(os.tmpdir(), 'sediment-test-runs');
const s = { folder, openfoam: process.env.SEDIMENT_OPENFOAM || '', xbeach: process.env.SEDIMENT_XBEACH || '', cores: 1, hours: 1 };
const option = (name) => { const k = rest.indexOf('--' + name); return k < 0 ? '' : rest[k + 1]; };
const answer = (o) => process.stdout.write(JSON.stringify(o) + '\n');
(async () => {
  if (cmd === 'submit') return local.submit(s, option('model'), option('name'), fs.readFileSync(0), local.start);
  if (cmd === 'status') return local.status(folder, rest.length ? rest : undefined);
  if (['log', 'result', 'cancel'].includes(cmd)) return local[cmd](folder, rest[0]);
  throw new Error('no such command: ' + cmd);
})().then(answer, (e) => { answer({ ok: false, error: e.message }); process.exitCode = 1; });
