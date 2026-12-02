# Okul kurulumunda parola ve oturum güvenliği

- Üretimde `APP_ENV=production` ve `SESSION_COOKIE_SECURE=true` kullanın. HTTPS'i güvenilen ters vekil sunucuda sonlandırın. Vekil sunucu istemciden gelen iletme başlıklarını kendisi değiştirmeli. Backend'i yalnızca bu sunucuya açın ve Uvicorn'un yalnızca o adresin iletme başlıklarına güvenmesini sağlayın.
- `TEACHER_PASSWORD_KEY_FILE` değişkeni Fernet anahtarını içeren, yalnızca hizmet hesabının okuyabildiği bir dosyaya işaret etmeli. Anahtarı Git'e eklemeyin ve veritabanı yedeklerinden ayrı yedekleyin. Mevcut şifreli kayıtları taşırken aynı anahtarı kullanın. Yeni bir anahtar üretmek eski kayıtların açılmasını engeller.
- Üretim modu güvenli çerez veya geçerli anahtar dosyası eksikse başlamaz. Yerel geliştirmede mevcut `.env` ayarlarıyla HTTP kullanılabilir.
- Yeni açılan veya parolası yenilenen öğretmen hesabının ilk parolası yedi gün geçerlidir. Öğretmen kendi parolasını belirleyince ilk parola geçersizleşir ve yöneticiye gösterilen şifreli kopya kaldırılır. Geçiş öncesindeki hesaplar ilk yenilemeye kadar mevcut davranışını korur.
- Giriş, yönetici parola doğrulaması ve öğretmen parola değişimi ayrı ayrı on dakikalık pencerelerde hesap ve IP bazında sınırlandırılır. Okul ağı için eşikler uygulamadaki `auth_guardrails.py` dosyasında bulunur.
- `auth_audit_events` tablosu başarılı parola görüntüleme, Excel indirme ve yenilemeler için işlemi yapan hesabı, zamanı ve etkilenen hesap sayısını saklar. İstek gövdelerini ve indirme yanıtlarını vekil sunucu günlüklerine yazdırmayın.
- Excel dosyasında parolalar okunabilir durumdadır. Dosyayı sınırlı erişimle saklayın ve dağıtım bitince silin.
