import type { BboxNorm, PhonicsChunk, WordToken } from '../types/book';

const SIGHT_WORDS = new Set([
  'the', 'a', 'an', 'to', 'too', 'two', 'you', 'your', 'they', 'their', 'there',
  'where', 'what', 'who', 'why', 'when', 'was', 'were', 'are', 'is', 'of', 'for',
  'from', 'said', 'says', 'have', 'has', 'had', 'do', 'does', 'done', 'one',
  'four', 'come', 'some', 'love', 'look', 'here', 'my', 'by', 'me', 'we', 'he',
  'she', 'be', 'no', 'go', 'so', 'all', 'ball', 'call', 'fall', 'tall', 'wall',
  'small', 'want', 'put', 'could', 'would', 'should', 'her', 'his', 'into',
  'out', 'about', 'again', 'very', 'many', 'any', 'only', 'other', 'water',
  'once', 'upon', 'live', 'lived', 'over', 'under', 'away', 'little', 'pretty',
  'please', 'thank', 'yes', 'oh', 'friend', 'friends', 'mother', 'father',
  'brother', 'sister', 'around', 'every', 'always', 'because', 'before', 'after',
  'through', 'thought', 'enough', 'laugh', 'eye', 'eyes', 'head', 'walk', 'talk',
]);

const TRIGRAPHS: Record<string, { soundSpeak: string; label: string }> = {
  igh: { soundSpeak: 'eye', label: 'long i' },
  tch: { soundSpeak: 'chuh', label: '/ch/' },
  dge: { soundSpeak: 'juh', label: '/j/' },
  ing: { soundSpeak: 'ing', label: '-ing' },
  ang: { soundSpeak: 'ang', label: '-ang' },
  ong: { soundSpeak: 'awng', label: '-ong' },
  ung: { soundSpeak: 'uhng', label: '-ung' },
  ank: { soundSpeak: 'ank', label: '-ank' },
  ink: { soundSpeak: 'ink', label: '-ink' },
  unk: { soundSpeak: 'uhnk', label: '-unk' },
  all: { soundSpeak: 'awl', label: '-all' },
  air: { soundSpeak: 'air', label: '/air/' },
  ear: { soundSpeak: 'eer', label: '/ear/' },
  are: { soundSpeak: 'air', label: '/air/' },
  ore: { soundSpeak: 'or', label: '/or/' },
  oor: { soundSpeak: 'or', label: '/or/' },
};

const DIGRAPHS: Record<string, { soundSpeak: string; label: string }> = {
  sh: { soundSpeak: 'shhh', label: '/sh/' },
  ch: { soundSpeak: 'chuh', label: '/ch/' },
  th: { soundSpeak: 'thuh', label: '/th/' },
  wh: { soundSpeak: 'wuh', label: '/wh/' },
  ph: { soundSpeak: 'fff', label: '/f/' },
  ck: { soundSpeak: 'kuh', label: '/k/' },
  ng: { soundSpeak: 'nng', label: '/ng/' },
  qu: { soundSpeak: 'kwuh', label: '/kw/' },
  kn: { soundSpeak: 'nnn', label: '/n/' },
  wr: { soundSpeak: 'rrr', label: '/r/' },
  // Vowel teams & diphthongs
  ee: { soundSpeak: 'eee', label: 'long e' },
  ea: { soundSpeak: 'eee', label: 'long e' },
  oa: { soundSpeak: 'oh', label: 'long o' },
  ai: { soundSpeak: 'ay', label: 'long a' },
  ay: { soundSpeak: 'ay', label: 'long a' },
  oo: { soundSpeak: 'ooo', label: '/oo/' },
  ou: { soundSpeak: 'ow', label: '/ow/' },
  ow: { soundSpeak: 'oh', label: '/ow/' },
  oi: { soundSpeak: 'oy', label: '/oy/' },
  oy: { soundSpeak: 'oy', label: '/oy/' },
  au: { soundSpeak: 'aw', label: '/aw/' },
  aw: { soundSpeak: 'aw', label: '/aw/' },
  ew: { soundSpeak: 'ooo', label: '/oo/' },
  ie: { soundSpeak: 'eye', label: 'long i' },
  ue: { soundSpeak: 'ooo', label: '/oo/' },
  ey: { soundSpeak: 'eee', label: 'long e' },
  // R-controlled vowels
  ar: { soundSpeak: 'ar', label: '/ar/' },
  or: { soundSpeak: 'or', label: '/or/' },
  er: { soundSpeak: 'er', label: '/er/' },
  ir: { soundSpeak: 'er', label: '/er/' },
  ur: { soundSpeak: 'er', label: '/er/' },
};

const SINGLE_SOUNDS: Record<string, { soundSpeak: string; label: string }> = {
  a: { soundSpeak: 'aah', label: 'short a' },
  b: { soundSpeak: 'buh', label: '/b/' },
  c: { soundSpeak: 'kuh', label: '/k/' },
  d: { soundSpeak: 'duh', label: '/d/' },
  e: { soundSpeak: 'eh', label: 'short e' },
  f: { soundSpeak: 'fff', label: '/f/' },
  g: { soundSpeak: 'guh', label: '/g/' },
  h: { soundSpeak: 'huh', label: '/h/' },
  i: { soundSpeak: 'ih', label: 'short i' },
  j: { soundSpeak: 'juh', label: '/j/' },
  k: { soundSpeak: 'kuh', label: '/k/' },
  l: { soundSpeak: 'lll', label: '/l/' },
  m: { soundSpeak: 'mmm', label: '/m/' },
  n: { soundSpeak: 'nnn', label: '/n/' },
  o: { soundSpeak: 'aw', label: 'short o' },
  p: { soundSpeak: 'puh', label: '/p/' },
  q: { soundSpeak: 'kwuh', label: '/kw/' },
  r: { soundSpeak: 'rrr', label: '/r/' },
  s: { soundSpeak: 'sss', label: '/s/' },
  t: { soundSpeak: 'tuh', label: '/t/' },
  u: { soundSpeak: 'uh', label: 'short u' },
  v: { soundSpeak: 'vvv', label: '/v/' },
  w: { soundSpeak: 'wuh', label: '/w/' },
  x: { soundSpeak: 'ks', label: '/ks/' },
  y: { soundSpeak: 'yuh', label: '/y/' },
  z: { soundSpeak: 'zzz', label: '/z/' },
};

const LONG_VOWELS: Record<string, { soundSpeak: string; label: string }> = {
  a: { soundSpeak: 'ay', label: 'long a' },
  e: { soundSpeak: 'eee', label: 'long e' },
  i: { soundSpeak: 'eye', label: 'long i' },
  o: { soundSpeak: 'oh', label: 'long o' },
  u: { soundSpeak: 'yoo', label: 'long u' },
};

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
const CONSONANTS = new Set('bcdfghjklmnpqrstvwxyz'.split(''));

export function normalizeWord(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9']/g, '');
}

/**
 * Segments an English word into early-reader phonics grapheme chunks
 * with speakable sound cues suitable for 4-5 year olds.
 */
export function segmentWordPhonics(rawWord: string): {
  chunks: PhonicsChunk[];
  isSightWord: boolean;
} {
  const clean = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) {
    return {
      chunks: [{ letters: rawWord, soundSpeak: rawWord, label: 'word' }],
      isSightWord: false,
    };
  }

  const isSightWord = SIGHT_WORDS.has(clean);

  // Very short sight words like "a", "I", "the", "to"
  if (clean.length === 1) {
    if (clean === 'a') {
      return {
        chunks: [{ letters: 'a', soundSpeak: 'uh', label: 'word a' }],
        isSightWord: true,
      };
    }
    if (clean === 'i') {
      return {
        chunks: [{ letters: 'I', soundSpeak: 'eye', label: 'word I' }],
        isSightWord: true,
      };
    }
  }

  // Detect magic silent-e pattern at word end (e.g., "cake", "make", "home", "bike", "time")
  const hasMagicE =
    clean.length >= 4 &&
    clean.endsWith('e') &&
    CONSONANTS.has(clean[clean.length - 2]) &&
    VOWELS.has(clean[clean.length - 3]) &&
    !VOWELS.has(clean[clean.length - 4] ?? 'b') &&
    !['have', 'love', 'give', 'live', 'come', 'some', 'done', 'gone', 'none', 'were', 'here', 'there', 'where'].includes(clean);

  const chunks: PhonicsChunk[] = [];
  let i = 0;

  while (i < clean.length) {
    // Handle magic-e penultimate vowel + consonant + silent e
    if (hasMagicE && i === clean.length - 3) {
      const v = clean[i];
      const c = clean[i + 1];
      const longV = LONG_VOWELS[v] ?? SINGLE_SOUNDS[v];
      const cSound = SINGLE_SOUNDS[c] ?? { soundSpeak: c, label: `/${c}/` };
      chunks.push({
        letters: v,
        soundSpeak: longV.soundSpeak,
        label: longV.label,
      });
      chunks.push({
        letters: `${c}e`,
        soundSpeak: cSound.soundSpeak,
        label: `${cSound.label} · silent e`,
      });
      break;
    }

    // Check 3-letter patterns
    if (i + 3 <= clean.length) {
      const tri = clean.slice(i, i + 3);
      if (TRIGRAPHS[tri]) {
        chunks.push({
          letters: tri,
          soundSpeak: TRIGRAPHS[tri].soundSpeak,
          label: TRIGRAPHS[tri].label,
        });
        i += 3;
        continue;
      }
    }

    // Check 2-letter digraphs / vowel teams / r-controlled
    if (i + 2 <= clean.length) {
      const di = clean.slice(i, i + 2);
      if (DIGRAPHS[di]) {
        chunks.push({
          letters: di,
          soundSpeak: DIGRAPHS[di].soundSpeak,
          label: DIGRAPHS[di].label,
        });
        i += 2;
        continue;
      }
      // Double consonant like "ll", "ss", "ff", "tt", "pp", "dd"
      if (di[0] === di[1] && CONSONANTS.has(di[0]) && SINGLE_SOUNDS[di[0]]) {
        chunks.push({
          letters: di,
          soundSpeak: SINGLE_SOUNDS[di[0]].soundSpeak,
          label: SINGLE_SOUNDS[di[0]].label,
        });
        i += 2;
        continue;
      }
    }

    const ch = clean[i];
    const next = clean[i + 1] ?? '';

    // Contextual y sounds
    if (ch === 'y') {
      if (i === clean.length - 1 && clean.length >= 2) {
        if (clean.length <= 3 && !clean.slice(0, i).split('').some((c) => VOWELS.has(c))) {
          chunks.push({ letters: 'y', soundSpeak: 'eye', label: 'long i' });
        } else {
          chunks.push({ letters: 'y', soundSpeak: 'eee', label: 'long e' });
        }
        i += 1;
        continue;
      }
    }

    // Soft c / g before e, i, y
    if (ch === 'c' && (next === 'e' || next === 'i' || next === 'y')) {
      chunks.push({ letters: 'c', soundSpeak: 'sss', label: 'soft /s/' });
      i += 1;
      continue;
    }
    if (ch === 'g' && (next === 'e' || next === 'i' || next === 'y') && clean !== 'get' && clean !== 'give' && clean !== 'girl') {
      chunks.push({ letters: 'g', soundSpeak: 'juh', label: 'soft /j/' });
      i += 1;
      continue;
    }

    // Open-syllable single vowel at end of short word ("go", "no", "so", "he", "she", "we", "me")
    if (VOWELS.has(ch) && i === clean.length - 1 && clean.length <= 3 && LONG_VOWELS[ch]) {
      chunks.push({
        letters: ch,
        soundSpeak: LONG_VOWELS[ch].soundSpeak,
        label: LONG_VOWELS[ch].label,
      });
      i += 1;
      continue;
    }

    const single = SINGLE_SOUNDS[ch] ?? { soundSpeak: ch, label: ch };
    chunks.push({
      letters: ch,
      soundSpeak: single.soundSpeak,
      label: single.label,
    });
    i += 1;
  }

  // Merge overly tiny silent trailing 'e' in sight words like "the"
  if (clean === 'the') {
    return {
      chunks: [
        { letters: 'th', soundSpeak: 'thuh', label: '/th/' },
        { letters: 'e', soundSpeak: 'uh', label: 'schwa' },
      ],
      isSightWord: true,
    };
  }

  return { chunks, isSightWord };
}

/**
 * Rebuilds WordToken[] from plain edited text, preserving existing bounding boxes when indices/words align.
 */
export function buildWordTokensFromText(
  text: string,
  previousWords?: WordToken[]
): WordToken[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const tokens: WordToken[] = [];
  let wordIndex = 0;

  lines.forEach((line, lineIdx) => {
    const rawParts = line.split(/\s+/).filter(Boolean);
    rawParts.forEach((part, partIdx) => {
      const normalized = normalizeWord(part);
      if (!normalized && !/[a-zA-Z0-9]/.test(part)) return;

      const fallbackBbox: BboxNorm = previousWords?.[wordIndex]?.bbox ?? {
        x0: Math.min(850, 80 + ((partIdx * 160) % 760)),
        y0: Math.min(880, 560 + lineIdx * 90),
        x1: Math.min(950, 210 + ((partIdx * 160) % 760)),
        y1: Math.min(960, 625 + lineIdx * 90),
      };

      const { chunks, isSightWord } = segmentWordPhonics(normalized || part);
      tokens.push({
        index: wordIndex,
        text: part,
        normalized: normalized || part.toLowerCase(),
        bbox: fallbackBbox,
        phonicsChunks: chunks,
        isSightWord,
        lineBreakAfter: partIdx === rawParts.length - 1,
      });
      wordIndex += 1;
    });
  });

  return tokens;
}
