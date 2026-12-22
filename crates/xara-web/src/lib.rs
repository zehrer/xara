//! Browser binding: one HF station, fed 480-sample blocks of 48 kHz mono audio.
//!
//! Empty on every other target, so `cargo build --workspace` keeps working.
#![cfg(target_arch = "wasm32")]
#![allow(dead_code, clippy::missing_safety_doc)]
#[path = "../../xara/src/station/mod.rs"]
mod station;
use station::{Modem, Options, Report, hf::Station};
use xara_arq::{hf::session::Config, host::HostEvent};
use xara_phy::hf::level::Bandwidth;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn host_event(id: u32, p: *const u8, n: usize);
}
const N: usize = 480;
pub struct M {
    id: u32,
    st: Station,
    i: [f32; N],
    o: [f32; N],
    state: String,
}

fn emit(id: u32, t: &str) {
    unsafe { host_event(id, t.as_ptr(), t.len()) }
}
fn bytes(p: *const u8, n: usize) -> &'static [u8] {
    unsafe { std::slice::from_raw_parts(p, n) }
}
fn text(p: *const u8, n: usize) -> &'static str {
    std::str::from_utf8(bytes(p, n)).unwrap_or("")
}

#[unsafe(no_mangle)]
pub extern "C" fn mem_alloc(n: usize) -> *mut u8 {
    Box::leak(vec![0u8; n].into_boxed_slice()).as_mut_ptr()
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn mem_free(p: *mut u8, n: usize) {
    drop(unsafe { Vec::from_raw_parts(p, n, n) })
}

/// `latency`: samples to allow for the audio paths of both ends; `ptt`: own round trip, during which own echo is muted.
#[unsafe(no_mangle)]
pub extern "C" fn modem_new(
    id: u32,
    p: *const u8,
    n: usize,
    bw: u32,
    latency: u32,
    ptt: u32,
    drive_db: f64,
    seed: u32,
) -> *mut M {
    std::panic::set_hook(Box::new(|i| emit(0, &format!("panic {i}"))));
    let bw = match bw {
        500 => Bandwidth::Hz500,
        2750 => Bandwidth::Hz2750,
        _ => Bandwidth::Hz2300,
    };
    let mut c = Config::new(bw, text(p, n));
    c.seed = u64::from(seed);
    let o = Options { drive_db, tx_latency: i64::from(latency), ptt_latency: Some(i64::from(ptt)) };
    Box::into_raw(Box::new(M { id, st: Station::new(c, o), i: [0.0; N], o: [0.0; N], state: String::new() }))
}
#[unsafe(no_mangle)]
pub unsafe extern "C" fn modem_free(m: *mut M) {
    drop(unsafe { Box::from_raw(m) })
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_in(m: &mut M) -> *mut f32 {
    m.i.as_mut_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_out(m: &mut M) -> *mut f32 {
    m.o.as_mut_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_send(m: &mut M, p: *const u8, n: usize) {
    m.st.send(bytes(p, n))
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_buffered(m: &mut M) -> usize {
    m.st.buffered()
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_drive(m: &mut M, db: f64) {
    m.st.set_drive(db)
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_disconnect(m: &mut M) {
    m.st.disconnect()
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_abort(m: &mut M) {
    m.st.abort()
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_connect(m: &mut M, a: *const u8, an: usize, b: *const u8, bn: usize) -> bool {
    m.st.connect(text(a, an), text(b, bn), &[])
}
#[unsafe(no_mangle)]
pub extern "C" fn modem_process(m: &mut M) {
    let x = m.i.map(f64::from);
    let mut y = [0f64; N];
    m.st.process(&x, &mut y);
    m.o = y.map(|v| v as f32);
    while let Some(r) = m.st.pop() {
        let t = match r {
            Report::Ptt(on) => format!("ptt {}", u8::from(on)),
            Report::Busy(on) => format!("busy {}", u8::from(on)),
            Report::Bitrate { level, bps, tx, modulation } => {
                format!("rate {level} {bps} {} {modulation}", u8::from(tx))
            }
            Report::Host(e) => match e {
                HostEvent::Data(d) => format!("data {}", d.iter().map(|b| format!("{b:02x}")).collect::<String>()),
                HostEvent::Connected { caller, answerer, .. } => format!("connected {caller} {answerer}"),
                HostEvent::Disconnected => "disconnected".into(),
                HostEvent::UnableToConnect => "unable".into(),
                HostEvent::TimedOut => "timeout".into(),
                HostEvent::Pending => "pending".into(),
                HostEvent::CancelPending => "cancelpending".into(),
                HostEvent::Sn(v) => format!("sn {v:.1}"),
                HostEvent::Buffer(n) => format!("buffer {n}"),
                _ => continue,
            },
            _ => continue,
        };
        emit(m.id, &t);
    }
    let l = m.st.link();
    if l.state != m.state {
        emit(m.id, &format!("state {} {}", l.state, l.attempts));
        m.state = l.state;
    }
}
