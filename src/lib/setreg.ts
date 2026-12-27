// One list of settings sections: it draws the settings nav, answers settings
// search and gives the command palette a "Settings: …" entry per section.
// The mockup (docs/design/novacode-v10.html) has 19 sections.

import { dictionaries } from "./i18n";

export interface SettingsSection {
  id: string;
  title: string;
  group: "GENERAL" | "AI" | "WORKSPACE" | "AUTOMATION" | "APP";
  /** Words settings search also matches (what is on the page). */
  keywords: string;
  /** The same in Turkish; search matches either language. */
  keywordsTr?: string;
}

export const SECTIONS: readonly SettingsSection[] = [
  { id: "general", title: "General", group: "GENERAL", keywords: "language turkish english motion reduce animation boot density compact welcome onboarding tray menu bar close background", keywordsTr: "dil türkçe ingilizce hareket azalt animasyon açılış yoğunluk sıkı hoş geldin tepsi menü çubuğu kapat arka plan" },
  { id: "appearance", title: "Appearance", group: "GENERAL", keywords: "look theme accent colors motion panel sizes soft hard paper", keywordsTr: "görünüm tema vurgu renk renkler hareket animasyon panel boyut yumuşak sert kâğıt koyu açık" },
  { id: "keys", title: "Keyboard shortcuts", group: "GENERAL", keywords: "keybindings hotkeys keys", keywordsTr: "klavye kısayol kısayollar tuş tuşlar" },
  { id: "editor", title: "Editor", group: "GENERAL", keywords: "font size tab width word wrap line numbers code", keywordsTr: "düzenleyici yazı boyutu sekme genişliği satır kaydırma satır numaraları kod" },
  { id: "notify", title: "Notifications", group: "GENERAL", keywords: "notifications taskbar flash dock bounce sound needs you attention finished failed popup toast", keywordsTr: "bildirim bildirimler görev çubuğu yanıp sönme ses dikkat bitti başarısız açılır" },
  { id: "providers", title: "Providers", group: "AI", keywords: "models api key anthropic openai ollama lm studio muse endpoint", keywordsTr: "sağlayıcı sağlayıcılar model modeller api anahtar adres bağlan" },
  { id: "agent", title: "Agent", group: "AI", keywords: "approvals effort auto compact context instructions agents.md nova.md global allowed never allowed commands deny block goal turn limit", keywordsTr: "onay onaylar efor otomatik sıkıştırma bağlam düşünme talimat talimatlar genel izinli yasak komut komutlar hedef tur sınırı" },
  { id: "agents", title: "Agents", group: "AI", keywords: "roles build plan review explore custom role system prompt allowed tools subagents per project", keywordsTr: "rol roller geliştir planla incele keşfet özel sistem prompt izinli araçlar alt agent proje" },
  { id: "skills", title: "Skills", group: "AI", keywords: "skill.md skills catalog import folder enable disable plugins", keywordsTr: "beceri beceriler katalog içe aktar klasör aç kapat etkinleştir eklenti eklentiler" },
  { id: "mcp", title: "MCP", group: "AI", keywords: "mcp servers stdio http tools model context protocol trust plugins", keywordsTr: "sunucu sunucular araçlar güven eklenti eklentiler" },
  { id: "hooks", title: "Hooks", group: "AI", keywords: "hooks before tool after tool session start prompt submit stop block command trust", keywordsTr: "kanca araçtan önce araçtan sonra oturum başlangıç gönder dur engelle komut güven" },
  { id: "memory", title: "Memory", group: "AI", keywords: "memories remember project global", keywordsTr: "bellek anı hatırla proje genel" },
  { id: "envs", title: "Environments", group: "WORKSPACE", keywords: "worktree local container ssh setup script variables secrets dev server", keywordsTr: "ortam ortamlar yerel klasör konteyner kurulum betik değişken değişkenler gizli sır sunucu" },
  { id: "browser", title: "Browser", group: "WORKSPACE", keywords: "built-in browser sites permissions cookies localhost", keywordsTr: "tarayıcı yerleşik site siteler izin izinler çerez çerezler" },
  { id: "git", title: "Git & GitHub", group: "WORKSPACE", keywords: "branch prefix github token pull request merge fetch base", keywordsTr: "dal önek birleştir birleştirme çek taban taslak uzak" },
  { id: "terminal", title: "Terminal", group: "WORKSPACE", keywords: "shell font scrollback", keywordsTr: "kabuk yazı tipi geçmiş satır" },
  { id: "scheduled", title: "Scheduled tasks", group: "AUTOMATION", keywords: "schedule cron daily weekdays weekly once run now missed", keywordsTr: "zamanla zamanlanmış görev görevler günlük hafta içi haftalık bir kez şimdi çalıştır kaçırılan" },
  { id: "remote", title: "Remote", group: "APP", keywords: "remote ssh phone control share", keywordsTr: "uzak ssh telefon yönet paylaş" },
  { id: "network", title: "Network", group: "APP", keywords: "network proxy connections hosts telemetry offline", keywordsTr: "ağ proxy bağlantı bağlantılar telemetri çevrimdışı" },
  { id: "usage", title: "Usage", group: "APP", keywords: "usage tokens runs cost models", keywordsTr: "kullanım token çalışma maliyet model" },
  { id: "privacy", title: "Privacy", group: "APP", keywords: "privacy crash reports telemetry data keychain endpoint preview", keywordsTr: "gizlilik hata raporu raporlar telemetri veri anahtar zinciri adres önizleme" },
  { id: "about", title: "About", group: "APP", keywords: "about version updates update channel beta stable check", keywordsTr: "hakkında sürüm güncelleme güncellemeler kanal beta kararlı denetle" },
];

/** The mockup's 19 sections and the page that covers each. */
export const MOCKUP_SECTIONS: readonly { id: string; title: string; now: string | null }[] = [
  { id: "general", title: "General", now: "general" },
  { id: "envs", title: "Environments", now: "envs" },
  { id: "appearance", title: "Appearance", now: "appearance" },
  { id: "models", title: "Models and providers", now: "providers" },
  { id: "agent", title: "Agent", now: "agent" },
  { id: "agents", title: "Agents", now: "agents" },
  { id: "skills", title: "Skills", now: "skills" },
  { id: "git", title: "Git and worktrees", now: "git" },
  { id: "editor", title: "Editor", now: "editor" },
  { id: "keys", title: "Keyboard shortcuts", now: "keys" },
  { id: "plugins", title: "Plugins and MCP", now: "mcp" },
  { id: "scheduled", title: "Scheduled tasks", now: "scheduled" },
  { id: "browser", title: "Browser", now: "browser" },
  { id: "notify", title: "Notifications", now: "notify" },
  { id: "remote", title: "Remote", now: "remote" },
  { id: "network", title: "Network", now: "network" },
  { id: "usage", title: "Usage", now: "usage" },
  { id: "privacy", title: "Privacy", now: "privacy" },
  { id: "about", title: "About", now: "about" },
];

// Folds case and Turkish letters (ı İ ş ğ ü ö ç), so "kisayol" finds
// "kısayol" and "INDEX" stays "index" whatever the locale.
const FOLD: Record<string, string> = { ı: "i", ş: "s", ğ: "g", ü: "u", ö: "o", ç: "c", â: "a", î: "i", û: "u" };
const fold = (s: string) =>
  s
    .replace(/İ/g, "i")
    .toLowerCase()
    .replace(/̇/g, "")
    .replace(/[ışğüöçâîû]/g, (c) => FOLD[c] ?? c);

/** Sections matching a settings search: every word in the title or keywords, English or Turkish. */
export function searchSections(q: string): SettingsSection[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [...SECTIONS];
  return SECTIONS.filter((s) => {
    const hay = fold(`${s.title} ${s.keywords} ${dictionaries.tr[s.title] ?? ""} ${s.keywordsTr ?? ""}`);
    return words.every((w) => hay.includes(w));
  });
}
