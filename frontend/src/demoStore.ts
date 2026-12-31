const databaseName = 'lise-planlama-demo'
const storeName = 'workspace'
const snapshotKey = 'school'

export type DemoState = {
  version: 1
  assignments: Record<string, string>
}

export function initialDemo(): DemoState {
  return { version: 1, assignments: {} }
}

// A separate database for fictional school data. Reset touches only the demo snapshot.
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

async function snapshot(next?: DemoState): Promise<unknown> {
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

export async function loadDemo(): Promise<DemoState> {
  const data = await snapshot()
  if (data && typeof data === 'object' && 'version' in data && data.version === 1 &&
      'assignments' in data && data.assignments && typeof data.assignments === 'object' &&
      !Array.isArray(data.assignments) && Object.values(data.assignments).every(value => typeof value === 'string')) {
    return { version: 1, assignments: data.assignments as Record<string, string> }
  }
  return initialDemo()
}

export async function saveDemo(data: DemoState) {
  await snapshot(data)
}
