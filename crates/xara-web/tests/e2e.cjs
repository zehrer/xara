// Two real browsers chat through one shared virtual sound card, each hearing its own echo too.
// Linux only. See README.md, "Tests", for the PulseAudio setup. Run: node crates/xara-web/tests/e2e.cjs
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const web = path.join(__dirname, '../web');
const server = http.createServer((q, r) => {
  const f = path.join(web, path.basename(q.url === '/xara/' ? 'index.html' : q.url));
  if (!fs.existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(fs.readFileSync(f));
});
const log = (p, t, ms) => p.waitForFunction(t => document.querySelector('#log').innerText.includes(t), t, { timeout: ms });
const nums = p => p.evaluate(() => ['state', 'sn', 'rate', 'lat', 'late', 'note'].map(i => i + '=' + document.getElementById(i).textContent).join(' | '));
async function open(name) {
  const b = await chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--mute-audio'], args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const p = await (await b.newContext({ permissions: ['microphone'] })).newPage();
  p.on('pageerror', e => { console.error(name, e.message); process.exitCode = 1; });
  await p.goto(`http://localhost:${server.address().port}/xara/`); // a sub-path, as on GitHub Pages
  return p;
}
async function send(from, to, text) { await from.fill('#text', text); await from.click('#sendB'); await log(to, text, 90000); console.log('delivered:', text); }

server.listen(0, async () => {
  try {
    const a = await open('A');
    await log(a, 'Verbunden mit', 30000); await send(a, a, 'Simulation äöü'); await log(a, 'Echo: Simulation äöü', 60000); console.log('simulation ok');
    const b = await open('B');
    for (const p of [a, b]) await p.click('#mMic');
    await b.click('#swap');
    for (const p of [a, b]) { await p.click('#audio'); await log(p, 'Mikrofon an', 10000); }
    for (const p of [a, b]) { await p.click('#calib'); await log(p, 'Latenz dieses Geräts', 20000); console.log(await nums(p)); }
    await a.click('#dial'); await log(a, 'Verbunden mit TEST2', 60000); await log(b, 'Verbunden mit TEST1', 20000);
    await send(a, b, 'Grüße von A'); await send(b, a, 'Antwort von B');
    console.log(await nums(a)); console.log(await nums(b));
    await a.waitForTimeout(3000); await a.click('#dial'); await log(b, 'Verbindung beendet', 40000); console.log('PASS');
    process.exit();
  } catch (e) { console.error('FAIL', e.message); process.exit(1); }
});
