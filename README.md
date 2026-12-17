# Lise Planlama

Lise idarelerinin ders programlarını, öğretmen nöbetlerini ve boş ders görevlendirmelerini yönetmesi için bir web uygulaması.

[Canlı Uygulama](https://lise-planlama.onrender.com/) · [Canlı Sürümün Kaynak Kodu](https://github.com/hasancanyildiz/lise-planlama/tree/codex/render-pilot)

## Temel Özellikler

- Öğretmen, şube, okul takvimi ve ders programı yönetimi
- Gün ve yer bazında nöbet kontenjanı, öğretmen uygunluğu ve otomatik nöbet önerileri
- Boş dersler için uygun öğretmenleri listeleme ve görevlendirme
- Öğretmen ve idare rolleri, Excel ile veri aktarma, Excel ve Word çıktıları

Arayüz React ve TypeScript, API FastAPI ile geliştirildi. PostgreSQL veri saklar, Alembic şema güncellemelerini yönetir ve OR-Tools çizelge hesaplamalarında kullanılır.

## Yerel Kurulum

Python 3.12, Node.js 24 ve Docker Compose gerekir. Komutlar Windows PowerShell içindir.

### 1. Projeyi İndirin

```powershell
git clone --branch codex/render-pilot https://github.com/hasancanyildiz/lise-planlama.git
cd lise-planlama
```

### 2. Python Ortamını Hazırlayın

```powershell
py -3.12 -m venv backend\.venv
.\backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
```

### 3. Yerel Ayarları ve Veritabanını Hazırlayın

Aşağıdaki komut proje kökünde yerel PostgreSQL parolasını ve geçici öğretmen parolaları için şifreleme anahtarını üretir.

```powershell
if (-not (Test-Path .env)) {
    .\backend\.venv\Scripts\python.exe -c "from secrets import token_hex; from cryptography.fernet import Fernet; print('POSTGRES_PASSWORD=' + token_hex(24)); print('TEACHER_PASSWORD_KEY=' + Fernet.generate_key().decode())" |
        Set-Content -Encoding ascii .env
}
docker compose up -d db
docker compose exec db pg_isready -U lise_app -d lise_planlama
```

Veritabanı bağlantı kabul ettiğinde sonraki adıma geçin. `.env` dosyasını yerel makinenizde saklayın.

### 4. API’yi Başlatın

```powershell
cd backend
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe create_admin.py
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

`create_admin.py` komutunu ilk kurulumda çalıştırın. Yönetici parolası en az 12 karakter olmalıdır.

### 5. Arayüzü Başlatın

İkinci terminali proje kökünde açın.

```powershell
cd frontend
npm.cmd ci
npm.cmd run dev
```

[Yerel Uygulamayı Açın](http://localhost:5173/) ve oluşturduğunuz yönetici hesabıyla giriş yapın.

## Testler

PostgreSQL çalışırken `backend` klasöründe aşağıdaki komutları çalıştırın.

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-test.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```
