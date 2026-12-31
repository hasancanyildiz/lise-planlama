import { publicPage } from './publicRoutes'

export type Account = {
  username: string
  role: 'admin' | 'teacher' | 'staff'
  full_name: string | null
  password_change_required: boolean
}

export type Teacher = {
  id: number
  full_name: string
  branch: string
  phone: string | null
  username: string | null
  max_weekly_lessons: number | null
  target_weekly_lessons: number | null
  duty_exempt: boolean
  is_deputy_principal: boolean
}

export type TeacherCredentials = Teacher & { temporary_password: string | null }

export class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// Demo components must use local storage only, even with a signed-in school session.
function schoolRequest(path: string, options?: RequestInit) {
  if (publicPage?.path === '/demo') {
    throw new HttpError(403, 'Demo modunda okul sunucusuna erişilemez.')
  }
  return fetch(path, options)
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await schoolRequest(path, options)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = typeof body?.detail === 'string'
      ? body.detail
      : 'Sunucu isteği tamamlayamadı.'
    throw new HttpError(response.status, message)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export function post<T>(path: string, body?: object): Promise<T> {
  return write<T>('POST', path, body)
}

export function put<T>(path: string, body: object): Promise<T> {
  return write<T>('PUT', path, body)
}

export function remove(path: string, body?: object): Promise<void> {
  return write<void>('DELETE', path, body)
}

export function uploadFile<T>(path: string, body: FormData): Promise<T> {
  return api<T>(path, {
    method: 'POST',
    headers: { 'X-Lise-Request': '1' },
    body,
  })
}

export async function downloadFile(path: string, filename?: string, options?: RequestInit): Promise<void> {
  const response = await schoolRequest(path, options)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = typeof body?.detail === 'string'
      ? body.detail
      : 'Dosya indirilemedi.'
    throw new HttpError(response.status, message)
  }

  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  const disposition = response.headers.get('Content-Disposition')
  const encodedName = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const plainName = disposition?.match(/filename="([^"]+)"/i)?.[1]
  link.download = filename ?? (encodedName ? decodeURIComponent(encodedName) : plainName ?? 'dosya')
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function write<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object): Promise<T> {
  return api<T>(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Lise-Request': '1',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export function errorMessage(error: unknown): string {
  return error instanceof HttpError ? error.message : 'Sunucuya ulaşılamadı. Tekrar dene.'
}
