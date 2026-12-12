# Yerel pilot testleri

Proje kökünden PostgreSQL’i başlatın. Ardından `backend` klasörüne geçip test bağımlılıklarını kurun ve testleri çalıştırın.

```powershell
docker compose up -d db
cd backend
.\.venv\Scripts\python.exe -m pip install -r requirements-test.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

Testler yerel PostgreSQL üzerinde ayrı bir veritabanı oluşturur, Alembic güncellemelerini uygular ve sonunda veritabanını kaldırır. Kullanılan yerel PostgreSQL rolünde veritabanı oluşturma izni bulunmalıdır. Projenin varsayılan Docker kurulumu bu izni sağlar.
