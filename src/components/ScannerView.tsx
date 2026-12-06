import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  Check,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Scissors,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cropRegionFromDataUrl, scanPageImage, warmUpOcrWorker } from '../services/ocrAndCropper';
import { buildWordTokensFromText } from '../services/phonicsEngine';
import type { BboxNorm, Book, BookPage, DraftScannedPage } from '../types/book';

interface ScannerViewProps {
  onBack: () => void;
  onBookSaved: (bookId: string) => void;
  saveBook: (book: Book, pages: BookPage[]) => Promise<void>;
}

export function ScannerView({ onBack, onBookSaved, saveBook }: ScannerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'unavailable'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [scanStatus, setScanStatus] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);

  const [draftPages, setDraftPages] = useState<DraftScannedPage[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [bookTitle, setBookTitle] = useState('');
  const [showCropEditor, setShowCropEditor] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const selectedPage = draftPages[selectedIndex] ?? null;

  useEffect(() => {
    void warmUpOcrWorker();

    let cancelled = false;
    async function initCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraState('unavailable');
        setCameraError('Camera preview is unavailable here. Use Choose Photos below to scan pages.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1600 },
            height: { ideal: 1200 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraState('ready');
      } catch {
        if (!cancelled) {
          setCameraState('unavailable');
          setCameraError(
            'Camera permission was not granted or no camera was found. You can still upload page photos.'
          );
        }
      }
    }

    void initCamera();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  // Re-attach stream if returning from review or after mount
  useEffect(() => {
    if (cameraState === 'ready' && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => {});
      }
    }
  }, [cameraState]);

  const suggestTitleIfEmpty = (scanned: DraftScannedPage) => {
    if (bookTitle.trim()) return;
    const firstWords = scanned.words
      .slice(0, 5)
      .map((w) => w.text.replace(/[^a-zA-Z0-9'-]/g, ''))
      .filter(Boolean);
    if (firstWords.length > 0) {
      setBookTitle(firstWords.join(' '));
    }
  };

  const handleCaptureCamera = async () => {
    if (!videoRef.current || cameraState !== 'ready' || isScanning) return;
    setScanError(null);
    setIsScanning(true);
    setScanProgress(10);
    setScanStatus('Capturing page...');
    try {
      const scanned = await scanPageImage(videoRef.current, (pct, st) => {
        setScanProgress(Math.max(12, pct));
        setScanStatus(st === 'recognizing text' ? 'Reading words on page...' : 'Preparing on-device OCR...');
      });
      setDraftPages((prev) => {
        const next = [...prev, scanned];
        setSelectedIndex(next.length - 1);
        return next;
      });
      suggestTitleIfEmpty(scanned);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Failed to scan page.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0 || isScanning) return;
    setScanError(null);
    setIsScanning(true);

    try {
      const fileArray = Array.from(files);
      for (let i = 0; i < fileArray.length; i++) {
        setScanProgress(5);
        setScanStatus(
          fileArray.length > 1
            ? `Scanning photo ${i + 1} of ${fileArray.length}...`
            : 'Reading words on page...'
        );
        const scanned = await scanPageImage(fileArray[i], (pct) => {
          setScanProgress(Math.max(10, pct));
        });
        setDraftPages((prev) => {
          const next = [...prev, scanned];
          setSelectedIndex(next.length - 1);
          return next;
        });
        suggestTitleIfEmpty(scanned);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Could not process selected photo.');
    } finally {
      setIsScanning(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleTextEdit = (newRawText: string) => {
    if (!selectedPage) return;
    const updatedWords = buildWordTokensFromText(newRawText, selectedPage.words);
    setDraftPages((prev) =>
      prev.map((p, idx) =>
        idx === selectedIndex ? { ...p, rawText: newRawText, words: updatedWords } : p
      )
    );
  };

  const handleUpdateCrop = async (nextBbox: BboxNorm) => {
    if (!selectedPage) return;
    const clamped: BboxNorm = {
      x0: Math.max(0, Math.min(nextBbox.x0, nextBbox.x1 - 80)),
      y0: Math.max(0, Math.min(nextBbox.y0, nextBbox.y1 - 80)),
      x1: Math.min(1000, Math.max(nextBbox.x1, nextBbox.x0 + 80)),
      y1: Math.min(1000, Math.max(nextBbox.y1, nextBbox.y0 + 80)),
    };
    const newUrl = await cropRegionFromDataUrl(selectedPage.photoDataUrl, clamped);
    setDraftPages((prev) =>
      prev.map((p, idx) =>
        idx === selectedIndex
          ? { ...p, illustrationBbox: clamped, illustrationDataUrl: newUrl }
          : p
      )
    );
  };

  const handleClearIllustration = () => {
    if (!selectedPage) return;
    setDraftPages((prev) =>
      prev.map((p, idx) =>
        idx === selectedIndex
          ? { ...p, illustrationBbox: undefined, illustrationDataUrl: undefined }
          : p
      )
    );
    setShowCropEditor(false);
  };

  const movePage = (idx: number, direction: -1 | 1) => {
    const target = idx + direction;
    if (target < 0 || target >= draftPages.length) return;
    setDraftPages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
    setSelectedIndex(target);
  };

  const removePage = (idx: number) => {
    setDraftPages((prev) => {
      const copy = prev.filter((_, i) => i !== idx);
      setSelectedIndex((cur) => Math.max(0, Math.min(cur, copy.length - 1)));
      return copy;
    });
  };

  const handleSaveBook = async () => {
    if (draftPages.length === 0 || isSaving) return;
    setIsSaving(true);
    try {
      const bookId = `book-${crypto.randomUUID()}`;
      const now = Date.now();
      const pages: BookPage[] = draftPages.map((d, idx) => ({
        id: `${bookId}-p-${idx + 1}`,
        bookId,
        pageNumber: idx + 1,
        photoDataUrl: d.photoDataUrl,
        illustrationDataUrl: d.illustrationDataUrl,
        illustrationBbox: d.illustrationBbox,
        imageWidth: d.imageWidth,
        imageHeight: d.imageHeight,
        words: d.words,
        rawText: d.rawText,
      }));

      const coverDataUrl =
        pages[0]?.illustrationDataUrl || pages[0]?.photoDataUrl || undefined;

      const finalTitle = bookTitle.trim() || `Scanned Book (${pages.length}p)`;
      const book: Book = {
        id: bookId,
        title: finalTitle,
        createdAt: now,
        updatedAt: now,
        coverDataUrl,
        pageCount: pages.length,
        lastReadPageIndex: 0,
        isSample: false,
      };

      await saveBook(book, pages);
      onBookSaved(bookId);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Failed to save book.');
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FBFBF8] text-[#18243E]">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E5E2DC] bg-white/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 min-h-[44px] px-2 text-sm font-semibold text-[#18243E] hover:text-[#0284C7] cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-5 h-5" />
            <span>Bookshelf</span>
          </button>

          <h1 className="font-story text-base sm:text-lg font-bold truncate">
            Scan Book Pages
          </h1>

          <button
            type="button"
            disabled={draftPages.length === 0 || isSaving}
            onClick={() => void handleSaveBook()}
            className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-xl bg-[#059669] text-white text-sm font-semibold disabled:opacity-40 hover:bg-[#047857] cursor-pointer whitespace-nowrap"
          >
            <Check className="w-4 h-4" />
            <span>{isSaving ? 'Saving...' : `Save Book (${draftPages.length})`}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Camera / Photo Capture */}
        <section className="lg:col-span-5 rounded-3xl bg-white border border-[#E5E2DC] p-4 sm:p-5 space-y-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-story text-lg font-bold">01. Capture Page</h2>
            <span className="text-xs font-medium text-[#52607A]">On-device OCR</span>
          </div>

          <div className="relative aspect-[4/3] rounded-2xl overflow-hidden bg-[#18243E] flex items-center justify-center">
            {cameraState === 'ready' ? (
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="p-6 text-center text-white/90 space-y-3">
                <Camera className="w-10 h-10 mx-auto text-amber-400" />
                <p className="text-sm leading-relaxed max-w-xs mx-auto">
                  {cameraError || 'Starting camera...'}
                </p>
              </div>
            )}

            {isScanning && (
              <div className="absolute inset-0 bg-[#18243E]/80 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-white text-center space-y-3">
                <Loader2 className="w-8 h-8 animate-spin text-amber-400" />
                <p className="text-sm font-semibold">{scanStatus || 'Scanning page...'}</p>
                <div className="w-48 h-2 rounded-full bg-white/20 overflow-hidden">
                  <div
                    className="h-full bg-amber-400 transition-all duration-200"
                    style={{ width: `${scanProgress}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => void handleFilesSelected(e.target.files)}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={cameraState !== 'ready' || isScanning}
              onClick={() => void handleCaptureCamera()}
              className="min-h-[48px] px-4 py-3 rounded-2xl bg-amber-500 text-[#18243E] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-40 hover:bg-amber-400 cursor-pointer whitespace-nowrap"
            >
              <Camera className="w-5 h-5" />
              <span>Snap Page</span>
            </button>
            <button
              type="button"
              disabled={isScanning}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[48px] px-4 py-3 rounded-2xl bg-[#F4F2EC] border border-[#E5E2DC] text-[#18243E] font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#EAE6DC] cursor-pointer whitespace-nowrap"
            >
              <ImagePlus className="w-5 h-5 text-[#0284C7]" />
              <span>Choose Photos</span>
            </button>
          </div>

          {scanError && (
            <div
              role="alert"
              className="rounded-2xl bg-red-50 border border-red-200 p-3.5 text-sm text-red-800"
            >
              {scanError}
            </div>
          )}

          {/* Multi-Page Queue */}
          <div className="pt-2 border-t border-[#E5E2DC] space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#18243E]">
                Book Pages ({draftPages.length})
              </h3>
              {draftPages.length > 0 && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0284C7] hover:underline cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Photos</span>
                </button>
              )}
            </div>

            {draftPages.length === 0 ? (
              <p className="text-xs text-[#52607A] leading-relaxed">
                Snap or upload one or multiple pages. You can reorder pages and check text before
                saving the book.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {draftPages.map((pg, idx) => (
                  <div
                    key={pg.tempId}
                    className={`flex items-center gap-3 p-2 rounded-2xl border transition-colors ${
                      idx === selectedIndex
                        ? 'bg-amber-50 border-amber-400'
                        : 'bg-[#FBFBF8] border-[#E5E2DC]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(idx)}
                      className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <img
                        src={pg.illustrationDataUrl || pg.photoDataUrl}
                        alt={`Page ${idx + 1}`}
                        className="w-12 h-12 rounded-xl object-cover border border-[#E5E2DC] shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#18243E] tabular-nums">
                          Page {idx + 1}
                        </p>
                        <p className="text-xs text-[#52607A] truncate">
                          {pg.words.length} words detected
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => movePage(idx, -1)}
                        aria-label={`Move page ${idx + 1} up`}
                        className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-white disabled:opacity-30 flex items-center justify-center cursor-pointer"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === draftPages.length - 1}
                        onClick={() => movePage(idx, 1)}
                        aria-label={`Move page ${idx + 1} down`}
                        className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-white disabled:opacity-30 flex items-center justify-center cursor-pointer"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePage(idx)}
                        aria-label={`Remove page ${idx + 1}`}
                        className="min-w-[36px] min-h-[36px] rounded-lg text-red-600 hover:bg-red-50 flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right: Review Book Title, Cropped Picture, and Editable Words */}
        <section className="lg:col-span-7 rounded-3xl bg-white border border-[#E5E2DC] p-5 sm:p-6 space-y-6 shadow-sm">
          <div className="space-y-2">
            <label
              htmlFor="book-title-input"
              className="block font-story text-lg font-bold text-[#18243E]"
            >
              02. Book Title &amp; Page Review
            </label>
            <input
              id="book-title-input"
              type="text"
              value={bookTitle}
              onChange={(e) => setBookTitle(e.target.value)}
              placeholder="e.g. Goodnight Moon or My Reading Book"
              className="w-full px-4 py-3 min-h-[48px] rounded-2xl border border-[#E5E2DC] bg-[#FBFBF8] text-base font-semibold text-[#18243E] placeholder:text-[#8A94A8] focus:outline-none focus:border-[#0284C7]"
            />
          </div>

          {!selectedPage ? (
            <div className="rounded-2xl border border-dashed border-[#D6D1C7] bg-[#FBFBF8] p-10 text-center space-y-2">
              <p className="font-story text-lg font-semibold text-[#18243E]">
                Snap or choose a page photo to preview it here
              </p>
              <p className="text-sm text-[#52607A] max-w-md mx-auto">
                Peekabook automatically separates the book&apos;s illustration from the words and
                builds phonics tiles for every word on the page.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Illustration Preview + Optional Crop Adjustment */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-[#18243E]">
                    Preserved Page Picture (Page {selectedIndex + 1})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCropEditor((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#18243E] hover:bg-[#F4F2EC] cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5 text-[#0284C7]" />
                      <span>{showCropEditor ? 'Hide Crop' : 'Adjust Picture Crop'}</span>
                    </button>
                    {!selectedPage.illustrationDataUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleUpdateCrop({ x0: 60, y0: 60, x1: 940, y1: 620 })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[40px] rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#0284C7] hover:bg-sky-50 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Add Picture Crop</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                  <div className="space-y-1.5">
                    <p className="text-xs text-[#52607A]">Full Page Photo</p>
                    <div className="relative rounded-2xl overflow-hidden border border-[#E5E2DC] bg-[#F3EFE6]">
                      <img
                        src={selectedPage.photoDataUrl}
                        alt={`Scanned page ${selectedIndex + 1}`}
                        className="w-full h-auto block"
                      />
                      {selectedPage.illustrationBbox && (
                        <div
                          className="absolute border-2 border-[#0284C7] bg-sky-500/15 pointer-events-none rounded-lg"
                          style={{
                            left: `${selectedPage.illustrationBbox.x0 / 10}%`,
                            top: `${selectedPage.illustrationBbox.y0 / 10}%`,
                            width: `${(selectedPage.illustrationBbox.x1 - selectedPage.illustrationBbox.x0) / 10}%`,
                            height: `${(selectedPage.illustrationBbox.y1 - selectedPage.illustrationBbox.y0) / 10}%`,
                          }}
                        />
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-xs text-[#52607A]">Extracted Illustration</p>
                    {selectedPage.illustrationDataUrl ? (
                      <div className="rounded-2xl overflow-hidden border border-[#E5E2DC] bg-[#F3EFE6]">
                        <img
                          src={selectedPage.illustrationDataUrl}
                          alt="Cropped book illustration"
                          className="w-full h-auto block"
                        />
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-[#D6D1C7] bg-[#FBFBF8] p-6 text-center text-xs text-[#52607A]">
                        No picture detected on this page (text-only layout). Use &ldquo;Add Picture
                        Crop&rdquo; above if there is artwork you want to keep.
                      </div>
                    )}
                  </div>
                </div>

                {showCropEditor && (
                  <div className="rounded-2xl bg-[#FBFBF8] border border-[#E5E2DC] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#18243E]">
                        Fine-tune Picture Area
                      </span>
                      <button
                        type="button"
                        onClick={handleClearIllustration}
                        className="text-xs font-semibold text-red-600 hover:underline cursor-pointer"
                      >
                        Remove Picture Crop
                      </button>
                    </div>
                    {(() => {
                      const box = selectedPage.illustrationBbox ?? {
                        x0: 60,
                        y0: 60,
                        x1: 940,
                        y1: 620,
                      };
                      return (
                        <div className="grid grid-cols-2 gap-4 text-xs">
                          <label className="space-y-1">
                            <span className="text-[#52607A] tabular-nums">
                              Top: {Math.round(box.y0 / 10)}%
                            </span>
                            <input
                              type="range"
                              min={0}
                              max={850}
                              value={box.y0}
                              onChange={(e) =>
                                void handleUpdateCrop({ ...box, y0: Number(e.target.value) })
                              }
                              className="w-full accent-[#0284C7]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[#52607A] tabular-nums">
                              Bottom: {Math.round(box.y1 / 10)}%
                            </span>
                            <input
                              type="range"
                              min={150}
                              max={1000}
                              value={box.y1}
                              onChange={(e) =>
                                void handleUpdateCrop({ ...box, y1: Number(e.target.value) })
                              }
                              className="w-full accent-[#0284C7]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[#52607A] tabular-nums">
                              Left: {Math.round(box.x0 / 10)}%
                            </span>
                            <input
                              type="range"
                              min={0}
                              max={850}
                              value={box.x0}
                              onChange={(e) =>
                                void handleUpdateCrop({ ...box, x0: Number(e.target.value) })
                              }
                              className="w-full accent-[#0284C7]"
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-[#52607A] tabular-nums">
                              Right: {Math.round(box.x1 / 10)}%
                            </span>
                            <input
                              type="range"
                              min={150}
                              max={1000}
                              value={box.x1}
                              onChange={(e) =>
                                void handleUpdateCrop({ ...box, x1: Number(e.target.value) })
                              }
                              className="w-full accent-[#0284C7]"
                            />
                          </label>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* Editable Detected Text */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="ocr-text-edit"
                    className="text-sm font-semibold text-[#18243E]"
                  >
                    Detected Story Text (tap to fix any words)
                  </label>
                  <span className="text-xs text-[#52607A] tabular-nums">
                    {selectedPage.words.length} words
                  </span>
                </div>
                <textarea
                  id="ocr-text-edit"
                  rows={4}
                  value={selectedPage.rawText}
                  onChange={(e) => handleTextEdit(e.target.value)}
                  placeholder="Words read from the page will appear here..."
                  className="w-full px-4 py-3 rounded-2xl border border-[#E5E2DC] bg-[#FBFBF8] text-base text-[#18243E] leading-relaxed focus:outline-none focus:border-[#0284C7]"
                />
              </div>

              {/* Save Footer Action */}
              <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#52607A]">
                  All pages and pictures stay stored locally on this device.
                </p>
                <button
                  type="button"
                  disabled={draftPages.length === 0 || isSaving}
                  onClick={() => void handleSaveBook()}
                  className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#059669] text-white font-semibold text-base hover:bg-[#047857] active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap"
                >
                  {isSaving ? 'Saving Book...' : 'Save Book & Start Reading'}
                </button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
