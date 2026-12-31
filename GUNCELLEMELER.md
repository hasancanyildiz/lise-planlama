# Güncellemeler

## Sayfalar arası geçiş ve mobil kullanım · 0.33

- Tanıtımdaki örnekler ilgili demo ekranına, demo ekranları ilgili rehber konusuna bağlandı. Rehberden kişisel programa ve nöbet sayılarına doğrudan geçilebilir.
- Dar ekranlarda demo ders ve nöbet tabloları gün gün açılır. Tüm Hafta seçeneğiyle haftalık tabloya geçilebilir. Öğretmen ve boş ders listeleri telefona uyarlandı.

## Etkileşimli demo paneli · 0.32

- Demo menüsünden öğretmen ve şube ekleyebilir, düzenleyebilir ve silebilirsiniz. Ders tablosunda bir saat seçip öğretmen atayabilir, taslağı yayımlayıp öğretmen görünümünü inceleyebilirsiniz.
- Haftalık nöbet tablosunda görevleri değiştirin, boşlukları önerilerle doldurun ve haftayı yayımlayın. Nöbet sayıları ve boş ders adayları yayımlanan çizelgeleri kullanır.
- Tüm işlemler örnek okulla sınırlıdır. Nöbet önerileri basit bir simülasyondur.

## Örnek okul · 0.31

- Demoda 30 kurgusal öğretmen, 3 müdür yardımcısı, 12 şubenin haftalık programı ve 5 nöbet yeri incelenebilir.
- Dört haftalık nöbet çizelgesi ve sonraki haftanın taslağı hazırlandı. Pazartesi izinli öğretmenin altı dersi için adaylar ilgili saatte boş olan nöbetçilerden seçilir.

## Etkileşimli demo altyapısı · 0.30

- Demo, kurgusal okulun dört boş dersiyle açılır. Nöbetçi seçebilir, değiştirebilir ve onayla örneği sıfırlayabilirsiniz.
- Seçimler bu tarayıcı profilindeki ayrı IndexedDB veritabanında tutulur. Depolama kapalıysa yalnızca açık sayfada geçerlidir. Ortak bilgisayarda çıkmadan önce demoyu sıfırlayın.
- Demo okul API’sini kullanmaz. Tam örnek okul ve diğer yönetim ekranları sonraki aşamalarda eklenecek.

## Ekran görüntülü kullanım rehberi · 0.29

- Öğretici ve Kullanım Rehberi artık 17 konuyu adım adım anlatıyor. Görseller ayrı bir test okulunda oluşturuldu.
- Konu arama, önceki ve sonraki konu, paylaşılabilir bağlantı ve görsel büyütme eklendi. İdare, yetkisi olan ekranlara rehberden geçebilir.

## Tanıtım sayfası · 0.28

- Tanıtım sayfasında örnek ders programı, nöbet ve boş ders tabloları arasında geçiş yapılabilir. Tablolar kurgusal veriler kullanır.
- Kurulum adımları, sık sorulan sorular, öğretici bağlantısı ve e-posta adresini kopyalama seçeneği eklendi.

## Tanıtım ön tasarımları · 5. aşama

- [İki tanıtım düzenini karşılaştır](docs/tanitim-onizleme.html). Örnek tablolar çevrimdışı çalışır. Giriş, demo ve öğretici bağlantıları yerel önizleme sunucusunu (18237) kullanır. Uygulamanın sürümü değişmedi.

## Giriş ekranı · 0.27

- Tanıtım ve Demo bağlantılarına giriş formunun yanından, telefonda ise formun üstünden ulaşabilirsiniz.
- Uygulama sürümü giriş ekranının sağ alt köşesinde görünür.

## Ziyaretçi menüsü ve herkese açık sayfalar · 0.26

- Giriş ekranından Tanıtım, Demo, Öğretici ve e-posta bağlantısına ulaşılabilir. Telefonda bağlantılar Menü düğmesiyle açılır.
- Mevcut kullanım rehberi giriş yapmadan okunabilir. Tanıtım ve demo için başlangıç sayfaları eklendi. Etkileşimli demo henüz hazır değil.

## Günlük raporlarda mazeret bilgileri · 0.25

- Günü Kaydet ve Günü Güncelle işlemleri derslerin nedenlerini ve açıklamalarını rapora kaydeder.
- Excel ve Word çıktılarında neden gösterilir. Açıklamalar yalnızca indirmeden önce ilgili kutu seçilirse eklenir. Eski raporlarda neden “Belirtilmemiş” olarak görünür.

## Boş ders nedeni ve açıklama · 0.24

- Yeni boş derslerde neden seçilir ve isteğe bağlı açıklama girilebilir. Mevcut kayıtlar korunur.
- Günün görevlendirmelerinde her dersin nedeni ve açıklaması atamayı değiştirmeden düzenlenebilir. Açıklama WhatsApp mesajına eklenmez.

## İdari personelin öğretmen ekleme yetkisi · 0.23

- İdari personel öğretmen hesabı oluşturabilir, Excel listesinden öğretmen ekleyebilir ve mevcut öğretmene hesap bağlayabilir.
- Otomatik parolalar yalnızca oluşturulan hesaplar için işlem sonrasında gösterilir. Mevcut parolalara erişim, hesap silme ve idari personel yönetimi yönetici yetkisi gerektirir.

**Kontrol** — 21 backend testi, lint ve derleme geçti. İdari personelin öğretmen ekleme ve geçici parola ekranı yerel tarayıcıda doğrulandı.

## 11. Aşama — Yerel pilot doğrulaması · 0.22

- Boş bir PostgreSQL veritabanına tüm şema güncellemeleri uygulandı. Yönetici hesabıyla dönem, ders saatleri, şube, ders ve öğretmen hesapları oluşturuldu.
- Ders programı ve haftalık nöbet çizelgesi yayımlandı. Bir boş ders yayımlanmış nöbetçiye atandı ve günlük rapor kaydedildi. Üç çıktının Excel ve Word indirmeleri tarayıcıda doğrulandı.
- İki öğretmen ve bir idari personel hesabının ilk giriş ve parola değiştirme işlemleri denendi. Öğretmenlerin yalnızca kendi çizelgelerine, personelin ise planlama ekranlarına erişebildiği doğrulandı.
- Şubeler Ve Dersler ile Ders Programı ekranlarındaki yönlendirmeler güncel **Ders Programı** ve **Uygunluk** düğmelerine göre düzeltildi.

**Kontrol** — Yerel tarayıcı akışı, lint, derleme ve 21 backend testi geçti. Pilot örnek verilerle gerçekleştirildi.

## 10. Aşama — Dosyalar, idari personel ve rehber · 0.21

- Ders ve nöbet çizelgeleri ayrı Excel ve Word düğmeleriyle indirilebiliyor. Dosyalar ekranı açıldığında devam eden dönem varsa seçili geliyor.
- Personel listesinde ada veya kullanıcı adına göre arama ve erişim durumuna göre filtreleme var. Hesap işlemleri satırdaki menüden açılıyor ve ilgili forma gidiliyor.
- Rehberde ilk kurulum, günlük kullanım ve dosyalar ile erişim bölümlerine hızlı geçiş var. Açıklamalar güncel ekranlarla eşleştirildi.

**Kontrol** — Dört dosya indirme işlemi, personel filtreleri, form odağı ve rehber bağlantıları tarayıcıda denendi. Beş ekran genişliği, 21 backend testi, lint ve derleme geçti.

## 9. Aşama — Öğretmenin mobil programı · 0.20

- Telefon ekranında seçili günün dersleri ve nöbeti birlikte gösteriliyor. Günler arasında düğmelerle veya tarih seçerek geçilebiliyor.
- Mümkünse devam eden dönem ve okulun saat dilimine göre bugünün programı açılıyor. Haftalık görünüme geçip günlük ekrana dönünce tarih korunuyor.
- Haftalık ders tablosu ve kişisel nöbet çizelgesi **Haftalık** görünümde erişilebilir.

**Kontrol** — İki örnek öğretmen hesabıyla günlük ve haftalık görünümler, tarih geçişi ve kişisel kayıtlar doğrulandı. Beş ekran genişliği, 21 backend testi, derleme ve lint geçti.

## 8. Aşama — Boş ders önerileri ve atama · 0.19

- Uygun öğretmenler dönem toplamına, eşitlikte seçili tarihteki görevlendirme sayısına göre sıralanıyor. Atama ekranı bu iki sayıyı ve önerilen adayı gösteriyor.
- İlk aday seçili geliyor ve kullanıcı onayıyla atanıyor. Uygun nöbetçi bulunmazsa elle atama adayları listeleniyor.
- **Ata Ve Sonrakine Geç** aynı gün atama bekleyen bir sonraki kaydı açıyor.

**Kontrol** — Yerelde iki boş ders art arda atandı ve ikinci kayıtta güncel görev sayısı doğrulandı. Beş ekran genişliğinde kontrol yapıldı. 21 backend testi, lint ve derleme geçti.

## 7. Aşama — Nöbet önerilerinin açıklaması · 0.18

- Öneri listesinde öğretmen, nöbet günü ve yeri, önceki nöbet sayıları ve öneride dikkate alınan denge etkenleri gösteriliyor.
- Boş kalan hücrelerin uyarıları önizlemede görünüyor. İdare tabloyu kontrol edip taslağı kaydedebilir.

**Kontrol** — 21 backend testi, lint ve derleme geçti. Tarayıcıda öneriler, açık kalan yerler, kaydetmeden temizleme ve beş ekran genişliği doğrulandı.

## 6. Aşama — Ders programı çakışmaları · 0.17

- Taslağın üstünde çakışan dersler, nedenleri ve sabit yerleşimler birlikte gösteriliyor.
- Tek bir otomatik uygunluk çakışmasında **Uygun Saat Bul**, güncel kuralları sağlayan hedefleri listeliyor. Çakışan yerleşimler listeden kaldırılıp eksik saatler yeniden yerleştirilebiliyor.
- Taslak güncel kurallara aykırıysa yayımlama engelleniyor ve nedeni gösteriliyor.

**Kontrol** — 21 backend testi, derleme ve lint geçti. Tarayıcıda çakışan dersi önerilen saate taşıma ve yayımlama düğmesinin yeniden etkinleşmesi doğrulandı. Uyarı beş ekran genişliğinde kontrol edildi.

## 5. Aşama — Öğretmen programına ve uygunluğa hızlı erişim · 0.16

- Öğretmen listesinden **Ders Programı** ve **Uygunluk** doğrudan ayrı düğmelerle açılabiliyor.
- Planlama ekranında öğretmen seçilebilir veya önceki ve sonraki öğretmene geçilebilir. Seçili dönem ve sekme korunur.
- Kaydedilmemiş uygunluk değişiklikleri varsa öğretmen değiştirmeden önce onay istenir.

**Kontrol** — Tarayıcıda iki giriş düğmesi, öğretmen değiştirme, kaydedilmemiş düzenlemeyi koruma ve bırakma denendi. Beş ekran genişliğinde taşma görülmedi. Derleme ve lint geçti.

## 4. Aşama — Okul takvimi ve şube kurulumu · 0.15

- Yeni dönem açarken hazır A–F şubeleri kullanılabilir, sınıf seviyesine göre şube sayısı girilebilir veya şubesiz başlanabilir.
- Şubeler Ve Dersler ekranında dersleri eksik olan şubeler açılır bir listede gösterilir. Şube seçildiğinde ders düzenleyicisi açılır.

**Kontrol** — 21 backend testi geçti. Özelleştirilmiş dönem oluşturma, saatleri onaylama ve eksik şubenin derslerine geçme tarayıcıda denendi. Yeni form beş ekran genişliğinde kontrol edildi.

## 3. Aşama — İlk kullanım ve ana ekran · 0.14

- Ana ekran gerçek okul kayıtlarından beş kurulum adımının durumunu gösterir. İlk eksik adım öne çıkar ve ilgili ekranı açar.
- Okulun durumunda dönem, öğretmen ve şube sayıları, yayın bilgileri ve o gün atama bekleyen boş dersler görülür.
- Kurulum sırasında genel bağlantılar **Tüm Ekranlar** altında açılabilir.

## 2. Aşama — Ortak tasarım düzeni

- Formlarda önce **Vazgeç**, ardından kaydetme veya onay düğmesi yer alıyor. Silme ve kaldırma işlemleri kırmızıyla ayrılıyor.
- Başlıklar, açıklamalar, düğmeler ve form alanlarının boyutları ve aralıkları uyumlu hâle getirildi.
- Başarı, hata ve işlem bekleyen kayıtların uyarıları farklı renklerle gösteriliyor.

**Kontrol** — Derleme ve kod denetimi geçti. Yönetici ve öğretmen ekranları beş genişlikte kontrol edildi. Dört yeni kayıt formunda vazgeçme işlemi denendi.

## 1. Aşama — Mobil görünüm ve hata düzeltmeleri

- Nöbet tabloları telefonda sayfayı genişletmeden kendi içinde kaydırılabiliyor.
- Öğretmenler telefonda derslerini önce gün gün görüyor. Haftalık tabloya tek dokunuşla geçebiliyor.
- Öğretmen uygunluğu değiştiğinde otomatik yerleştirilen derslerdeki çakışmalar da gösteriliyor. Çakışma giderilene kadar yayımlama engelleniyor, yeniden üretme seçeneği korunuyor.
- Boş ders kayıtları ve günlük raporların kayıt saatleri tutarlı biçimde dönüyor.

**Kontrol** — 20 backend testi iki saat diliminde geçti. Arayüz beş ekran genişliğinde denendi.
