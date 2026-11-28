// More Turkish UI text: notifications, the tray menu, bottom panel tabs.

export const TR_STATUS: Record<string, string> = {
  // Settings › Notifications
  "While NovaCode is in the background, a Windows notification tells you. Click it to open the session.": "NovaCode arka plandayken bir Windows bildirimi gelir. Tıklarsan oturum açılır.",
  "While NovaCode is in the background, its taskbar button flashes.": "NovaCode arka plandayken görev çubuğundaki düğmesi yanıp söner.",
  "When a session needs you": "Bir oturum seni beklediğinde",
  "A question, an approval or a run to pick.": "Bir soru, bir onay ya da seçilecek bir çalışma.",
  "When a session finishes": "Bir oturum bittiğinde",
  "When a session fails": "Bir oturum başarısız olduğunda",
  "Keep running in the tray when closed": "Kapatınca tepside çalışmaya devam et",
  "Closing the window hides it and sessions keep running. Open or quit from the tray icon.": "Pencereyi kapatınca gizlenir, oturumlar çalışmaya devam eder. Tepsi simgesinden açabilir ya da çıkabilirsin.",
  "NovaCode is still running in the tray. Right-click the icon to quit.": "NovaCode tepside çalışmaya devam ediyor. Çıkmak için simgeye sağ tıkla.",
  // Notification text and the tray menu
  "Finished": "Bitti",
  "Failed": "Başarısız oldu",
  "Open NovaCode": "NovaCode'u aç",
  "Quit": "Çık",
  // Bottom panel › Agents and Status
  "When the agent hands work to a subagent, it shows up here. Runs on several models show in the session's compare view.": "Agent bir işi alt agent'a verdiğinde burada görünür. Birkaç modelde yapılan çalışmalar oturumun karşılaştırma görünümünde.",
  "dev build": "geliştirme sürümü",
  "Agent engine": "Agent motoru",
  "connected · {ms} ms": "bağlı · {ms} ms",
  "stopped (starts with the next message)": "durdu (bir sonraki mesajla başlar)",
  "the engine runs in the desktop app": "motor masaüstü uygulamasında çalışır",
  "running · {n} tool": "çalışıyor · {n} araç",
  "running · {n} tools": "çalışıyor · {n} araç",
  "probe again": "yeniden dene",
  "probing…": "deneniyor…",
  "copy diagnostics": "tanı bilgisini kopyala",
  "Diagnostics copied": "Tanı bilgisi kopyalandı",
  "Could not copy: {err}": "Kopyalanamadı: {err}",
  "Diagnostics leave out keys, tokens and your home folder.": "Tanı bilgisinde anahtarlar, token'lar ve ana klasörün yer almaz.",
  // Step results for a tool call whose arguments came incomplete
  "cut off by the token limit": "token sınırında kesildi",
  "invalid arguments": "geçersiz argümanlar",
};
