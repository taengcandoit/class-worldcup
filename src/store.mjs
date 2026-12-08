// 우리 반 월드컵 — 교사 브라우저 안의 저장소(IndexedDB)
// 새로고침해도 받은 작품·진행 상태를 되살리기 위해 씀(서버에는 아무것도 저장하지 않음)
//
// 저장소 모양: get(key) · set(key, value) · del(key) · keys() · clear() — 모두 Promise

const DB_NAME = 'class-worldcup';
const STORE = 'kv';

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** IndexedDB 저장소 → 못 쓰는 환경(사생활 보호 모드 일부 등)이면 null */
export async function openIdbStore({ name = DB_NAME, idb = globalThis.indexedDB } = {}) {
  if (!idb) return null;
  try {
    const open = idb.open(name, 1);
    open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE); };
    const db = await req(open);
    const run = (mode, fn) => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('저장 취소'));
    });
    return {
      get: key => run('readonly', s => s.get(key)),
      set: (key, value) => run('readwrite', s => s.put(value, key)),
      del: key => run('readwrite', s => s.delete(key)),
      keys: () => run('readonly', s => s.getAllKeys()),
      clear: () => run('readwrite', s => s.clear()),
    };
  } catch {
    return null;
  }
}

/** 메모리 저장소(테스트용, IndexedDB처럼 값을 복사해서 보관) */
export function memoryStore() {
  const m = new Map();
  const stats = { sets: 0, dels: 0 };
  return {
    stats,
    data: m,
    get: async key => (m.has(key) ? structuredClone(m.get(key)) : undefined),
    set: async (key, value) => { stats.sets++; m.set(key, structuredClone(value)); },
    del: async key => { stats.dels++; m.delete(key); },
    keys: async () => [...m.keys()],
    clear: async () => { m.clear(); },
  };
}
