export const examples = [
  {
    title: 'Ders Programı',
    columns: ['Saat', 'Şube', 'Ders', 'Öğretmen'],
    rows: [
      ['08.20', '9-A', 'Matematik', 'Ece Ada'],
      ['09.10', '9-A', 'Fizik', 'Can Deniz'],
      ['10.00', '9-A', 'Tarih', 'Ada Yel'],
      ['10.50', '9-A', 'Biyoloji', 'Ali Ekin'],
    ],
    note: '9-A şubesinin ilk dört dersi gösteriliyor.',
    description: 'Öğretmenlerin uygun saatlerini belirtin. Taslağı oluşturup şube ve öğretmen çakışmalarını yayımlamadan önce kontrol edin.',
  },
  {
    title: 'Nöbetler',
    columns: ['Görev Yeri', 'Öğretmen', 'Başlangıç', 'Bitiş'],
    rows: [
      ['Bahçe', 'Can Deniz', '08.20', '14.55'],
      ['Zemin Kat', 'Ece Ada', '08.20', '14.55'],
      ['1. Kat', 'Ada Yel', '08.20', '14.55'],
      ['2. Kat', 'Ali Ekin', '08.20', '14.55'],
    ],
    note: 'Pazartesi günü dört farklı yerde nöbet tutuluyor.',
    description: 'Öğretmenlerin uygun günlerini seçin. Geçmiş nöbet sayılarını ve görev yerlerini dikkate alan önerileri inceleyip haftayı yayımlayın.',
  },
  {
    title: 'Boş Dersler',
    columns: ['Saat', 'Şube', 'Ders', 'Görevli'],
    rows: [
      ['08.20', '10-A', 'Coğrafya', 'Can Deniz'],
      ['09.10', '11-B', 'Coğrafya', 'Ada Yel'],
      ['10.00', '10-C', 'Coğrafya', 'Ece Ada'],
      ['10.50', '11-A', 'Coğrafya', 'Bekliyor'],
    ],
    note: 'Dört boş dersin üçüne öğretmen atandı.',
    description: 'İzinli öğretmenin derslerini listeleyin. O saatte dersi olmayan nöbetçilerden birini görevlendirin ve günlük raporu indirin.',
  },
]
