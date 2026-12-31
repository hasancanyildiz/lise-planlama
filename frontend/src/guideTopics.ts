export const topics = [
  {
    id: 'baslangic', title: 'İlk Giriş', image: 'login',
    caption: 'Okul hesabınızla giriş yapın. Öğretici için hesap gerekmez.',
    steps: [
      'Okul idaresinden aldığınız kullanıcı adını ve geçici parolayı girin.',
      'İlk girişte istenirse geçici parolanızı tekrar girin ve en az 12 karakterli yeni bir parola belirleyin.',
      'Yeni parolanızla tekrar giriş yapın. Öğretmenseniz bu rehberde Programım konusuna geçin.',
    ],
    tip: 'Geçici parola 7 gün geçerlidir. Süre dolmuşsa yöneticinizden yenisini isteyin.',
  },
  {
    id: 'takvim', title: 'Okul Takvimi', page: 'calendar', image: 'calendar',
    caption: 'Dönem seçicinin yanındaki Yeni Dönem düğmesiyle başlayın.',
    steps: [
      'Dönem adını ve tarih aralığını girin. Başlangıç şubelerini seçip Dönemi Oluştur düğmesine basın.',
      'Pazartesi–Cuma için önerilen sekiz ders saatini kontrol edin. Zil saatleri uygunsa Bu Saatleri Kullan ile onaylayın.',
      'Saatleri değiştirdiyseniz ortak düzeni diğer günlere uygulayın. Farklı günleri ayrıca düzenleyip Ders Saatlerini Kaydet ile bitirin.',
    ],
    tip: 'Önce bir dersin bitişini, sonra bir sonraki dersin başlangıcını girerek teneffüs süresini belirleyin.',
  },
  {
    id: 'subeler', title: 'Şubeler Ve Dersler', page: 'sections', image: 'sections',
    caption: 'Soldan şubeyi seçin. Ders Ekle seçilen şubeye ders ekler.',
    steps: [
      'Dönemi seçin. Hazır şubeleri inceleyin ve eksik şubeleri Şube Ekle ile oluşturun.',
      'Şubeyi seçip Ders Ekle ile ders adını ve haftalık saatini girin. Örneğin 9-A için Matematik dersini haftada 6 saat olarak tanımlayın.',
      'Ortak dersleri diğer şubelere kopyalayın. Excel kullanıyorsanız Excel’den Şube Ve Ders Yükle bölümünde dosyayı önizleyin ve onaylayın.',
    ],
    tip: 'Öğretmen ataması ayrı yapılır. Bu ekranda her şubenin derslerini ve saatlerini tamamlamanız yeterli.',
  },
  {
    id: 'ogretmenler', title: 'Öğretmen Hesapları', page: 'teachers', image: 'teachers',
    caption: 'Yeni Öğretmen Hesabı tek kişi, Excel’den Öğretmen Ekle toplu işlem içindir.',
    steps: [
      'Yeni Öğretmen Hesabı ile ad soyad, branş, kullanıcı adı ve haftalık ders bilgilerini girin.',
      'Toplu ekleme için şablonun Öğretmenler sayfasını ikinci satırdan itibaren doldurun. Önizlemedeki hataları düzeltip hesapları oluşturun.',
      'Oluşturulan giriş bilgilerini her öğretmene ayrı ve güvenli bir kanaldan iletin.',
    ],
    tip: 'Aynı kullanıcı adını iki kişiye vermeyin. Telefon alanı isteğe bağlıdır.',
  },
  {
    id: 'ders-atama', title: 'Ders Atama', page: 'teachers', image: 'assignment',
    caption: 'Ders Programı sekmesinde Ders Ata düğmesini kullanın.',
    steps: [
      'Öğretmenler listesinden öğretmeni bulun ve satırındaki Ders Programı bağlantısını açın.',
      'Dönemi kontrol edin. Ders Ata ile şubeyi ve dersi seçip atamayı onaylayın.',
      'Atanan dersleri haftalık sınırla karşılaştırın. Elle yerleştirmek için tablodaki uygun bir saati seçin.',
    ],
    tip: 'Hazır öğretmen programınız varsa dersleri tek tek girmeden Ders Programı konusundaki Excel aktarımını kullanabilirsiniz.',
  },
  {
    id: 'uygunluk', title: 'Öğretmen Uygunluğu', page: 'teachers', image: 'availability',
    caption: 'Gün kuralı solda, tek tek ders saatleri sağda yer alır.',
    steps: [
      'Öğretmenler listesinden ilgili kişinin Uygunluk düğmesine basın.',
      'Öğretmenin giremeyeceği saatleri Derse Giremez olarak işaretleyin. Boş gün isteğinin zorunlu mu yoksa tercih mi olduğunu belirleyin.',
      'Değişiklikleri Kaydet Ve Onayla ile bitirin. Tüm saatler uygunsa Uygunluğu Onayla yeterlidir.',
    ],
    tip: 'Sadece Kaydet seçeneği onay vermez. Otomatik üretimden önce derse atanmış öğretmenlerin onaylarını tamamlayın.',
  },
  {
    id: 'program', title: 'Ders Programı', page: 'timetable', image: 'timetable',
    caption: 'Üstten Excel aktarımını açabilir veya haftalık taslak bölümünde program üretebilirsiniz.',
    steps: [
      'Hazır program için Öğretmen Ders Programını Excel’den Aktar bölümünden dosyayı seçin. Önizlemedeki öğretmen ve şube eşleşmelerini inceleyin, ardından Onayla Ve Taslak Oluştur ile kaydedin.',
      'Sıfırdan başlıyorsanız veri kontrolündeki eksikleri giderin ve haftalık taslağı üretin. Excel’den kaydettiğiniz taslağı yeniden üretmeniz gerekmez.',
      'Öğretmen ve şube görünümlerini karşılaştırın. Eksikleri düzeltip son taslağı yayımlayın.',
    ],
    tip: 'Öğretmenler taslağı göremez. Düzenleme sonrasında yeni sürümü yayımlamayı unutmayın.',
  },
  {
    id: 'nobet-duzeni', title: 'Nöbet Düzeni Ve Yerleri', page: 'duty', image: 'places',
    caption: 'Haftalık Nöbet Düzeni ve Nöbet Yerleri başlıkları tıklanınca açılır.',
    steps: [
      'Nöbet Ayarları içinde Nöbet Düzeni Ve Yerleri sekmesine geçin.',
      'Haftalık Nöbet Düzeni bölümünde günleri, saatleri ve varsa nöbetçi müdür yardımcısını belirleyip kaydedin.',
      'Nöbet Yerleri bölümünde her yer için günlere göre gerekli öğretmen sayılarını kaydedin.',
    ],
    tip: 'Nöbetçi müdür yardımcısı ayrı gösterilir. Bahçe veya katlar için gereken sayıya dahil edilmez.',
  },
  {
    id: 'nobet', title: 'Haftalık Nöbet Çizelgesi', page: 'duty', image: 'duty',
    caption: 'Haftayı seçtikten sonra taslağı kaydetme ve yayımlama düğmeleri sağ üsttedir.',
    steps: [
      'Haftalık Çizelge sekmesinde haftanın pazartesi tarihini seçin. Önceden çalıştıysanız Kayıtlı Haftalar listesini kontrol edin.',
      'Öğretmenleri tablodan seçin veya Excel’den aktarın. Kalan yerler için Boş Hücreleri Öneriyle Doldur düğmesini kullanın.',
      'Günleri, yerleri ve öğretmen sayılarını kontrol edin. Taslağı Kaydet ve ardından Bu Haftayı Yayımla düğmelerine basın.',
    ],
    tip: 'Öneriler mevcut atamaları korur. Haftayı değiştirmeden önce yaptığınız düzenlemeleri kaydedin.',
  },
  {
    id: 'sayilar', title: 'Nöbet Sayıları', page: 'duty', image: 'counts',
    caption: 'Sıralama alanını veya tablo başlıklarını kullanarak dağılımı karşılaştırın.',
    steps: [
      'Nöbet Sayıları sekmesinde öğretmeni arayın. Tüm yerleri karşılaştırmak için Geniş Tablo görünümünü açın.',
      'Nöbet durumunu ve izin verilen günleri kontrol edin. Birden fazla gün seçilen öğretmen haftada en fazla bir gün görevlendirilir.',
      'Geçmiş görevlerden eksik kalan sayılar varsa ilgili yerin düzeltmesini girin. Toplamı kontrol edip gerekirse Excel veya Word çıktısını alın.',
    ],
    tip: 'Her haftanın en son yayımlanan sürümü sayılır. Aynı haftayı yeniden yayımlamak toplamı iki kez artırmaz.',
  },
  {
    id: 'mazeret', title: 'Boş Ders Bildirimi', page: 'vacant-lessons', image: 'absence',
    caption: 'Öğretmeni seçince o güne ait dersler ve mazeret alanları açılır.',
    steps: [
      'Boş Dersler ekranında işlem tarihini seçin. İzinli Öğretmen listesinden derse giremeyecek öğretmeni bulun.',
      'Boş Ders Nedeni seçin. Gerekirse kısa bir açıklama yazın. Özel sağlık bilgisi girmeyin.',
      'Dersleri kontrol edip Öğretmeni Güne Ekle ile kaydedin. Tek bir dersin bilgisini değiştirmek için Nedeni Düzenle seçeneğini kullanın.',
    ],
    tip: 'Dersler görünmüyorsa seçilen gün için yayımlanmış ders programını kontrol edin.',
  },
  {
    id: 'gorevlendirme', title: 'Öğretmen Görevlendirme', page: 'vacant-lessons', image: 'coverage',
    caption: 'Atama bekleyen satırda Öğretmen ata düğmesini seçin.',
    steps: [
      'Günün Görevlendirmeleri bölümünde kayıt durumunu Atama bekliyor olarak filtreleyin.',
      'Öğretmen ata ile adayları açın. Uygun nöbetçilerin görev sayılarını karşılaştırın. Nöbetçi bulunamazsa uygun diğer öğretmenleri kontrol edin.',
      'Seçimi onaylayın. Kalan dersler için Ata Ve Sonrakine Geç seçeneğini kullanın.',
    ],
    tip: 'WhatsApp’ta aç bağlantısı yalnızca mesajı hazırlar. Mesajı kontrol edip WhatsApp üzerinden kendiniz gönderin.',
  },
  {
    id: 'rapor', title: 'Günlük Rapor', page: 'vacant-lessons', image: 'report',
    caption: 'Kayıtlı günlerde Günü Güncelle, Excel ve Word düğmeleri görünür.',
    steps: [
      'Günlük Boş Ders Raporu bölümünde dosya adını yazın veya tarih kullanılsın diye boş bırakın.',
      'Günü Kaydet düğmesine basın. Atama veya mazeret değişirse Günü Güncelle ile raporu yenileyin.',
      'Excel veya Word seçin. Mazeret nedeni çıktıda yer alır. Ayrıntılı açıklama gerekiyorsa indirmeden önce kutuyu işaretleyin.',
    ],
    tip: 'Öğretmen toplamları ve indirilen dosyalar son kaydedilen günlük rapora dayanır.',
  },
  {
    id: 'dosyalar', title: 'Dosyalar', page: 'files', image: 'files',
    caption: 'Dönem, çizelge türü ve yayımlanmış sürümü soldan sağa seçin.',
    steps: [
      'Dosyalar ekranında ilgili dönemi ve çizelge türünü seçin.',
      'Sürüm tarihini kontrol edin. Ders programında ihtiyacınıza göre öğretmen veya şube kapsamını belirleyin.',
      'Excel ya da Word düğmesini kullanın. Nöbet çizelgelerinde her hafta ayrı sayfada yer alır.',
    ],
    tip: 'Taslaklar bu listede görünmez. İndirmek istediğiniz çizelgenin yayımlandığından emin olun.',
  },
  {
    id: 'personel', title: 'İdari Personel', page: 'staff', image: 'staff',
    caption: 'Yönetici hesabında Yeni İdari Personel Hesabı düğmesini seçin.',
    steps: [
      'Yönetici hesabıyla İdari Personel bölümünü açın.',
      'Yeni İdari Personel Hesabı ile idarecinin bilgilerini girin ve hesabı oluşturun.',
      'Bir kez gösterilen geçici parolayı yalnızca hesap sahibine iletin. İlk girişte kendi parolasını belirlemesini isteyin.',
    ],
    tip: 'Her idareciye ayrı hesap açın. Yönetici parolanızı paylaşmayın.',
  },
  {
    id: 'programim', title: 'Programım', image: 'personal',
    caption: 'Öğretmen hesabında yalnızca kişisel, yayımlanmış çizelgeler görünür.',
    steps: [
      'Öğretmen hesabınızla giriş yapıp dönemi seçin.',
      'Telefonda Günlük görünümde tarihi değiştirin. Haftalık görünümle tüm dersleri birlikte inceleyin.',
      'Nöbet yerinizi kontrol edin. İdare yeni bir sürüm yayımladıysa Programı yenile düğmesine basın.',
    ],
    tip: 'Program boşsa doğru dönemde olduğunuzu kontrol edin ve idareden yayın durumunu doğrulamasını isteyin.',
  },
  {
    id: 'sorunlar', title: 'Sık Karşılaşılan Sorunlar', image: 'checks',
    caption: 'Ders Programı ekranında Program Verilerini Kontrol Et bölümünü açarak eksikleri inceleyin.',
    steps: [
      'Taslak üretilemiyorsa dönem ve ders saatlerini, öğretmen atamalarını ve uygunluk onaylarını kontrol edin. Eksikleri giderip Verileri Yeniden Kontrol Et düğmesine basın.',
      'Nöbet önerisinde hücre boş kalıyorsa o gün için gereken kişi sayısını ve öğretmenlerin gün, yer ve muafiyet ayarlarını inceleyin.',
      'Excel veya Word çıktısı güncel değilse ders ve nöbet çizelgelerinin son sürümünü yayımlayın. Boş ders raporu için ilgili tarihi seçip Günü Güncelle düğmesini kullanın.',
    ],
    tip: 'Sorun devam ederse okul idaresine ekran adını, seçtiğiniz dönemi ve hata mesajını bildirin. Parolanızı paylaşmayın.',
  },
] as const
