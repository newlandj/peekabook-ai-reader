/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { BookshelfView } from './components/BookshelfView';
import { ensureStarterBookSeeded, restoreStarterBook } from './data/starterBook';

const ReaderView = lazy(() =>
  import('./components/ReaderView').then((m) => ({ default: m.ReaderView }))
);
const ScannerView = lazy(() =>
  import('./components/ScannerView').then((m) => ({ default: m.ScannerView }))
);
import {
  deleteBook,
  getBookWithPages,
  listBooks,
  saveBookAndPages,
  updateBookMeta,
} from './services/bookStorage';
import type { Book, BookPage } from './types/book';

type AppScreen = 'shelf' | 'scanner' | 'reader';

export default function App() {
  const [screen, setScreen] = useState<AppScreen>('shelf');
  const [books, setBooks] = useState<Book[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const [activePages, setActivePages] = useState<BookPage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshShelf = useCallback(async () => {
    try {
      const updated = await listBooks();
      setBooks(updated);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load local books.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const initialBooks = await ensureStarterBookSeeded();
        if (!cancelled) {
          setBooks(initialBooks);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Could not initialize bookshelf.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleOpenBook = useCallback(async (bookId: string) => {
    setLoadError(null);
    const { book, pages } = await getBookWithPages(bookId);
    if (!book) {
      setLoadError('That book could not be found on this device.');
      return;
    }
    setActiveBook(book);
    setActivePages(pages);
    setScreen('reader');
  }, []);

  const handleSaveNewBook = useCallback(async (book: Book, pages: BookPage[]) => {
    await saveBookAndPages(book, pages);
    const updated = await listBooks();
    setBooks(updated);
  }, []);

  const handleDeleteBook = useCallback(async (bookId: string) => {
    await deleteBook(bookId);
    await refreshShelf();
  }, [refreshShelf]);

  const handleRenameBook = useCallback(
    async (bookId: string, newTitle: string) => {
      await updateBookMeta(bookId, { title: newTitle });
      await refreshShelf();
    },
    [refreshShelf]
  );

  const handleRestoreStarter = useCallback(async () => {
    const updated = await restoreStarterBook();
    setBooks(updated);
  }, []);

  const handlePageProgressChange = useCallback(
    (bookId: string, pageIndex: number) => {
      void updateBookMeta(bookId, { lastReadPageIndex: pageIndex }).then(() => {
        setBooks((prev) =>
          prev.map((b) =>
            b.id === bookId ? { ...b, lastReadPageIndex: pageIndex } : b
          )
        );
      });
    },
    []
  );

  if (screen === 'scanner') {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[#FBFBF8] text-sm font-medium text-[#52607A]">
            Opening book scanner...
          </div>
        }
      >
        <ScannerView
          onBack={() => setScreen('shelf')}
          saveBook={handleSaveNewBook}
          onBookSaved={(bookId) => {
            void handleOpenBook(bookId);
          }}
        />
      </Suspense>
    );
  }

  if (screen === 'reader' && activeBook) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-[#FBFBF8] text-sm font-medium text-[#52607A]">
            Opening storybook...
          </div>
        }
      >
        <ReaderView
          book={activeBook}
          pages={activePages}
          onBack={() => {
            setActiveBook(null);
            setActivePages([]);
            setScreen('shelf');
          }}
          onPageProgressChange={handlePageProgressChange}
        />
      </Suspense>
    );
  }

  return (
    <>
      {loadError && (
        <div
          role="alert"
          className="bg-red-50 border-b border-red-200 px-4 py-3 text-sm text-red-800 text-center"
        >
          {loadError}
        </div>
      )}
      <BookshelfView
        books={books}
        isLoading={isLoading}
        onOpenBook={(id) => void handleOpenBook(id)}
        onStartScan={() => setScreen('scanner')}
        onDeleteBook={handleDeleteBook}
        onRenameBook={handleRenameBook}
        onRestoreStarter={handleRestoreStarter}
      />
    </>
  );
}
