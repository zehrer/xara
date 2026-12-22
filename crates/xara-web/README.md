# xara-web

> **Only a demo, not actively developed.** It shows the modem running in a browser; it is not
> meant for use on the air and gets no further features. Live: <https://zehrer.github.io/xara/>

The xara HF modem compiled to WebAssembly, plus a small web page that uses it: a text chat
that travels as sound from one device's speaker to the other's microphone. The page is static;
nothing runs on a server.

It is a demo. It does HF modes (500, 2300 and 2750 Hz) at the unregistered speeds. It has no FM,
no TCP ports (browsers cannot open them, so Winlink clients cannot attach) and no PTT control
(VOX only). The page's text is German.

## Build and run

    rustup target add wasm32-unknown-unknown
    crates/xara-web/build.sh
    cd crates/xara-web/web && python3 -m http.server 8000

Then open <http://localhost:8000>. `build.sh` writes `web/modem.js` (about 1.3 MB: the module as
base64 with the licence text). It is a build product and is not in git.

Browsers give the microphone only to `https://` pages and to `localhost`. A phone that opens
`http://192.168.…` gets the simulation but no microphone.

## Files

| File | What it does |
|---|---|
| `src/lib.rs` | C-style exports around `station::hf::Station`; empty on every target but wasm32 |
| `web/worker.js` | Web Worker: loads the module, runs the modem, measures latency, simulated link, spectrum |
| `web/index.html` | the page: UI, microphone and speaker, `Queue` and the AudioWorklet |
| `web/modem.js` | generated: sets `self.XARA_WASM` |
| `build.sh` | builds the module and writes `modem.js` |
| `tests/latency.mjs` | two modems in Node over simulated audio |
| `tests/e2e.cjs` | two real browsers over a virtual sound card |
| `/.github/workflows/pages.yml` | builds, runs `latency.mjs`, deploys `web/` to GitHub Pages |

`src/lib.rs` includes `../xara/src/station/mod.rs` with `#[path]`, because the `xara` crate itself
(sound cards, serial ports, daemon) does not build for wasm32. **So `station/` may only use
`xara-phy`, `xara-arq`, `xara-host`, `xara-ui` and `std`**; a `use crate::…` there breaks this build.
`xara-host` and `xara-ui` got one stub each for targets that are neither Unix nor Windows
(`reset`, `random_bytes`). `random_bytes` returns an error rather than weak randomness.

## How audio flows

    microphone -> AudioWorklet --MessagePort--> Worker (wasm) --MessagePort--> AudioWorklet -> speaker

- Everything is 48 kHz mono in blocks of 480 samples (10 ms). The modem has no other clock: time
  is the number of samples it was given.
- The modem runs in a worker because one block normally takes about 0.1 ms, but a frame decode was
  seen to take 16 ms, too long for the audio thread.
- `Queue` plays output block *k* a fixed time after input block *k* (one block plus the *Puffer*
  setting). A block that arrives late becomes a gap and is counted as an *Aussetzer*; the delay
  itself never drifts. That matters, because the protocol relies on it.
- If the AudioWorklet cannot load, the page falls back to `ScriptProcessorNode`. This path has not
  been tested.
- Echo cancellation, noise suppression and automatic gain are requested off. They destroy the signal.

## Latency

The protocol expects answers within a time window. The desktop program allows for its own audio
delay only. In a browser that is not enough: the far end is a browser too, and its delay lands in
the same window. In simulation, with each side allowing only for itself, links work at 200 ms per
direction and fail at 300 ms.

*Latenz messen* plays three chirps and finds them in the microphone signal, which gives this
device's full round trip, page buffers included. With `rt` as that value, `make()` in `worker.js` sets:

| Setting | Value | Why |
|---|---|---|
| `latency` (`Options::tx_latency`) | `2 * rt + 200 ms` | own delay, about the same again for the far end, and a reserve |
| `ptt` (`Options::ptt_latency`) | `rt + 20 ms` | how long the receiver ignores its own echo |

With this, simulated links work up to 700 ms per direction, the longest tried. Allowing too much
did no harm (1000 ms allowed on a 50 ms path linked just as fast). Unmeasured devices use 350 ms.
The measured value is kept in `localStorage` and dropped when a device or the buffer changes.

## The module's interface

One import, `env.host_event(id, ptr, len)`: a UTF-8 line from modem `id` (`id` 0 is a panic).

| Export | |
|---|---|
| `mem_alloc(n)`, `mem_free(ptr, n)` | memory for strings and bytes passed in |
| `modem_new(id, call, call_len, bw, latency, ptt, drive_db, seed)` | returns a modem; `latency` and `ptt` in samples |
| `modem_free(m)` | |
| `modem_in(m)`, `modem_out(m)` | pointers to 480 `f32` each |
| `modem_process(m)` | consumes the input block, fills the output block, sends events |
| `modem_connect(m, from, from_len, to, to_len)` | returns 0 if the modem is busy |
| `modem_send(m, ptr, len)`, `modem_buffered(m)` | bytes to send, bytes not yet confirmed |
| `modem_disconnect(m)`, `modem_abort(m)`, `modem_drive(m, db)` | |

Memory can grow in any call, so make a new typed array view each time and never keep one.

Events: `state NAME ATTEMPTS`, `connected CALLER ANSWERER`, `disconnected`, `unable`, `timeout`,
`pending`, `cancelpending`, `data HEX`, `rate LEVEL BPS TX MODULATION`, `sn DB`, `buffer BYTES`,
`busy 0|1`, `ptt 0|1`.

The chat sends UTF-8 text with a line feed after each message.

## Tests

    node crates/xara-web/tests/latency.mjs     # after build.sh, about 10 s

The browser test needs Linux, Playwright (`npm install playwright && npx playwright install chromium`)
and PulseAudio with a sink whose monitor is the default microphone:

    pulseaudio --start --exit-idle-time=-1
    pactl load-module module-null-sink sink_name=air rate=48000
    pactl set-default-sink air
    pactl load-module module-remap-source master=air.monitor source_name=mic
    pactl set-default-source mic
    node crates/xara-web/tests/e2e.cjs

It covers the simulation, the latency measurement, a link, a message each way and the disconnect.

## Known limits

- Not tried yet: real speakers and microphones, Safari and iOS, Firefox, a radio, original VARA.
- Safari needs iOS 16.4 or later (WebAssembly SIMD). iOS may play quietly or through the earpiece
  while the microphone is on.
- The tab must stay in front and the screen on.
- Links start at 175 bit/s, so a short message takes several seconds.
- Links are not encrypted.
- `xara_phy::hf::rx::blind::search_states` starts threads, which panics on wasm32. Only the passive
  monitor calls it, so the chat is not affected; a web monitor would need a single-threaded version.

## Licence

MIT, copyright (c) 2026 x0rro; see `LICENSE` in the repository root. `build.sh` copies the text into
`modem.js`, so the published page carries it.
