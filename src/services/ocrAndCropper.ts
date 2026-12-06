import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { BboxNorm, DraftScannedPage, WordToken } from '../types/book';
import { normalizeWord, segmentWordPhonics } from './phonicsEngine';

let workerPromise: Promise<Worker> | null = null;
let progressSubscriber: ((pct: number, status: string) => void) | null = null;

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    const baseUrl = new URL(import.meta.env.BASE_URL || '/', window.location.origin).href;
    workerPromise = createWorker('eng', 1, {
      workerPath: new URL('tesseract/worker.min.js', baseUrl).href,
      corePath: new URL('tesseract', baseUrl).href,
      langPath: new URL('tessdata', baseUrl).href,
      gzip: true,
      logger: (msg) => {
        if (progressSubscriber && typeof msg.progress === 'number') {
          progressSubscriber(Math.round(msg.progress * 100), msg.status || 'Reading page');
        }
      },
    }).then(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
      });
      return worker;
    });
  }
  return workerPromise;
}

export async function warmUpOcrWorker(): Promise<void> {
  try {
    await getOcrWorker();
  } catch {
    // Non-fatal warm-up; errors surface when user explicitly scans
  }
}

function loadImageFromSource(source: Blob | File | string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let revokeUrl: string | null = null;
    img.onload = () => {
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      resolve(img);
    };
    img.onerror = () => {
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      reject(new Error('Could not read image file.'));
    };
    if (typeof source === 'string') {
      img.src = source;
    } else {
      revokeUrl = URL.createObjectURL(source);
      img.src = revokeUrl;
    }
  });
}

function drawResizedToCanvas(
  source: HTMLImageElement | HTMLVideoElement,
  maxDimension = 1400
): HTMLCanvasElement {
  const srcWidth =
    source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth || source.width;
  const srcHeight =
    source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight || source.height;

  const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

/**
 * Produces a high-contrast grayscale canvas tuned for Tesseract OCR on printed book pages.
 */
function buildOcrPreprocessCanvas(colorCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = colorCanvas.width;
  const h = colorCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return colorCanvas;

  ctx.drawImage(colorCanvas, 0, 0);
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Mild contrast stretch around paper luminance so print pops without destroying anti-aliasing
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const stretched = Math.max(0, Math.min(255, (lum - 128) * 1.32 + 132));
    data[i] = stretched;
    data[i + 1] = stretched;
    data[i + 2] = stretched;
  }
  ctx.putImageData(imgData, 0, 0);
  return out;
}

/**
 * Masks out OCR text bounding boxes and finds the largest contiguous artwork region on the page.
 */
function detectIllustrationBbox(
  colorCanvas: HTMLCanvasElement,
  wordBoxes: BboxNorm[]
): BboxNorm | undefined {
  const GRID = 80;
  const small = document.createElement('canvas');
  small.width = GRID;
  small.height = GRID;
  const sCtx = small.getContext('2d');
  if (!sCtx) return undefined;

  sCtx.drawImage(colorCanvas, 0, 0, GRID, GRID);
  const { data } = sCtx.getImageData(0, 0, GRID, GRID);

  // Build text mask on the 80x80 grid with padding
  const textMask = new Uint8Array(GRID * GRID);
  for (const box of wordBoxes) {
    const gx0 = Math.max(0, Math.floor(((box.x0 - 22) / 1000) * GRID));
    const gy0 = Math.max(0, Math.floor(((box.y0 - 22) / 1000) * GRID));
    const gx1 = Math.min(GRID - 1, Math.ceil(((box.x1 + 22) / 1000) * GRID));
    const gy1 = Math.min(GRID - 1, Math.ceil(((box.y1 + 22) / 1000) * GRID));
    for (let y = gy0; y <= gy1; y++) {
      for (let x = gx0; x <= gx1; x++) {
        textMask[y * GRID + x] = 1;
      }
    }
  }

  // Estimate dominant paper background RGB from bright low-saturation non-text pixels
  let bgR = 245;
  let bgG = 244;
  let bgB = 238;
  let sampleCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < GRID * GRID; i++) {
    if (textMask[i]) continue;
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = (r + g + b) / 3;
    if (lum > 185 && maxC - minC < 32) {
      sumR += r;
      sumG += g;
      sumB += b;
      sampleCount++;
    }
  }

  if (sampleCount > 40) {
    bgR = sumR / sampleCount;
    bgG = sumG / sampleCount;
    bgB = sumB / sampleCount;
  }

  // Score each non-text cell as potential illustration artwork
  const artMask = new Uint8Array(GRID * GRID);
  for (let y = 1; y < GRID - 1; y++) {
    for (let x = 1; x < GRID - 1; x++) {
      const idx = y * GRID + x;
      if (textMask[idx]) continue;
      const p = idx * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];

      const distFromPaper = Math.sqrt(
        (r - bgR) * (r - bgR) + (g - bgG) * (g - bgG) + (b - bgB) * (b - bgB)
      );
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      // Local gradient check for illustrated linework
      const rightP = (idx + 1) * 4;
      const downP = (idx + GRID) * 4;
      const edge =
        Math.abs(r - data[rightP]) +
        Math.abs(g - data[rightP + 1]) +
        Math.abs(r - data[downP]) +
        Math.abs(g - data[downP + 1]);

      if (distFromPaper > 34 || chroma > 24 || edge > 55) {
        artMask[idx] = 1;
      }
    }
  }

  // Connected-component clustering (8-connected) to pick the largest illustration block
  const visited = new Uint8Array(GRID * GRID);
  let bestCluster: { minX: number; minY: number; maxX: number; maxY: number; count: number } | null =
    null;

  for (let y = 1; y < GRID - 1; y++) {
    for (let x = 1; x < GRID - 1; x++) {
      const startIdx = y * GRID + x;
      if (!artMask[startIdx] || visited[startIdx]) continue;

      const queue: number[] = [startIdx];
      visited[startIdx] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;

      while (queue.length > 0) {
        const cur = queue.pop()!;
        const cx = cur % GRID;
        const cy = Math.floor(cur / GRID);
        count++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= GRID || ny < 0 || ny >= GRID) continue;
            const nIdx = ny * GRID + nx;
            if (artMask[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }

      if (!bestCluster || count > bestCluster.count) {
        bestCluster = { minX, minY, maxX, maxY, count };
      }
    }
  }

  if (!bestCluster) return undefined;

  const boxW = bestCluster.maxX - bestCluster.minX + 1;
  const boxH = bestCluster.maxY - bestCluster.minY + 1;
  const areaRatio = (boxW * boxH) / (GRID * GRID);

  // Require a meaningful picture region (at least ~8% of page and >= 30 active cells)
  if (areaRatio < 0.08 || bestCluster.count < 30) {
    return undefined;
  }

  return {
    x0: Math.max(0, Math.round(((bestCluster.minX - 1) / GRID) * 1000)),
    y0: Math.max(0, Math.round(((bestCluster.minY - 1) / GRID) * 1000)),
    x1: Math.min(1000, Math.round(((bestCluster.maxX + 2) / GRID) * 1000)),
    y1: Math.min(1000, Math.round(((bestCluster.maxY + 2) / GRID) * 1000)),
  };
}

export function cropRegionFromCanvas(
  sourceCanvas: HTMLCanvasElement,
  bbox: BboxNorm
): string {
  const sx = Math.max(0, Math.round((bbox.x0 / 1000) * sourceCanvas.width));
  const sy = Math.max(0, Math.round((bbox.y0 / 1000) * sourceCanvas.height));
  const ex = Math.min(sourceCanvas.width, Math.round((bbox.x1 / 1000) * sourceCanvas.width));
  const ey = Math.min(sourceCanvas.height, Math.round((bbox.y1 / 1000) * sourceCanvas.height));

  const cropW = Math.max(20, ex - sx);
  const cropH = Math.max(20, ey - sy);

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = cropW;
  cropCanvas.height = cropH;
  const ctx = cropCanvas.getContext('2d');
  if (!ctx) return sourceCanvas.toDataURL('image/jpeg', 0.85);
  ctx.drawImage(sourceCanvas, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
  return cropCanvas.toDataURL('image/jpeg', 0.86);
}

export async function cropRegionFromDataUrl(
  photoDataUrl: string,
  bbox: BboxNorm
): Promise<string> {
  const img = await loadImageFromSource(photoDataUrl);
  const canvas = drawResizedToCanvas(img, 1400);
  return cropRegionFromCanvas(canvas, bbox);
}

export async function scanPageImage(
  source: Blob | File | HTMLVideoElement | string,
  onProgress?: (pct: number, status: string) => void
): Promise<DraftScannedPage> {
  const element =
    source instanceof HTMLVideoElement ? source : await loadImageFromSource(source);
  const colorCanvas = drawResizedToCanvas(element, 1400);
  const photoDataUrl = colorCanvas.toDataURL('image/jpeg', 0.84);
  const ocrCanvas = buildOcrPreprocessCanvas(colorCanvas);

  progressSubscriber = (pct, status) => {
    onProgress?.(pct, status);
  };

  let words: WordToken[] = [];
  let rawLines: string[] = [];

  try {
    const worker = await getOcrWorker();
    const result = await worker.recognize(ocrCanvas, {}, { blocks: true, text: true });

    const extractedWords: WordToken[] = [];
    const linesText: string[] = [];
    const w = colorCanvas.width;
    const h = colorCanvas.height;

    const blocks = result.data.blocks ?? [];
    for (const block of blocks) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          const lineTokens: string[] = [];
          const validLineWords = (line.words ?? []).filter((wd) => {
            const clean = wd.text.trim();
            return clean.length > 0 && wd.confidence >= 22 && /[a-zA-Z0-9]/.test(clean);
          });

          validLineWords.forEach((wd, idx) => {
            const display = wd.text.trim();
            const normalized = normalizeWord(display);
            if (!normalized && !/[a-zA-Z0-9]/.test(display)) return;

            const { chunks, isSightWord } = segmentWordPhonics(normalized || display);
            const bbox: BboxNorm = {
              x0: Math.max(0, Math.round((wd.bbox.x0 / w) * 1000)),
              y0: Math.max(0, Math.round((wd.bbox.y0 / h) * 1000)),
              x1: Math.min(1000, Math.round((wd.bbox.x1 / w) * 1000)),
              y1: Math.min(1000, Math.round((wd.bbox.y1 / h) * 1000)),
            };

            lineTokens.push(display);
            extractedWords.push({
              index: extractedWords.length,
              text: display,
              normalized: normalized || display.toLowerCase(),
              bbox,
              phonicsChunks: chunks,
              isSightWord,
              lineBreakAfter: idx === validLineWords.length - 1,
            });
          });

          if (lineTokens.length > 0) {
            linesText.push(lineTokens.join(' '));
          }
        }
      }
    }

    words = extractedWords;
    rawLines = linesText;
  } finally {
    progressSubscriber = null;
  }

  const illustrationBbox = detectIllustrationBbox(
    colorCanvas,
    words.map((wd) => wd.bbox)
  );
  const illustrationDataUrl = illustrationBbox
    ? cropRegionFromCanvas(colorCanvas, illustrationBbox)
    : undefined;

  return {
    tempId: crypto.randomUUID(),
    photoDataUrl,
    illustrationDataUrl,
    illustrationBbox,
    imageWidth: colorCanvas.width,
    imageHeight: colorCanvas.height,
    words,
    rawText: rawLines.join('\n'),
  };
}
