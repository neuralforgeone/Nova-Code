# Başlangıç

NovaCode, yapay zekâ kodlama agent'larını kendi bilgisayarında çalıştırır. Bir oturuma görev verirsin, agent projeni okur ve düzenler, sen de sonucu commit'lenmeden önce gözden geçirirsin.

Bu sayfa seni ilk açılıştan, gözden geçirilmiş ilk değişikliğine kadar götürür.

> Düğme ve ayar adlarını Türkçe arayüzdeki halleriyle yazdık. Arayüzü İngilizce kullanıyorsan dili **Settings › General › Language** bölümünden Türkçe yapabilirsin. Yeniden başlatman gerekmez.

## Kurulum ve açılış

Kurulum, sana gelen sürüme göre değişir. Sürümle birlikte gelen talimatları izle, sonra NovaCode'u diğer masaüstü uygulamaları gibi aç.

NovaCode her açılışta kısa bir açılış animasyonu oynar. Geçmek için herhangi bir tuşa bas ya da tıkla. Kapatmak için **Ayarlar › Genel** bölümünde **Açılış animasyonu** anahtarını kapat ya da **Hareket** ayarını **azalt** yap. **azalt** bütün animasyonları kapatır.

## Hoş geldin adımları

İlk açılışta NovaCode dört adım gösterir: **Tema**, **Sağlayıcı**, **Proje** ve **Güven**.

- Her adımda **geri**, **bu adımı atla** ve **ileri** düğmeleri var.
- **kurulumu atla** adımları kapatır ve seni doğrudan uygulamaya götürür.
- Hiçbiri zorunlu değil. Hepsini sonra Ayarlar'dan değiştirebilirsin.
- Adımları yeniden görmek için **Ayarlar › Genel** bölümünde **hoş geldin adımlarını göster** düğmesine tıkla.

### 1. Tema

**Dil**, **Tema**, **Vurgu rengi** ve **Yoğunluk** (**rahat** ya da **sıkı**) seç. Değişiklikler hemen uygulanır.

### 2. Sağlayıcı

En az bir model bağla. Bu adımda dört seçeneğin var:

- **Anthropic.** Anthropic API anahtarını yapıştır ve **ekle** düğmesine tıkla. Böylece Claude modellerini kullanırsın.
- **Meta.** dev.meta.ai'den aldığın API anahtarını (`LLM_` ile başlar) yapıştır ve **ekle** düğmesine tıkla. Böylece Meta'nın Muse Spark modellerini kullanırsın; NovaCode listeyi bağlanırken Meta'dan yükler.
- **Bu bilgisayardaki bir model.** **Ollama** (Ollama'nın `localhost:11434` üzerinde çalışıyor olması gerekir) ya da **bu bilgisayardaki Muse uygulaması** (bilgisayarında kurulu Meta'nın Muse motoru) düğmesine tıkla. Anahtar gerekmez.
- **Senaryolu demoyu dene.** **demoyu kullan** düğmesine tıkla. Ne model ne anahtar gerekir ve her sürümde vardır. Örnek projede gerçek bir görev çalıştırır. Böylece gerçek bir model bağlamadan önce NovaCode'un nasıl çalıştığını görürsün.

Bir sağlayıcı eklediğinde NovaCode onun model listesini yükler. Bu başarısız olursa, örneğin anahtar yanlışsa ya da Ollama çalışmıyorsa, sağlayıcı eklenmez ve nedenini görürsün.

Anahtarın sistemin anahtar zincirine gider (Windows Kimlik Bilgileri Yöneticisi, macOS Anahtar Zinciri ya da Linux'ta Secret Service). Hiçbir dosyaya yazılmaz ve NovaCode onu sana bir daha gösteremez.

Sonradan **Ayarlar › Sağlayıcılar** bölümünden başka sağlayıcılar da ekleyebilirsin. Orada Meta (dev.meta.ai anahtarıyla Muse Spark modelleri), OpenAI, OpenRouter, LM Studio ve OpenAI uyumlu her adres de var.

### 3. Proje

Ne üzerinde çalışacağını seç:

- **Bir klasör aç.** **klasör seç…** düğmesine tıkla ve bilgisayarındaki bir projeyi seç.
- **Bir repo klonla.** Bir repo adresi yapıştır, **klonla…** düğmesine tıkla ve klonlanacağı klasörü seç. Özel repolar için senin kendi git ayarların kullanılır. NovaCode hiçbir kimlik bilgisi eklemez.
- **Örnek projeyi aç.** **örneği aç** düğmesine tıkla. NovaCode küçük bir Rust giriş servisini yeni bir git reposu olarak `Documents/NovaCode/nova-api-sample` klasörüne kopyalar ve açar. Kopya zaten varsa onu olduğu gibi açar. Senaryolu demo bu projeyi tanır.

Sonra başka bir projeyi **ctrl o** ile açabilirsin, ya da proje menüsünden **Klasör aç…** ya da **GitHub'dan klonla…** seçebilirsin. Klonla penceresinde bir repo adresi ya da GitHub reposu için `owner/name` yazarsın. Üst klasör son projenin klasöründen başlar (yoksa `Documents/GitHub`), klasör adını istediğin gibi değiştirebilirsin. Klonlama git'in ilerlemesini gösterir; başarısız olursa git'in son mesajlarını gösterir. Klonlanan klasör proje olarak açılır. Klasör olmamalı ya da boş olmalı. Özel repolar kendi git ayarını kullanır.

### 4. Güven

Agent'ın sormadan ne kadar şey yapabileceğini seç. Bu, varsayılan **Onaylar** modudur:

| Mod | Düzenlemeler | Komutlar |
| --- | --- | --- |
| **sor** | önce sorar | önce sorar |
| **otomatik düzenleme** | uygulanır | önce sorar |
| **tam otomatik** | uygulanır | sormadan çalışır |

Agent'ın nasıl davrandığını görene kadar **sor** ile başla. **tam otomatik** modunu yalnızca gözden çıkarabileceğin bir worktree'de kullan.

Bu adım ayrıca bir projenin kendi MCP sunucularının ve hook'larının, sen onlara güvenene kadar asla çalışmadığını anlatır. **Çökme raporları** için de seçim yaparsın: **kapalı** (varsayılan) ya da **her birini gördükten sonra gönder**. Hiçbir rapor, sen onu **Ayarlar › Gizlilik** bölümünde görüp göndermeyi seçmeden gönderilmez. Ayrıntılar için [Gizlilik](gizlilik.md#çökme-raporları) sayfasına bak.

Bitirmek için **başla** düğmesine tıkla.

## İlk görevini gönder

1. Sohbetin altındaki mesaj kutusuna bir görev yaz, örneğin "Add rate limiting to login". Örnek projede senaryolu demoyu kullanıyorsan tam olarak bu görevi yaz.
2. Göndermek için **Enter**'a bas. Yeni satır için **shift Enter** kullan.
3. NovaCode yeni bir oturum başlatır. Oturumun adı ilk mesajından gelir.

Varsayılan olarak her oturum kendi git worktree'sinde çalışır. Bu, projenin kendi branch'i olan ayrı bir kopyasıdır. Proje klasörün olduğu gibi kalır.

Mesaj kutusunun üstündeki çubukta **çalıştığı yer** ve **kaynak** menüleri var. Oturumun nerede çalışacağını ve hangi branch'ten başlayacağını gösterir. İlk mesaj worktree'yi oluşturduğu için ikisini de ilk mesajdan önce ayarla.

"Önce bir model sağlayıcısı bağla." uyarısını görürsen **Sağlayıcıları aç** düğmesine tıkla ve bir sağlayıcı ekle.

## Konuşmayı okumak

Agent çalışırken konuşma adım adım dolar:

- **Durum satırı.** Mesaj kutusunun üstünde agent'ın o an ne yaptığını, ne kadar süredir çalıştığını ve "durdurmak için esc" yazısını görürsün.
- **Adımlar.** Her dosya okuma, arama, düzenleme ve komut bir satırdır. Ayrıntıyı görmek için satıra tıkla: bir düzenlemenin diff'i ya da bir komutun çıktısı ve çıkış kodu.
- **Düşünme.** "N sn düşündü" satırı, modelin harekete geçmeden önce düşündüğünü gösterir.
- **Sorular.** Agent sana bir şey sorabilir, örneğin dakikada kaç giriş denemesine izin verileceğini. Cevabı karttan ver. Bir seçeneğin önizlemesi varsa (çizilmiş bir düzen ya da bir kod parçası gibi) seçeneklerin yanında görünür: kendi önizlemesini görmek için seçeneğin üstüne gel.
- **Yanıt.** Sonunda agent ne yaptığını kısaca özetler.
- **Bağlantılar.** Web adresleri ve dosya adları tıklanabilir: yanıtlarda, komut çıktılarında ve terminalde. Projedeki bir dosya editörde açılır, satırı yazıyorsa o satırda. Resimler büyük açılır, diğer dosyalar klasöründe gösterilir. Bu bilgisayardaki sayfalar NovaCode'un tarayıcısında, diğerleri senin tarayıcında açılır; ikisini değiştirmek için **Ctrl** tuşunu basılı tut. Başka neler yapabileceğini görmek için bağlantıya sağ tıkla.
- **Resimler.** Agent'ın sana göstermek istediği resim yanıtında görünür. Yalnızca kendisinin baktığı resim, adımının arkasındadır: sonunda "resim" yazan satır. Üstüne tıkla.

Agent çalışırken de mesaj yazabilirsin. Mesajın sıraya girer ve çalışma bitince gönderilir.

## Bir düzenlemeyi onaylamak

**sor** modunda her düzenleme ve komut bir onay kartında durur. Kart diff'i ya da tam komutu gösterir. Birini seç:

- **bir kez izin ver**: yalnızca bu çağrıya izin verir.
- **bu oturum boyunca hep**: sohbeti temizleyene kadar tüm düzenlemelere ya da bu komutun aynısına izin verir.
- **bu projede hep**: bu projenin tüm oturumlarında tüm düzenlemelere ya da bu komutun aynısına izin verir.
- **reddet**: çağrıyı reddeder. Agent'a söylenir ve agent devam eder.

Bir kart beklerken oturum listesinde o oturumun yanında amber bir nokta ve "seni bekliyor" yazısı görünür.

Bir oturumun onay modunu değiştirmek için mesaj kutusundaki rol ve onay düğmesine tıkla (örneğin **Geliştir · sor** yazar) ya da `/approvals` yaz.

## Değişikliklere bakmak

**Değişiklikler** görünümünü açmak için **ctrl shift g**'ye bas. Değişen her dosyayı eklenen ve silinen satırlarıyla listeler.

- Bir dosyanın parçalarını (hunk) görmek için ▸ işaretine tıkla. Her hunk'ı **stage'e al** ile stage edebilir ya da **at** ile atabilirsin.
- Dosyanın tamamını stage etmek için kutusunu işaretle.
- **mesaj üret** ile modelin bir commit mesajı taslağı yazmasını sağla, sonra düzenle ve **stage'dekileri commit et** ile commit'le.

Push ve pull request dahil tüm akış İngilizce [Review and ship](../review-and-ship.md) sayfasında.

## Bir çalışmayı durdurmak

**esc**'e bas, mesaj kutusundaki durdurma düğmesine (**çalışmayı durdur**) tıkla ya da `/stop` yaz. Agent'ın başlattığı komutlar da durur. Konuşma o ana kadarki her şeyi saklar. Devam etmek için yeni bir mesaj gönder.

## Sonraki adımlar

Diğer sayfalar şimdilik İngilizce:

- [Sessions](../sessions.md): aynı anda birkaç görev çalıştır.
- [Review and ship](../review-and-ship.md): commit, push ve pull request.
- [Power features](../power-features.md): roller, beceriler (skills), MCP, hook'lar, hedefler ve zamanlanmış görevler.
- [Settings](../settings.md): her ayar bölümü ve ayarlarda arama. Arama Türkçe kelimeleri de bulur.
- [Troubleshooting](../troubleshooting.md): sık karşılaşılan sorunlar.
