export const days = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma']
export const times = ['08.20', '09.10', '10.00', '10.50', '11.40', '12.50', '13.40', '14.30']
export const sections = [9, 10, 11, 12].flatMap(grade => ['A', 'B', 'C'].map(letter => grade + '-' + letter))

const departments = [
  ['Matematik', 'Ece Ada', 'Selim Güney'],
  ['Türk Dili ve Edebiyatı', 'Duru Gün', 'Emre Koru'],
  ['Yabancı Dil', 'Lale Tan', 'Ozan Yel'],
  ['Fizik', 'Can Deniz', 'Esin Akay'],
  ['Kimya', 'Ela Aksu', 'Aras Işık'],
  ['Biyoloji', 'Ali Ekin', 'Nehir Özen'],
  ['Tarih', 'Ada Yel', 'Cem Ateş'],
  ['Coğrafya', 'Defne Ilgaz', 'Bora Deniz'],
  ['Beden Eğitimi', 'Gül Ergin', 'Onur Akın'],
  ['Din Kültürü', 'Elif Arı', 'Eray Uslu'],
  ['Müzik', 'Mert Tan', 'Ayça Aras'],
  ['Felsefe', 'İpek Duru', 'Ömer Göksu'],
  ['Rehberlik', 'Selin Aydın', 'Yalın Bulut'],
  ['Bilişim', 'Ekin Şen', 'Nil Kaya'],
  ['Görsel Sanatlar', 'Sarp Eren', 'Aslı Güneş'],
]

export const teachers = departments.flatMap(([subject, ...names], branch) =>
  names.map((name, group) => {
    const id = branch * 2 + group
    return { id, name, subject, dutyDay: id < 25 ? (id + 1) % 5 : null }
  }))

// Each subject occurs once on a teaching day. Offset the six sections per teacher
// so that a teacher never has two simultaneous classes.
const dailySubjects = [
  [0, 1, 2, 3, 4, 5, 6, 7],
  [1, 0, 8, 9, 10, 11, 2, 3],
  [0, 1, 4, 5, 6, 7, 12, 13],
  [1, 0, 2, 8, 9, 10, 11, 14],
  [0, 1, 2, 3, 4, 5, 6, 7],
]
export const lessons = sections.flatMap((section, index) =>
  dailySubjects.flatMap((subjects, day) => times.map((time, period) => {
    const branch = subjects[(period + index % 6 + day) % subjects.length]
    return { section, day, time, teacher: teachers[branch * 2 + Math.floor(index / 6)] }
  })))

export const deputies = ['Deniz Alp', 'Eylül Yıldız', 'Umut Efe']
export const places = ['Bahçe', 'Zemin Kat', '1. Kat', '2. Kat', '3. Kat']

function monday(offset: number) {
  const date = new Date()
  date.setDate(date.getDate() - (date.getDay() + 6) % 7 + offset * 7)
  return date.toLocaleDateString('tr-TR')
}

export const weeks = [0, -1, -2, -3, 1].map(offset => ({
  start: monday(offset),
  draft: offset > 0,
  days: days.map((day, d) => {
    const available = teachers.filter(person => person.dutyDay === d)
    return {
      day, deputy: deputies[d % deputies.length],
      duties: places.map((place, i) => ({
        place, teacher: available[(i + offset + places.length) % places.length],
      })),
    }
  }),
}))

export const absent = teachers[0]
export const slots = lessons.filter(item => item.day === 0 && item.teacher === absent)
  .sort((a, b) => a.time.localeCompare(b.time))
  .map(({ time, section }, index) => {
    const candidates = weeks[0].days[0].duties.map(duty => duty.teacher)
      .filter(person => person !== absent && !lessons.some(item =>
        item.day === 0 && item.time === time && item.teacher === person))
      .map(person => person.name)
    return {
      key: 'school/monday/' + time + '/' + section,
      row: [time, section, absent.subject, index < 4 ? candidates[index % candidates.length] : ''],
      candidates,
    }
  })
