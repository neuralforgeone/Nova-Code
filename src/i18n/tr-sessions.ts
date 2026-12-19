// More Turkish UI text: /rewind, /fork, message and session menus, export, slash commands.

export const TR_SESSIONS: Record<string, string> = {
  // Copy into new worktrees (setup steps)
  "copy into worktree": "worktree'ye kopyala",
  "copied {n} file ({names})": "{n} dosya kopyalandı ({names})",
  "copied {n} files ({names})": "{n} dosya kopyalandı ({names})",
  "copied {path} ({n} files)": "{path} kopyalandı ({n} dosya)",
  "warning": "uyarı",

  // /rewind
  "Nothing to rewind": "Geri alınacak bir tur yok",
  "Rewind the last turn?": "Son tur geri alınsın mı?",
  rewind: "geri al",
  "Edit your last message?": "Son mesajını düzenlemek ister misin?",
  "rewind and edit": "geri al ve düzenle",
  "Send your last message again?": "Son mesajın yeniden gönderilsin mi?",
  "rewind and resend": "geri al ve yeniden gönder",
  "Your last message and everything after it leave the thread, and the files go back to how they were before it. Files the turn created are deleted.":
    "Son mesajın ve ondan sonraki her şey konuşmadan çıkar, dosyalar da o mesajdan önceki hâline döner. Bu turda oluşturulan dosyalar silinir.",
  "Your last message and everything after it leave the thread. There is no snapshot of the files for that turn, so they stay as they are.":
    "Son mesajın ve ondan sonraki her şey konuşmadan çıkar. Bu tur için dosyaların anlık görüntüsü yok, dosyalar olduğu gibi kalır.",
  "The message goes back into the box to change and send.": "Mesaj, değiştirip göndermen için kutuya geri gelir.",
  "Then the message goes out again.": "Ardından mesaj yeniden gönderilir.",
  "Could not restore the files: {err}": "Dosyalar geri yüklenemedi: {err}",
  "Rewound the last turn. Files were restored from the snapshot": "Son tur geri alındı. Dosyalar anlık görüntüden geri yüklendi",
  "Rewound the last turn. Files were restored from the snapshot and the turn's commit was taken off the branch":
    "Son tur geri alındı. Dosyalar anlık görüntüden geri yüklendi, turun commit'i de daldan çıkarıldı",
  "Rewound the last turn. Files were restored from the snapshot; the turn's commit stays because it was pushed":
    "Son tur geri alındı. Dosyalar anlık görüntüden geri yüklendi; turun commit'i push edildiği için duruyor",
  "Rewound the last turn. Files were restored from the snapshot; the turn's commit stays because the branch moved on since":
    "Son tur geri alındı. Dosyalar anlık görüntüden geri yüklendi; dal o zamandan beri ilerlediği için turun commit'i duruyor",
  "Rewound the last turn. There was no snapshot of the files for it, so they stay as they are":
    "Son tur geri alındı. Bu tur için dosyaların anlık görüntüsü yoktu, dosyalar olduğu gibi kaldı",
  "Open a session to rewind it": "Geri almak için bir oturum aç",
  "Keep a run first, then rewind the session": "Önce bir çalışmayı seç, sonra oturumu geri al",

  // /fork
  "Open a session to fork it": "Çatallamak için bir oturum aç",
  "Keep a run first, then fork the session": "Önce bir çalışmayı seç, sonra oturumu çatalla",
  "Forking a worktree needs the NovaCode desktop app": "Bir çalışma ağacını çatallamak için NovaCode masaüstü uygulaması gerekir",
  "Could not fork the worktree: {err}": "Çalışma ağacı çatallanamadı: {err}",
  "Fork: {title}": "Çatal: {title}",
  forked: "çatallandı",
  "Forked into a new session. It works in the same folder": "Yeni bir oturuma çatallandı. Aynı klasörde çalışıyor",
  "Forked into a new session with its own worktree": "Kendi çalışma ağacıyla yeni bir oturuma çatallandı",
  "Forked into a new session with its own worktree. The files are as they are now: the snapshot for that point is gone":
    "Kendi çalışma ağacıyla yeni bir oturuma çatallandı. O noktanın anlık görüntüsü artık yok, dosyalar şu anki hâliyle geldi",

  // message hover actions
  "message actions": "mesaj işlemleri",
  "copy message": "mesajı kopyala",
  copy: "kopyala",
  Copied: "Kopyalandı",
  "Could not copy": "Kopyalanamadı",
  "edit and resend": "düzenle ve yeniden gönder",
  "Rewinds this turn and puts the message back in the box": "Bu turu geri alır ve mesajı kutuya geri koyar",
  "send again": "yeniden gönder",
  resend: "yeniden gönder",
  "Rewinds this turn and sends the message again": "Bu turu geri alır ve mesajı yeniden gönderir",
  "fork from here": "buradan çatalla",
  fork: "çatalla",
  "A new session with the thread up to the end of this turn": "Konuşmanın bu turun sonuna kadarki kısmıyla yeni bir oturum",

  // session row menu
  pinned: "sabitlenenler",
  "Pin to top": "En üste sabitle",
  Unpin: "Sabitlemeyi kaldır",
  "Pinned to the top": "En üste sabitlendi",
  Unpinned: "Sabitleme kaldırıldı",
  Duplicate: "Kopyasını oluştur",
  "same first message": "aynı ilk mesaj",
  "{title} (copy)": "{title} (kopya)",
  "Duplicated. The first message is in the box": "Kopyası oluşturuldu. İlk mesaj kutuda",
  "Add tag": "Etiket ekle",
  tags: "etiketler",
  "new tag": "yeni etiket",
  "remove the tag {tag}": "{tag} etiketini kaldır",
  "A session keeps up to {n} tags": "Bir oturumda en fazla {n} etiket olabilir",
  "Export as Markdown": "Markdown olarak dışa aktar",
  "Nothing to export yet": "Henüz dışa aktarılacak bir şey yok",
  "Saved as {file}": "{file} olarak kaydedildi",
  "Could not save the file: {err}": "Dosya kaydedilemedi: {err}",

  // the exported file
  "Exported from NovaCode on {date}": "NovaCode'dan {date} tarihinde dışa aktarıldı",
  "started {date}": "başlangıç {date}",
  You: "Sen",
  attached: "ekler",
  Question: "Soru",
  Answer: "Cevap",
  "no answer": "cevap yok",
  Error: "Hata",
  "older turns were compacted here": "eski turlar burada sıkıştırıldı",

  // slash commands
  "write starter instructions for this project": "bu proje için başlangıç talimatlarını yaz",
  "save this session as Markdown": "bu oturumu Markdown olarak kaydet",
  "show usage by model": "modele göre kullanımı göster",
  "show connections and engine status": "bağlantıları ve motor durumunu göster",
  "rename this session: /rename new name": "bu oturumu yeniden adlandır: /rename yeni ad",
  "see and edit saved memories": "kayıtlı bellekleri gör ve düzenle",
  "manage skills": "skill'leri yönet",
  "skill": "skill",
  "manage MCP servers": "MCP sunucularını yönet",
  "change what the agent may do without asking": "agent'ın sormadan yapabileceklerini değiştir",
  "open a page in the Browser tab: /browse localhost:3000": "Tarayıcı sekmesinde bir sayfa aç: /browse localhost:3000",
  "write a bug report to fill in; nothing is sent": "doldurman için bir hata raporu yaz; hiçbir şey gönderilmez",
  Renamed: "Yeniden adlandırıldı",
  "Saved the bug report to {path}. Nothing was sent": "Hata raporu {path} konumuna kaydedildi. Hiçbir şey gönderilmedi",
  "Bug report opened in the editor. Nothing was sent": "Hata raporu düzenleyicide açıldı. Hiçbir şey gönderilmedi",

  // the /bug file
  "NovaCode bug report": "NovaCode hata raporu",
  "Nothing was sent. Fill in the parts below, then share this file where you report bugs.": "Hiçbir şey gönderilmedi. Aşağıdaki bölümleri doldur, sonra bu dosyayı hataları bildirdiğin yerde paylaş.",
  "What happened": "Ne oldu",
  "What you expected": "Ne bekliyordun",
  "Steps to reproduce": "Yeniden oluşturma adımları",
  Diagnostics: "Tanılama",
  "last run": "son çalışma",
  "{n} messages": "{n} mesaj",
  written: "yazıldı",
  "Recent errors": "Son hatalar",
  // A repository with no commit yet
  "This repository has no commit yet": "Bu deponun henüz commit'i yok",
  "A worktree starts from a commit, and {project} has none. Make a first commit and send again, or run this session in the project folder itself, without a worktree.":
    "Worktree bir commit'ten başlar, {project} içinde hiç commit yok. İlk commit'i yapıp yeniden gönder ya da bu oturumu worktree olmadan doğrudan proje klasöründe çalıştır.",
  "run in the project folder": "proje klasöründe çalıştır",
  "This repository has no commit yet, so a worktree cannot start. Make a first commit, or run the session in the project folder.":
    "Bu deponun henüz commit'i yok, bu yüzden worktree başlatılamaz. İlk commit'i yap ya da oturumu proje klasöründe çalıştır.",
  "this folder (no commit yet, so no worktree)": "bu klasör (henüz commit yok, worktree yok)",
  "no commit yet": "henüz commit yok",
  // A worktree git could not remove
  "Could not remove the worktree": "Worktree kaldırılamadı",
  "{err}. Remove its folder anyway? Files in it that are not committed are lost; commits on {branch} stay in the repository.":
    "{err}. Klasörü yine de kaldırılsın mı? İçindeki commit'lenmemiş dosyalar kaybolur; {branch} üzerindeki commit'ler depoda kalır.",
  "remove the folder": "klasörü kaldır",
  "{err}. Delete the session anyway? Its folder stays at {path}; delete it yourself later.": "{err}. Oturum yine de silinsin mi? Klasörü {path} konumunda kalır; sonra kendin silebilirsin.",
  "keep the session": "oturumu tut",
  "delete and leave the folder": "sil, klasör kalsın",
  // The project folder moved
  "This project moved to {path}. Its sessions moved with it": "Bu proje {path} konumuna taşındı. Oturumları da onunla taşındı",
};
