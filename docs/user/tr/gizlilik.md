# Gizlilik

NovaCode senin bilgisayarında çalışır. İşini bilgisayarında tutar ve veriyi yalnızca senin eklediğin servislere gönderir. Telemetri yok, analiz yok.

## Bilgisayarında kalanlar

- **Kodun.** Projeler ve worktree'ler diskinde kalır. Worktree'ler NovaCode'un uygulama verisi klasöründe durur.
- **Sohbetler.** Her oturumun konuşması NovaCode'un uygulama verisi klasöründe bir dosyadır.
- **Anılar.** Genel ve projeye özel anılar (memory) uygulama verisi klasöründe dosya olarak durur, asla reponun içinde değil.
- **Ekran görüntüleri.** Tarayıcı ekran görüntüleri uygulama verisi klasörüne kaydedilir, asla reponun içine değil.
- **Agent'ın baktığı resimler.** Her oturumun son 30 resmi aynı klasörde tutulur, böylece adımları onları gösterebilir. Oturum silinince onlar da silinir. Bir yanıt web'den asla resim yüklemez: adresi dışarıya bir şey taşıyabilir. Onun yerine bir bağlantı görürsün.
- **Anahtarlar ve token'lar.** Model sağlayıcı anahtarları, GitHub token'ın, ortam sırları ve MCP sırları sistemin anahtar zincirinde durur: Windows Kimlik Bilgileri Yöneticisi, macOS Anahtar Zinciri ya da Linux'ta Secret Service. Ayarlar dosyası yalnızca bir anahtarın var olduğunu kaydeder. NovaCode kayıtlı bir anahtarı sana bir daha gösteremez.
- **Kullanım sayıları.** **Ayarlar › Kullanım** bölümündeki sayılar bu bilgisayarda sayılır.

Model sağlayıcıları ve GitHub için NovaCode yalnızca NovaCode'a kaydettiğin anahtarları ve token'ı kullanır. API anahtarı ortam değişkenlerini, GitHub CLI ayarlarını ya da başka kimlik bilgisi depolarını okumaz. İki durumda ise senin kendi ayarların kullanılır:

- Hoş geldin adımlarında bir repoyu **klonlamak**, senin kendi git ayarlarını kullanır.
- **SSH** ortamları ve SSH remote'ları, SSH agent'ındaki anahtarları kullanır. NovaCode SSH anahtarlarını asla saklamaz.
- **Tarayıcı çerezleri.** Yerleşik tarayıcının kendi profili var. Varsayılan olarak çerezleri yalnızca **kapanana kadar** tutar: tarayıcı açıldığında ve NovaCode kapandığında temizlenir. Bunu **Ayarlar › Tarayıcı › Çerezleri sakla** bölümünden değiştirebilirsin.

## Ne, nereye gönderilir

NovaCode şu yerlere bağlanır, o da yalnızca sen onları ayarladıysan:

| Nereye | Ne gönderilir | Ne zaman |
| --- | --- | --- |
| **Git remote'ların** | Normal git trafiği: klonlama, taban branch'i çekme (fetch), push | Klonladığında, taban çekme açıkken oturum başlattığında ya da push yaptığında |
| **SSH sunucuları ve dev container'lar** | Agent'ın araç çağrıları, ortamının değişkenleri ve sırları | Yalnızca SSH ya da dev container ortamında çalıştırdığın oturumlar için |
| **Eklediğin model sağlayıcıları** | Mesajların, agent'ın bağlamı (kodundan okuduğu kısımlar dahil) ve araç sonuçları | Bir oturum her çalıştığında |
| **GitHub** | Repoların için push, pull request, kontroller (checks) ve merge | Yalnızca GitHub'ı bağladıktan sonra |
| **Eklediğin MCP sunucuları** | Agent'ın onlara yaptığı araç çağrıları | Yalnızca eklediğin ve açtığın sunucular ya da güvendiğin proje sunucuları için |
| **Bir güncelleme adresi** | Güncelleme akışı için bir istek | Yalnızca bir güncelleme adresi ayarlıysa |
| **Bir çökme raporu adresi** | Onayladığın bir çökme raporu | Yalnızca çökme raporları açıksa, bir adres ayarlıysa ve o raporu göndermeyi seçersen |
| **Agent'ın açtığı web siteleri** | Normal tarayıcı trafiği | localhost her zaman izinli; diğer her site için önce sana sorulur (**Ayarlar › Tarayıcı** bölümünde **Yeni sitelerden önce sor** anahtarını kapatmadıysan) |

Ollama, LM Studio ya da Muse uygulaması gibi yerel bir model senin bilgisayarında çalışır, yani trafiği de bilgisayarında kalır. Senaryolu demo hiçbir şey göndermez.

Kendi ayarlarına göre bu listeyi görmek için **Ayarlar › Ağ** bölümünü aç. NovaCode'un bağlandığı her adresi, geçerli ayarlarından çıkararak gösterir.

## Çökme raporları

- **Varsayılan olarak kapalı.** **Ayarlar › Gizlilik** bölümündeki **Çökme raporları** anahtarından ya da hoş geldin adımlarından açabilirsin.
- **NovaCode ile birlikte bir adres gelmez.** **Ayarlar › Gizlilik** bölümünde **Rapor adresi** ayarlanana kadar hiçbir şey gönderilmez.
- **Her raporu önce sen görürsün.** Çökme raporları açıkken bir hata olursa rapor **Ayarlar › Gizlilik** bölümünde bekler. Açılır bir pencere çıkmaz. O bölümü aç, raporun tamamını oku ve **bu raporu gönder** ya da **gönderme** seç. Sen seçene kadar hiçbir şey gönderilmez.
- **Neler yakalanır:** NovaCode penceresindeki hatalar, agent sürecinin bir hatayla durması ve NovaCode'un Rust çekirdeğindeki hatalar (panic).
- **Bekleyen raporlar saklanmaz.** Bekleyen bir rapor yalnızca NovaCode açıkken durur ve en fazla son beş rapor bekler. NovaCode'u kapatırsan bekleyen raporlar silinir ve hiçbiri gönderilmez. Tek istisna: Rust çekirdeğindeki bir panic NovaCode'u kapatabilir. Bu yüzden çökme raporları açıkken bu rapor yerel bir dosyada tutulur ve bir sonraki açılışta **Ayarlar › Gizlilik** bölümünde bekler. Çökme raporlarını kapatmak bu dosyayı siler.
- **Raporda neler var:** uygulama sürümü, işletim sistemin ve sürümü, web görünümü sürümü, hata ve NovaCode'da nerede olduğu.
- **Neler çıkarılır:** yollardan yalnızca projendeki kısım (`src/app.ts`) ya da dosya adı kalır; klasör adları bilgisayarından çıkmaz. Anahtarlar, token'lar ve dosya içerikleri de rapor sana gösterilmeden önce çıkarılır.
- **Ayarlar › Gizlilik** bölümündeki **örnek göster** düğmesi bir raporun nasıl göründüğünü gösterir.

## Güncellemeler

- **NovaCode ile birlikte bir güncelleme adresi gelmez.** Sürümü sana veren kişi ya da firma ayarlar, ya da sen **Ayarlar › Hakkında** bölümünde **Güncelleme adresi** alanına girip **kaydet** düğmesine tıklarsın. Adres yoksa NovaCode güncelleme denetlemez.
- **Yalnızca https.** Güncelleme adresi ve indirme https kullanmalıdır. Düz http yalnızca bu bilgisayardaki bir adres için kabul edilir.
- **İmzalı.** NovaCode yalnızca kendi anahtarıyla imzalanmış bir güncellemeyi kurar. İmzası bozuk bir güncelleme reddedilir.
- **Ne zaman olacağını sen seçersin.** **güncellemek için yeniden başlat** düğmesi, NovaCode yeniden başlamadan önce sorar (**şimdi değil** ya da **yeniden başlat**). İndirilmiş ve bekleyen bir güncelleme, NovaCode'u kapattığında da kurulur.

## Verilerini silmek

| Ne | Nasıl |
| --- | --- |
| Bir oturum ve sohbeti | Oturumu oturum listesinden sil. Önce sorar. |
| Anılar | **Ayarlar › Bellek**: tek tek sil ya da belleği kapat. |
| Tarayıcı çerezleri ve site verileri | Tarayıcı sekmesinin ayarlar menüsü ya da **Ayarlar › Tarayıcı**: **tarama verilerini temizle**. İki kez sorar. |
| Bir sağlayıcı anahtarı | **Ayarlar › Sağlayıcılar**: sağlayıcıda **bağlantıyı kes** düğmesine tıkla, sonra onaylamak için tekrar tıkla. Sağlayıcının anahtarı da anahtar zincirinden silinir. |
| GitHub token'ın | **Ayarlar › Git ve GitHub**: **bağlantıyı kes**. Token anahtar zincirinden silinir. |
| Kullanım sayıları | **Ayarlar › Kullanım**: **sıfırla**. |
| Her şey | **Ayarlar › Gizlilik › NovaCode'un tüm verilerini sil**. Tam olarak neyin gideceğini listeler: NovaCode'un uygulama verisi klasöründeki her dosya (sohbetler, durum, bellek, ekran görüntüleri, tarayıcı verileri, worktree'ler, skill'ler, ayarlar) ve NovaCode'un `dev.novacode.app` altında oluşturduğu her anahtar zinciri kaydı (sağlayıcı anahtarları, GitHub token'ı, ortam ve MCP sırları). İkinci kez sorar, sonra ilk açılış adımlarıyla yeniden başlar. Proje klasörlerine ve kendi dallarına dokunulmaz; silinen worktree'lerin dalları depolarında kalır. |

Uygulama verisi klasörünü silmeden önce:

- **İşini kaydet.** Oturumların worktree'leri bu klasörün içinde. Saklamak istediklerini commit'le ve push'la, ya da önce oturumları NovaCode'dan sil. Klasörü silersen commit'lenmemiş değişiklikler kaybolur.
- **Sonra temizlik yap.** Repoların silinen worktree'leri hâlâ listeler. Bu kayıtları kaldırmak için her projede `git worktree prune` çalıştır.
- **Anahtarları kaldır.** Klasörü silmek, anahtarları sistemin anahtar zincirinden silmez. Önce Ayarlar'da her sağlayıcının ve GitHub'ın bağlantısını kes, ya da anahtar zincirindeki `dev.novacode.app` adlı kayıtları kendin sil. Sana gelen sürümde bu ad farklı olabilir.

NovaCode 1.0'da her şeyi tek seferde silen bir düğme yok.
