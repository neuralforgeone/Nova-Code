import { afterEach, describe, expect, it } from "vitest";
import { errText } from "./errtext";
import { setLang } from "./i18n";

afterEach(() => setLang("en"));

// [raw error from Rust (or git through Rust), English shown, Turkish shown]
const CASES: [string, string, string][] = [
  // git
  ["fatal: not a git repository (or any of the parent directories): .git", "This folder is not a git repository.", "Bu klasör bir git deposu değil."],
  ["On branch main\nnothing to commit, working tree clean", "Nothing to commit: there are no changes.", "Commit'lenecek bir şey yok: değişiklik yok."],
  ["Auto-merging a.rs\nCONFLICT (content): Merge conflict in src/a.rs\nAutomatic merge failed; fix conflicts and then commit the result.", "Merge conflict in src/a.rs. Resolve it, then commit.", "src/a.rs dosyasında merge çakışması var. Çöz, sonra commit'le."],
  ["error: you need to resolve your current index first\nsrc/a.rs: needs merge\nYou have unmerged paths.", "There is a merge conflict. Resolve it, then commit.", "Merge çakışması var. Çöz, sonra commit'le."],
  ["fatal: a branch named 'nova/x' already exists", "A branch named nova/x already exists.", "nova/x adında bir branch zaten var."],
  ["fatal: The current branch nova/x has no upstream branch.", "This branch has no upstream yet. Push it once to set one.", "Bu branch'in henüz upstream'i yok. Bir kez push'layınca ayarlanır."],
  [" ! [rejected]        HEAD -> nova/x (fetch first)\nerror: failed to push some refs to 'https://github.com/o/r.git'\nhint: Updates were rejected because the remote contains work", "The push was refused: the remote has commits this branch does not. Pull or rebase first.", "Push reddedildi: remote'ta bu branch'te olmayan commit'ler var. Önce pull ya da rebase yap."],
  ["error: failed to push some refs to 'https://github.com/o/r.git'", "Could not push to https://github.com/o/r.git.", "https://github.com/o/r.git adresine push'lanamadı."],
  ["remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/o/r.git/'", "Git could not sign in to the remote. Connect again in Settings › Git & GitHub.", "Git remote'a giriş yapamadı. Ayarlar › Git ve GitHub'dan yeniden bağlan."],
  ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "Git could not sign in to the remote. Connect again in Settings › Git & GitHub.", "Git remote'a giriş yapamadı. Ayarlar › Git ve GitHub'dan yeniden bağlan."],
  ["This repository has no remote named origin.", "This repository has no remote named origin.", "Bu depoda origin adında bir remote yok."],
  ["could not run git: program not found", "Could not run git. Is it installed? (program not found)", "Git çalıştırılamadı. Kurulu mu? (program not found)"],
  // worktrees
  ["this folder is not a git repository, so it cannot have worktrees", "This folder is not a git repository, so it cannot have worktrees.", "Bu klasör bir git deposu değil, bu yüzden worktree'si olamaz."],
  ["Preparing worktree (new branch 'nova/x')\nfatal: 'C:/wt/nova-x' already exists", "That worktree folder already exists: C:/wt/nova-x", "Bu worktree klasörü zaten var: C:/wt/nova-x"],
  ["fatal: 'nova/x' is already checked out at 'C:/wt/a'", "nova/x is already checked out in another worktree: C:/wt/a", "nova/x zaten başka bir worktree'de açık: C:/wt/a"],
  ["fatal: 'C:/wt/a' contains modified or untracked files, use --force to delete it", "The worktree has uncommitted changes, so it was not removed: C:/wt/a", "Worktree'de commit'lenmemiş değişiklikler var, bu yüzden kaldırılmadı: C:/wt/a"],
  ["error: failed to delete 'C:/wt/a': Permission denied", "The folder is in use by another program (a terminal or an editor). Close it and try again.", "Klasörü başka bir program (bir terminal ya da editör) kullanıyor. Onu kapat ve yeniden dene."],
  ["The process cannot access the file because it is being used by another process. (os error 32)", "The folder is in use by another program (a terminal or an editor). Close it and try again.", "Klasörü başka bir program (bir terminal ya da editör) kullanıyor. Onu kapat ve yeniden dene."],
  // files: Windows writes the reason in its own language
  ["could not read src/new.ts: The system cannot find the file specified. (os error 2)", "That file or folder does not exist.", "Bu dosya ya da klasör yok."],
  ["could not read no/such/a.md: Sistem belirtilen yolu bulamıyor. (os error 3)", "That file or folder does not exist.", "Bu dosya ya da klasör yok."],
  ["binary file", "binary file", "ikili dosya"],
  // keychain
  ["keychain: No matching credential found", "No key is saved in the system keychain.", "Sistem anahtar zincirinde kayıtlı bir anahtar yok."],
  ["keychain: Couldn't access platform storage: locked", "Could not reach the system keychain: locked", "Sistem anahtar zincirine erişilemedi: locked"],
  ["keychain: Platform failure: code -25293", "The system keychain failed: code -25293", "Sistem anahtar zinciri hata verdi: code -25293"],
  ["keychain: something new", "The system keychain refused: something new", "Sistem anahtar zinciri reddetti: something new"],
  ["the key is empty", "the key is empty", "anahtar boş"],
  // network
  ["error sending request for url (https://api.example.com/v1/models)", "Could not connect to api.example.com. Check your network.", "api.example.com adresine bağlanılamadı. Ağını kontrol et."],
  ["Could not reach GitHub: error sending request for url (https://api.github.com/user)", "Could not reach GitHub: Could not connect to api.github.com. Check your network.", "GitHub'a ulaşılamadı: api.github.com adresine bağlanılamadı. Ağını kontrol et."],
  ["fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com", "Could not find github.com: the name did not resolve. Check your network.", "github.com bulunamadı: ad çözümlenemedi. Ağını kontrol et."],
  ["fatal: unable to access 'https://github.com/o/r.git/': Failed to connect to github.com port 443 after 21 ms: Timed out", "The connection timed out. Check your network and try again.", "Bağlantı zaman aşımına uğradı. Ağını kontrol et ve yeniden dene."],
  ["fatal: unable to access 'https://ghe.local/o/r.git/': SSL certificate problem: self-signed certificate", "The secure connection failed: the server's certificate was not trusted.", "Güvenli bağlantı kurulamadı: sunucunun sertifikasına güvenilmedi."],
  ["fatal: unable to access 'https://x/': The requested URL returned error: 503", "The server answered HTTP 503.", "Sunucu HTTP 503 yanıtını verdi."],
  ["HTTP status client error (404 Not Found) for url (https://u.example/latest.json)", "The server answered HTTP 404.", "Sunucu HTTP 404 yanıtını verdi."],
  ["GitHub refused the token (401). Connect again in Settings › Git & GitHub.", "GitHub refused the token (401). Connect again in Settings › Git & GitHub.", "GitHub token'ı reddetti (401). Ayarlar › Git ve GitHub'dan yeniden bağlan."],
  ["GitHub answered 500 Internal Server Error: busy", "GitHub answered 500: busy", "GitHub 500 yanıtını verdi: busy"],
  // updater (src-tauri/src/updates.rs and the updater plugin)
  ["Update endpoints must use https (plain http only to this computer).", "Update endpoints must use https (plain http only to this computer).", "Güncelleme adresleri https kullanmalı (düz http yalnızca bu bilgisayara)."],
  ["This build has no update signing key, so it cannot update itself.", "This build has no update signing key, so it cannot update itself.", "Bu sürümde güncelleme imza anahtarı yok, bu yüzden kendini güncelleyemez."],
  ["The update download must use https (plain http only to this computer).", "The update download must use https (plain http only to this computer).", "Güncelleme indirmesi https kullanmalı (düz http yalnızca bu bilgisayara)."],
  ["The update was refused: The signature verification failed", "The update was refused: The signature check failed: this update was not signed with NovaCode's key.", "Güncelleme reddedildi: İmza denetimi başarısız: bu güncelleme NovaCode'un anahtarıyla imzalanmamış."],
  ["The update was refused: error sending request for url (https://u.example/x.msi)", "The update was refused: Could not connect to u.example. Check your network.", "Güncelleme reddedildi: u.example adresine bağlanılamadı. Ağını kontrol et."],
  ["Could not fetch a valid release JSON from the remote", "The update endpoint did not send a valid release file.", "Güncelleme adresi geçerli bir sürüm dosyası göndermedi."],
  ["No update is waiting.", "No update is waiting.", "Bekleyen bir güncelleme yok."],
  // crash reports (crash_send)
  ["Set an http(s) crash report endpoint first.", "Set an http(s) crash report endpoint first.", "Önce bir http(s) çökme raporu adresi ayarla."],
  ["The report is too large.", "The report is too large.", "Rapor çok büyük."],
  ["The endpoint answered 500 Internal Server Error", "The server answered HTTP 500.", "Sunucu HTTP 500 yanıtını verdi."],
];

describe("errors from the Rust side", () => {
  it("show in English, with the variable parts kept", () => {
    for (const [raw, en] of CASES) expect(errText(raw), raw).toBe(en);
  });

  it("show in Turkish", () => {
    setLang("tr");
    for (const [raw, , tr] of CASES) expect(errText(raw), raw).toBe(tr);
  });

  it("take strings, Errors and objects with a message", () => {
    setLang("tr");
    expect(errText(new Error("No update is waiting."))).toBe("Bekleyen bir güncelleme yok.");
    expect(errText({ message: "the key is empty" })).toBe("anahtar boş");
    expect(errText(42)).toBe("42");
  });

  it("give the same text when run twice, so a shown error can pass through it again", () => {
    for (const [raw] of CASES) expect(errText(errText(raw)), raw).toBe(errText(raw));
  });

  it("leave the app's own sentences around an error alone", () => {
    expect(errText("Could not save the key in the keychain: x")).toBe("Could not save the key in the keychain: x");
    expect(errText("Authentication failed or was cancelled")).toBe("The install was cancelled, or signing in to install it failed.");
  });

  it("leave unknown and already translated text unchanged", () => {
    setLang("tr");
    expect(errText("something nobody planned for")).toBe("something nobody planned for");
    expect(errText("Bekleyen bir güncelleme yok.")).toBe("Bekleyen bir güncelleme yok.");
    expect(errText("")).toBe("");
  });
});
