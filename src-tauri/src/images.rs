//! Images attached to a chat message are copied to app data
//! `chats/images/<sid>/<n>.<ext>`, so the thread JSON only holds the file name.
//! The sidecar reads the bytes from there when it builds a request.

use crate::redact::{b64, b64_decode};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{AppHandle, Manager};

/// Largest image NovaCode attaches (providers refuse bigger ones).
pub const MAX: usize = 5 * 1024 * 1024;

#[derive(Serialize)]
pub struct ImageFile {
    /// `<sid>/<n>.<ext>` under `chats/images/`.
    pub file: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
    /// A data URL for the thumbnail.
    pub url: String,
}

fn data(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn sid_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The image type from the file's first bytes, never from its name.
pub fn sniff(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some(("image/png", "png"))
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("image/jpeg", "jpg"))
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some(("image/gif", "gif"))
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else {
        None
    }
}

/// Checks the bytes and writes them under `chats/images/<sid>/`.
pub fn store(data: &Path, sid: &str, name: &str, bytes: &[u8]) -> Result<ImageFile, String> {
    if !sid_ok(sid) {
        return Err("bad session id".into());
    }
    if bytes.len() > MAX {
        return Err(format!("The image is larger than {} MB.", MAX / 1024 / 1024));
    }
    let (mime, ext) = sniff(bytes).ok_or("Only PNG, JPEG, GIF and WebP images can be attached.")?;
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let file_name = format!("{ms}{:03}.{ext}", SEQ.fetch_add(1, Ordering::Relaxed) % 1000);
    let dir = data.join("chats").join("images").join(sid);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&file_name), bytes).map_err(|e| e.to_string())?;
    let shown: String = name.chars().filter(|c| !c.is_control()).take(120).collect();
    Ok(ImageFile {
        file: format!("{sid}/{file_name}"),
        name: if shown.trim().is_empty() { format!("image.{ext}") } else { shown },
        mime: mime.into(),
        size: bytes.len(),
        url: format!("data:{mime};base64,{}", b64(bytes)),
    })
}

/// `<sid>/<digits>.<ext>` only, so a name can never leave `chats/images/`.
pub fn image_path(data: &Path, file: &str) -> Result<PathBuf, String> {
    let (sid, name) = file.split_once('/').ok_or("bad image name")?;
    let (stem, ext) = name.rsplit_once('.').ok_or("bad image name")?;
    let ok = !stem.is_empty() && stem.len() <= 32 && stem.chars().all(|c| c.is_ascii_digit()) && matches!(ext, "png" | "jpg" | "gif" | "webp");
    if !sid_ok(sid) || !ok {
        return Err("bad image name".into());
    }
    Ok(data.join("chats").join("images").join(sid).join(name))
}

/// Copies a picked image file (from the open dialog) into the session's images.
#[tauri::command]
pub async fn image_import(app: AppHandle, sid: String, path: String) -> Result<ImageFile, String> {
    let d = data(&app)?;
    crate::util::blocking(move || {
        let p = PathBuf::from(&path);
        let len = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
        if len as usize > MAX {
            return Err(format!("The image is larger than {} MB.", MAX / 1024 / 1024));
        }
        let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        store(&d, &sid, &name, &bytes)
    })
    .await
}

/// Saves a pasted image (base64 from the clipboard) into the session's images.
#[tauri::command]
pub async fn image_paste(app: AppHandle, sid: String, name: String, data64: String) -> Result<ImageFile, String> {
    if data64.len() > MAX / 3 * 4 + 8 {
        return Err(format!("The image is larger than {} MB.", MAX / 1024 / 1024));
    }
    let d = data(&app)?;
    crate::util::blocking(move || {
        let bytes = b64_decode(&data64).ok_or("bad image data")?;
        store(&d, &sid, &name, &bytes)
    })
    .await
}

/// A stored image as a data URL, for thumbnails in the thread.
#[tauri::command]
pub async fn image_read(app: AppHandle, file: String) -> Result<String, String> {
    let p = image_path(&data(&app)?, &file)?;
    crate::util::blocking(move || {
        let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
        let (mime, _) = sniff(&bytes).ok_or("not an image")?;
        Ok(format!("data:{mime};base64,{}", b64(&bytes)))
    })
    .await
}

/// Largest picture the chat shows.
const SHOW_MAX: u64 = 20 * 1024 * 1024;

/// SVG is text, so look for the first tag.
fn is_svg(b: &[u8]) -> bool {
    let head = String::from_utf8_lossy(&b[..b.len().min(2048)]);
    let mut s = head.trim_start_matches('\u{feff}').trim_start();
    while let Some(rest) = s.strip_prefix("<?").or_else(|| s.strip_prefix("<!")) {
        let Some(end) = (if rest.starts_with("--") { rest.find("-->").map(|i| i + 3) } else { rest.find('>').map(|i| i + 1) }) else { return false };
        s = rest[end..].trim_start();
    }
    s.starts_with("<svg")
}

/// A local picture as a data URL. Network shares are refused: Windows would sign in to them.
fn show(path: &str) -> Result<String, String> {
    if path.trim().starts_with(['\\', '/']) && path.trim()[1..].starts_with(['\\', '/']) {
        return Err("only pictures on this computer are shown".into());
    }
    let p = crate::reveal::checked(path)?;
    let about = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    if !about.is_file() || about.len() > SHOW_MAX {
        return Err("not a picture, or larger than 20 MB".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    let mime = sniff(&bytes).map(|(m, _)| m).or_else(|| is_svg(&bytes).then_some("image/svg+xml")).ok_or("not a picture")?;
    Ok(format!("data:{mime};base64,{}", b64(&bytes)))
}

#[tauri::command]
pub async fn image_show(path: String) -> Result<String, String> {
    crate::util::blocking(move || show(&path)).await
}

/// Removes an image that was attached and then taken off before sending.
#[tauri::command]
pub async fn image_delete(app: AppHandle, file: String) -> Result<(), String> {
    let p = image_path(&data(&app)?, &file)?;
    crate::util::blocking(move || match std::fs::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];

    #[test]
    fn sniffs_by_content() {
        assert_eq!(sniff(PNG), Some(("image/png", "png")));
        assert_eq!(sniff(&[0xff, 0xd8, 0xff, 0xe0]), Some(("image/jpeg", "jpg")));
        assert_eq!(sniff(b"GIF89a.."), Some(("image/gif", "gif")));
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some(("image/webp", "webp")));
        assert_eq!(sniff(b"<svg>"), None);
    }

    #[test]
    fn shows_pictures_of_this_computer_and_nothing_else() {
        let d = tempfile::tempdir().unwrap();
        let put = |name: &str, bytes: &[u8]| {
            let p = d.path().join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().into_owned()
        };
        assert!(show(&put("a chart.png", PNG)).unwrap().starts_with("data:image/png;base64,"));
        // The content decides, not the name.
        assert!(show(&put("a.png", b"just text")).is_err());
        let svg = b"<?xml version=\"1.0\"?>\n<!-- made by hand -->\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
        assert!(show(&put("b.svg", svg)).unwrap().starts_with("data:image/svg+xml;base64,"));
        assert!(show(&put("c.svg", b"\xef\xbb\xbf  <svg/>")).is_ok());
        assert!(show(&put("d.html", b"<html><svg/></html>")).is_err());
        assert!(show(&d.path().to_string_lossy()).is_err());
        assert!(show(&d.path().join("gone.png").to_string_lossy()).is_err());
        assert!(show("chart.png").is_err());
    }

    #[test]
    fn asks_no_other_computer_for_a_picture() {
        // Windows would sign in with the user's name.
        for p in [r"\\server\share\a.png", "//server/share/a.png", r"\\?\UNC\server\share\a.png", "  //server/a.png", r"\/server/share/a.png"] {
            let t = std::time::Instant::now();
            assert_eq!(show(p).unwrap_err(), "only pictures on this computer are shown", "{p}");
            assert!(t.elapsed().as_millis() < 50, "{p}");
        }
    }

    #[test]
    fn stores_in_the_session_folder_and_checks_names() {
        let d = tempfile::tempdir().unwrap();
        let f = store(d.path(), "s1", "shot.png", PNG).unwrap();
        assert!(f.file.starts_with("s1/") && f.file.ends_with(".png"));
        assert_eq!(f.mime, "image/png");
        assert!(f.url.starts_with("data:image/png;base64,"));
        let p = image_path(d.path(), &f.file).unwrap();
        assert!(p.starts_with(d.path().join("chats").join("images").join("s1")));
        assert_eq!(std::fs::read(p).unwrap(), PNG);
        assert!(store(d.path(), "../x", "a.png", PNG).is_err());
        assert!(store(d.path(), "s1", "a.svg", b"<svg/>").is_err());
        assert!(store(d.path(), "s1", "big.png", &vec![0u8; MAX + 1]).is_err());
        for bad in ["s1/../../x.png", "s1/abc.png", "s1/1.exe", "..\\x/1.png", "1.png"] {
            assert!(image_path(d.path(), bad).is_err(), "{bad}");
        }
    }
}
