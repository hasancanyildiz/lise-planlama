const steps = [
  {
    page: 'calendar',
    title: 'Okul Takvimi',
    description: 'Dönem adını ve tarihlerini gir. Hazır 5 gün × 8 ders düzenini kontrol et. Okulun zil saatlerine göre düzenle ve kaydet.',
  },
  {
    page: 'sections',
    title: 'Şubeler Ve Dersler',
    description: 'Şubeleri ekle veya hazır listeyi düzenle. Her şubenin ders adlarını ve haftalık saatlerini elle gir ya da Excel’den aktar.',
  },
  {
    page: 'teachers',
    title: 'Öğretmenler',
    description: 'Öğretmenleri tek tek ekle veya Excel’den yükle. Excel kullanıyorsan önizlemeyi kontrol edip hesapları oluştur.',
  },
  {
    page: 'timetable',
    title: 'Ders Programı',
    description: 'Hazır programın varsa öğretmen programını Excel’den aktar ve önizlemeden sonra taslak olarak kaydet. Sıfırdan başlıyorsan Öğretmenler → Program Ve Uygunluk ekranında dersleri ata ve uygunluğu onayla. Ardından taslağı üret, öğretmen ve şube tablolarını kontrol et ve yayımla.',
  },
  {
    page: 'duty',
    title: 'Nöbet Ayarları',
    description: 'Nöbet günlerini, saatlerini, yerlerini ve gereken öğretmen sayılarını kontrol et. Haftayı seç, tabloyu doldur veya Excel’den aktar. Taslağı kaydet ve haftayı yayımla.',
  },
  {
    page: 'vacant-lessons',
    title: 'Boş Dersler',
    description: 'Boş dersin tarihini, saatini ve şubesini bildir. Uygun öğretmeni seç ve görevlendirmeyi kaydet. Gerekirse hazır WhatsApp mesajını açıp gönder.',
  },
  {
    page: 'files',
    title: 'Dosyalar',
    description: 'Dönemi ve yayımlanmış çizelgeyi seç. Ders programını veya nöbet çizelgesini Excel ya da Word olarak indir.',
  },
] as const

type GuidePage = (typeof steps)[number]['page']

export default function UsageGuide({ onOpenPage }: { onOpenPage: (page: GuidePage) => void }) {
  return (
    <main className="workspace" aria-labelledby="guide-heading">
      <section className="card">
        <h1 id="guide-heading">Kullanım Rehberi</h1>
        <p className="muted">İlk kurulum için adımları sırayla takip et. Her adımın başlığından ilgili ekrana gidebilirsin.</p>
        <ol className="guide-steps">
          {steps.map(({ page, title, description }) => (
            <li key={page}>
              <h2><button type="button" className="text-button" onClick={() => onOpenPage(page)}>{title}</button></h2>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </section>
    </main>
  )
}
