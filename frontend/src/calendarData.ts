export type Term = { id: number; name: string; start_date: string; end_date: string }

export type LessonSlotInput = {
  weekday: number
  period_number: number
  start_time: string
  end_time: string
}

export type LessonSlot = LessonSlotInput & { id: number }

export const weekdays = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']

const schoolDateFormat = new Intl.DateTimeFormat('tr-TR', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
})

export function formatSchoolDate(value: string): string {
  return schoolDateFormat.format(new Date(value))
}
