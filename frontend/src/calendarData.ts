export type Term = { id: number; name: string; start_date: string; end_date: string }

export type LessonSlotInput = {
  weekday: number
  period_number: number
  start_time: string
  end_time: string
}

export type LessonSlot = LessonSlotInput & { id: number }

export const weekdays = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']

export function placementTeacherNames(item: { teacher_name: string; co_teacher_name?: string | null; third_teacher_name?: string | null }) {
  return [item.teacher_name, item.co_teacher_name, item.third_teacher_name].filter(Boolean).join(', ')
}

const schoolDateFormat = new Intl.DateTimeFormat('tr-TR', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
})

export function formatSchoolDate(value: string): string {
  return schoolDateFormat.format(new Date(value))
}

export function schoolToday(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
}

export function offsetSchoolDate(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}
