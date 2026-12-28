import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { placementTeacherNames, weekdays } from './calendarData'
import type { LessonSlot } from './calendarData'
import type { TimetablePlacement } from './TimetableWeek'

type PlacementKey = { lesson_id: number; slot_id: number }
export type TimetableChange =
  | { operation: 'move'; source: PlacementKey; target_slot_id: number }
  | { operation: 'swap'; source: PlacementKey; target: PlacementKey }

function placementKey(item: TimetablePlacement): PlacementKey {
  return { lesson_id: item.lesson_id, slot_id: item.slot_id }
}

function slotLabel(slot: LessonSlot): string {
  return weekdays[slot.weekday - 1] + ' · ' + slot.period_number + '. ders · ' +
    slot.start_time.slice(0, 5) + '–' + slot.end_time.slice(0, 5)
}

export default function TimetableEdit({ source, slots, placements, verifiedTargets, pending, error, onClose, onSave }: {
  source: TimetablePlacement
  slots: LessonSlot[]
  placements: TimetablePlacement[]
  verifiedTargets?: LessonSlot[]
  pending: boolean
  error: string
  onClose: () => void
  onSave: (change: TimetableChange) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [operation, setOperation] = useState<TimetableChange['operation']>('move')
  const [destination, setDestination] = useState('')
  const slotById = new Map(slots.map((slot) => [slot.id, slot]))
  const from = slotById.get(source.slot_id)
  const sourceTeachers = new Set([source.teacher_id, source.co_teacher_id, source.third_teacher_id].filter((id) => id != null))
  const busySlots = new Set(placements.filter((item) =>
    [item.teacher_id, item.co_teacher_id, item.third_teacher_id].some((id) => id != null && sourceTeachers.has(id))
      || item.section_id === source.section_id
  ).map((item) => item.slot_id))
  const availableSlots = verifiedTargets ?? slots.filter((slot) => !busySlots.has(slot.id))
  const partners = placements.flatMap((item) => {
    const slot = slotById.get(item.slot_id)
    return slot && item.lesson_id !== source.lesson_id && item.slot_id !== source.slot_id
      ? [{ item, slot, value: item.lesson_id + '/' + item.slot_id }] : []
  })

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (operation === 'move') {
      const target = availableSlots.find((slot) => String(slot.id) === destination)
      if (target) onSave({ operation, source: placementKey(source), target_slot_id: target.id })
    } else {
      const target = partners.find((item) => item.value === destination)
      if (target) onSave({ operation, source: placementKey(source), target: placementKey(target.item) })
    }
  }

  const noDestination = operation === 'move' ? !availableSlots.length : !partners.length
  return (
    <dialog ref={dialog} className="card timetable-edit" aria-labelledby="timetable-edit-heading"
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose() }}>
      <h3 id="timetable-edit-heading">Dersi Düzenle</h3>
      <p><strong>{source.lesson_name}</strong> · {source.section_name} · {placementTeacherNames(source)}</p>
      {from && <p className="muted">{slotLabel(from)}</p>}
      <form onSubmit={submit}>
        {verifiedTargets ? <p className="muted">Listede yalnızca güncel kurallara uyan hedef saatler var.</p> : <label>İşlem
          <select value={operation} disabled={pending} onChange={(event) => {
            setOperation(event.target.value === 'swap' ? 'swap' : 'move')
            setDestination('')
          }}>
            <option value="move">Başka saate taşı</option>
            <option value="swap">Başka dersle takas et</option>
          </select>
        </label>}
        {noDestination ? <p className="muted">
          {operation === 'move' ? 'Öğretmen ve şubenin birlikte boş olduğu saat bulunamadı.' : 'Takas edilebilecek başka ders yok.'}
        </p> : (
          <label>{operation === 'move' ? 'Hedef ders saati' : 'Takas edilecek ders'}
            <select value={destination} required disabled={pending} onChange={(event) => setDestination(event.target.value)}>
              <option value="">Seçin</option>
              {operation === 'move'
                ? availableSlots.map((slot) => <option key={slot.id} value={slot.id}>{slotLabel(slot)}</option>)
                : partners.map(({ item, slot, value }) => (
                  <option key={value} value={value}>
                    {item.section_name} · {item.lesson_name} · {placementTeacherNames(item)} · {slotLabel(slot)}
                  </option>
                ))}
            </select>
          </label>
        )}
        {error && <p className="message error timetable-draft-error" role="alert">{error}</p>}
        <div className="actions roster-footer">
          <button type="button" className="secondary" disabled={pending} onClick={onClose}>Vazgeç</button>
          <button className="primary" disabled={pending || !destination}>
            {pending ? 'Kaydediliyor…' : operation === 'move' ? 'Dersi taşı' : 'Dersleri takas et'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
