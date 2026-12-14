export type StoredDraftFile = { id: string; file: File; path?: string }

export type DraftFilesPersistence = {
  load: () => Promise<ReadonlyMap<string, readonly StoredDraftFile[]>>
  save: (key: string, files: readonly StoredDraftFile[]) => Promise<void>
}

const DATABASE_NAME = "mango.bot-draft-files.v1"
const STORE_NAME = "files"

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"))
    }
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve()
    }
    transaction.onabort = () => {
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"))
    }
  })
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  const request = factory.open(DATABASE_NAME, 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore(STORE_NAME)
  }
  return requestResult(request)
}

export function indexedDbDraftFiles(
  factory: IDBFactory | undefined = "indexedDB" in globalThis ? globalThis.indexedDB : undefined,
): DraftFilesPersistence | null {
  if (factory === undefined) return null
  let database: Promise<IDBDatabase> | null = null
  const connect = () => (database ??= openDatabase(factory))
  return {
    load: async () => {
      const transaction = (await connect()).transaction(STORE_NAME, "readonly")
      const store = transaction.objectStore(STORE_NAME)
      const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())])
      return new Map(keys.map((key, index) => [key as string, values[index] as readonly StoredDraftFile[]] as const))
    },
    save: async (key, files) => {
      const transaction = (await connect()).transaction(STORE_NAME, "readwrite")
      const store = transaction.objectStore(STORE_NAME)
      if (files.length === 0) store.delete(key)
      else store.put(files, key)
      await transactionDone(transaction)
    },
  }
}
