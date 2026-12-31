//! C interface of the host app: start the server, tell it the address phones can reach, and open the
//! door again after iOS has had the app asleep (which closes listening sockets but keeps memory, so
//! rooms survive).

use std::ffi::{c_char, CStr};
use std::path::PathBuf;
use std::sync::Mutex;

use kaiju_server::{serve, set_lan_host, AppState, ServerConfig};
use tokio::{net::TcpListener, runtime::Runtime, task::JoinHandle};

struct Host {
    rt: Runtime,
    app: AppState,
    port: u16,
    /// None after a reopen that found no port: the next one tries again.
    door: Option<JoinHandle<()>>,
}

static HOST: Mutex<Option<Host>> = Mutex::new(None);

pub const ERR_ARGS: i32 = -1;
pub const ERR_CONTENT: i32 = -2;
pub const ERR_PORT: i32 = -3;

fn open(rt: &Runtime, app: &AppState, port: u16) -> Option<(u16, JoinHandle<()>)> {
    let listener = rt.block_on(TcpListener::bind(("0.0.0.0", port))).ok()?;
    let port = listener.local_addr().ok()?.port();
    let app = app.clone();
    let door = rt.spawn(async move {
        let _ = serve(listener, app).await;
    });
    Some((port, door))
}

/// `root` holds content/, assets/ and web/dist (read-only); presets and replays go to `data`.
/// Returns the port, or a negative error. Calling it again returns the running server's port.
pub fn start(root: PathBuf, data: PathBuf, port: u16) -> i32 {
    let mut host = HOST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(h) = host.as_ref() {
        return h.port.into();
    }
    let mut cfg = ServerConfig::for_root(&root);
    cfg.presets_dir = data.join("presets");
    cfg.replays_dir = data.join("replays");
    let Ok(rt) = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() else { return ERR_PORT };
    let app = match AppState::new(cfg) {
        Ok(app) => app,
        Err(e) => {
            eprintln!("kaiju: content failed to load: {e}");
            return ERR_CONTENT;
        }
    };
    // The usual port may be taken; any other one works, since phones learn it from the QR code.
    let Some((port, door)) = open(&rt, &app, port).or_else(|| open(&rt, &app, 0)) else { return ERR_PORT };
    *host = Some(Host { rt, app, port, door: Some(door) });
    port.into()
}

/// Close and reopen the listening socket on the same port. Rooms and scores are kept.
pub fn reopen() -> i32 {
    let mut host = HOST.lock().unwrap_or_else(|e| e.into_inner());
    let Some(h) = host.as_mut() else { return ERR_ARGS };
    if let Some(door) = h.door.take() {
        door.abort();
        let _ = h.rt.block_on(door);
    }
    let Some((port, door)) = open(&h.rt, &h.app, h.port).or_else(|| open(&h.rt, &h.app, 0)) else { return ERR_PORT };
    h.port = port;
    h.door = Some(door);
    port.into()
}

/// # Safety
/// `p` is null or a NUL-terminated string.
unsafe fn text(p: *const c_char) -> Option<String> {
    if p.is_null() {
        return None;
    }
    unsafe { CStr::from_ptr(p) }.to_str().ok().map(str::to_owned)
}

/// # Safety
/// `root` and `data` are NUL-terminated UTF-8 paths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kaiju_start(root: *const c_char, data: *const c_char, port: u16) -> i32 {
    let (Some(root), Some(data)) = (unsafe { text(root) }, unsafe { text(data) }) else { return ERR_ARGS };
    start(root.into(), data.into(), port)
}

#[unsafe(no_mangle)]
pub extern "C" fn kaiju_reopen() -> i32 {
    reopen()
}

/// The address to print in join links and the QR code; null when there is no network.
///
/// # Safety
/// `host` is null or a NUL-terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kaiju_set_host(host: *const c_char) {
    set_lan_host(unsafe { text(host) });
}
