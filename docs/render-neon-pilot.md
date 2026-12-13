# Render ve Neon üzerinde okul pilotu

Pilot için Render Free üzerinde tek Docker web servisi ve Neon Free üzerinde boş bir PostgreSQL veritabanı kullanılır. Derlenen React arayüzü ve FastAPI aynı HTTPS adresinden sunulur. İlk denemede örnek öğretmen ve şube kayıtları kullanılır.

## 1. Üretim paketini oluştur

Projenin kök dizininde çalıştır:

```powershell
docker build --tag lise-planlama-pilot:local .
```

İmaj proje kaynaklarını ve derlenen React dosyalarını içerir. Yerel `.env`, okulun yerel örnek dosyası ve veritabanı yedekleri Docker bağlamı dışında tutulur.

## 2. Boş Neon veritabanını hazırla

Neon panelinde Free planla ayrı bir proje aç. Yereldeki PostgreSQL ile aynı ana sürüm için PostgreSQL 17 seç. **Connect** ekranından doğrudan bağlantı adresini kopyala ve adresin SSL ayarlarını koru.

Proje kökünden aşağıdaki komutları çalıştır. PowerShell bağlantı adresini gizli giriş olarak ister. Komutlar bitince geçici ortam değişkeni silinir.

```powershell
$pilotConnection = Read-Host 'Neon dogrudan baglanti adresi' -AsSecureString
$env:DATABASE_URL = [System.Net.NetworkCredential]::new('', $pilotConnection).Password
try {
    docker run --rm --env APP_ENV=production --env DATABASE_URL lise-planlama-pilot:local python -m alembic upgrade head
    if ($LASTEXITCODE -ne 0) { throw 'Pilot veritabani guncellenemedi.' }
    docker run --rm -it --env APP_ENV=production --env DATABASE_URL lise-planlama-pilot:local python create_admin.py
    if ($LASTEXITCODE -ne 0) { throw 'Pilot yonetici hesabi olusturulamadi.' }
} finally {
    Remove-Item Env:DATABASE_URL
    Remove-Variable pilotConnection
}
```

Render Free, SSH ve web terminali sunmadığı için ilk yönetici hesabı yerel terminalden Neon’a bağlanarak oluşturulur. Üretim imajı her başlangıçta Alembic güncellemelerini çalıştırır. Uygulama, güncelleme başarılı olunca açılır. Şema değişikliği içeren yeni sürümü yayımlamadan önce Neon yedeğini al.

## 3. Render web servisini oluştur

Render panelinden **New → Web Service** seçip GitHub deposunu bağla. Kullanacağın dalda üretim Docker dosyalarının ve doğrulanmış uygulama sürümünün bulunması gerekir.

| Ayar | Değer |
| --- | --- |
| Runtime | Docker |
| Instance | Free |
| Root Directory | Depo kökü |
| Dockerfile | `./Dockerfile` |
| Health Check Path | `/health` |
| Auto-Deploy | Off |
| `APP_ENV` | `production` |
| `SESSION_COOKIE_SECURE` | `true` |
| `DATABASE_URL` | Neon bağlantı adresi |
| `TEACHER_PASSWORD_KEY_FILE` | `/etc/secrets/teacher-password.key` |
| `FORWARDED_ALLOW_IPS` | `*` |

Yönlendirme başlıkları için bu değer Render’ın kendi ters vekil sunucusunun arkasındaki servis içindir. İmajı başka bir ortamda çalıştırırken kabul edilen adresleri o ortamın vekil sunucusuna göre sınırla.

Pilot için yeni bir Fernet anahtarı oluştur ve yalnızca senin erişebildiğin bir yerde sakla. Render servisine **Environment → Secret Files** üzerinden `teacher-password.key` adıyla ekle. Böylece dosya çalışma anında `/etc/secrets/teacher-password.key` konumunda bulunur. Anahtarı Git’e veya sohbet mesajına koyma. Veritabanı yedeğinden ayrı sakla.

Anahtarı proje dışına üretmek için aşağıdaki komut benzersiz bir dosya oluşturur ve yalnızca dosyanın yolunu gösterir.

```powershell
.\backend\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; from tempfile import NamedTemporaryFile; f = NamedTemporaryFile(prefix='lise-pilot-',suffix='.key',delete=False); f.write(Fernet.generate_key()); f.close(); print(f.name)"
```

### İsteğe bağlı Sentry hata takibi

Sentry panelinde bir FastAPI projesi oluştur ve projenin **Client Keys (DSN)** değerini al. Entegrasyonun bulunduğu sürümü Render'a yayımla. Hata takibini açmak için Render servisinde **Environment → Environment Variables** altında `SENTRY_DSN` değerini kaydet ve servisi yeniden dağıt. Ayar kaldırıldığında ve servis yeniden dağıtıldığında hata takibi kapanır. Bu ayar veritabanı güncellemesi gerektirmez.

Entegrasyon üretimde beklenmeyen FastAPI hatalarının türünü ve kaynak konumunu gönderir. İstek içeriği, çerezler, kullanıcı bilgileri ve hata metni rapora eklenmez. İzlemeyi önce örnek verili pilotta doğrula. Gerçek okul verisiyle kullanım öncesinde hata izleme sağlayıcısını kurumun barındırma değerlendirmesine dahil et.

## 4. Pilot bağlantısını doğrula

1. Render bağlantısını HTTPS ile aç. `/health` uygulamanın, `/health/db` veritabanının hazır olduğunu göstermeli.
2. Oluşturduğun yöneticiyle giriş yap. İdari Personel ekranını ve örnek bir Excel aktarımını dene.
3. Deneme öğretmeni oluştur. İlk girişte parola değişimini ve yalnızca kendi yayımlanmış programını gördüğünü kontrol et.
4. Örnek verilerle bir haftalık nöbet kaydet ve yayımla. Okula bağlantıyı vermeden önce aynı akışı ikinci tarayıcı oturumunda dene.
5. Gerçek okul verilerini kullanmaya geçmeden önce okulun barındırma onayını al ve veritabanı yedeğinden geri yüklemeyi doğrula.

## 5. İlk okulda pilotu tamamla

- 3 Aralık 2026 itibarıyla yönetici ve deneme personeli girişleri, Excel’den ders programı aktarımı ve yayını, nöbetin Excel’e indirilmesi ve yayımlanması, boş derse nöbetçi atanması ve öğretmenin kendi programını görmesi canlıda doğrulandı.
- Müdür yardımcısı hesabı hazır. Bekleyen adım, müdür yardımcısının kendi hesabıyla giriş yapıp **PİLOT DENEME – Aralık 2026** döneminde ders aktarımını, nöbet düzeltmesini ve boş ders görevlendirmesini kendi başına denemesi.
- Takıldığı işlemleri ve bekleme sürelerini kaydet. Pilot boyunca mevcut Render adresi kullanılabilir.

## 6. İlk okulun düzenli kullanımına geç

1. Okulla birlikte gereken öğretmen verilerini, erişecek kişileri ve yedek sorumlusunu belirle. Frankfurt’taki ortama gerçek kişisel veri aktarılmadan önce okul ve yetkili kişiler yurt dışına aktarım koşullarını değerlendirmeli.
2. Okul büyüklüğüne yakın örnek verilerle tam çizelge üretimini, Excel işlemlerini ve eşzamanlı girişleri ölç. Yedeği ayrı bir ortamda geri yüklemeyi dene.
3. Gerçek kullanım için örnek kayıt içermeyen bir ortam hazırla. Önce birkaç öğretmenle başla, okul onayından sonra tüm öğretmenlere ayrı hesap aç.
4. İlk hafta için destek sorumlusunu belirle. Özel alan adı alınacaksa yeni adreste giriş ve dosya indirmeyi doğruladıktan sonra bağlantıyı dağıt.

## 7. İkinci ve üçüncü okul için seçenekler

Mevcut sistemde okul kimliği ve okul üyeliği modeli bulunmuyor. Öğretmen listesi ve idari personel hesapları kurulum düzeyinde yönetiliyor. İkinci okulu aynı kuruluma farklı bir dönem olarak eklemek veri erişimini birbirinden ayırmaz.

| Model | Ne zaman kullanılır? | Karşılığı |
| --- | --- | --- |
| Her okula ayrı kurulum | Birkaç okul farklı zamanlarda pilot yapmak isterse | Aynı kod ve Docker imajı. Okul başına ayrı uygulama adresi, PostgreSQL veritabanı, yönetici ve parola anahtarı. Güncelleme, yedek ve barındırma yükü okul sayısıyla artar. |
| Tek uygulamada okul alanları | Yeni okullar düzenli eklenmeye başlarsa | Tek uygulama üzerinden yönetilir. Okul üyelikleri ve veri ayrımı sunucuda ve veritabanında tasarlanıp test edilir. |

İkinci okul için önerilen yol ayrı kurulumdur. Okul başına yeni bir kod deposu açmak gerekmez. İlk okulda ölçülen işlem süreleri, destek yükü ve barındırma gideri sonraki okulun bütçesine temel olur.

## 8. Ortak uygulamaya geçiş

1. Okul ve okul üyeliği modelleri eklenir. Roller okul bazında çalışır. Öğretmenler, takvimler, çizelgeler, nöbetler, boş dersler ve personel hesapları ait oldukları okulla ilişkilendirilir.
2. Okul sınırı sunucuda ve veritabanında uygulanır. Excel aktarımı, indirme, yayın geçmişi, parola işlemleri ve yedekler de bu sınıra göre çalışır.
3. İki örnek okulla kabul testi yapılır. Her okul kendi kayıtlarını yönetebilmeli. Başka okulun kayıt kimliği kullanıldığında okuma, yazma ve indirme reddedilmeli.
4. İlk okulun verisi yedeklenir. Geçiş bir kopyada denenir ve kayıtlar doğrulanır. Canlı geçiş okul onayından sonra yapılır.

## 9. CI/CD ve AWS denemesi

- İlk okul pilotundan sonra GitHub'da otomatik test ve Docker imajı derleme kontrollerini kur. Kontroller doğrulanınca Render dağıtımını bunların sonucuna bağla. İlk doğrulamayı ayrı bir deneme ortamında yap.
- AWS öğrenimi için örnek verili ayrı bir Lightsail denemesi hazırla. Tam ders programı üretimi, eşzamanlı öğretmen erişimi ve aylık maliyeti mevcut kurulumla karşılaştır. Canlı geçiş kararını bu ölçümlere ve kurumun altyapı şartlarına bağla.

[KVKK yurt dışına veri aktarımı rehberi](https://www.kvkk.gov.tr/Icerik/2053/Yurtdisina-Aktarim)

[Render Docker ayarları](https://render.com/docs/docker) · [Render anahtar dosyaları](https://render.com/docs/docker-secrets) · [Render Free kısıtları](https://render.com/docs/free) · [Neon bağlantısı](https://neon.com/docs/connect/connect-from-any-app)
