# Proje haritası

NovaCode projenin bir haritasını tutar: her dosya ne yapar, onu hangi dosyalar kullanır ve senin ya da ajanın onun hakkında kaydettiği notlar. Ajana, mesajına uyan kısım gider; böylece daha az arama yapar. Haritanın tamamını **Harita** sekmesinde görebilirsin.

Harita bilgisayarında, bir model kullanılmadan yapılır. Projene hiçbir şey yazılmaz. `.env` ya da özel anahtarlar gibi genelde anahtar tutan dosyalar haritaya alınmaz.

## Aç

- **alt m** tuşlarına bas.
- Sekme çubuğunun sağ ucundaki ya da dosya listesinin üstündeki harita düğmesine tıkla.
- Sohbetin üstündeki gökyüzüne tıkla. Oradaki her yıldız projenin bir dosyasıdır.

## Oku

Her nokta bir dosyadır. Klasörler dosyalarının çevresindeki dairelerdir; bir çizgi, bir dosyanın ötekini kullandığını gösterir. Renkler bu oturumda ne olduğunu söyler:

| Haritada | Anlamı |
| --- | --- |
| değişti | ajan dosyayı düzenledi ya da yazdı |
| açıldı | ajan dosyayı okudu |
| ajana söylendi | bir mesajla gitti ama ajan onu açmadı |
| notu var | hakkında bir not kayıtlı |
| A, B, C | açık olan başka bir oturum onu değiştirdi |

Haritanın altında ajanın rotası durur: adımları sırasıyla. Haritanın o andaki halini görmek için bir adıma tıkla ya da rotayı yeniden oynat.

## Gezin

| Bunu yap | Sonuç |
| --- | --- |
| basılı tut ve sürükle | haritayı taşır |
| kaydır | yakınlaşır, uzaklaşır |
| ctrl ile kaydır | daha hızlı yakınlaşır |
| shift ile kaydır | yana kayar |
| alt ile kaydır | yukarı aşağı kayar |
| tıkla | dosyanın kartını açar |
| çift tıkla | dosyayı düzenleyicide açar ya da tüm haritaya döner |
| ok tuşları | sıradaki dosyaya gider, enter kartını açık tutar |
| esc | bir adım geri gider |

Haritadaki **kontroller** listesi bunların hepsini gösterir; aşağıdaki üçü de orada.

- Birkaç dosyaya **shift ile tıkla**: hepsi için tek bir not yaz.
- Bir dosyaya **ctrl ile tıkla**: onu mesajınla gönder ya da gönderme.
- Bir dosyaya **alt ile tıkla**: ondaki bir değişikliğin neyi bozabileceğini gör.

## Bir değişiklik neyi bozabilir

Bir dosyaya **alt ile tıkla**. 1 yazan dosyalar onu kullanır, 2 yazanlar onlardan birini kullanır, böyle devam eder. T yazanlar onu doğrudan kullanan testlerdir. **testlerini çalıştır**, sohbet kutusuna ajandan bu testleri çalıştırmasını isteyen bir mesaj koyar.

## Notlar

Bir not, ajana kodda göremeyeceği bir şeyi anlatır: bir dosyanın neden böyle olduğunu ya da neye dokunulmaması gerektiğini. Bir dosyaya tıkla, sonra **not ekle** de. Tüm proje hakkındaki notlar haritadaki **notlar** bölümündedir.

Bir mesaj o dosyayla ilgiliyse not da ajana gider. Not yazıldıktan sonra dosya çok değiştiyse not bunu söyler. Notlar belleğin parçasıdır, yani onları **Ayarlar › Bellek** altında da bulursun.

## İki oturum buluşunca

Bu oturum ve açık olan bir başkası aynı dosyayı ya da birbirini kullanan dosyaları değiştirirse harita o yeri işaretler. Git farklı dosyaları çakışmadan birleştirir ama kod yine de bozulabilir. **ajana söyle**, sohbet kutusuna ajandan bunu kontrol etmesini isteyen bir mesaj koyar.

## Mesajla ne gider

Sohbet kutusunun üstünde mesajla ne gittiği yazar, örneğin "5 dosya, 2 not". Dosya çıkarmak için onu aç ya da tek bir mesaj için **haritasız gönder** de. Tamamen kapatmak için ajan ayarlarındaki **Proje haritasını mesajlarla gönder** seçeneğini kullan.
