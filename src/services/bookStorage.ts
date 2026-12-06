import type { Book, BookPage } from '../types/book';

const DB_NAME = 'peekabook-local-db';
const DB_VERSION = 1;
const BOOKS_STORE = 'books';
const PAGES_STORE = 'pages';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(BOOKS_STORE)) {
          db.createObjectStore(BOOKS_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(PAGES_STORE)) {
          const pageStore = db.createObjectStore(PAGES_STORE, { keyPath: 'id' });
          pageStore.createIndex('bookId', 'bookId', { unique: false });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          dbPromise = null;
        };
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error('Could not open local library database.'));
      };
    });
  }
  return dbPromise;
}

export async function listBooks(): Promise<Book[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE, 'readonly');
    const store = tx.objectStore(BOOKS_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const books = (req.result as Book[]).sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(books);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getBookWithPages(
  bookId: string
): Promise<{ book: Book | null; pages: BookPage[] }> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([BOOKS_STORE, PAGES_STORE], 'readonly');
    const bookReq = tx.objectStore(BOOKS_STORE).get(bookId);
    const pageIndex = tx.objectStore(PAGES_STORE).index('bookId');
    const pagesReq = pageIndex.getAll(IDBKeyRange.only(bookId));

    let book: Book | null = null;
    let pages: BookPage[] = [];

    bookReq.onsuccess = () => {
      book = (bookReq.result as Book | undefined) ?? null;
    };
    pagesReq.onsuccess = () => {
      pages = ((pagesReq.result as BookPage[]) ?? []).sort(
        (a, b) => a.pageNumber - b.pageNumber
      );
    };
    tx.oncomplete = () => resolve({ book, pages });
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveBookAndPages(book: Book, pages: BookPage[]): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([BOOKS_STORE, PAGES_STORE], 'readwrite');
    tx.objectStore(BOOKS_STORE).put(book);
    const pageStore = tx.objectStore(PAGES_STORE);
    for (const page of pages) {
      pageStore.put(page);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateBookMeta(
  bookId: string,
  patch: Partial<Book>
): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOOKS_STORE, 'readwrite');
    const store = tx.objectStore(BOOKS_STORE);
    const getReq = store.get(bookId);
    getReq.onsuccess = () => {
      const existing = getReq.result as Book | undefined;
      if (existing) {
        store.put({ ...existing, ...patch, updatedAt: Date.now() });
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBook(bookId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([BOOKS_STORE, PAGES_STORE], 'readwrite');
    tx.objectStore(BOOKS_STORE).delete(bookId);
    const pageStore = tx.objectStore(PAGES_STORE);
    const idx = pageStore.index('bookId');
    const req = idx.getAllKeys(IDBKeyRange.only(bookId));
    req.onsuccess = () => {
      for (const key of req.result) {
        pageStore.delete(key);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
