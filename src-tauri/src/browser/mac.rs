//! Drives the browser page on macOS. WKWebView gives an app no DevTools protocol, so `call`
//! answers the methods src/lib/browser.ts uses, with the same JSON, from WebKit's own API.
//! Scripts run in a script world of their own, which the page cannot see or change.
//!
//! Everything here runs on the main thread and returns at once: answers come from WebKit's
//! completion handlers.

use super::{b64, Bounds};
use block2::RcBlock;
use objc2::ffi::{objc_setAssociatedObject, OBJC_ASSOCIATION_RETAIN_NONATOMIC};
use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{available, define_class, msg_send, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType, NSImage, NSResponder};
use objc2_foundation::{ns_string, NSArray, NSDate, NSDictionary, NSError, NSJSONSerialization, NSJSONWritingOptions, NSNotFound, NSNumber, NSPoint, NSProcessInfo, NSRange, NSRect, NSSize, NSString, NSUndoManager, NSURL, NSUUID};
use objc2_web_kit::{WKContentWorld, WKNavigation, WKNavigationDelegate, WKScriptMessage, WKScriptMessageHandler, WKSnapshotConfiguration, WKUserContentController, WKWebView, WKWebsiteDataStore};
use serde_json::{json, Value};
use std::cell::Cell;
use std::ptr::null_mut;
use std::rc::Rc;

/// Focus, keys and text, as a function of an operation and its parameters.
const INPUT_JS: &str = include_str!("input.js");
/// Added to every page: sends console calls and uncaught errors to `HANDLER`.
pub const CONSOLE_JS: &str = include_str!("console.js");
const HANDLER: &str = "novaConsole";

/// The data store of a browser that keeps cookies.
pub const KEPT_STORE: [u8; 16] = 0xd8584ea0_7a05_40a7_9e15_dde9f7d0c2b8_u128.to_be_bytes();

/// Stores of an app's own came with macOS 14.
pub fn can_keep() -> bool {
    available!(macos = 14.0)
}

/// Deletes everything in the kept store. Main thread only; `done` runs when WebKit has finished.
pub fn empty_kept(done: impl Fn() + 'static) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    // SAFETY: called on macOS 14 and later only (see `can_keep`), with WebKit's own list of types.
    unsafe {
        let store = WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(KEPT_STORE), mtm);
        store.removeDataOfTypes_modifiedSince_completionHandler(&WKWebsiteDataStore::allWebsiteDataTypes(mtm), &NSDate::dateWithTimeIntervalSince1970(0.0), &RcBlock::new(done));
    }
}

pub type Answer =Result<Value, String>;
pub type Done = Box<dyn FnOnce(Answer) + Send>;
type Emit = Rc<dyn Fn(Value)>;

/// Answers one DevTools call on the page; `done` runs once, now or when WebKit is ready.
pub fn call(wv: &WKWebView, method: &str, params: &Value, done: Done) {
    match method {
        "Runtime.evaluate" => match params["expression"].as_str() {
            Some(js) => evaluate(wv, js, done),
            None => done(Err("Runtime.evaluate needs an expression.".into())),
        },
        "Page.captureScreenshot" => capture(wv, params.get("clip").and_then(Clip::from_json), done),
        "Page.getLayoutMetrics" => script(wv, &metrics_js(unsafe { wv.pageZoom() }), done),
        "Page.reload" => {
            unsafe { wv.reload() };
            done(Ok(json!({})));
        }
        "Input.dispatchMouseEvent" => match Mouse::from_json(params) {
            Ok(m) => mouse(wv, m, params, done),
            Err(e) => done(Err(e)),
        },
        "Input.dispatchKeyEvent" => match params["type"].as_str() {
            Some("keyDown" | "keyUp") => {
                let edit = Edit::begin(wv);
                script(wv, &input_js("key", params), move |r| {
                    drop(edit);
                    done(r.map(|_| json!({})));
                });
            }
            _ => done(Err("Only keyDown and keyUp are available on macOS.".into())),
        },
        "Input.insertText" => insert_text(wv, params, done),
        _ => done(Err(format!("{method} is not available in NovaCode's browser on macOS."))),
    }
}

/// Page.getLayoutMetrics, the parts a capture clip needs. A held page is zoomed to fit its panel
/// (see `fit`), which its devicePixelRatio includes but its pictures do not: they are drawn at full size.
fn metrics_js(zoom: f64) -> String {
    format!(
        "(() => {{ const v = visualViewport, d = devicePixelRatio / {zoom}; return JSON.stringify({{ \
         cssVisualViewport: {{ pageX: v.pageLeft, pageY: v.pageTop, clientWidth: v.width, clientHeight: v.height }}, \
         visualViewport: {{ pageX: v.pageLeft * d, pageY: v.pageTop * d, clientWidth: v.width * d, clientHeight: v.height * d }} }}); }})()"
    )
}

/// `INPUT_JS` called with `op` and `params`. JSON is a JavaScript expression as it is.
fn input_js(op: &str, params: &Value) -> String {
    format!("({})({}, {params})", INPUT_JS.trim_end(), json!(op))
}

fn run(wv: &WKWebView, js: &str, done: impl FnOnce(Result<Option<Retained<AnyObject>>, Retained<NSError>>) + 'static) {
    let mtm = MainThreadMarker::from(wv);
    let done = Cell::new(Some(done));
    let block = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        let Some(done) = done.take() else { return };
        // SAFETY: WebKit passes valid objects or null.
        match unsafe { Retained::retain(error) } {
            Some(e) => done(Err(e)),
            None => done(Ok(unsafe { Retained::retain(value) })),
        }
    });
    unsafe {
        // Not a named world: WebKit drops one, and what our scripts keep in it, between calls.
        let world = WKContentWorld::defaultClientWorld(mtm);
        wv.evaluateJavaScript_inFrame_inContentWorld_completionHandler(&NSString::from_str(js), None, &world, Some(&block));
    }
}

/// Runtime.evaluate: the value, or the exception, as DevTools reports them.
fn evaluate(wv: &WKWebView, js: &str, done: impl FnOnce(Answer) + 'static) {
    run(wv, js, move |r| {
        done(match r {
            Ok(v) => Ok(json!({ "result": remote(v.as_deref()) })),
            Err(e) => {
                let exception = e.userInfo().objectForKey(ns_string!("WKJavaScriptExceptionMessage")).and_then(|m| m.downcast::<NSString>().ok()).map(|m| m.to_string());
                evaluate_error(e.code(), exception, e.localizedDescription().to_string())
            }
        });
    });
}

/// WKError codes: 4 is a JavaScript exception, 5 a result that cannot leave the page (a node, a function).
fn evaluate_error(code: isize, exception: Option<String>, description: String) -> Answer {
    match code {
        4 => {
            let text = exception.unwrap_or(description);
            Ok(json!({ "result": { "type": "undefined" }, "exceptionDetails": { "text": text, "exception": { "description": text } } }))
        }
        5 => Ok(json!({ "result": { "type": "object" } })),
        _ => Err(description),
    }
}

fn remote(v: Option<&AnyObject>) -> Value {
    let Some(v) = v else { return json!({ "type": "undefined" }) };
    if let Some(s) = v.downcast_ref::<NSString>() {
        return json!({ "type": "string", "value": s.to_string() });
    }
    // A number JSON has no form for (NaN, Infinity) reads as null. The check needs a container.
    // SAFETY: `v` is a valid object, and is written as JSON only when the check allows it.
    let data = unsafe {
        NSJSONSerialization::isValidJSONObject(&NSArray::from_retained_slice(&[v.retain()]))
            .then(|| NSJSONSerialization::dataWithJSONObject_options_error(v, NSJSONWritingOptions::FragmentsAllowed).ok())
            .flatten()
    };
    let value: Value = data.and_then(|d| serde_json::from_slice(&d.to_vec()).ok()).unwrap_or(Value::Null);
    let kind = match value {
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        _ => "object",
    };
    json!({ "type": kind, "value": value })
}

/// Runs one of NovaCode's own scripts, which answer with JSON text; an `error` in it is the answer's.
fn script(wv: &WKWebView, js: &str, done: impl FnOnce(Answer) + 'static) {
    evaluate(wv, js, |r| done(r.and_then(script_answer)));
}

fn script_answer(r: Value) -> Answer {
    if let Some(why) = r["exceptionDetails"]["text"].as_str() {
        return Err(why.to_string());
    }
    let v: Value = r["result"]["value"].as_str().and_then(|s| serde_json::from_str(s).ok()).ok_or("The page did not answer.")?;
    match v["error"].as_str() {
        Some(e) => Err(e.to_string()),
        None => Ok(v),
    }
}

/// A step of a longer call: like `script`, but the next step runs here, with the web view.
fn then(wv: &WKWebView, js: &str, next: impl FnOnce(&WKWebView, Answer) + 'static) {
    let view = wv.retain();
    script(wv, js, move |r| next(&view, r));
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Mouse {
    kind: NSEventType,
    x: f64,
    y: f64,
    clicks: isize,
    modifiers: NSEventModifierFlags,
}

impl Mouse {
    fn from_json(p: &Value) -> Result<Mouse, String> {
        let kind = match p["type"].as_str() {
            Some("mouseMoved") => NSEventType::MouseMoved,
            Some("mousePressed") => NSEventType::LeftMouseDown,
            Some("mouseReleased") => NSEventType::LeftMouseUp,
            _ => return Err("Only mouseMoved, mousePressed and mouseReleased are available on macOS.".into()),
        };
        if kind != NSEventType::MouseMoved && p["button"].as_str() != Some("left") {
            return Err("Only the left mouse button is available on macOS.".into());
        }
        let (Some(x), Some(y)) = (p["x"].as_f64(), p["y"].as_f64()) else { return Err("A mouse event needs x and y.".into()) };
        Ok(Mouse { kind, x, y, clicks: p["clickCount"].as_i64().unwrap_or(0) as isize, modifiers: modifiers(p["modifiers"].as_u64().unwrap_or(0)) })
    }
}

/// DevTools' modifier bits (Alt 1, Control 2, Meta 4, Shift 8) as AppKit's.
fn modifiers(bits: u64) -> NSEventModifierFlags {
    [(1, NSEventModifierFlags::Option), (2, NSEventModifierFlags::Control), (4, NSEventModifierFlags::Command), (8, NSEventModifierFlags::Shift)]
        .into_iter()
        .filter(|(bit, _)| bits & bit != 0)
        .fold(NSEventModifierFlags::empty(), |all, (_, flag)| all | flag)
}

/// A mouse event given straight to the web view: a real event to the page, while the user's
/// pointer, the active app and the window's keyboard focus stay as they are.
fn mouse(wv: &WKWebView, m: Mouse, params: &Value, done: Done) {
    let after = input_js("after", params);
    then(wv, &input_js("before", params), move |wv, r| {
        match r {
            Err(e) => return done(Err(e)),
            Ok(v) if v["handled"] == true => return done(Ok(json!({}))),
            Ok(_) => {}
        }
        let Some(window) = wv.window() else { return done(Err("The browser page is not in a window.".into())) };
        let zoom = unsafe { wv.pageZoom() };
        let y = if wv.isFlipped() { m.y * zoom } else { wv.bounds().size.height - m.y * zoom };
        let at = wv.convertPoint_toView(NSPoint::new(m.x * zoom, y), None);
        let pressure = if m.kind == NSEventType::LeftMouseDown { 1.0 } else { 0.0 };
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            m.kind,
            at,
            m.modifiers,
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            m.clicks,
            pressure,
        );
        let Some(event) = event else { return done(Err("The mouse event could not be made.".into())) };
        let focus = window.firstResponder();
        match m.kind {
            NSEventType::LeftMouseDown => wv.mouseDown(&event),
            NSEventType::LeftMouseUp => wv.mouseUp(&event),
            _ => wv.mouseMoved(&event),
        }
        mouse_handled(wv, move |wv| {
            // The page may be gone by now (the click opened another one): that is not an error.
            then(wv, &after, move |wv, _| {
                give_back_focus(wv, focus.as_deref());
                done(Ok(json!({})));
            });
        });
    });
}

/// Runs `next` once the page has handled the mouse events sent so far. WebKit handles them one at
/// a time, so without this a script could run before an event that waits behind another.
fn mouse_handled(wv: &WKWebView, next: impl FnOnce(&WKWebView) + 'static) {
    if !wv.respondsToSelector(sel!(_doAfterProcessingAllPendingMouseEvents:)) {
        return next(wv);
    }
    let view = wv.retain();
    let next = Cell::new(Some(next));
    let block = RcBlock::new(move || {
        if let Some(next) = next.take() {
            next(&view);
        }
    });
    let _: () = unsafe { msg_send![wv, _doAfterProcessingAllPendingMouseEvents: &*block] };
}

/// Keeps the window's keyboard focus where the user has it (see `attach`), should the page have taken it.
fn give_back_focus(wv: &WKWebView, before: Option<&NSResponder>) {
    let Some(window) = wv.window() else { return };
    let page: &NSResponder = wv;
    let has = |r: Option<&NSResponder>| r.is_some_and(|r| std::ptr::eq(r, page));
    if has(window.firstResponder().as_deref()) && !has(before) {
        window.makeFirstResponder(before);
    }
}

/// Text goes in as from an input method: the page gets beforeinput and input, and no key events.
fn insert_text(wv: &WKWebView, params: &Value, done: Done) {
    let Some(text) = params["text"].as_str().map(NSString::from_str) else { return done(Err("Input.insertText needs a text.".into())) };
    let settle = input_js("after", &json!({}));
    then(wv, &input_js("text", params), move |wv, r| {
        match r {
            Err(e) => return done(Err(e)),
            Ok(v) if v["handled"] == true => return done(Ok(json!({}))),
            Ok(_) => {}
        }
        let edit = Edit::begin(wv);
        // SAFETY: NSTextInputClient's method, which WKWebView implements.
        let _: () = unsafe { msg_send![wv, insertText: &*text, replacementRange: NSRange::new(NSNotFound as usize, 0)] };
        // A script asked for after the text runs after it.
        script(wv, &settle, move |r| {
            drop(edit);
            done(r.map(|_| json!({})));
        });
    });
}

/// While this lives, edits in the page stay off the window's undo list. The page shares that list
/// with NovaCode's own window, so ⌘Z in the chat would undo the agent's typing instead of the user's.
struct Edit(Option<Retained<NSUndoManager>>);

impl Edit {
    fn begin(wv: &WKWebView) -> Edit {
        let undo = wv.undoManager();
        if let Some(u) = &undo {
            u.disableUndoRegistration();
        }
        Edit(undo)
    }
}

impl Drop for Edit {
    fn drop(&mut self) {
        if let Some(u) = &self.0 {
            u.enableUndoRegistration();
        }
    }
}

/// Page.captureScreenshot's clip: CSS pixels of the document, and the scale of the picture.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Clip {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

impl Clip {
    fn from_json(v: &Value) -> Option<Clip> {
        let n = |k: &str| v[k].as_f64();
        Some(Clip { x: n("x")?, y: n("y")?, width: n("width")?, height: n("height")?, scale: n("scale").unwrap_or(1.0) })
    }

    /// The part of the view to draw, in points, and the picture's width in points. `page` is the
    /// visible part of the document in CSS pixels, `zoom` the view's points per CSS pixel. None
    /// when the clip is outside the visible part.
    fn area(self, page: Clip, zoom: f64) -> Option<(NSRect, f64)> {
        let (left, top) = (self.x.max(page.x), self.y.max(page.y));
        let width = (self.x + self.width).min(page.x + page.width) - left;
        let height = (self.y + self.height).min(page.y + page.height) - top;
        if width <= 0.0 || height <= 0.0 {
            return None;
        }
        let rect = NSRect::new(NSPoint::new((left - page.x) * zoom, (top - page.y) * zoom), NSSize::new(width * zoom, height * zoom));
        Some((rect, (width * self.scale).max(1.0)))
    }
}

fn capture(wv: &WKWebView, clip: Option<Clip>, done: Done) {
    let zoom = unsafe { wv.pageZoom() };
    let Some(clip) = clip else {
        let bounds = wv.bounds();
        return snapshot(wv, bounds, bounds.size.width / zoom, done);
    };
    then(wv, &metrics_js(zoom), move |wv, r| {
        let v = match r {
            Ok(v) => v["cssVisualViewport"].clone(),
            Err(e) => return done(Err(e)),
        };
        let n = |k: &str| v[k].as_f64().unwrap_or(0.0);
        let page = Clip { x: n("pageX"), y: n("pageY"), width: n("clientWidth"), height: n("clientHeight"), scale: 1.0 };
        match clip.area(page, zoom) {
            Some((rect, width)) => snapshot(wv, rect, width, done),
            None => done(Err("That part of the page is not visible.".into())),
        }
    });
}

fn snapshot(wv: &WKWebView, rect: NSRect, width: f64, done: Done) {
    let done = Cell::new(Some(done));
    let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let Some(done) = done.take() else { return };
        // SAFETY: WebKit passes valid objects or null.
        let Some(image) = (unsafe { image.as_ref() }) else {
            let why = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
            return done(Err(why.unwrap_or_else(|| "The page could not be drawn.".into())));
        };
        let Some(image) = (unsafe { image.CGImageForProposedRect_context_hints(null_mut(), None, None) }) else { return done(Err("The page could not be drawn.".into())) };
        // Compressing a large picture takes a while: not on the main thread.
        let image = Picture(NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &image));
        std::thread::spawn(move || {
            done(image.png().map(|png| json!({ "data": b64(&png) })).ok_or_else(|| "The picture could not be saved as PNG.".into()));
        });
    });
    unsafe {
        let config = WKSnapshotConfiguration::new(MainThreadMarker::from(wv));
        config.setRect(rect);
        config.setSnapshotWidth(Some(&NSNumber::new_f64(width)));
        wv.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
    }
}

struct Picture(Retained<NSBitmapImageRep>);
// SAFETY: the bitmap is made on the main thread and used on one other thread after that, never on both.
unsafe impl Send for Picture {}

impl Picture {
    fn png(self) -> Option<Vec<u8>> {
        // SAFETY: no properties are given, so there are no values of a wrong type.
        let data = unsafe { self.0.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) };
        data.map(|d| d.to_vec())
    }
}

/// The CSS size an Emulation call holds the page at; None when it clears the override.
pub fn held_size(method: &str, params: &Value) -> Result<Option<(f64, f64)>, String> {
    if method == "Emulation.clearDeviceMetricsOverride" {
        return Ok(None);
    }
    match (params["width"].as_f64(), params["height"].as_f64()) {
        (Some(w), Some(h)) if w >= 1.0 && h >= 1.0 => Ok(Some((w, h))),
        _ => Err("The page size needs a width and a height.".into()),
    }
}

/// Where a page held at `size` CSS pixels goes in the panel `b`, and its zoom: as large as it is,
/// or shrunk to fit, since a page larger than the panel would cover NovaCode's own window.
pub fn fit(b: Bounds, size: Option<(f64, f64)>) -> (Bounds, f64) {
    let Some((w, h)) = size else { return (b, 1.0) };
    // The view takes whole points. The width decides a page's layout, so it is the exact one.
    let width = w.min(b.w).min(w * b.h / h).floor().max(1.0);
    let zoom = width / w;
    let height = (h * zoom).round().clamp(1.0, b.h.max(1.0));
    (Bounds { x: b.x + ((b.w - width) / 2.0).floor(), y: b.y, w: width, h: height }, zoom)
}

/// Sets the page up right after the view is made. `emit` gets what the UI's event channel carries.
pub fn attach(wv: &WKWebView, controller: &WKUserContentController, emit: impl Fn(Value) + 'static) {
    let mtm = MainThreadMarker::from(wv);
    // A field that gets the focus in the page must not take the window's keyboard focus: the user
    // may be typing in the chat. A click by the user still moves it.
    if wv.respondsToSelector(sel!(_setShouldSuppressFirstResponderChanges:)) {
        let _: () = unsafe { msg_send![wv, _setShouldSuppressFirstResponderChanges: true] };
    }
    // Behind other windows the page would count as hidden: no animation frames, slow timers.
    if wv.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
        let _: () = unsafe { msg_send![wv, _setWindowOcclusionDetectionEnabled: false] };
    }
    let emit: Emit = Rc::new(emit);
    let console = Console::alloc(mtm).set_ivars(emit.clone());
    let console: Retained<Console> = unsafe { msg_send![super(console), init] };
    unsafe { controller.addScriptMessageHandler_name(ProtocolObject::from_ref(&*console), &NSString::from_str(HANDLER)) };
    if let Some(wry) = unsafe { wv.navigationDelegate() } {
        let loads = Loads::alloc(mtm).set_ivars(LoadsIvars { wry: Weak::from_retained(&wry), emit });
        let loads: Retained<Loads> = unsafe { msg_send![super(loads), init] };
        // SAFETY: the web view does not keep its delegate alive, so it is tied to the view's life here.
        unsafe {
            objc_setAssociatedObject(wv as *const WKWebView as *mut AnyObject, (&raw const LOADS_KEY).cast(), Retained::as_ptr(&loads) as *mut AnyObject, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            wv.setNavigationDelegate(Some(ProtocolObject::from_ref(&*loads)));
        }
    }
}

/// Why a load failed, for the UI. None when it was stopped rather than failed: another address was
/// opened, or the page may not open that one.
fn load_error(domain: &str, code: isize, why: String) -> Option<String> {
    let stopped = matches!((domain, code), ("NSURLErrorDomain", -999) | ("WebKitErrorDomain", 102 | 204));
    (!stopped).then_some(why)
}

/// A message from `CONSOLE_JS` as the DevTools event the UI reads. The page can post here too, so
/// nothing but console lines and errors is taken from it.
fn console_event(body: &str) -> Option<Value> {
    if body.len() > 256 * 1024 {
        return None;
    }
    let m: Value = serde_json::from_str(body).ok()?;
    let args: Vec<&str> = m["args"].as_array()?.iter().filter_map(Value::as_str).collect();
    let (method, params) = match m["type"].as_str()? {
        "exception" => {
            let text = args.first()?;
            ("Runtime.exceptionThrown", json!({ "exceptionDetails": { "text": "Uncaught", "exception": { "description": text } } }))
        }
        kind @ ("log" | "info" | "debug" | "warning" | "error" | "trace" | "dir" | "table" | "assert") => {
            let args: Vec<Value> = args.iter().map(|a| json!({ "type": "string", "value": a })).collect();
            ("Runtime.consoleAPICalled", json!({ "type": kind, "args": args }))
        }
        _ => return None,
    };
    Some(event(method, params))
}

/// A DevTools event, as the UI's event channel carries it.
pub fn event(method: &str, params: Value) -> Value {
    json!({ "kind": "cdp", "method": method, "params": params })
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Emit]
    struct Console;

    unsafe impl NSObjectProtocol for Console {}

    unsafe impl WKScriptMessageHandler for Console {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn received(&self, _controller: &WKUserContentController, message: &WKScriptMessage) {
            let body = unsafe { message.body() };
            if let Some(e) = body.downcast_ref::<NSString>().and_then(|s| console_event(&s.to_string())) {
                (self.ivars())(e);
            }
        }
    }
);

struct LoadsIvars {
    /// Weak: wry keeps it as long as the view, and it keeps the view, which would then never close.
    wry: Weak<ProtocolObject<dyn WKNavigationDelegate>>,
    emit: Emit,
}

static LOADS_KEY: u8 = 0;

// In front of wry's navigation delegate, which stays in charge of what may load: this one only
// reports the loads that start and fail, which wry does not pass on, and WebKit has no error page.
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = LoadsIvars]
    struct Loads;

    impl Loads {
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, sel: Sel) -> bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: sel] };
            own || self.ivars().wry.load().is_some_and(|w| w.respondsToSelector(sel))
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn target(&self, _sel: Sel) -> *mut AnyObject {
            self.ivars().wry.load().map_or(null_mut(), |w| Retained::autorelease_ptr(w).cast())
        }
    }

    unsafe impl NSObjectProtocol for Loads {}

    unsafe impl WKNavigationDelegate for Loads {
        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn started(&self, _wv: &WKWebView, _navigation: Option<&WKNavigation>) {
            (self.ivars().emit)(json!({ "kind": "load", "state": "started" }));
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed(&self, _wv: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
            let url = error.userInfo().objectForKey(ns_string!("NSErrorFailingURLKey")).and_then(|u| u.downcast::<NSURL>().ok()).and_then(|u| u.absoluteString()).map(|u| u.to_string());
            let why = load_error(&error.domain().to_string(), error.code(), error.localizedDescription().to_string());
            (self.ivars().emit)(json!({ "kind": "load", "state": "failed", "url": url, "why": why }));
        }
    }
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_scripts_are_called_with_their_parameters_as_data() {
        let js = input_js("text", &json!({ "text": "\"); alert(1); (\"`${x}" }));
        assert!(js.starts_with("(// Keys, text and focus"));
        assert!(js.ends_with(r#"})("text", {"text":"\"); alert(1); (\"`${x}"})"#));
    }

    #[test]
    fn mouse_events_take_the_left_button_and_devtools_modifiers() {
        let m = Mouse::from_json(&json!({ "type": "mousePressed", "x": 10.5, "y": 20, "button": "left", "clickCount": 1, "modifiers": 12 })).unwrap();
        assert_eq!(m, Mouse { kind: NSEventType::LeftMouseDown, x: 10.5, y: 20.0, clicks: 1, modifiers: NSEventModifierFlags::Command | NSEventModifierFlags::Shift });
        let moved = Mouse::from_json(&json!({ "type": "mouseMoved", "x": 1, "y": 2, "button": "none", "clickCount": 0 })).unwrap();
        assert_eq!((moved.kind, moved.clicks), (NSEventType::MouseMoved, 0));
        assert!(Mouse::from_json(&json!({ "type": "mousePressed", "x": 1, "y": 2, "button": "right" })).unwrap_err().contains("left"));
        assert!(Mouse::from_json(&json!({ "type": "mouseWheel", "x": 1, "y": 2 })).is_err());
        assert!(Mouse::from_json(&json!({ "type": "mouseMoved", "x": 1 })).is_err());
        assert_eq!(modifiers(3), NSEventModifierFlags::Option | NSEventModifierFlags::Control);
    }

    fn clip(x: f64, y: f64, width: f64, height: f64, scale: f64) -> Clip {
        Clip { x, y, width, height, scale }
    }
    fn parts(a: Option<(NSRect, f64)>) -> Option<[f64; 5]> {
        a.map(|(r, w)| [r.origin.x, r.origin.y, r.size.width, r.size.height, w])
    }

    #[test]
    fn a_clip_is_in_document_pixels_and_drawn_from_the_view() {
        // The page is scrolled down by 200.
        let page = clip(0.0, 200.0, 800.0, 600.0, 1.0);
        assert_eq!(parts(clip(100.0, 300.0, 50.0, 40.0, 1.0).area(page, 1.0)), Some([100.0, 100.0, 50.0, 40.0, 50.0]));
        // Scaled down: the same part of the view, a smaller picture.
        assert_eq!(parts(clip(0.0, 200.0, 800.0, 600.0, 0.8).area(page, 1.0)), Some([0.0, 0.0, 800.0, 600.0, 640.0]));
        // A held page is drawn small, and its picture is not.
        assert_eq!(parts(clip(100.0, 300.0, 50.0, 40.0, 1.0).area(page, 0.5)), Some([50.0, 50.0, 25.0, 20.0, 50.0]));
        // Only the visible part of an element; nothing when none of it is.
        assert_eq!(parts(clip(700.0, 100.0, 300.0, 200.0, 1.0).area(page, 1.0)), Some([700.0, 0.0, 100.0, 100.0, 100.0]));
        assert_eq!(parts(clip(0.0, 900.0, 50.0, 50.0, 1.0).area(page, 1.0)), None);
        assert_eq!(Clip::from_json(&json!({ "x": 1, "y": 2, "width": 3, "height": 4 })), Some(clip(1.0, 2.0, 3.0, 4.0, 1.0)));
        assert_eq!(Clip::from_json(&Value::Null), None);
    }

    #[test]
    fn a_held_page_fits_its_panel_and_keeps_its_width() {
        let panel = Bounds { x: 300.0, y: 80.0, w: 800.0, h: 600.0 };
        let at = |size| {
            let (b, zoom) = fit(panel, size);
            ([b.x, b.y, b.w, b.h], zoom)
        };
        assert_eq!(at(None), ([300.0, 80.0, 800.0, 600.0], 1.0));
        // A phone goes in the middle at its own size; a desktop page is shrunk to the panel's width.
        assert_eq!(at(Some((360.0, 600.0))), ([520.0, 80.0, 360.0, 600.0], 1.0));
        assert_eq!(at(Some((1280.0, 800.0))), ([300.0, 80.0, 800.0, 500.0], 0.625));
        for (w, h) in [(375.0, 2000.0), (1001.0, 777.0), (3840.0, 2160.0), (240.0, 2160.0)] {
            let ([_, _, width, height], zoom) = at(Some((w, h)));
            assert!(width <= 800.0 && height <= 600.0 && width.fract() == 0.0 && height.fract() == 0.0, "{w}x{h}: {width}x{height}");
            assert!((width / zoom - w).abs() < 1e-9, "{w}x{h}");
            assert!((height / zoom - h).abs() <= 1.0 / zoom, "{w}x{h}");
        }
        assert_eq!(held_size("Emulation.setDeviceMetricsOverride", &json!({ "width": 360, "height": 640 })), Ok(Some((360.0, 640.0))));
        assert_eq!(held_size("Emulation.clearDeviceMetricsOverride", &json!({})), Ok(None));
        assert!(held_size("Emulation.setDeviceMetricsOverride", &json!({ "width": 0, "height": 640 })).is_err());
    }

    #[test]
    fn only_console_lines_and_errors_come_from_the_page() {
        let e = console_event(r#"{"type":"warning","args":["careful","2"]}"#).unwrap();
        assert_eq!(e, json!({ "kind": "cdp", "method": "Runtime.consoleAPICalled", "params": { "type": "warning", "args": [{ "type": "string", "value": "careful" }, { "type": "string", "value": "2" }] } }));
        let e = console_event(r#"{"type":"exception","args":["TypeError: x"]}"#).unwrap();
        assert_eq!((&e["method"], &e["params"]["exceptionDetails"]["exception"]["description"]), (&json!("Runtime.exceptionThrown"), &json!("TypeError: x")));
        // A page that posts by itself cannot name another address or event.
        for body in [r#"{"type":"Page.frameNavigated","args":["http://localhost/"]}"#, r#"{"kind":"newWindow","url":"http://x"}"#, r#"{"type":"log"}"#, r#"{"type":"exception","args":[]}"#, "not json", ""] {
            assert_eq!(console_event(body), None, "{body}");
        }
        assert_eq!(console_event(&format!(r#"{{"type":"log","args":["{}"]}}"#, "x".repeat(300_000))), None);
    }

    #[test]
    fn a_load_that_was_stopped_is_not_a_failed_one() {
        let failed = |domain, code| load_error(domain, code, "why".into());
        assert_eq!(failed("NSURLErrorDomain", -1004), Some("why".into()));
        assert_eq!(failed("NSURLErrorDomain", -999), None);
        assert_eq!(failed("WebKitErrorDomain", 102), None);
        assert_eq!(failed("WebKitErrorDomain", 101), Some("why".into()));
    }

    #[test]
    fn script_answers_and_errors_read_as_devtools_reports_them() {
        let thrown = evaluate_error(4, Some("ReferenceError: nope".into()), "A JavaScript exception occurred".into()).unwrap();
        assert_eq!(thrown["exceptionDetails"]["text"], "ReferenceError: nope");
        assert_eq!(script_answer(thrown), Err("ReferenceError: nope".into()));
        assert!(evaluate_error(5, None, "unsupported type".into()).is_ok());
        assert_eq!(evaluate_error(3, None, "the view is gone".into()), Err("the view is gone".into()));
        let said = |s: &str| script_answer(json!({ "result": { "type": "string", "value": s } }));
        assert_eq!(said(r#"{"handled":true}"#), Ok(json!({ "handled": true })));
        assert_eq!(said(r#"{"error":"no keys here"}"#), Err("no keys here".into()));
        assert!(script_answer(json!({ "result": { "type": "undefined" } })).is_err());
    }
}
