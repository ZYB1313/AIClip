// AIClip desktop shell (PREFLIGHT R3/R10): a thin Tauri 2 window around the bundled Node service.
// - spawns resources/runtime/node.exe resources/server/main.mjs with no console window
// - per-launch token; waits for the "AICLIP_READY <url>" line, then loads <url>/?token=… (→ HttpOnly cookie)
// - single instance (a second launch focuses the first window)
// - on exit closes the service's stdin (it exits by itself), then kills it after a grace period
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const READY_TIMEOUT: Duration = Duration::from_secs(60);

struct Sidecar {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
}
struct SidecarState(Mutex<Sidecar>);

fn new_token() -> String {
    let mut b = [0u8; 24];
    getrandom::getrandom(&mut b).expect("system RNG");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Same rule as the service (apps/server/src/env.ts): AICLIP_DATA_DIR, else D:\AIClip Data when a D: drive
/// exists, else %LOCALAPPDATA%\AIClip. Keeps logs and the WebView2 profile off the system drive.
fn data_root() -> PathBuf {
    if let Ok(d) = std::env::var("AICLIP_DATA_DIR") {
        return PathBuf::from(d);
    }
    if PathBuf::from("D:\\").exists() {
        return PathBuf::from("D:\\AIClip Data");
    }
    let base = std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir());
    base.join("AIClip")
}

fn log_dir() -> PathBuf {
    let d = data_root().join("logs");
    let _ = fs::create_dir_all(&d);
    d
}

fn resources(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(dir) = std::env::var("AICLIP_RESOURCES_DIR") {
        return PathBuf::from(dir);
    }
    app.path().resource_dir().expect("resource dir").join("resources")
}

fn spawn_service(res: &PathBuf, token: &str) -> std::io::Result<Child> {
    let mut cmd = Command::new(res.join("runtime").join("node.exe"));
    cmd.arg(res.join("server").join("main.mjs"))
        .current_dir(res.join("server"))
        .env("AICLIP_MODE", "production")
        .env("AICLIP_TOKEN", token)
        .env("AICLIP_RESOURCES_DIR", res)
        .env("AICLIP_WEB_DIR", res.join("web"))
        .env("AICLIP_DATA_DIR", data_root())
        .env("AICLIP_LOG_DIR", log_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.spawn()
}

fn show_error(win: &tauri::WebviewWindow, msg: &str) {
    let js = format!("window.showError && window.showError({:?})", msg);
    let _ = win.eval(&js);
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("AIClip")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 700.0)
                .data_directory(data_root().join("webview"))
                .build()?;
            let token = new_token();
            let res = resources(&handle);
            let mut child = match spawn_service(&res, &token) {
                Ok(c) => c,
                Err(e) => {
                    show_error(&win, &format!("无法启动本地服务：{e}\n资源目录：{}", res.display()));
                    return Ok(());
                }
            };
            let stdin = child.stdin.take();
            let stdout = child.stdout.take().expect("stdout");
            let stderr = child.stderr.take().expect("stderr");
            let log_path = log_dir().join("service.log");
            let (tx, rx) = mpsc::channel::<String>();
            // stdout: find the ready line, append everything to the log
            let lp = log_path.clone();
            thread::spawn(move || {
                let mut log = OpenOptions::new().create(true).append(true).open(&lp).ok();
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if let Some(url) = line.strip_prefix("AICLIP_READY ") {
                        let _ = tx.send(url.trim().to_string());
                    }
                    if let Some(f) = log.as_mut() {
                        let _ = writeln!(f, "{line}");
                    }
                }
            });
            let lp = log_path.clone();
            thread::spawn(move || {
                let mut log = OpenOptions::new().create(true).append(true).open(&lp).ok();
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    if let Some(f) = log.as_mut() {
                        let _ = writeln!(f, "[stderr] {line}");
                    }
                }
            });
            app.manage(SidecarState(Mutex::new(Sidecar { child: Some(child), stdin })));
            let w = win.clone();
            let h2 = handle.clone();
            thread::spawn(move || {
                let started = Instant::now();
                loop {
                    if let Ok(url) = rx.recv_timeout(Duration::from_millis(250)) {
                        if let Ok(u) = Url::parse(&format!("{url}/?token={token}")) {
                            let _ = w.navigate(u);
                        }
                        return;
                    }
                    // the service died before it was ready
                    let state = h2.state::<SidecarState>();
                    let mut sc = state.0.lock().unwrap();
                    if let Some(c) = sc.child.as_mut() {
                        if let Ok(Some(status)) = c.try_wait() {
                            show_error(&w, &format!("本地服务退出了（{status}）。日志：{}", log_path.display()));
                            return;
                        }
                    }
                    drop(sc);
                    if started.elapsed() > READY_TIMEOUT {
                        show_error(&w, &format!("本地服务 60 秒内没有就绪。日志：{}", log_path.display()));
                        return;
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AIClip");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<SidecarState>();
            let mut sc = state.0.lock().unwrap();
            drop(sc.stdin.take()); // EOF on stdin → the service shuts down cleanly
            if let Some(mut child) = sc.child.take() {
                let t = Instant::now();
                while t.elapsed() < Duration::from_secs(5) {
                    if let Ok(Some(_)) = child.try_wait() {
                        return;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                let _ = child.kill();
            }
        }
    });
}
