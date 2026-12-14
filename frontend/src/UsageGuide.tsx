import WorkspaceHeading from './WorkspaceHeading'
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
    description: 'Boş Ders Bildir bölümünde tarihi, şubeyi ve ders saatini seçip kaydı oluştur. Görevlendirme Listesi’nde o saatte uygun nöbetçilerden birini seç. Uygun nöbetçi yoksa o saatte boş olan bir öğretmeni elle görevlendirebilirsin. Atamadan sonra hazır WhatsApp mesajını açıp kendin gönderebilir, Öğretmenlerin Boş Ders Toplamları bölümünden dağılımı takip edebilirsin.',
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

export default function UsageGuide({ onOpenPage, pageOrder }: {
  onOpenPage: (page: GuidePage) => void
  pageOrder: readonly string[]
}) {
  const orderedSteps = pageOrder.flatMap((page) => steps.filter((step) => step.page === page))
  const setupSteps = steps.slice(0, 4)
  const initial = orderedSteps.filter((step) => setupSteps.includes(step))
  const daily = orderedSteps.filter((step) => !setupSteps.includes(step))
  return (
    <main className="workspace calendar" aria-labelledby="guide-heading">
      <WorkspaceHeading title="Kullanım Rehberi" id="guide-heading"
        description="İlk kurulum için adımları sırayla takip et. Başlıklardan ilgili ekrana gidebilirsin." />
      <section className="card section-lessons">
        <h2>Lise Planlama Nedir?</h2>
        <p>Lise Planlama, okul idaresinin ders programını, nöbet çizelgesini ve boş ders görevlendirmelerini
          tek yerden yönetmesini sağlar. İdare çizelgeleri hazırlayıp yayımlar, öğretmenler kendi ders ve nöbet
          programlarını hesaplarından görüntüler. Yayımlanan çizelgeler Excel veya Word olarak indirilebilir.</p>
      </section>
      {[
        { title: 'İlk Kurulum', steps: initial, start: 1 },
        { title: 'Günlük Kullanım', steps: daily, start: initial.length + 1 },
      ].map((group) => <section className="card" key={group.title}>
        <h2>{group.title}</h2>
        <ol className="guide-steps" start={group.start}>
          {group.steps.map(({ page, title, description }) => (
            <li key={page}>
              <h3><button type="button" className="text-button" onClick={() => onOpenPage(page)}>{title}</button></h3>
              <p>{description}</p>
            </li>
          ))}
        </ol>
      </section>)}
    </main>
  )
}
