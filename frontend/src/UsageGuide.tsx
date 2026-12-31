import WorkspaceHeading from './WorkspaceHeading'
const steps = [
  {
    page: 'calendar',
    title: 'Okul Takvimi',
    description: 'Dönemi oluştururken başlangıç şubelerini seç. Haftalık saatleri okulun zil saatlerine göre kontrol et ve kaydet.',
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
    description: 'Hazır öğretmen programını Excel’den taslağa aktarabilirsin. Sıfırdan başlıyorsan Öğretmenler ekranındaki Ders Programı düğmesinden dersleri ata, Uygunluk bölümünden saatleri onayla. Taslağı oluştur, çakışmaları kontrol et ve yayımla.',
  },
  {
    page: 'duty',
    title: 'Nöbet Ayarları',
    description: 'Nöbet günlerini, saatlerini, yerlerini ve gereken öğretmen sayılarını kontrol et. Haftayı seçip tabloyu elle, Excel’den veya önerilerle doldur. Taslağı kaydet ve haftayı yayımla.',
  },
  {
    page: 'vacant-lessons',
    title: 'Boş Dersler',
    description: 'Günü seç, izinli öğretmenleri ekle ve Günün Görevlendirmeleri bölümünden her dersin adaylarını incele. Ata Ve Sonrakine Geç ile bekleyen dersleri sırayla tamamla. Günün raporunu kaydedip Excel ya da Word olarak indir.',
  },
  {
    page: 'files',
    title: 'Dosyalar',
    description: 'Dönemi ve yayımlanmış çizelgeyi seç. Ders programını veya nöbet çizelgesini Excel ya da Word olarak indir.',
  },
  {
    page: 'staff',
    title: 'İdari Personel',
    description: 'Bir idareciye erişim vermek için Yeni İdari Personel Hesabı düğmesini kullan. Geçici parolayı ilgili kişiye özel olarak ilet. Personel ilk girişinde kendi parolasını belirler.',
  },
] as const

type GuidePage = (typeof steps)[number]['page']

export default function UsageGuide({ onOpenPage, pageOrder = steps.map(step => step.page) }: {
  onOpenPage?: (page: GuidePage) => void
  pageOrder?: readonly string[]
}) {
  const orderedSteps = pageOrder.flatMap((page) => steps.filter((step) => step.page === page))
  const setupSteps = steps.slice(0, 4)
  const initial = orderedSteps.filter((step) => setupSteps.includes(step))
  const daily = orderedSteps.filter((step) => step.page === 'duty' || step.page === 'vacant-lessons')
  const management = orderedSteps.filter((step) => step.page === 'files' || step.page === 'staff')
  const groups = [
    { id: 'guide-setup', title: 'İlk Kurulum', steps: initial },
    { id: 'guide-daily', title: 'Günlük Kullanım', steps: daily },
    { id: 'guide-management', title: 'Dosyalar Ve Erişim', steps: management },
  ].filter((group) => group.steps.length)
  return (
    <main className="workspace calendar ledger-workspace ledger-guide" aria-labelledby="guide-heading">
      <WorkspaceHeading title="Kullanım Rehberi" id="guide-heading"
        description="İlk kurulum adımlarını izle veya yapmak istediğin işlemin bölümüne git." />
      <section className="card section-lessons guide-intro">
        <h2>Lise Planlama Nedir?</h2>
        <p>Lise Planlama, okul idaresinin ders programını, nöbet çizelgesini ve boş ders görevlendirmelerini
          tek yerden yönetmesini sağlar. İdare çizelgeleri hazırlayıp yayımlar, öğretmenler kendi ders ve nöbet
          programlarını hesaplarından görüntüler. Yayımlanan çizelgeler Excel veya Word olarak indirilebilir.</p>
      </section>
      <nav className="actions guide-index" aria-label="Rehber Bölümleri">
        {groups.map((group) => <a className="secondary" key={group.id} href={`#${group.id}`}>{group.title}</a>)}
      </nav>
      {groups.map((group) => <section className="card guide-group" key={group.id} id={group.id} aria-labelledby={`${group.id}-title`}>
        <h2 id={`${group.id}-title`}>{group.title}</h2>
        <ol className="guide-steps">
          {group.steps.map(({ page, title, description }) => (
            <li key={page}>
              <h3>{onOpenPage
                ? <button type="button" className="text-button" onClick={() => onOpenPage(page)}>{title}</button>
                : title}</h3>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </section>)}
    </main>
  )
}
