//! Settings › Appearance › Interface size (Nova › Settings › Interface size).
//!
//! One factor zooms the whole webview. Rust keeps it in
//! `interface-size.json` next to recent.json and applies it while building
//! the window, before it shows, so nothing paints at 100% first. The minimum
//! window size and the traffic lights follow it (Nova › Window chrome › Top
//! bar). Ported from NovaCirrus (src-tauri/src/interface_size.rs on
//! feat/interface-size) on 2026-12-11, without its keys and View menu items:
//! NovaQuire's Cmd+Plus / Minus / 0 zoom the document, so the setting is the
//! Settings row alone.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Monitor, WebviewWindow};

pub const STEPS: [f64; 4] = [1.0, 1.1, 1.25, 1.5];
/// Sent to every window with the new factor.
pub const EVENT: &str = "interface-size";

const FILE: &str = "interface-size.json";
/// The window's minimum size at 100%.
pub const MIN_W: f64 = 720.0;
pub const MIN_H: f64 = 480.0;

#[derive(Serialize, Deserialize)]
struct Saved {
    factor: f64,
}

/// The nearest step, so a hand-edited file still lands on one.
pub fn snap(z: f64) -> f64 {
    if !z.is_finite() {
        return 1.0;
    }
    STEPS
        .iter()
        .copied()
        .min_by(|a, b| (a - z).abs().total_cmp(&(b - z).abs()))
        .unwrap_or(1.0)
}

pub struct InterfaceSize {
    factor: Mutex<f64>,
    path: Option<PathBuf>,
}

impl InterfaceSize {
    /// Reads the saved factor from `dir`; none, or no folder, means 100%.
    pub fn load(dir: Option<PathBuf>) -> Self {
        let path = dir.map(|d| d.join(FILE));
        let factor = path
            .as_ref()
            .and_then(|p| fs::read(p).ok())
            .and_then(|b| serde_json::from_slice::<Saved>(&b).ok())
            .map(|s| snap(s.factor))
            .unwrap_or(1.0);
        Self { factor: Mutex::new(factor), path }
    }

    pub fn get(&self) -> f64 {
        *self.factor.lock().unwrap()
    }

    fn save(&self, z: f64) {
        *self.factor.lock().unwrap() = z;
        let Some(path) = &self.path else { return };
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_vec(&Saved { factor: z }) {
            if let Err(e) = fs::write(path, json) {
                eprintln!("couldn't save interface size: {e}");
            }
        }
    }
}

/// Where the traffic lights go at `z`, in tao's terms (its
/// inset_traffic_lights). Nova wants their top-left at (round(20z),
/// round((52z - 14) / 2)). tao's y is not the lights' top: y 28 puts them at
/// 19 (measured on macOS 27 for NovaCirrus), so the difference is added on.
pub fn traffic_lights(z: f64) -> (f64, f64) {
    let top = ((52.0 * z - 14.0) / 2.0).round();
    ((20.0 * z).round(), top + 9.0)
}

/// Move the traffic lights for `z`. Tauri has no public setter once a
/// window exists, so this does what tao's inset_traffic_lights does, on the
/// main thread. The window builder sets no traffic light position, so tao
/// never puts them back to a launch value. It can go once Tauri adds a
/// runtime setter.
#[cfg(target_os = "macos")]
pub fn place_traffic_lights(window: &tauri::Window, z: f64) {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
    let (x, y) = traffic_lights(z);
    let w = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = w.ns_window() else { return };
        // SAFETY: Tauri's NSWindow pointer, alive while `w` is; used on the main thread.
        let ns = unsafe { &*(ptr as *const NSWindow) };
        // Fullscreen shows the lights in its own bar; leave them there.
        if ns.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let close = ns.standardWindowButton(NSWindowButton::CloseButton);
        let mini = ns.standardWindowButton(NSWindowButton::MiniaturizeButton);
        let zoom = ns.standardWindowButton(NSWindowButton::ZoomButton);
        let (Some(close), Some(mini), Some(zoom)) = (close, mini, zoom) else { return };
        // SAFETY: plain view hierarchy reads on the main thread.
        let Some(bar) = (unsafe { close.superview().and_then(|v| v.superview()) }) else { return };
        // The title bar view grows to the button's height plus y; the
        // buttons keep their size and move along it.
        let first = close.frame();
        let height = first.size.height + y;
        let mut frame = bar.frame();
        frame.size.height = height;
        frame.origin.y = ns.frame().size.height - height;
        bar.setFrame(frame);
        let gap = mini.frame().origin.x - first.origin.x;
        for (i, button) in [close, mini, zoom].iter().enumerate() {
            let mut origin = button.frame().origin;
            origin.x = x + i as f64 * gap;
            button.setFrameOrigin(origin);
        }
    });
}

/// macOS lays the buttons out again on a resize, leaving fullscreen (which
/// ends in a resize), a focus change and an appearance change: put them back.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(target_os = "macos")]
    {
        use tauri::WindowEvent::*;
        if matches!(event, Resized(_) | Focused(_) | ThemeChanged(_) | ScaleFactorChanged { .. }) {
            if let Some(state) = window.try_state::<InterfaceSize>() {
                place_traffic_lights(window, state.get());
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, event);
}

/// The minimum size grown by `z`, no larger than `area` (the work area in
/// logical px).
pub fn min_size_within(z: f64, area: Option<(f64, f64)>) -> (f64, f64) {
    let (mut w, mut h) = (MIN_W * z, MIN_H * z);
    if let Some((aw, ah)) = area {
        w = w.min(aw);
        h = h.min(ah);
    }
    (w.round(), h.round())
}

fn min_size(z: f64, monitor: Option<&Monitor>) -> LogicalSize<f64> {
    let area = monitor.map(|m| {
        let a = m.work_area().size.to_logical::<f64>(m.scale_factor());
        (a.width, a.height)
    });
    let (w, h) = min_size_within(z, area);
    LogicalSize::new(w, h)
}

/// Zoom a window just built (still hidden) to the saved size and set its
/// minimum size and traffic lights, before it shows.
pub fn prepare_window(window: &WebviewWindow) -> tauri::Result<()> {
    let z = window.state::<InterfaceSize>().get();
    apply_to(window, z)?;
    #[cfg(target_os = "macos")]
    place_traffic_lights(&window.as_ref().window(), z);
    Ok(())
}

/// Zoom one window to `z` and grow its minimum size, and the window itself
/// if it's now smaller than that.
fn apply_to(window: &WebviewWindow, z: f64) -> tauri::Result<()> {
    window.set_zoom(z)?;
    let monitor = window.current_monitor()?;
    let min = min_size(z, monitor.as_ref());
    // On Windows a new minimum size re-applies the window's size, and that
    // un-maximizes it (tao's set_min_inner_size), also while it is still hidden
    // at start-up. Put it back: on a hidden window this only sets the flag, so
    // nothing flashes, and the window shows maximized.
    let maximized = window.is_maximized()?;
    window.set_min_size(Some(min))?;
    if maximized {
        window.maximize()?;
    }
    if window.is_fullscreen()? || maximized {
        return Ok(());
    }
    let scale = window.scale_factor()?;
    let size = window.inner_size()?.to_logical::<f64>(scale);
    if size.width >= min.width && size.height >= min.height {
        return Ok(());
    }
    let grown = LogicalSize::new(size.width.max(min.width), size.height.max(min.height));
    window.set_size(grown)?;
    // Keep the grown window inside the work area.
    if let Some(m) = monitor {
        let area = m.work_area();
        let pos = window.outer_position()?;
        let outer = window.outer_size()?;
        let max_x = area.position.x + area.size.width as i32 - outer.width as i32;
        let max_y = area.position.y + area.size.height as i32 - outer.height as i32;
        let x = pos.x.min(max_x).max(area.position.x);
        let y = pos.y.min(max_y).max(area.position.y);
        if (x, y) != (pos.x, pos.y) {
            window.set_position(tauri::PhysicalPosition::new(x, y))?;
        }
    }
    Ok(())
}

/// Save `z` (snapped to a step), apply it to every window and tell the pages.
pub fn set(app: &AppHandle, z: f64) -> f64 {
    let z = snap(z);
    app.state::<InterfaceSize>().save(z);
    for window in app.webview_windows().values() {
        if let Err(e) = apply_to(window, z) {
            eprintln!("couldn't apply interface size: {e}");
        }
        #[cfg(target_os = "macos")]
        place_traffic_lights(&window.as_ref().window(), z);
    }
    let _ = app.emit(EVENT, z);
    z
}

#[tauri::command]
pub fn interface_size_get(state: tauri::State<'_, InterfaceSize>) -> f64 {
    state.get()
}

#[tauri::command]
pub fn interface_size_set(app: AppHandle, factor: f64) -> f64 {
    set(&app, factor)
}

#[cfg(test)]
mod tests;
