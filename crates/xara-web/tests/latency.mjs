// Links two WebAssembly modems over simulated audio with delay, noise and own echo.
// Run after build.sh:  node crates/xara-web/tests/latency.mjs
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../web/modem.js', import.meta.url), 'utf8');
const mod = new WebAssembly.Module(Buffer.from(src.match(/XARA_WASM="([^"]+)"/)[1], 'base64'));
const N = 480, td = new TextDecoder(), te = new TextEncoder();

// delay: one-way ms from one modem's output to both ears; allow: ms given to the protocol.
function link(delay, allow, bw) {
  let x, got = '', t = 0, failed = false;
  x = new WebAssembly.Instance(mod, { env: { host_event: (id, p, n) => {
    const s = td.decode(new Uint8Array(x.memory.buffer, p, n));
    if (id === 0) throw new Error(s);
    if (id === 2 && s.startsWith('data ')) got += s.slice(5);
    if (s === 'unable') failed = true;
  } } }).exports;
  const str = s => { const b = te.encode(s), p = x.mem_alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return [p, b.length]; };
  const m = [1, 2].map(i => x.modem_new(i, ...str('TEST' + i), bw, allow * 48, (delay + 20) * 48, -5, i));
  const f = p => new Float32Array(x.memory.buffer, p, N);
  const air = m.map(() => Array.from({ length: delay / 10 }, () => new Float32Array(N)));
  const noise = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()) * .004;
  const step = () => {
    const h = air.map(a => a.shift());
    m.forEach((p, i) => f(x.modem_in(p)).set(h[1 - i].map((v, k) => .3 * v + h[i][k] + noise())));
    m.forEach((p, i) => { x.modem_process(p); air[i].push(f(x.modem_out(p)).slice()); });
    t += N / 48000;
  };
  for (let i = 0; i < 100; i++) step();
  x.modem_connect(m[0], ...str('TEST1'), ...str('TEST2'));
  const msg = te.encode('Hallo über Audio! '.repeat(10)), want = Buffer.from(msg).toString('hex');
  x.modem_send(m[0], ...str('Hallo über Audio! '.repeat(10)));
  while (t < 120 && !failed && got.length < want.length) step();
  return { ok: got === want, t };
}

let bad = 0;
const rt = d => 2 * d + 200; // the allowance web/worker.js uses
for (const [d, a, bw, expect] of [
  [50, rt(50), 2300, true], [200, rt(200), 2300, true], [500, rt(500), 2300, true], [700, rt(700), 2300, true],
  [50, 1000, 2300, true], [300, rt(300), 500, true],
  [300, 300, 2300, false], // allowing only for our own latency is not enough
]) {
  const r = link(d, a, bw), pass = r.ok === expect;
  if (!pass) bad++;
  console.log(`${pass ? 'ok  ' : 'FAIL'} delay ${d} ms, allowance ${a} ms, ${bw} Hz: ${r.ok ? 'linked and delivered' : 'no link'} after ${r.t.toFixed(0)} s of audio`);
}
process.exit(bad ? 1 : 0);
