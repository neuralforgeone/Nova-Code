// Main window bounds and maximized state across restarts, saved in app data (debounced
// on move and resize, at once on close). A position off every current monitor is
// dropped so the window centers; a size larger than its monitor is cut to fit.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const NAME: &str = "window-state.json";

/// Physical pixels of the normal (not maximized) window, and whether it was maximized.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct WinState {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    #[serde(default)]
    pub maximized: bool,
}

/// One monitor in physical pixels.
#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// What to apply at startup: no position means "keep the centered default".
#[derive(Debug, PartialEq, Eq)]
pub struct Restore {
    pub pos: Option<(i32, i32)>,
    pub size: (u32, u32),
    pub maximized: bool,
}

/// Smallest and largest size kept from the file (tauri.conf.json sets the real minimum).
const MIN: u32 = 200;
const MAX: u32 = 32_768;
/// How much of the window's top strip (the title bar) must be on a monitor to keep the position.
const GRIP_W: i64 = 120;
const GRIP_H: i64 = 32;

pub fn parse(text: &str) -> Option<WinState> {
    let s: WinState = serde_json::from_str(text).ok()?;
    if s.w < MIN || s.h < MIN || s.w > MAX || s.h > MAX {
        return None;
    }
    Some(s)
}

fn overlap(a0: i64, a1: i64, b0: i64, b1: i64) -> i64 {
    (a1.min(b1) - a0.max(b0)).max(0)
}

/// Checks the saved state against the monitors there are now.
pub fn sanitize(s: WinState, monitors: &[Rect]) -> Restore {
    let (x, y) = (s.x as i64, s.y as i64);
    // The monitor holding most of the title bar strip, when enough of it is visible to grab.
    let home = monitors
        .iter()
        .map(|m| {
            let (mx, my) = (m.x as i64, m.y as i64);
            let ox = overlap(x, x + s.w as i64, mx, mx + m.w as i64);
            let oy = overlap(y, y + GRIP_H, my, my + m.h as i64);
            (m, ox, oy)
        })
        .filter(|(_, ox, oy)| *ox >= GRIP_W.min(s.w as i64) && *oy >= GRIP_H / 2)
        .max_by_key(|(_, ox, _)| *ox)
        .map(|(m, _, _)| *m);
    match home {
        Some(m) => Restore { pos: Some((s.x, s.y)), size: (s.w.min(m.w), s.h.min(m.h)), maximized: s.maximized },
        None => {
            // Off every monitor: center on the default spot, sized to fit the first monitor.
            let (w, h) = monitors.first().map(|m| (s.w.min(m.w), s.h.min(m.h))).unwrap_or((s.w, s.h));
            Restore { pos: None, size: (w, h), maximized: s.maximized }
        }
    }
}

static FILE: OnceLock<PathBuf> = OnceLock::new();
static LAST: Mutex<Option<WinState>> = Mutex::new(None);
static DIRTY: AtomicBool = AtomicBool::new(false);

fn monitors(w: &WebviewWindow) -> Vec<Rect> {
    w.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| Rect { x: m.position().x, y: m.position().y, w: m.size().width, h: m.size().height })
        .collect()
}

fn write(path: &Path, s: &WinState) -> Result<(), String> {
    let text = serde_json::to_string(s).map_err(|e| e.to_string())?;
    // A temp file of its own: the flush and the saver thread never share one.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Applies the saved state (when there is one) and shows the window. Called from setup.
pub fn restore(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let mut maximize = false;
    if let Ok(dir) = app.path().app_data_dir() {
        let path = dir.join(NAME);
        let saved = std::fs::read_to_string(&path).ok().and_then(|t| parse(&t));
        let _ = FILE.set(path);
        if let Some(s) = saved {
            let r = sanitize(s, &monitors(&w));
            // Position first, so the size applies on the monitor the window lands on.
            if let Some((x, y)) = r.pos {
                let _ = w.set_position(PhysicalPosition::new(x, y));
            }
            let _ = w.set_size(PhysicalSize::new(r.size.0, r.size.1));
            // The normal bounds are recorded before maximizing, so restore goes back to them.
            note(&w);
            maximize = r.maximized;
        }
    }
    let _ = w.show();
    // Maximize after showing: a window maximized while still hidden forgets the size set
    // above, and un-maximizing then goes back to the default size instead of the saved one.
    if maximize {
        let _ = w.maximize();
    }
    let _ = w.set_focus();
    note(&w);
    DIRTY.store(false, Ordering::Relaxed);
    // One saver thread: at most one write per second while the window moves.
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(1000));
        if DIRTY.swap(false, Ordering::Relaxed) {
            flush();
        }
    });
}

/// Records the window's current bounds after a move or resize (debounced write).
pub fn note(w: &WebviewWindow) {
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = w.is_maximized().unwrap_or(false);
    let mut last = LAST.lock().unwrap();
    if maximized {
        // Keep the normal bounds from before maximizing; only the flag changes.
        if let Some(s) = last.as_mut() {
            s.maximized = true;
        }
    } else if let (Ok(p), Ok(sz)) = (w.outer_position(), w.inner_size()) {
        if sz.width >= MIN && sz.height >= MIN {
            *last = Some(WinState { x: p.x, y: p.y, w: sz.width, h: sz.height, maximized: false });
        }
    }
    DIRTY.store(true, Ordering::Relaxed);
}

/// Writes the last bounds now (on close and exit).
pub fn flush() {
    let s = *LAST.lock().unwrap();
    if let (Some(path), Some(s)) = (FILE.get(), s) {
        let _ = write(path, &s);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: [Rect; 1] = [Rect { x: 0, y: 0, w: 1920, h: 1080 }];

    #[test]
    fn parses_and_rejects_bad_files() {
        assert_eq!(parse(r#"{"x":10,"y":20,"w":1200,"h":800,"maximized":true}"#), Some(WinState { x: 10, y: 20, w: 1200, h: 800, maximized: true }));
        assert_eq!(parse(r#"{"x":10,"y":20,"w":1200,"h":800}"#).map(|s| s.maximized), Some(false));
        assert_eq!(parse("not json"), None);
        assert_eq!(parse(r#"{"x":0,"y":0,"w":0,"h":0}"#), None);
        assert_eq!(parse(r#"{"x":0,"y":0,"w":-5,"h":800}"#), None);
        assert_eq!(parse(r#"{"x":0,"y":0,"w":99999,"h":800}"#), None);
    }

    #[test]
    fn keeps_a_position_on_a_monitor() {
        let s = WinState { x: 100, y: 50, w: 1400, h: 900, maximized: false };
        assert_eq!(sanitize(s, &ONE), Restore { pos: Some((100, 50)), size: (1400, 900), maximized: false });
    }

    #[test]
    fn drops_a_position_off_every_monitor() {
        // A second monitor that is gone now.
        let s = WinState { x: 2500, y: 100, w: 1400, h: 900, maximized: true };
        assert_eq!(sanitize(s, &ONE), Restore { pos: None, size: (1400, 900), maximized: true });
        // Title bar above the top edge: cannot be grabbed.
        let up = WinState { x: 100, y: -500, w: 1400, h: 900, maximized: false };
        assert_eq!(sanitize(up, &ONE).pos, None);
        // Only a sliver on screen.
        let edge = WinState { x: 1900, y: 100, w: 1400, h: 900, maximized: false };
        assert_eq!(sanitize(edge, &ONE).pos, None);
    }

    #[test]
    fn uses_the_second_monitor_and_cuts_size_to_fit() {
        let two = [ONE[0], Rect { x: 1920, y: 0, w: 1280, h: 720 }];
        let s = WinState { x: 2000, y: 10, w: 1600, h: 1000, maximized: false };
        assert_eq!(sanitize(s, &two), Restore { pos: Some((2000, 10)), size: (1280, 720), maximized: false });
        // A monitor left of the primary (negative coordinates).
        let left = [ONE[0], Rect { x: -1920, y: 0, w: 1920, h: 1080 }];
        let s = WinState { x: -1800, y: 40, w: 1200, h: 800, maximized: false };
        assert_eq!(sanitize(s, &left).pos, Some((-1800, 40)));
    }

    /// The close-time flush and the saver thread can write at once; each save
    /// must still leave one whole file and no temp file behind.
    #[test]
    fn concurrent_saves_leave_one_whole_file() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join(NAME);
        std::thread::scope(|s| {
            for t in 0..8u32 {
                let path = path.clone();
                s.spawn(move || {
                    for i in 0..50 {
                        write(&path, &WinState { x: t as i32, y: i, w: 1200, h: 800, maximized: false }).unwrap();
                    }
                });
            }
        });
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(parse(&text).is_some(), "{text}");
        let stray: Vec<_> = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n.to_string_lossy().ends_with(".tmp")).collect();
        assert!(stray.is_empty(), "{stray:?}");
    }

    #[test]
    fn no_monitors_keeps_the_size() {
        let s = WinState { x: 0, y: 0, w: 1400, h: 900, maximized: false };
        assert_eq!(sanitize(s, &[]), Restore { pos: None, size: (1400, 900), maximized: false });
    }
}
