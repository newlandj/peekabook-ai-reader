import type { BboxNorm, Book, BookPage, WordToken } from '../types/book';
import { getBookWithPages, listBooks, saveBookAndPages } from '../services/bookStorage';
import { normalizeWord, segmentWordPhonics } from '../services/phonicsEngine';

interface StarterPageSpec {
  illustrationSrc: string;
  lines: string[];
}

const STARTER_BOOK_ID = 'sample-pip-the-little-fox';

const BASE = import.meta.env.BASE_URL || '/';

const STARTER_PAGES: StarterPageSpec[] = [
  {
    illustrationSrc: `${BASE}src/assets/images/starter_fox_meadow_1796526321290.jpg`,
    lines: [
      'Pip is a red fox in a blue hat.',
      'He sits by a cat under a big oak tree.',
    ],
  },
  {
    illustrationSrc: `${BASE}src/assets/images/starter_boat_pond_1796526321366.jpg`,
    lines: [
      'Pip and the white sheep sail in a boat.',
      'They glide past green frogs on the pond.',
    ],
  },
  {
    illustrationSrc: `${BASE}src/assets/images/starter_moon_nap_1796526321709.jpg`,
    lines: [
      'Night falls and the gold moon glows.',
      'Pip curls up on the soft hill for a nap.',
    ],
  },
];

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

async function buildCompositeStarterPage(
  spec: StarterPageSpec,
  pageNumber: number
): Promise<BookPage> {
  const width = 960;
  const height = 1240;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Warm book page paper background
  ctx.fillStyle = '#FCFBF7';
  ctx.fillRect(0, 0, width, height);

  let illustrationDataUrl = spec.illustrationSrc;
  const artPadX = 64;
  const artTop = 64;
  const artW = width - artPadX * 2;
  const artH = Math.round((artW * 3) / 4);

  const illustrationBbox: BboxNorm = {
    x0: Math.round((artPadX / width) * 1000),
    y0: Math.round((artTop / height) * 1000),
    x1: Math.round(((artPadX + artW) / width) * 1000),
    y1: Math.round(((artTop + artH) / height) * 1000),
  };

  try {
    const img = await loadImage(spec.illustrationSrc);
    // Save standalone illustration data URL for fast offline IndexedDB reads
    const artCanvas = document.createElement('canvas');
    artCanvas.width = artW;
    artCanvas.height = artH;
    const artCtx = artCanvas.getContext('2d')!;
    artCtx.drawImage(img, 0, 0, artW, artH);
    illustrationDataUrl = artCanvas.toDataURL('image/jpeg', 0.88);

    ctx.drawImage(img, artPadX, artTop, artW, artH);
  } catch {
    ctx.fillStyle = '#EAE6DC';
    ctx.fillRect(artPadX, artTop, artW, artH);
  }

  // Draw clean printed storybook text onto the composite page photo & record exact word boxes
  ctx.font = '600 42px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#18243E';
  ctx.textBaseline = 'top';

  const words: WordToken[] = [];
  const startY = artTop + artH + 92;
  const lineHeight = 82;

  spec.lines.forEach((line, lineIdx) => {
    const lineWords = line.split(/\s+/).filter(Boolean);
    const spaceW = ctx.measureText(' ').width * 1.15;
    const widths = lineWords.map((w) => ctx.measureText(w).width);
    const totalLineW = widths.reduce((a, b) => a + b, 0) + spaceW * (lineWords.length - 1);
    let cursorX = Math.max(artPadX, (width - totalLineW) / 2);
    const lineY = startY + lineIdx * lineHeight;

    lineWords.forEach((wordText, wIdx) => {
      const wordW = widths[wIdx];
      ctx.fillText(wordText, cursorX, lineY);

      const normalized = normalizeWord(wordText);
      const { chunks, isSightWord } = segmentWordPhonics(normalized || wordText);
      words.push({
        index: words.length,
        text: wordText,
        normalized: normalized || wordText.toLowerCase(),
        bbox: {
          x0: Math.round(((cursorX - 6) / width) * 1000),
          y0: Math.round(((lineY - 6) / height) * 1000),
          x1: Math.round(((cursorX + wordW + 6) / width) * 1000),
          y1: Math.round(((lineY + 52) / height) * 1000),
        },
        phonicsChunks: chunks,
        isSightWord,
        lineBreakAfter: wIdx === lineWords.length - 1,
      });

      cursorX += wordW + spaceW;
    });
  });

  // Subtle printed page number footer
  ctx.font = '500 24px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillStyle = '#7C8598';
  ctx.fillText(`${pageNumber}`, width / 2 - 8, height - 68);

  return {
    id: `${STARTER_BOOK_ID}-page-${pageNumber}`,
    bookId: STARTER_BOOK_ID,
    pageNumber,
    photoDataUrl: canvas.toDataURL('image/jpeg', 0.86),
    illustrationDataUrl,
    illustrationBbox,
    imageWidth: width,
    imageHeight: height,
    words,
    rawText: spec.lines.join('\n'),
  };
}

export async function ensureStarterBookSeeded(): Promise<Book[]> {
  const existing = await listBooks();
  if (existing.length > 0) {
    return existing;
  }

  const pages = await Promise.all(
    STARTER_PAGES.map((spec, idx) => buildCompositeStarterPage(spec, idx + 1))
  );

  const now = Date.now();
  const starterBook: Book = {
    id: STARTER_BOOK_ID,
    title: 'Pip the Little Fox',
    createdAt: now,
    updatedAt: now,
    coverDataUrl: pages[0]?.illustrationDataUrl,
    pageCount: pages.length,
    lastReadPageIndex: 0,
    isSample: true,
  };

  await saveBookAndPages(starterBook, pages);
  return listBooks();
}

export async function restoreStarterBook(): Promise<Book[]> {
  const existing = await getBookWithPages(STARTER_BOOK_ID);
  if (existing.book) {
    return listBooks();
  }
  const pages = await Promise.all(
    STARTER_PAGES.map((spec, idx) => buildCompositeStarterPage(spec, idx + 1))
  );
  const now = Date.now();
  const starterBook: Book = {
    id: STARTER_BOOK_ID,
    title: 'Pip the Little Fox',
    createdAt: now,
    updatedAt: now,
    coverDataUrl: pages[0]?.illustrationDataUrl,
    pageCount: pages.length,
    lastReadPageIndex: 0,
    isSample: true,
  };
  await saveBookAndPages(starterBook, pages);
  return listBooks();
}
