import { initialDemo, type School } from './demoModel'

const databaseName = 'lise-planlama-demo'
const storeName = 'workspace'
const snapshotKey = 'school'

// A separate database for fictional school data. Reset touches only the demo snapshot.
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

async function snapshot(next?: School): Promise<unknown> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, next ? 'readwrite' : 'readonly')
      const store = tx.objectStore(storeName)
      const request = next ? store.put(next, snapshotKey) : store.get(snapshotKey)
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export async function loadDemo(): Promise<School> {
  const data = await snapshot()
  if (data && typeof data === 'object' && 'version' in data && data.version === 2 &&
      'teachers' in data && Array.isArray(data.teachers) && 'sections' in data && Array.isArray(data.sections) &&
      'schedule' in data && Array.isArray(data.schedule) && 'published' in data && Array.isArray(data.published) &&
      'weeks' in data && Array.isArray(data.weeks) && data.weeks.length && 'assignments' in data && data.assignments) {
    return data as School
  }
  if (data && typeof data === 'object' && 'version' in data && data.version === 1 &&
      'assignments' in data && data.assignments && typeof data.assignments === 'object' &&
      !Array.isArray(data.assignments) && Object.values(data.assignments).every(value => typeof value === 'string')) {
    return initialDemo(data.assignments as Record<string, string>)
  }
  return initialDemo()
}

export async function saveDemo(data: School) {
  await snapshot(data)
}
