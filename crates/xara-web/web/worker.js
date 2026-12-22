// Runs the xara modem (WebAssembly) off the main thread. Audio arrives in 480-sample blocks at 48 kHz.
const N = 480, FS = 48000, td = new TextDecoder(), te = new TextEncoder();
let x, mode = null, port = null, cfg = {}, me = null, far = null, timer = 0, cal = null, lastTx = 0;
const post = (t, d = {}) => postMessage({ t, ...d });

/* wasm helpers */
const f32 = p => new Float32Array(x.memory.buffer, p, N);
function withBytes(list, fn) {
  const a = list.map(b => { const p = x.mem_alloc(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return [p, b.length]; });
  const r = fn(...a.flat()); a.forEach(([p, n]) => x.mem_free(p, n)); return r;
}
const ms = v => Math.round(v * FS / 1000);
// Our own round trip counts, and the far end's is unknown: allow twice ours plus a reserve.
const make = (id, call, rt) => withBytes([te.encode(call)], (p, n) =>
  x.modem_new(id, p, n, cfg.bw, ms(rt * 2 + 200), ms(rt + 20), cfg.drive, (Math.random() * 2 ** 31) | 0));
const connect = (m, a, b) => withBytes([te.encode(a), te.encode(b)], (p, n, q, k) => x.modem_connect(m, p, n, q, k));
const send = (m, s) => withBytes([te.encode(s + '\n')], (p, n) => x.modem_send(m, p, n));
function run(m, input) { f32(x.modem_in(m)).set(input); x.modem_process(m); return f32(x.modem_out(m)).slice(); }

/* events from the modem: id 1 is ours, id 2 the simulated far end */
let rx = {};
function onEvent(id, s) {
  const [k, ...a] = s.split(' ');
  if (id === 0) return post('error', { msg: s });
  if (k === 'connected') rx[id] = [];
  if (k === 'data') {
    const b = rx[id] ||= [];
    for (let i = 0; i < a[0].length; i += 2) {
      const v = parseInt(a[0].substr(i, 2), 16);
      if (v !== 10) { b.push(v); continue; }
      const line = td.decode(new Uint8Array(b)); b.length = 0;
      if (id === 1) post('msg', { text: line }); else pending.push('Echo: ' + line);
    }
    return;
  }
  if (id === 1) post('ev', { k, a });
}
let pending = [];

/* spectrum 0-3000 Hz, 256 bins */
const F = 4096, win = Float32Array.from({ length: F }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / F));
const hist = new Float32Array(F); let hp = 0, cnt = 0;
function spectrum(block, tx) {
  for (const v of block) { hist[hp] = v; hp = (hp + 1) % F; }
  if (++cnt % 6) return;
  const re = new Float32Array(F), im = new Float32Array(F); let e = 0;
  for (let i = 0, j = 0; i < F; i++) {
    const v = hist[(hp + i) % F]; e += v * v; re[j] = v * win[i];
    let b = F >> 1; while (j & b) { j ^= b; b >>= 1; } j |= b;
  }
  for (let n = 2; n <= F; n *= 2) for (let k = 0, h = n / 2; k < h; k++) {
    const c = Math.cos(2 * Math.PI * k / n), s = -Math.sin(2 * Math.PI * k / n);
    for (let i = k; i < F; i += n) {
      const r = re[i + h] * c - im[i + h] * s, q = re[i + h] * s + im[i + h] * c;
      re[i + h] = re[i] - r; im[i + h] = im[i] - q; re[i] += r; im[i] += q;
    }
  }
  const bins = new Uint8Array(256);
  for (let i = 0; i < 256; i++) bins[i] = Math.max(0, Math.min(255, (10 * Math.log10((re[i] ** 2 + im[i] ** 2) / 1e6 + 1e-12) + 70) * 3.6));
  post('spec', { bins, tx, db: 10 * Math.log10(e / F + 1e-10), buffered: me ? x.modem_buffered(me) : 0 });
}
const loud = o => { for (let i = 0; i < N; i += 7) if (o[i]) return true; return false; };

/* latency measurement: three chirps, found again in the microphone signal */
const CH = 4800, chirp = Float32Array.from({ length: CH }, (_, i) => {
  const t = i / FS, T = CH / FS; return .4 * Math.sin(2 * Math.PI * (500 * t + 1000 * t * t / T)) * Math.sin(Math.PI * i / CH) ** .5;
});
const START = [24000, 81600, 139200], LAG = 48000;
function calBlock(input) {
  const o = new Float32Array(N);
  cal.rec.set(input, cal.t);
  for (const s of START) for (let i = 0; i < N; i++) { const k = cal.t + i - s; if (k >= 0 && k < CH) o[i] = chirp[k]; }
  cal.t += N;
  if (cal.t >= cal.rec.length) { const r = cal.rec; cal = null; setTimeout(() => finishCal(r)); }
  return o;
}
function finishCal(rec) {
  const lags = START.map(s => {
    const c = new Float32Array(LAG); let best = 0, sum = 0;
    for (let l = 0; l < LAG; l++) {
      let v = 0; for (let i = 0; i < CH; i += 4) v += rec[s + l + i] * chirp[i];
      c[l] = Math.abs(v); sum += c[l]; if (c[l] > c[best]) best = l;
    }
    return { ms: best / FS * 1000, q: c[best] / (sum / LAG + 1e-9) };
  }).filter(l => l.q > 8).sort((a, b) => a.ms - b.ms);
  let ok = null;
  for (let i = 1; i < lags.length; i++) if (lags[i].ms - lags[i - 1].ms < 6) ok = lags[i].ms;
  if (ok != null) cfg.rt = ok;
  rebuild(); post('cal', { ms: ok, used: cfg.rt });
}
function rebuild() { if (me) x.modem_free(me); rx = {}; me = make(1, cfg.call, cfg.rt); }

/* real audio */
function onBlock({ data: { k, buf } }) {
  const input = new Float32Array(buf);
  if (mode !== 'mic') return;
  const o = cal ? calBlock(input) : run(me, input), tx = loud(o);
  spectrum(tx ? o : input, tx);
  port.postMessage({ k, buf: o.buffer }, [o.buffer]);
}

/* simulated link: a second modem, 100 ms away with some noise, three times real speed */
const SPEED = 3; let qa, qb, t0, done;
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()) * .006;
function simTick() {
  const due = (performance.now() - t0) / 10 * SPEED;
  if (due - done > 100) t0 += (due - done - 100) * 10 / SPEED;
  for (let n = 0; done < due && n < 60; n++, done++) {
    const a = qa.shift(), b = qb.shift();
    const inA = b.map(v => .4 * v + gauss()), inB = a.map(v => .4 * v + gauss());
    const oa = run(me, inA), tx = loud(oa);
    qa.push(oa); qb.push(run(far, inB)); spectrum(tx ? oa : inA, tx);
    while (pending.length) send(far, pending.shift());
  }
}

function stop() {
  clearInterval(timer); mode = null; cal = null; pending = []; rx = {};
  if (port) { port.close(); port = null; }
  for (const m of [me, far]) if (m) x.modem_free(m);
  me = far = null; hist.fill(0);
}
const act = {
  async init({ wasm }) {
    const { instance } = await WebAssembly.instantiate(wasm, { env: { host_event: (id, p, n) => onEvent(id, td.decode(new Uint8Array(x.memory.buffer, p, n))) } });
    x = instance.exports; post('ready');
  },
  sim(d) {
    stop(); cfg = { ...d, rt: 100 }; mode = 'sim';
    me = make(1, cfg.call, 100); far = make(2, cfg.peer, 100);
    qa = Array.from({ length: 10 }, () => new Float32Array(N)); qb = qa.map(v => v.slice());
    t0 = performance.now(); done = 0; timer = setInterval(simTick, 30);
  },
  mic(d) { stop(); cfg = { ...d }; mode = 'mic'; me = make(1, cfg.call, cfg.rt); port = d.port; port.onmessage = onBlock; },
  cal() { if (mode === 'mic') cal = { t: 0, rec: new Float32Array(START[2] + LAG + CH + N) }; },
  connect({ peer }) { if (me) post('dial', { ok: !!connect(me, cfg.call, peer) }); },
  send({ text }) { if (me) send(me, text); },
  disconnect() { if (me) x.modem_disconnect(me); },
  abort() { if (me) x.modem_abort(me); },
  drive({ db }) { cfg.drive = db; if (me) x.modem_drive(me, db); if (far) x.modem_drive(far, db); },
  stop,
};
onmessage = async e => { try { await act[e.data.t](e.data); } catch (err) { post('error', { msg: String(err) }); } };
