// AIClip desktop shell (PREFLIGHT R3/R10): a thin Tauri 2 window around the bundled Node service.
// - spawns resources/runtime/node.exe resources/server/main.mjs with no console window
// - per-launch token; waits for the "AICLIP_READY <url>" line, then loads <url>/?token=… (→ HttpOnly cookie)
// - single instance (a second launch focuses the first window)
// - on exit closes the service's stdin (it exits by itself), then kills it after a grace period
// - online updates from GitHub Releases (tauri-plugin-updater, signed): checked quietly at start-up and on
//   request from the UI (the service prints "AICLIP_UPDATE_NOW"); the user confirms before anything installs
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

use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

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

/// Closes the service's stdin (clean shutdown), then kills it after `grace`.
fn stop_service(handle: &AppHandle, grace: Duration) {
    let state = handle.state::<SidecarState>();
    let mut sc = match state.0.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    drop(sc.stdin.take());
    if let Some(mut child) = sc.child.take() {
        let t = Instant::now();
        while t.elapsed() < grace {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn proxy_from_env() -> Option<Url> {
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY"]
        .iter()
        .find_map(|k| std::env::var(k).ok())
        .and_then(|v| Url::parse(&v).ok())
}

/// Checks GitHub for a newer signed release. `quiet`: say nothing when there is none or the check fails.
async fn check_update(handle: AppHandle, quiet: bool) {
    let mut builder = handle.updater_builder();
    if let Some(p) = proxy_from_env() {
        builder = builder.proxy(p);
    }
    let h = handle.clone();
    builder = builder.on_before_exit(move || stop_service(&h, Duration::from_secs(3)));
    let result = match builder.build() {
        Ok(u) => u.check().await,
        Err(e) => Err(e),
    };
    let update = match result {
        Ok(Some(u)) => u,
        Ok(None) => {
            if !quiet {
                handle.dialog().message(format!("已是最新版本（v{}）。", handle.package_info().version)).title("AIClip 更新").kind(MessageDialogKind::Info).blocking_show();
            }
            return;
        }
        Err(e) => {
            if !quiet {
                handle.dialog().message(format!("检查更新失败：{e}")).title("AIClip 更新").kind(MessageDialogKind::Warning).blocking_show();
            }
            return;
        }
    };
    let notes = update.body.clone().unwrap_or_default();
    let ask = format!(
        "发现新版本 v{}（当前 v{}）。\n\n{}\n\n现在下载并安装吗？安装时 AIClip 会自动关闭，装好后重新打开。项目和设置都会保留。",
        update.version,
        update.current_version,
        notes.chars().take(600).collect::<String>()
    );
    let yes = handle
        .dialog()
        .message(ask)
        .title("AIClip 更新")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("立即更新".into(), "以后再说".into()))
        .blocking_show();
    if !yes {
        return;
    }
    match update.download_and_install(|_, _| {}, || {}).await {
        Ok(()) => {
            stop_service(&handle, Duration::from_secs(3));
            handle.restart();
        }
        Err(e) => {
            handle.dialog().message(format!("更新失败：{e}\n可以到 GitHub Releases 手动下载安装包。")).title("AIClip 更新").kind(MessageDialogKind::Error).blocking_show();
        }
    }
}

fn spawn_service(res: &PathBuf, token: &str, version: &str) -> std::io::Result<Child> {
    let mut cmd = Command::new(res.join("runtime").join("node.exe"));
    cmd.arg(res.join("server").join("main.mjs"))
        .current_dir(res.join("server"))
        .env("AICLIP_MODE", "production")
        .env("AICLIP_TOKEN", token)
        .env("AICLIP_RESOURCES_DIR", res)
        .env("AICLIP_WEB_DIR", res.join("web"))
        .env("AICLIP_DATA_DIR", data_root())
        .env("AICLIP_LOG_DIR", log_dir())
        .env("AICLIP_DESKTOP", "1")
        .env("AICLIP_APP_VERSION", version)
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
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
            let version = handle.package_info().version.to_string();
            let mut child = match spawn_service(&res, &token, &version) {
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
            let hu = handle.clone();
            thread::spawn(move || {
                let mut log = OpenOptions::new().create(true).append(true).open(&lp).ok();
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if let Some(url) = line.strip_prefix("AICLIP_READY ") {
                        let _ = tx.send(url.trim().to_string());
                    }
                    if line.trim() == "AICLIP_UPDATE_NOW" {
                        tauri::async_runtime::spawn(check_update(hu.clone(), false));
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
                        // quiet update check a little after start-up (release builds only)
                        if !cfg!(debug_assertions) && std::env::var("AICLIP_NO_UPDATE_CHECK").is_err() {
                            let h3 = h2.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio_sleep(Duration::from_secs(8)).await;
                                check_update(h3, true).await;
                            });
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
            stop_service(handle, Duration::from_secs(5));
        }
    });
}

/// Sleep without blocking the async runtime's worker thread.
async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || thread::sleep(d)).await;
}
