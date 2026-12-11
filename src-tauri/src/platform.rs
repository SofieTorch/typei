//! Platform-specific window chrome, input, and clipboard helpers (macOS AppKit, Linux GTK).

#[cfg(target_os = "macos")]
pub mod window_buttons {
    use objc2_app_kit::{NSAnimatablePropertyContainer, NSAnimationContext, NSButton, NSWindow, NSWindowButton};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::Duration;

    /// How long the sidebar takes to slide in (see FileExplorer.tsx): they fade in after it.
    const SLIDE: Duration = Duration::from_millis(200);
    /// How long they take to fade in or out, in seconds.
    const FADE: f64 = 0.12;
    /// Counts changes: a later step (fading in after the slide, hiding after fading out) only
    /// happens if nothing changed since.
    static CHANGES: AtomicU64 = AtomicU64::new(0);
    /// Whether the app wants them shown (the sidebar's say): in full screen, they're always the
    /// system's to show (moving to the screen's top brings them, with the menu bar).
    static WANTED: AtomicBool = AtomicBool::new(true);

    fn full_screen(window: &tauri::WebviewWindow) -> bool {
        window.is_fullscreen().unwrap_or(false)
    }

    fn set_hidden(window: &tauri::WebviewWindow, hidden: bool) {
        for button in buttons_of(window) {
            button.setAlphaValue(1.0);
            button.setHidden(hidden);
        }
    }

    /// After the window went full screen or back: shown in full screen, as the app wants otherwise.
    pub fn refresh(window: &tauri::WebviewWindow) {
        CHANGES.fetch_add(1, Ordering::SeqCst);
        set_hidden(window, !WANTED.load(Ordering::SeqCst) && !full_screen(window));
    }

    fn buttons_of(window: &tauri::WebviewWindow) -> Vec<objc2::rc::Retained<NSButton>> {
        let Ok(pointer) = window.ns_window() else { return Vec::new() };
        // SAFETY: Tauri's NSWindow for this window, used on the main thread while it's open.
        let ns_window = unsafe { &*(pointer as *const NSWindow) };
        [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton]
            .into_iter()
            .filter_map(|kind| ns_window.standardWindowButton(kind))
            .collect()
    }

    /// Runs `then` on the main thread after `wait`, unless something changed meanwhile.
    fn later(window: &tauri::WebviewWindow, change: u64, wait: Duration, then: impl FnOnce(&tauri::WebviewWindow) + Send + 'static) {
        let window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            let target = window.clone();
            let _ = window.run_on_main_thread(move || {
                if CHANGES.load(Ordering::SeqCst) == change {
                    then(&target);
                }
            });
        });
    }

    fn fade_to(window: &tauri::WebviewWindow, alpha: f64) {
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(FADE);
        for button in buttons_of(window) {
            button.animator().setAlphaValue(alpha);
        }
        NSAnimationContext::endGrouping();
    }

    pub fn show(window: &tauri::WebviewWindow, shown: bool, fade: bool) -> Result<(), String> {
        let change = CHANGES.fetch_add(1, Ordering::SeqCst) + 1;
        WANTED.store(shown, Ordering::SeqCst);
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                if full_screen(&target) {
                    set_hidden(&target, false);
                    return;
                }
                let buttons = buttons_of(&target);
                if !fade {
                    for button in &buttons {
                        button.setAlphaValue(1.0);
                        button.setHidden(!shown);
                    }
                } else if shown {
                    // Once the sidebar has slid in under them.
                    later(&target, change, SLIDE, |window| {
                        for button in buttons_of(window) {
                            button.setAlphaValue(0.0);
                            button.setHidden(false);
                        }
                        fade_to(window, 1.0);
                    });
                } else {
                    // As it starts to leave; then hidden, so they can't be clicked.
                    fade_to(&target, 0.0);
                    later(&target, change, Duration::from_secs_f64(FADE + 0.02), |window| {
                        set_hidden(window, !full_screen(window));
                    });
                }
            })
            .map_err(|e| e.to_string())
    }
}

/// Pinching the trackpad, on Linux: WebKitGTK would zoom the whole window. Instead it's taken
/// first, at the window, and sent to the page as Safari sends it on a Mac ("pinch" events, turned
/// into gesture events in WindowControls.tsx): the PDF reader and a note's pages zoom, as there.
#[cfg(target_os = "linux")]
pub fn take_pinches(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use gtk::prelude::*;
    use tauri::Emitter;

    #[derive(Clone, serde::Serialize)]
    struct Pinch {
        phase: &'static str,
        scale: f64,
        x: f64,
        y: f64,
    }
    fn send(window: &tauri::WebviewWindow, gesture: &gtk::GestureZoom, phase: &'static str) {
        let (x, y) = gesture.bounding_box_center().unwrap_or_default();
        let _ = window.emit_to(window.label(), "pinch", Pinch { phase, scale: gesture.scale_delta(), x, y });
    }

    let gesture = gtk::GestureZoom::new(&window.gtk_window()?);
    // (Before the page's own: claimed there, the pinch doesn't go on to WebKitGTK.)
    gesture.set_propagation_phase(gtk::PropagationPhase::Capture);
    let to = window.clone();
    gesture.connect_begin(move |gesture, _| {
        gesture.set_state(gtk::EventSequenceState::Claimed);
        send(&to, gesture, "start");
    });
    let to = window.clone();
    gesture.connect_scale_changed(move |gesture, _| send(&to, gesture, "change"));
    let to = window.clone();
    gesture.connect_end(move |gesture, _| send(&to, gesture, "end"));
    // (GTK 3 doesn't keep a gesture alive with its window: it's kept for as long as the app runs.)
    std::mem::forget(gesture);
    Ok(())
}
