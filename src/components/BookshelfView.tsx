import { BookOpen, Camera, Check, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Book } from '../types/book';

interface BookshelfViewProps {
  books: Book[];
  isLoading: boolean;
  onOpenBook: (bookId: string) => void;
  onStartScan: () => void;
  onDeleteBook: (bookId: string) => Promise<void>;
  onRenameBook: (bookId: string, newTitle: string) => Promise<void>;
  onRestoreStarter: () => Promise<void>;
}

export function BookshelfView({
  books,
  isLoading,
  onOpenBook,
  onStartScan,
  onDeleteBook,
  onRenameBook,
  onRestoreStarter,
}: BookshelfViewProps) {
  const [manageMode, setManageMode] = useState(false);
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const hasStarterBook = books.some((b) => b.id === 'sample-pip-the-little-fox');

  const beginRename = (book: Book) => {
    setEditingBookId(book.id);
    setEditingTitle(book.title);
    setConfirmDeleteId(null);
  };

  const commitRename = async (bookId: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      await onRenameBook(bookId, trimmed);
    }
    setEditingBookId(null);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FBFBF8] text-[#18243E]">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="border-b border-[#E5E2DC] bg-white/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#library"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-story text-xl font-bold tracking-tight text-[#18243E] whitespace-nowrap shrink-0"
          >
            Peekabook
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#52607A]">
            <a
              href="#library"
              className="hover:text-[#18243E] transition-colors whitespace-nowrap shrink-0"
            >
              Bookshelf
            </a>
            <a
              href="#how-it-works"
              className="hover:text-[#18243E] transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
            <button
              type="button"
              onClick={() => {
                setManageMode((v) => !v);
                setEditingBookId(null);
                setConfirmDeleteId(null);
              }}
              className="hover:text-[#18243E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {manageMode ? 'Done Editing' : 'Manage Shelf'}
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onStartScan}
              className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl bg-[#18243E] text-white text-sm font-semibold hover:bg-[#243458] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              <span>Scan Book</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-14">
        {/* Hero Spread */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-7 space-y-4">
            <p className="text-sm font-medium text-[#0284C7]">
              Ages 4 to 5 · On-Device Phonics &amp; Voice Tracking
            </p>
            <h1 className="font-story text-3xl sm:text-5xl font-bold tracking-tight text-[#18243E] leading-[1.12] [text-wrap:balance]">
              Turn any picture book into a calm, guided read-along.
            </h1>
            <p className="text-base sm:text-lg text-[#52607A] max-w-2xl leading-relaxed">
              Snap pages once with your camera to keep the real illustrations and save the whole
              book on this device. Your child reads comfortably while Peekabook follows their voice
              and sounds out tricky words.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onStartScan}
                className="inline-flex items-center justify-center gap-2.5 px-6 py-3.5 min-h-[48px] rounded-2xl bg-amber-500 text-[#18243E] font-semibold text-base hover:bg-amber-400 active:scale-[0.98] transition-all shadow-sm cursor-pointer whitespace-nowrap"
              >
                <Camera className="w-5 h-5" />
                <span>Scan New Book</span>
              </button>
              {books[0] && (
                <button
                  type="button"
                  onClick={() => onOpenBook(books[0].id)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3.5 min-h-[48px] rounded-2xl bg-white border border-[#E5E2DC] text-[#18243E] font-semibold text-base hover:bg-[#F4F2EC] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                >
                  <BookOpen className="w-5 h-5 text-[#0284C7]" />
                  <span>Read {books[0].title}</span>
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-3xl bg-white border border-[#E5E2DC] p-5 sm:p-6 shadow-sm space-y-4">
              <div className="aspect-[4/3] rounded-2xl overflow-hidden bg-[#F3EFE6] border border-[#E5E2DC]">
                <img
                  src={`${import.meta.env.BASE_URL || '/'}src/assets/images/starter_fox_meadow_1796526321290.jpg`}
                  alt="Illustration of a red fox and striped cat reading under an oak tree"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <span className="font-story text-xl font-semibold text-[#18243E] px-2 py-1">
                  Pip
                </span>
                <span className="font-story text-xl font-semibold text-[#18243E] px-2 py-1">
                  is
                </span>
                <span className="font-story text-xl font-semibold text-[#18243E] px-2 py-1">
                  a
                </span>
                <span className="font-story text-xl font-bold text-[#18243E] px-3 py-1 rounded-xl bg-amber-100 ring-2 ring-amber-500">
                  red
                </span>
                <span className="font-story text-xl font-semibold text-[#18243E] px-2 py-1 border-b-2 border-dotted border-sky-500">
                  fox
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Bookshelf Grid */}
        <section id="library" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E5E2DC] pb-4">
            <div>
              <h2 className="font-story text-2xl sm:text-3xl font-bold text-[#18243E]">
                Your Bookshelf
              </h2>
              <p className="text-sm text-[#52607A] mt-0.5 tabular-nums">
                {books.length} {books.length === 1 ? 'book' : 'books'} saved locally on this device
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!hasStarterBook && !isLoading && (
                <button
                  type="button"
                  onClick={onRestoreStarter}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-xl border border-[#E5E2DC] bg-white text-sm font-medium text-[#52607A] hover:text-[#18243E] cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Restore Starter Book</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setManageMode((v) => !v);
                  setEditingBookId(null);
                  setConfirmDeleteId(null);
                }}
                className={`inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-xl border text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  manageMode
                    ? 'bg-[#18243E] text-white border-[#18243E]'
                    : 'bg-white text-[#52607A] border-[#E5E2DC] hover:text-[#18243E]'
                }`}
              >
                <Pencil className="w-4 h-4" />
                <span>{manageMode ? 'Done' : 'Edit Shelf'}</span>
              </button>
            </div>
          </div>

          {isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[0, 1, 2].map((skeleton) => (
                <div
                  key={skeleton}
                  className="rounded-3xl bg-white border border-[#E5E2DC] p-5 space-y-4 animate-pulse"
                >
                  <div className="aspect-[4/3] rounded-2xl bg-[#EFECE5]" />
                  <div className="h-6 w-2/3 rounded bg-[#EFECE5]" />
                  <div className="h-4 w-1/2 rounded bg-[#EFECE5]" />
                </div>
              ))}
            </div>
          ) : books.length === 0 ? (
            <div className="rounded-3xl bg-white border border-[#E5E2DC] p-10 text-center space-y-4">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center">
                <BookOpen className="w-7 h-7" />
              </div>
              <h3 className="font-story text-xl font-bold text-[#18243E]">
                No books on the shelf yet
              </h3>
              <p className="text-sm text-[#52607A] max-w-md mx-auto">
                Snap pages from any physical book with your camera or restore the illustrated
                starter story to try Peekabook right away.
              </p>
              <div className="flex flex-wrap justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={onStartScan}
                  className="px-5 py-3 min-h-[48px] rounded-xl bg-[#18243E] text-white font-semibold text-sm cursor-pointer"
                >
                  Scan First Book
                </button>
                <button
                  type="button"
                  onClick={onRestoreStarter}
                  className="px-5 py-3 min-h-[48px] rounded-xl border border-[#E5E2DC] bg-white text-[#18243E] font-semibold text-sm cursor-pointer"
                >
                  Load Starter Story
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {books.map((book) => {
                const isEditing = editingBookId === book.id;
                const isConfirmDelete = confirmDeleteId === book.id;

                return (
                  <article
                    key={book.id}
                    className="rounded-3xl bg-white border border-[#E5E2DC] p-5 flex flex-col justify-between gap-4 shadow-sm hover:border-[#CFCAC0] transition-colors"
                  >
                    <div className="space-y-4">
                      <button
                        type="button"
                        onClick={() => !manageMode && onOpenBook(book.id)}
                        className="block w-full text-left group cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0284C7] rounded-2xl"
                      >
                        <div className="aspect-[4/3] rounded-2xl overflow-hidden bg-[#F3EFE6] border border-[#E5E2DC] flex items-center justify-center">
                          {book.coverDataUrl ? (
                            <img
                              src={book.coverDataUrl}
                              alt={`Cover of ${book.title}`}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-2 text-[#52607A] p-6 text-center">
                              <BookOpen className="w-10 h-10 text-amber-600" />
                              <span className="font-story font-semibold text-base text-[#18243E]">
                                {book.title}
                              </span>
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="space-y-1.5">
                        {isEditing ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(book.id);
                                if (e.key === 'Escape') setEditingBookId(null);
                              }}
                              aria-label="Book title"
                              className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-[#0284C7] text-base font-semibold text-[#18243E] bg-white focus:outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => void commitRename(book.id)}
                              aria-label="Save title"
                              className="min-w-[44px] min-h-[44px] rounded-xl bg-[#059669] text-white flex items-center justify-center cursor-pointer"
                            >
                              <Check className="w-5 h-5" />
                            </button>
                          </div>
                        ) : (
                          <h3 className="font-story text-xl font-bold text-[#18243E] truncate">
                            {book.title}
                          </h3>
                        )}

                        {/* Zero-pill metadata */}
                        <p className="text-sm text-[#52607A] tabular-nums">
                          {book.pageCount} {book.pageCount === 1 ? 'page' : 'pages'}
                          <span aria-hidden="true"> · </span>
                          Page {Math.min(book.pageCount, book.lastReadPageIndex + 1)} of{' '}
                          {book.pageCount}
                          {book.isSample ? (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>Starter book</span>
                            </>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    {manageMode ? (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => beginRename(book)}
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-[#E5E2DC] text-sm font-semibold text-[#18243E] hover:bg-[#F4F2EC] cursor-pointer whitespace-nowrap"
                        >
                          Rename
                        </button>
                        {isConfirmDelete ? (
                          <button
                            type="button"
                            onClick={() => void onDeleteBook(book.id)}
                            className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 cursor-pointer whitespace-nowrap"
                          >
                            Confirm Delete
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(book.id)}
                            aria-label={`Delete ${book.title}`}
                            className="min-w-[44px] min-h-[44px] px-3 py-2 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 flex items-center justify-center gap-1.5 text-sm font-semibold cursor-pointer whitespace-nowrap"
                          >
                            <Trash2 className="w-4 h-4" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenBook(book.id)}
                        className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-[#18243E] text-white font-semibold text-base hover:bg-[#243458] active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap"
                      >
                        Read Together
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="border-t border-[#E5E2DC] pt-10">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2">
              <h3 className="font-story text-lg font-bold text-[#18243E]">
                01. Snap Pages Once
              </h3>
              <p className="text-sm text-[#52607A] leading-relaxed">
                Parents take photos of one or many pages. On-device OCR finds every word and
                automatically crops the book&apos;s pictures so artwork stays intact.
              </p>
            </div>
            <div className="space-y-2">
              <h3 className="font-story text-lg font-bold text-[#18243E]">
                02. Read Comfortably
              </h3>
              <p className="text-sm text-[#52607A] leading-relaxed">
                Set the tablet on a table or lap. Tap Listen to Me and the spotlight glides along as
                your child reads aloud, or switch to Page Photo view anytime.
              </p>
            </div>
            <div className="space-y-2">
              <h3 className="font-story text-lg font-bold text-[#18243E]">
                03. Sound Out Stuck Words
              </h3>
              <p className="text-sm text-[#52607A] leading-relaxed">
                Tap any word to break it into phonics tiles like sh · ee · p, hear each sound
                clearly, and blend them together—all locally with no API keys.
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
