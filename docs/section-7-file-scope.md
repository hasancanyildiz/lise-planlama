# Bölüm 7.1 — Dosya kapsamı ve şablon kararı

## Amaç

İçe ve dışa aktarma kapsamını, dosya türlerini ve şablonların ilk sürümde taşıyacağı alanları uygulamaya başlamadan önce sabitlemek. İçe alınan hiçbir kayıt yönetici önizleme ve onayı olmadan veritabanına yazılmaz.

## Dosya türleri

- **İçe aktarma:** `.xlsx` Excel çalışma kitabı.
- **Dışa aktarma:** `.xlsx` Excel çalışma kitabı ve `.docx` Word belgesi.
- **Word içe aktarma:** İlk sürümde yok. Word, yazdırmaya uygun çizelge çıktısı için kullanılacak. Yapılandırılmış okul verileri Excel hücrelerinden doğrulanacak.
- **Makro içeren `.xlsm`, eski `.xls`, CSV, PDF ve parola korumalı dosyalar:** İlk sürümde desteklenmeyecek.

## İçe aktarma şablonu

Tek bir Excel dosyasında üç zorunlu sayfa bulunur. Dönem, dosya yükleme ekranında idare tarafından seçilir; dönem bilgisi sayfalarda tekrarlanmaz.

### `Ogretmenler`

| Sütun | Gerekli | Açıklama |
|---|---:|---|
| `Ad Soyad` | Evet | Öğretmen adı ve soyadı; en fazla 120 karakter |
| `Branş` | Evet | Öğretmenin branşı; en fazla 80 karakter |
| `Telefon` | Hayır | Ülke kodlu veya Türkiye ulusal biçiminde telefon; en fazla 20 karakter |
| `Haftalık Ders Üst Sınırı` | Hayır | Boş bırakılırsa mevcut uygulama varsayılanı kullanılır |
| `Nöbet Muaf` | Hayır | `Evet` veya `Hayır`; boşsa `Hayır` kabul edilir |

Bu sayfa öğretmen profilini oluşturur. Kullanıcı hesabı ve parola oluşturmaz. Öğretmen hesabı mevcut yönetici hesap akışından ayrıca açılır.

### `Subeler`

| Sütun | Gerekli | Açıklama |
|---|---:|---|
| `Şube` | Evet | Örneğin `9-A`; en fazla 40 karakter |

Şubeler, yükleme sırasında seçilmiş döneme bağlanır.

### `Dersler`

| Sütun | Gerekli | Açıklama |
|---|---:|---|
| `Şube` | Evet | Aynı dosyadaki veya seçili dönemde mevcut şube |
| `Ders` | Evet | Ders adı; en fazla 100 karakter |
| `Haftalık Saat` | Evet | Pozitif tam sayı |
| `Günlük Üst Sınır` | Hayır | Boşsa `2` |
| `Art Arda Blok Üst Sınırı` | Hayır | Boşsa `1` |
| `Öğretmen Ad Soyad` | Hayır | Boşsa ders öğretmen ataması yapılmadan içe alınır |
| `Öğretmen Branş` | Hayır | Öğretmen adı girilmişse aynı adlı öğretmenleri ayırt etmeye yardım eder |

Öğretmen eşleştirmesi ad ve varsa branşla yapılır. Birden fazla öğretmen eşleşirse satır belirsiz kabul edilir ve önizlemede çözülmeden onaylanamaz. Atanmamış dersi daha sonra uygulama içinden atamak mümkündür.

## Dosya doğrulama ve onay ilkeleri

- Beklenen sayfa ve sütun adları, desteklenen dosya türü ve boş dosya kontrol edilir.
- Zorunlu alan, metin uzunluğu, tam sayı, pozitif değer, izin verilen seçenek ve yinelenen satırlar doğrulanır.
- Ders satırında şubenin bulunması, öğretmen eşleşmesi ve öğretmenin haftalık yük sınırı kontrol edilir.
- Aynı dosyadaki şube/ders tekrarları ve mevcut dönem verileriyle oluşan çakışmalar gösterilir.
- Önizleme; eklenecek, değişecek, eşleşmeyen ve hatalı satırları ayrı ayrı gösterir. Hatalı veya belirsiz satırlar çözülmeden içe aktarma onaylanmaz.
- İçe alma önizlemesinde `.xlsx` boyutu en fazla 5 MB, her veri sayfasında en fazla 1.000 satır, açılmış çalışma kitabı en fazla 25 MB ve arşiv bileşeni en fazla 200 olur.
- Var olan öğretmen eşleşmesinde boş isteğe bağlı alan korunur; yalnızca dosyada dolu gelen alan güncellenir. Yeni öğretmende boş telefon ve ders üst sınırı boş kalır, nöbet muafiyeti `Hayır` olur.
- Var olan şube aynı adla tekrar gelirse mevcut kabul edilir. Var olan ders eşleşmesinde haftalık saat zorunlu olarak yenilenir; boş günlük sınır, blok sınırı ve öğretmen alanı mevcut değeri korur. Yeni derste boş günlük sınır `2`, blok sınırı `1` olur; öğretmen boşsa ders atanmamış kalır.
- Öğretmen eşleşmesi ad ve branşla yapılır. Aynı adlı birden fazla öğretmen varsa branş da gereklidir. Eşleşme bulunmaması, belirsizlik, dönemlik ders üst sınırının aşılması veya şablon dışı sayfa/sütun dosyayı onaylanamaz yapar.
- Onay sırasında tüm çalışma tek veritabanı işlemi olarak uygulanır. Herhangi bir satırda hata çıkarsa hiçbir satır kısmen kaydedilmez.
- İlk sürümde dosya mevcut dönem kayıtlarını sessizce silmez veya topluca değiştirmez. Eşleşen kaydın güncellenmesi, eşleşme anahtarları ve önizlemede açıkça gösterilmesine bağlıdır.
- Dosya yükleme boyut sınırı ve satır sınırı uygulama aşamasında belirlenir; sınır aşımı kaydetmeden reddedilir.

## Dışa aktarma kapsamı

Çizelge dışa aktarma yalnızca idare tarafından yapılır ve yayımlanmış sürümü temel alır. İndirme ekranında dönem ve yayımlanmış sürüm açıkça belirtilir.

### Excel çalışma kitabı

- **Nöbet:** Tarih, gün, öğretmen, nöbet yeri ve sabit müdür yardımcısı satırları.
- **Öğretmen programı:** Öğretmen seçimine göre haftalık gün/saat çizelgesi. Nöbetler, ayrı nöbet çizelgesi dosyasından indirilir.
- **Şube programı:** Şube seçimine göre haftalık gün/saat çizelgesi.
- Saatler, günler ve şubeler ayrı ve sıralanabilir hücrelerde tutulur; boş saatler boş hücre olarak görünür.
- Tüm okul ders programı Excel çıktısında şube programı ve öğretmen programı ayrı sayfalarda yer alır. Öğretmen veya şube seçilirse yalnızca o görünüm indirilir.

### Word belgesi

- İdare dönem, yayımlanmış sürüm ve çıktı türünü (nöbet, okul, öğretmen veya şube programı) seçer. Belirli bir sürüm seçilmezse uygulama son yayımlanan sürümü kullanır.
- Belgeye dönem adı, çizelge türü, yayımlanmış sürüm ve yayımlanma tarihi eklenir. Uygulamada okul adı ayarı bulunmadığı için okul adı uydurulmaz.
- Uzun çizelgeler sayfa taşmasına göre tekrarlanan başlık satırlarıyla düzenlenir.

## Haftalık program Excel içe aktarma

- İdare, seçilen dönem için uygulamadaki şube ve ders saatlerine göre oluşturulan ayrı bir haftalık program şablonu indirir. Her şubenin ayrı sayfası vardır; günler satırlarda, ders saatleri sütunlardadır.
- Dolu hücreye uygulamadaki ders adı yazılır. İsteğe bağlı olarak `Ders Adı | Öğretmen Ad Soyad` girilebilir. Öğretmen adı verilmezse dersin mevcut öğretmen ataması kullanılır.
- Ders ve öğretmen adları mevcut okul kayıtlarıyla tam eşleşmelidir. Bilinmeyen ders, farklı öğretmen, tanımsız gün/saat, öğretmen veya şube çakışması, eksik haftalık ders saati ve uygunluk kuralı ihlali önizlemede gösterilir.
- Dosya önce doğrulanır ve önizlenir. Yönetici onayından sonra program yeni ders taslağı olarak kaydedilir; mevcut taslak yerini alır, yayımlanmış sürümler geçmişte kalır.
- İçe aktarma çalışma kitabındaki başlık ve sayfa yapısı sabit şablona bağlıdır. Ekran görüntüsü veya şablon dışı, birleştirilmiş hücre düzenleri doğrudan okunmaz; mevcut program bu şablona aktarılmalıdır.

## İlk sürüm dışında kalanlar

- Dosyadan kullanıcı adı/parola veya oturum bilgisi oluşturma.
- Öğretmen uygunluk ve boş gün tercihlerini, ders saatlerini, nöbet yerlerini ya da nöbet ihtiyaçlarını içe aktarma.
- Yayımlanmamış taslakları öğretmenlerle paylaşılabilir çıktı olarak indirme.
- Word/CSV/PDF içe aktarma, makrolu Excel, toplu belge arşivleme ve dış sistem entegrasyonları.

## 7.2 şablon sözleşmesi

Şablon bu alan adlarıyla boş `.xlsx` çalışma kitabı olarak oluşturuldu. Üç veri sayfası boş, `Kullanim` sayfası açıklama ve örnek içeriyor. Başlıklar sabit; dosya `Dosyalar` ekranı ile yöneticiye indiriliyor.

## 7.3 dosya önizleme sözleşmesi

- Yönetici mevcut bir dönemi ve `.xlsx` dosyasını seçer. Önizleme isteği CSRF korumalıdır; dosya kalıcı olarak saklanmaz.
- İstek en fazla 5 MB, açılmış ZIP içeriği 25 MB ve 200 arşiv girdisiyle sınırlandırılır. Her veri sayfasında en fazla 1.000 dolu satır kabul edilir.
- Üç veri sayfası zorunludur. Başlık adları ve sıraları şablonla tam eşleşmelidir. `Kullanim` sayfası isteğe bağlıdır; tanınmayan sayfa, makro, dış bağlantı ve formül reddedilir.
- Önizleme satır satır değerleri, yapılacak işlemi (yeni, güncellenecek veya mevcut), satır hatalarını ve toplam sayaçları gösterir. Eşleşmeyen şube/öğretmen, belirsiz öğretmen ve dönemlik öğretmen ders üst sınırını aşan atamalar hata sayılır.
- Uç nokta yalnızca SELECT sorgusu yapar. Başarılı önizleme dahil hiçbir veri yazmaz. Uygulama aşaması dosyayı yeniden doğrulayacak ve mevcut verinin değişmediğini ayrıca kontrol edecektir.

## 7.4 yönetici onayı ve atomik içe aktarma

- Önizlemede her satırın işlem türü ve hataları görüldükten sonra yönetici onay kutusunu seçip ayrıca **Onayla ve içe aktar** düğmesine basar.
- Onay isteği dosyanın SHA-256 özeti ile önizlemede kullanılan okul verisinin parmak izini taşır. Sunucu dosyayı ve verileri yeniden doğrular. İkisi de aynı değilse kayıt yapılmaz; güncel önizleme incelenip yeniden onaylanır.
- İçe aktarma tek veritabanı işlemi olarak yürür. Kayıt, alan kuralı veya öğretmen ders yükü kontrolünde hata olursa işlem geri alınır; kısmi veri kalmaz.
- Mevcut öğretmen ve derslerde boş isteğe bağlı alan mevcut değeri korur. Yeni öğretmende telefon ve ders üst sınırı boş kalabilir; nöbet muafiyeti varsayılan `Hayır` olur. Yeni derste öğretmen atanmazsa sonradan uygulama içinden atanabilir.
- Şube adı aynıysa mevcut şube tekrar oluşturulmaz. İçe aktarma kayıt silmez; öğretmen, şube ve dersleri yalnızca dosyadaki eşleşme anahtarlarıyla ekler veya günceller.
