const { app, utilityProcess } = require('electron');
const path = require('path');
app.disableHardwareAcceleration();
app.setPath('userData', path.join(__dirname, 'ud'));
app.whenReady().then(() => {
  const t0 = Date.now();
  const env = { PATH: '/usr/bin:/bin', HOME: path.join(__dirname, 'home'), LANG: 'C.UTF-8' };
  const run = (label, execArgv) => new Promise((res) => {
    const start = Date.now();
    const c = utilityProcess.fork(path.join(__dirname, 'worker.mjs'), [], { env, execArgv, stdio: 'pipe' });
    let err = ''; c.stderr?.on('data', d => err += d);
    c.on('message', m => { console.log('RESULT', label, JSON.stringify({ ...m, ms: Date.now() - start })); c.kill(); });
    c.on('exit', code => { if (err) console.log('STDERR', label, err.slice(0, 500)); console.log('EXIT', label, code); res(); });
    setTimeout(() => c.kill(), 15000);
  });
  (async () => { await run('plain', []); await run('permission', ['--permission', '--allow-fs-read=/tmp/pi-poc.qcHg9v']); app.quit(); })();
});
