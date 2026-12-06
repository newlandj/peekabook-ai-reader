export interface BboxNorm {
  /** Normalized 0..1000 coordinates */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PhonicsChunk {
  /** Exact letters shown on tile, e.g. "sh", "ee", "p" */
  letters: string;
  /** Speakable phonetic syllable for TTS, e.g. "shhh", "eee", "puh" */
  soundSpeak: string;
  /** Kid-friendly sound badge, e.g. "/sh/", "silent e" */
  label: string;
}

export interface WordToken {
  index: number;
  /** Display word including trailing punctuation if any */
  text: string;
  /** Clean lowercase letters/digits for voice matching and phonics */
  normalized: string;
  /** Normalized 0..1000 box on the original scanned page */
  bbox: BboxNorm;
  phonicsChunks: PhonicsChunk[];
  isSightWord: boolean;
  lineBreakAfter: boolean;
}

export interface BookPage {
  id: string;
  bookId: string;
  pageNumber: number;
  /** Compressed full page photograph */
  photoDataUrl: string;
  /** Extracted illustration crop from the page photo */
  illustrationDataUrl?: string;
  illustrationBbox?: BboxNorm;
  imageWidth: number;
  imageHeight: number;
  words: WordToken[];
  rawText: string;
}

export interface Book {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  coverDataUrl?: string;
  pageCount: number;
  lastReadPageIndex: number;
  isSample?: boolean;
}

export interface PageCorner {
  /** Normalized 0..1000 coordinates */
  x: number;
  y: number;
}

/** Order: [topLeft, topRight, bottomRight, bottomLeft] */
export type PageQuad = [PageCorner, PageCorner, PageCorner, PageCorner];

export type PageEnhanceMode = 'digital' | 'natural' | 'original';

export interface DraftScannedPage {
  tempId: string;
  photoDataUrl: string;
  rawPhotoDataUrl?: string;
  pageQuad?: PageQuad;
  enhanceMode?: PageEnhanceMode;
  autoCropped?: boolean;
  illustrationDataUrl?: string;
  illustrationBbox?: BboxNorm;
  imageWidth: number;
  imageHeight: number;
  words: WordToken[];
  rawText: string;
}
