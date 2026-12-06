import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Mic,
  MicOff,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { segmentWordPhonics, splitWordByPhonicsChunks } from '../services/phonicsEngine';
import {
  doesSpokenMatchTarget,
  isSpeechRecognitionSupported,
  isSupertonicCachedInBrowser,
  listAudioInputDevices,
  playCelebrationChime,
  playSoftTapTone,
  preloadSupertonicVoice,
  readWholePageAloud,
  speakPhonicsAndWord,
  speakSinglePhonicsChunk,
  speakSingleWordOnly,
  stopAllSpeech,
  subscribeTtsStatus,
  SUPERTONIC_VOICES,
  VoiceFollowAlongController,
  type AudioInputDeviceInfo,
  type SpeechSpeed,
  type TtsStatusSnapshot,
  type TtsVoiceOption,
} from '../services/speechEngine';
import type { Book, BookPage, WordToken } from '../types/book';

interface ReaderViewProps {
  book: Book;
  pages: BookPage[];
  onBack: () => void;
  onPageProgressChange: (bookId: string, pageIndex: number) => void;
}

interface StoryWordButtonProps {
  word: WordToken;
  isCurrent: boolean;
  isNext: boolean;
  isPast: boolean;
  isHelped: boolean;
  activeChunkIndex: number | null;
  onWordTap: (word: WordToken) => void;
}

const StoryWordButton = memo(function StoryWordButton({
  word,
  isCurrent,
  isNext,
  isPast,
  isHelped,
  activeChunkIndex,
  onWordTap,
}: StoryWordButtonProps) {
  return (
    <button
      type="button"
      onClick={() => onWordTap(word)}
      className={`relative font-story text-2xl sm:text-3xl lg:text-4xl font-semibold px-2.5 py-1.5 min-h-[48px] rounded-2xl transition-all duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#0284C7] ${
        isCurrent
          ? 'bg-amber-100 text-[#18243E] ring-2 ring-amber-600 scale-[1.04] shadow-sm'
          : isHelped
          ? 'bg-sky-100 text-[#18243E] ring-2 ring-[#0284C7]'
          : isNext
          ? 'text-[#18243E] border-b-2 border-dotted border-sky-500 hover:bg-[#F4F2EC]'
          : isPast
          ? 'text-[#3F4D68] hover:bg-[#F4F2EC]'
          : 'text-[#18243E] hover:bg-[#F4F2EC]'
      }`}
    >
      <span>
        {isHelped && activeChunkIndex !== null
          ? splitWordByPhonicsChunks(word.text, word.phonicsChunks).map((seg, sIdx) => {
              const isLit = seg.chunkIndex === activeChunkIndex;
              return (
                <span
                  key={sIdx}
                  className={`inline-block rounded-lg transition-colors duration-150 ${
                    isLit
                      ? 'bg-[#0284C7] text-white px-1 shadow-sm'
                      : seg.chunkIndex !== null
                      ? 'text-[#52607A]'
                      : ''
                  }`}
                >
                  {seg.text}
                </span>
              );
            })
          : word.text}
      </span>
      {isCurrent && (
        <span
          aria-hidden="true"
          className="block h-1 w-4/5 mx-auto mt-0.5 rounded-full bg-amber-600"
        />
      )}
    </button>
  );
});

export function ReaderView({
  book,
  pages,
  onBack,
  onPageProgressChange,
}: ReaderViewProps) {
  const [pageIndex, setPageIndex] = useState(() =>
    Math.max(0, Math.min(book.lastReadPageIndex, Math.max(0, pages.length - 1)))
  );
  const [wordIndex, setWordIndex] = useState(0);
  const [pageComplete, setPageComplete] = useState(false);
  const [viewMode, setViewMode] = useState<'storybook' | 'photo'>('storybook');
  const [speed, setSpeed] = useState<SpeechSpeed>('slow');

  // Voice follow-along state
  const [isListening, setIsListening] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [hearingVoice, setHearingVoice] = useState(false);
  const [heardTranscript, setHeardTranscript] = useState('');
  const [micMessage, setMicMessage] = useState<string | null>(null);
  const [hesitationCue, setHesitationCue] = useState(false);
  const [audioDevices, setAudioDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem('peekabook_mic_id') || '';
    } catch {
      return '';
    }
  });
  const [activeDeviceLabel, setActiveDeviceLabel] = useState<string>('');
  const [modelProgress, setModelProgress] = useState<number | null>(null);

  // Phonics helper & full-page narration state
  const [helperWordIndex, setHelperWordIndex] = useState<number | null>(null);
  const [activeChunkIndex, setActiveChunkIndex] = useState<number | null>(null);
  const [isSpeakingWholeWord, setIsSpeakingWholeWord] = useState(false);
  const [isReadingPageAloud, setIsReadingPageAloud] = useState(false);
  const [voiceOption, setVoiceOption] = useState<TtsVoiceOption>(() => {
    try {
      const saved = localStorage.getItem('peekabook_tts_voice');
      if (saved === 'device' || (saved && /^(F[1-3]|M[1-3])$/.test(saved))) {
        return saved as TtsVoiceOption;
      }
    } catch {
      // Ignore storage errors
    }
    return 'F1';
  });
  const [ttsStatus, setTtsStatus] = useState<TtsStatusSnapshot>({
    state: 'idle',
    progress: null,
  });

  const currentPage = pages[pageIndex];
  const words = useMemo(() => {
    const rawWords = currentPage?.words ?? [];
    return rawWords.map((w) => {
      const { chunks, isSightWord } = segmentWordPhonics(w.normalized || w.text);
      return { ...w, phonicsChunks: chunks, isSightWord };
    });
  }, [currentPage]);

  const trackerRef = useRef<VoiceFollowAlongController | null>(null);
  const wordIndexRef = useRef(wordIndex);
  const wordsRef = useRef(words);
  const pageCompleteRef = useRef(pageComplete);
  const hesitationTimerRef = useRef<number | null>(null);
  const hearingHoldTimerRef = useRef<number | null>(null);
  const lastSavedPageRef = useRef(
    Math.max(0, Math.min(book.lastReadPageIndex, Math.max(0, pages.length - 1)))
  );

  wordIndexRef.current = wordIndex;
  wordsRef.current = words;
  pageCompleteRef.current = pageComplete;

  const speechSupported = useMemo(() => isSpeechRecognitionSupported(), []);

  const resetHesitationTimer = useCallback((listeningActive: boolean) => {
    if (hesitationTimerRef.current !== null) {
      window.clearTimeout(hesitationTimerRef.current);
      hesitationTimerRef.current = null;
    }
    setHesitationCue(false);
    if (listeningActive && !pageCompleteRef.current && wordsRef.current.length > 0) {
      hesitationTimerRef.current = window.setTimeout(() => {
        setHesitationCue(true);
        setHelperWordIndex(wordIndexRef.current);
      }, 4500);
    }
  }, []);

  useEffect(() => {
    if (lastSavedPageRef.current === pageIndex) return;
    lastSavedPageRef.current = pageIndex;
    onPageProgressChange(book.id, pageIndex);
  }, [book.id, pageIndex, onPageProgressChange]);

  useEffect(() => {
    const refreshDevices = () => {
      void listAudioInputDevices().then((devs) => setAudioDevices(devs));
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);

    const unsubscribeTts = subscribeTtsStatus((snap) => {
      setTtsStatus(snap);
    });

    if (voiceOption !== 'device') {
      void isSupertonicCachedInBrowser().then((cached) => {
        if (cached) {
          preloadSupertonicVoice(voiceOption);
        }
      });
    }

    return () => {
      unsubscribeTts();
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
      stopAllSpeech();
      trackerRef.current?.stop();
      if (hesitationTimerRef.current !== null) {
        window.clearTimeout(hesitationTimerRef.current);
      }
      if (hearingHoldTimerRef.current !== null) {
        window.clearTimeout(hearingHoldTimerRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const advanceToWord = useCallback(
    (nextIdx: number) => {
      const total = wordsRef.current.length;
      if (total === 0) return;
      if (nextIdx >= total) {
        setWordIndex(total - 1);
        setPageComplete(true);
        setHesitationCue(false);
        playCelebrationChime();
        return;
      }
      setPageComplete(false);
      setWordIndex(nextIdx);
      resetHesitationTimer(isListening);
    },
    [isListening, resetHesitationTimer]
  );

  const goToPage = (targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= pages.length) return;
    stopAllSpeech();
    setIsReadingPageAloud(false);
    setHelperWordIndex(null);
    setActiveChunkIndex(null);
    setIsSpeakingWholeWord(false);
    setPageComplete(false);
    setHesitationCue(false);
    setWordIndex(0);
    setPageIndex(targetIdx);
  };

  const stopListening = useCallback(() => {
    trackerRef.current?.stop();
    setIsListening(false);
    setMicLevel(0);
    setHearingVoice(false);
    setModelProgress(null);
    setHesitationCue(false);
    if (hesitationTimerRef.current !== null) {
      window.clearTimeout(hesitationTimerRef.current);
      hesitationTimerRef.current = null;
    }
    if (hearingHoldTimerRef.current !== null) {
      window.clearTimeout(hearingHoldTimerRef.current);
      hearingHoldTimerRef.current = null;
    }
  }, []);

  const startListeningWithDevice = useCallback(
    async (deviceIdToUse?: string) => {
      stopAllSpeech();
      setIsReadingPageAloud(false);
      setMicMessage(null);
      setHeardTranscript('');
      setModelProgress(null);

      if (!trackerRef.current) {
        trackerRef.current = new VoiceFollowAlongController();
      }

      await trackerRef.current.start({
        deviceId: deviceIdToUse,
        onDeviceInfo: ({ activeLabel, activeDeviceId, devices }) => {
          setActiveDeviceLabel(activeLabel);
          setAudioDevices(devices);
          if (!deviceIdToUse && activeDeviceId) {
            setSelectedDeviceId(activeDeviceId);
          }
        },
        onModelProgress: (pct) => {
          setModelProgress(pct);
          if (pct === null) {
            resetHesitationTimer(true);
          }
        },
        onLevel: (lvl) => {
          setMicLevel(lvl);
          if (lvl > 0.04) {
            setHearingVoice(true);
            if (hearingHoldTimerRef.current !== null) {
              window.clearTimeout(hearingHoldTimerRef.current);
            }
            hearingHoldTimerRef.current = window.setTimeout(() => {
              setHearingVoice(false);
            }, 650);
          }
        },
        onHeardTranscript: (phrase) => {
          setHeardTranscript(phrase);
        },
        onStatus: (status, msg) => {
          if (status === 'listening') {
            setIsListening(true);
          } else {
            setIsListening(false);
            setHearingVoice(false);
            setModelProgress(null);
            setMicMessage(msg ?? 'Voice listening stopped.');
          }
        },
        tryMatchToken: (spoken) => {
          const currentWords = wordsRef.current;
          if (currentWords.length === 0 || pageCompleteRef.current) return false;

          const curIdx = wordIndexRef.current;
          for (let offset = 0; offset <= 2; offset++) {
            const candidateIdx = curIdx + offset;
            if (candidateIdx >= currentWords.length) break;
            if (doesSpokenMatchTarget(spoken, currentWords[candidateIdx].normalized)) {
              const nextIdx = candidateIdx + 1;
              setHelperWordIndex(null);
              setActiveChunkIndex(null);

              if (nextIdx >= currentWords.length) {
                wordIndexRef.current = currentWords.length - 1;
                pageCompleteRef.current = true;
                setWordIndex(currentWords.length - 1);
                setPageComplete(true);
                setHesitationCue(false);
                playCelebrationChime();
              } else {
                wordIndexRef.current = nextIdx;
                pageCompleteRef.current = false;
                setWordIndex(nextIdx);
                setPageComplete(false);
                resetHesitationTimer(true);
              }
              return true;
            }
          }
          return false;
        },
      });
    },
    [resetHesitationTimer]
  );

  const toggleListening = async () => {
    if (isListening) {
      stopListening();
      return;
    }
    await startListeningWithDevice(selectedDeviceId || undefined);
  };

  const handleSelectMicDevice = async (newDeviceId: string) => {
    setSelectedDeviceId(newDeviceId);
    try {
      localStorage.setItem('peekabook_mic_id', newDeviceId);
    } catch {
      // Ignore storage failures
    }
    if (isListening) {
      await startListeningWithDevice(newDeviceId);
    }
  };

  const handleSelectVoiceOption = (nextVoice: TtsVoiceOption) => {
    stopAllSpeech();
    setIsReadingPageAloud(false);
    setActiveChunkIndex(null);
    setIsSpeakingWholeWord(false);
    setVoiceOption(nextVoice);
    try {
      localStorage.setItem('peekabook_tts_voice', nextVoice);
    } catch {
      // Ignore storage errors
    }
    if (nextVoice !== 'device') {
      preloadSupertonicVoice(nextVoice);
    }
  };

  const handleWordTap = useCallback(
    (word: WordToken) => {
      playSoftTapTone();
      setIsReadingPageAloud(false);
      setWordIndex(word.index);
      setPageComplete(false);
      setHelperWordIndex(word.index);
      setActiveChunkIndex(null);
      setIsSpeakingWholeWord(false);
      setHesitationCue(false);
      resetHesitationTimer(isListening);

      void speakPhonicsAndWord(word, {
        speed,
        voiceOption,
        onChunkActive: (chunkIdx) => setActiveChunkIndex(chunkIdx),
        onWholeWordActive: (active) => setIsSpeakingWholeWord(active),
        onDone: () => {
          setActiveChunkIndex(null);
          setIsSpeakingWholeWord(false);
        },
      });
    },
    [isListening, resetHesitationTimer, speed, voiceOption]
  );

  const handleToggleReadAloud = () => {
    if (isReadingPageAloud) {
      stopAllSpeech();
      setIsReadingPageAloud(false);
      return;
    }
    if (words.length === 0) return;

    if (isListening) stopListening();
    setHelperWordIndex(null);
    setActiveChunkIndex(null);
    setIsSpeakingWholeWord(false);
    setPageComplete(false);
    setIsReadingPageAloud(true);

    const startFrom = pageComplete ? 0 : wordIndex;
    void readWholePageAloud(words, startFrom, {
      speed,
      voiceOption,
      onWordIndex: (idx) => setWordIndex(idx),
      onDone: () => {
        setIsReadingPageAloud(false);
        setPageComplete(true);
        playCelebrationChime();
      },
    });
  };

  const helperWord =
    helperWordIndex !== null && words[helperWordIndex] ? words[helperWordIndex] : null;

  // Group words into visual lines for Storybook view
  const wordLines = useMemo(() => {
    const lines: WordToken[][] = [];
    let currentLine: WordToken[] = [];
    for (const w of words) {
      currentLine.push(w);
      if (w.lineBreakAfter) {
        lines.push(currentLine);
        currentLine = [];
      }
    }
    if (currentLine.length > 0) lines.push(currentLine);
    return lines;
  }, [words]);

  if (!currentPage) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center space-y-4">
        <p className="font-story text-xl font-bold">This book has no pages yet.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-5 py-3 min-h-[48px] rounded-xl bg-[#18243E] text-white font-semibold cursor-pointer"
        >
          Back to Bookshelf
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#FBFBF8] text-[#18243E]">
      {/* Compact Sticky Header (under 56px to respect 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 border-b border-[#E5E2DC] bg-white/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              stopAllSpeech();
              stopListening();
              onBack();
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-2 text-sm font-semibold text-[#18243E] hover:text-[#0284C7] cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
            <span className="hidden sm:inline">Shelf</span>
          </button>

          <div className="text-center min-w-0">
            <p className="font-story text-sm sm:text-base font-bold truncate">
              {book.title}
            </p>
            <p className="text-[11px] text-[#52607A] tabular-nums">
              Page {pageIndex + 1} of {pages.length}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center p-0.5 rounded-xl bg-[#F2EFE8] border border-[#E5E2DC]">
              <button
                type="button"
                onClick={() => setViewMode('storybook')}
                className={`px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'storybook'
                    ? 'bg-white text-[#18243E] shadow-sm'
                    : 'text-[#52607A]'
                }`}
              >
                Story
              </button>
              <button
                type="button"
                onClick={() => setViewMode('photo')}
                className={`px-2.5 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'photo'
                    ? 'bg-white text-[#18243E] shadow-sm'
                    : 'text-[#52607A]'
                }`}
              >
                Photo
              </button>
            </div>

            <label className="hidden md:inline-flex items-center">
              <span className="sr-only">Reading voice</span>
              <select
                value={voiceOption}
                onChange={(e) => handleSelectVoiceOption(e.target.value as TtsVoiceOption)}
                aria-label="Reading voice"
                className="max-w-[165px] truncate px-2.5 py-1.5 min-h-[38px] rounded-xl border border-[#E5E2DC] bg-white text-xs font-semibold text-[#18243E] focus:outline-none focus:border-[#0284C7] cursor-pointer"
              >
                {SUPERTONIC_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
                <option value="device">Device Voice (Instant)</option>
              </select>
            </label>

            <button
              type="button"
              onClick={() => setSpeed((s) => (s === 'slow' ? 'normal' : 'slow'))}
              title="Toggle pronunciation speed"
              className="hidden sm:inline-flex items-center px-3 py-1.5 min-h-[38px] rounded-xl border border-[#E5E2DC] bg-white text-xs font-semibold text-[#52607A] hover:text-[#18243E] cursor-pointer whitespace-nowrap"
            >
              {speed === 'slow' ? 'Speed: Gentle' : 'Speed: Normal'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Reading Stage */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 pt-5 pb-28 flex flex-col justify-center gap-5">
        {/* Supertonic On-Device Neural Voice Loading Indicator */}
        {voiceOption !== 'device' && ttsStatus.state === 'loading' && (
          <section
            aria-label="Loading natural voice"
            className="rounded-2xl bg-white border border-[#E5E2DC] px-4 py-3 shadow-sm flex flex-col gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-[#18243E]">
                  Preparing Supertonic natural voice
                  {typeof ttsStatus.progress === 'number' ? `... ${ttsStatus.progress}%` : '...'}
                </p>
                <p className="text-xs text-[#52607A]">
                  First-time download, saved locally on this device for offline reading
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSelectVoiceOption('device')}
                className="px-3 py-1.5 min-h-[36px] rounded-xl border border-[#E5E2DC] bg-[#FBFBF8] text-xs font-semibold text-[#18243E] hover:bg-[#F2EFE8] cursor-pointer whitespace-nowrap"
              >
                Use Instant Device Voice
              </button>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[#EFECE5] overflow-hidden">
              <div
                className="h-full bg-[#0284C7] transition-all duration-200"
                style={{ width: `${Math.max(4, ttsStatus.progress ?? 4)}%` }}
              />
            </div>
          </section>
        )}
        {/* Live Voice Feedback & Microphone Selector Panel */}
        {isListening && (
          <section
            aria-label="Microphone status"
            className="rounded-2xl bg-white border border-[#E5E2DC] px-4 py-3 shadow-sm flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {/* 5-bar real-time voice level meter */}
                <div
                  className={`flex items-end gap-1 h-6 px-2.5 py-1 rounded-xl border transition-colors ${
                    hearingVoice
                      ? 'bg-amber-100 border-amber-400'
                      : 'bg-[#FBFBF8] border-[#E5E2DC]'
                  }`}
                  aria-hidden="true"
                >
                  {[0.35, 0.7, 1, 0.75, 0.45].map((scale, idx) => (
                    <span
                      key={idx}
                      className={`w-1 rounded-full transition-all duration-75 ${
                        hearingVoice ? 'bg-amber-600' : 'bg-[#9AA3B5]'
                      }`}
                      style={{
                        height: `${Math.max(4, Math.min(16, 4 + micLevel * 14 * scale))}px`,
                      }}
                    />
                  ))}
                </div>

                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#18243E]">
                    {modelProgress !== null
                      ? `Loading on-device voice model... ${modelProgress}%`
                      : hearingVoice
                      ? 'Hearing your voice'
                      : 'Listening — read aloud when ready'}
                  </p>
                  <p className="text-xs text-[#52607A] truncate">
                    {modelProgress !== null
                      ? 'First-time setup, cached locally on this device'
                      : heardTranscript
                      ? `Heard: "${heardTranscript}"`
                      : 'On-device Whisper ready · words heard appear here'}
                  </p>
                </div>
              </div>

              {/* Active Microphone Display & Selector */}
              <div className="flex items-center gap-2 text-xs text-[#52607A] max-w-full">
                <Mic className="w-3.5 h-3.5 shrink-0 text-[#0284C7]" />
                {audioDevices.length > 1 ? (
                  <label className="flex items-center gap-1.5 min-w-0">
                    <span className="sr-only">Select microphone</span>
                    <select
                      value={selectedDeviceId}
                      onChange={(e) => void handleSelectMicDevice(e.target.value)}
                      className="max-w-[210px] truncate px-2.5 py-1.5 min-h-[36px] rounded-xl border border-[#E5E2DC] bg-[#FBFBF8] text-xs font-medium text-[#18243E] focus:outline-none focus:border-[#0284C7] cursor-pointer"
                    >
                      {audioDevices.map((dev) => (
                        <option key={dev.deviceId} value={dev.deviceId}>
                          {dev.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="truncate max-w-[220px]">
                    {activeDeviceLabel || 'Default Microphone'}
                  </span>
                )}
              </div>
            </div>

            {modelProgress !== null && (
              <div className="w-full h-1.5 rounded-full bg-[#EFECE5] overflow-hidden">
                <div
                  className="h-full bg-[#0284C7] transition-all duration-200"
                  style={{ width: `${Math.max(4, modelProgress)}%` }}
                />
              </div>
            )}
          </section>
        )}

        {micMessage && (
          <div className="rounded-2xl bg-sky-50 border border-sky-200 px-4 py-3 text-sm text-[#18243E] flex items-center justify-between gap-3">
            <span>{micMessage}</span>
            <button
              type="button"
              onClick={() => setMicMessage(null)}
              aria-label="Dismiss notice"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-sky-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {viewMode === 'storybook' ? (
          <div
            className={`grid grid-cols-1 ${
              currentPage.illustrationDataUrl ? 'lg:grid-cols-12' : ''
            } gap-6 lg:gap-10 items-center`}
          >
            {currentPage.illustrationDataUrl && (
              <div className="lg:col-span-6">
                <div className="rounded-3xl bg-white border border-[#E5E2DC] p-3 sm:p-4 shadow-sm">
                  <div className="rounded-2xl overflow-hidden bg-[#F3EFE6]">
                    <img
                      src={currentPage.illustrationDataUrl}
                      alt={`Illustration for page ${pageIndex + 1} of ${book.title}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-auto max-h-[42vh] lg:max-h-[58vh] object-contain mx-auto"
                    />
                  </div>
                </div>
              </div>
            )}

            <div
              className={`${
                currentPage.illustrationDataUrl
                  ? 'lg:col-span-6'
                  : 'max-w-3xl mx-auto w-full'
              } space-y-6`}
            >
              <div className="rounded-3xl bg-white border border-[#E5E2DC] p-5 sm:p-8 shadow-sm space-y-5">
                {words.length === 0 ? (
                  <p className="text-base text-[#52607A] text-center py-6">
                    No words were found on this page.
                  </p>
                ) : (
                  <div className="space-y-4">
                    {wordLines.map((line, lineIdx) => (
                      <div
                        key={lineIdx}
                        className="flex flex-wrap items-baseline gap-x-2.5 sm:gap-x-3.5 gap-y-3"
                      >
                        {line.map((w) => {
                          const isCurrent = !pageComplete && w.index === wordIndex;
                          const isNext = !pageComplete && w.index === wordIndex + 1;
                          const isPast = pageComplete || w.index < wordIndex;
                          const isHelped = helperWordIndex === w.index;

                          return (
                            <StoryWordButton
                              key={w.index}
                              word={w}
                              isCurrent={isCurrent}
                              isNext={isNext}
                              isPast={isPast}
                              isHelped={isHelped}
                              activeChunkIndex={isHelped ? activeChunkIndex : null}
                              onWordTap={handleWordTap}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}

                {/* Subtle instructions + mobile voice/speed/Next Word controls */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2.5">
                  <p className="text-xs text-[#52607A]">
                    Tap any word to hear its phonics sounds, or tap Listen to Me to read aloud.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 md:hidden w-full sm:w-auto justify-between sm:justify-end">
                    <select
                      value={voiceOption}
                      onChange={(e) => handleSelectVoiceOption(e.target.value as TtsVoiceOption)}
                      aria-label="Reading voice"
                      className="max-w-[165px] truncate px-2.5 py-1.5 min-h-[40px] rounded-xl border border-[#E5E2DC] bg-[#FBFBF8] text-xs font-semibold text-[#18243E] cursor-pointer"
                    >
                      {SUPERTONIC_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                      <option value="device">Device Voice (Instant)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => advanceToWord(pageComplete ? words.length : wordIndex + 1)}
                      className="sm:hidden inline-flex items-center gap-1 min-h-[40px] px-3 py-1.5 rounded-xl border border-[#E5E2DC] bg-[#FBFBF8] text-xs font-semibold text-[#18243E] cursor-pointer"
                    >
                      <span>Next Word</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Page Photo Spotlight View */
          <div className="max-w-3xl mx-auto w-full space-y-3">
            <div className="relative rounded-3xl overflow-hidden bg-white border border-[#E5E2DC] shadow-sm">
              <img
                src={currentPage.photoDataUrl}
                alt={`Full scanned page ${pageIndex + 1} of ${book.title}`}
                className="w-full h-auto block select-none"
              />
              {words.map((w) => {
                const isCurrent = !pageComplete && w.index === wordIndex;
                const isNext = !pageComplete && w.index === wordIndex + 1;
                const isHelped = helperWordIndex === w.index;

                return (
                  <button
                    key={w.index}
                    type="button"
                    aria-label={`Word: ${w.text}`}
                    onClick={() => handleWordTap(w)}
                    style={{
                      left: `${w.bbox.x0 / 10}%`,
                      top: `${w.bbox.y0 / 10}%`,
                      width: `${Math.max(3, (w.bbox.x1 - w.bbox.x0) / 10)}%`,
                      height: `${Math.max(3, (w.bbox.y1 - w.bbox.y0) / 10)}%`,
                    }}
                    className={`absolute rounded-lg transition-all cursor-pointer ${
                      isCurrent
                        ? 'bg-amber-300/45 ring-2 ring-amber-600 shadow-sm'
                        : isHelped
                        ? 'bg-sky-300/40 ring-2 ring-[#0284C7]'
                        : isNext
                        ? 'bg-sky-200/20 border-b-2 border-dashed border-sky-600'
                        : 'hover:bg-amber-200/25'
                    }`}
                  />
                );
              })}
            </div>
            <p className="text-xs text-center text-[#52607A]">
              Tap any highlighted word directly on the page photo to sound it out.
            </p>
          </div>
        )}

        {/* Stuck-Word Phonics Helper Panel */}
        {helperWord && (() => {
          const cleanHelperDisplay =
            helperWord.text.replace(/[^a-zA-Z0-9'-]/g, '') || helperWord.text;
          const helperSegments = splitWordByPhonicsChunks(
            cleanHelperDisplay,
            helperWord.phonicsChunks
          );

          return (
            <section
              aria-label="Phonics word helper"
              className="max-w-2xl w-full mx-auto rounded-3xl bg-white border border-[#0284C7]/40 p-5 sm:p-6 shadow-sm space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-[#0284C7]">
                    {hesitationCue
                      ? 'Take your time — let’s hear the word and sound it out'
                      : isSpeakingWholeWord
                      ? 'Whole word'
                      : activeChunkIndex !== null
                      ? `Sounding out: ${helperWord.phonicsChunks[activeChunkIndex]?.label ?? ''}`
                      : helperWord.isSightWord
                      ? 'Sight word helper'
                      : 'Word & phonics helper'}
                  </p>
                  <h2
                    className={`font-story text-3xl sm:text-4xl font-bold mt-1 inline-flex items-baseline flex-wrap rounded-2xl transition-colors duration-150 ${
                      isSpeakingWholeWord && activeChunkIndex === null
                        ? 'bg-amber-100 text-[#18243E] px-2.5 py-0.5 ring-2 ring-amber-400'
                        : 'text-[#18243E]'
                    }`}
                  >
                    {helperSegments.map((seg, sIdx) => {
                      const isLit = activeChunkIndex !== null && seg.chunkIndex === activeChunkIndex;
                      return (
                        <span
                          key={sIdx}
                          className={`inline-block rounded-xl transition-all duration-150 ${
                            isLit
                              ? 'bg-[#0284C7] text-white px-1.5 py-0.5 mx-0.5 shadow-sm scale-[1.06]'
                              : activeChunkIndex !== null
                              ? 'text-[#52607A]/70'
                              : 'text-[#18243E]'
                          }`}
                        >
                          {seg.text}
                        </span>
                      );
                    })}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    stopAllSpeech();
                    setHelperWordIndex(null);
                    setActiveChunkIndex(null);
                    setIsSpeakingWholeWord(false);
                  }}
                  aria-label="Close phonics helper"
                  className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-[#F4F2EC] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-5 h-5 text-[#52607A]" />
                </button>
              </div>

              {/* Interactive Phonics Tiles */}
              <div className="flex flex-wrap items-center gap-3">
                {helperWord.phonicsChunks.map((chunk, cIdx) => {
                  const isChunkLit = activeChunkIndex === cIdx;
                  return (
                    <button
                      key={`${chunk.letters}-${cIdx}`}
                      type="button"
                      onClick={() => {
                        setIsSpeakingWholeWord(false);
                        setActiveChunkIndex(cIdx);
                        void speakSinglePhonicsChunk(chunk, speed, voiceOption).then(() => {
                          setActiveChunkIndex((cur) => (cur === cIdx ? null : cur));
                        });
                      }}
                      className={`min-w-[60px] min-h-[64px] px-4 py-2.5 rounded-2xl border flex flex-col items-center justify-center transition-all cursor-pointer ${
                        isChunkLit
                          ? 'bg-sky-100 border-[#0284C7] ring-2 ring-[#0284C7] scale-[1.06]'
                          : 'bg-[#FBFBF8] border-[#E5E2DC] hover:bg-sky-50'
                      }`}
                    >
                      <span className="font-story text-2xl font-bold text-[#18243E]">
                        {chunk.letters}
                      </span>
                      <span className="text-[11px] font-medium text-[#52607A] mt-0.5">
                        {chunk.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setActiveChunkIndex(null);
                    setIsSpeakingWholeWord(false);
                    void speakPhonicsAndWord(helperWord, {
                      speed,
                      voiceOption,
                      onChunkActive: (cIdx) => setActiveChunkIndex(cIdx),
                      onWholeWordActive: (active) => setIsSpeakingWholeWord(active),
                      onDone: () => {
                        setActiveChunkIndex(null);
                        setIsSpeakingWholeWord(false);
                      },
                    });
                  }}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#0284C7] text-white text-sm font-semibold hover:bg-[#0369A1] cursor-pointer whitespace-nowrap"
                >
                  <Volume2 className="w-4 h-4" />
                  <span>Hear &amp; Sound Out</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveChunkIndex(null);
                    setIsSpeakingWholeWord(true);
                    void speakSingleWordOnly(helperWord, speed, voiceOption).then(() => {
                      setIsSpeakingWholeWord(false);
                    });
                  }}
                  className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl border border-[#E5E2DC] bg-white text-sm font-semibold text-[#18243E] hover:bg-[#F4F2EC] cursor-pointer whitespace-nowrap"
                >
                  <span>Say Whole Word</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setHelperWordIndex(null);
                    setActiveChunkIndex(null);
                    setIsSpeakingWholeWord(false);
                    advanceToWord(helperWord.index + 1);
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-[#18243E] text-sm font-semibold hover:bg-amber-400 cursor-pointer ml-auto whitespace-nowrap"
                >
                  <span>I Got It!</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </section>
          );
        })()}

        {/* Page Complete Celebration Banner */}
        {pageComplete && (
          <section className="max-w-2xl w-full mx-auto rounded-3xl bg-emerald-50 border border-emerald-300 p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#059669] text-white flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-story text-lg font-bold text-[#18243E]">
                  Great reading! Page {pageIndex + 1} complete.
                </h3>
                <p className="text-sm text-[#385449]">
                  {pageIndex < pages.length - 1
                    ? `Ready for Page ${pageIndex + 2}?`
                    : 'You finished the whole book!'}
                </p>
              </div>
            </div>

            {pageIndex < pages.length - 1 ? (
              <button
                type="button"
                onClick={() => goToPage(pageIndex + 1)}
                className="min-h-[48px] px-5 py-3 rounded-2xl bg-[#059669] text-white font-semibold text-sm hover:bg-[#047857] cursor-pointer whitespace-nowrap"
              >
                Turn to Page {pageIndex + 2}
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => goToPage(0)}
                  className="min-h-[48px] px-4 py-3 rounded-2xl bg-white border border-emerald-300 text-[#18243E] font-semibold text-sm cursor-pointer whitespace-nowrap"
                >
                  Read Again
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopAllSpeech();
                    stopListening();
                    onBack();
                  }}
                  className="min-h-[48px] px-4 py-3 rounded-2xl bg-[#059669] text-white font-semibold text-sm cursor-pointer whitespace-nowrap"
                >
                  Back to Shelf
                </button>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Bottom Thumb-Zone Control Bar (compact, <= 72px height) */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 border-t border-[#E5E2DC] bg-white/95 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-3 sm:px-6 h-[68px] flex items-center justify-between gap-2 sm:gap-4">
          <button
            type="button"
            disabled={pageIndex === 0}
            onClick={() => goToPage(pageIndex - 1)}
            aria-label="Previous page"
            className="min-w-[48px] min-h-[48px] px-3 rounded-2xl border border-[#E5E2DC] bg-white text-[#18243E] disabled:opacity-35 flex items-center justify-center gap-1 text-sm font-semibold hover:bg-[#F4F2EC] cursor-pointer whitespace-nowrap"
          >
            <ChevronLeft className="w-5 h-5" />
            <span className="hidden sm:inline">Prev</span>
          </button>

          <div className="flex items-center gap-2 sm:gap-3">
            {/* Primary Voice Follow-Along Mic Button */}
            <button
              type="button"
              onClick={() => void toggleListening()}
              className={`min-h-[48px] px-4 sm:px-5 rounded-2xl font-semibold text-sm flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap ${
                isListening
                  ? 'bg-amber-500 text-[#18243E] ring-2 ring-amber-600'
                  : 'bg-[#18243E] text-white hover:bg-[#243458]'
              }`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              <span>
                {isListening
                  ? 'Listening'
                  : speechSupported
                  ? 'Listen to Me'
                  : 'Voice Guide'}
              </span>
              {isListening && (
                <span className="flex items-end gap-0.5 h-3.5" aria-hidden="true">
                  {[0.4, 0.9, 0.6].map((mult, idx) => (
                    <span
                      key={idx}
                      className="w-1 rounded-full bg-[#18243E] transition-transform duration-75"
                      style={{
                        height: `${Math.max(4, Math.min(14, 4 + micLevel * 12 * mult))}px`,
                      }}
                    />
                  ))}
                </span>
              )}
            </button>

            {/* Read Aloud Whole Page Button */}
            <button
              type="button"
              onClick={handleToggleReadAloud}
              className={`min-h-[48px] px-3.5 sm:px-4 rounded-2xl border font-semibold text-sm flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                isReadingPageAloud
                  ? 'bg-sky-100 border-[#0284C7] text-[#0369A1]'
                  : 'bg-white border-[#E5E2DC] text-[#18243E] hover:bg-[#F4F2EC]'
              }`}
            >
              {isReadingPageAloud ? (
                <>
                  <Square className="w-4 h-4 fill-current" />
                  <span>Stop</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-4 h-4 text-[#0284C7]" />
                  <span>Read Page</span>
                </>
              )}
            </button>

            {/* Quick Tap-Advance Word Control (reliable even without mic) */}
            <button
              type="button"
              onClick={() => advanceToWord(pageComplete ? words.length : wordIndex + 1)}
              aria-label="Next word"
              className="hidden sm:inline-flex min-h-[48px] px-3.5 rounded-2xl border border-[#E5E2DC] bg-[#FBFBF8] text-sm font-semibold text-[#18243E] hover:bg-[#F4F2EC] items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>Next Word</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            disabled={pageIndex >= pages.length - 1}
            onClick={() => goToPage(pageIndex + 1)}
            aria-label="Next page"
            className="min-w-[48px] min-h-[48px] px-3 rounded-2xl border border-[#E5E2DC] bg-white text-[#18243E] disabled:opacity-35 flex items-center justify-center gap-1 text-sm font-semibold hover:bg-[#F4F2EC] cursor-pointer whitespace-nowrap"
          >
            <span className="hidden sm:inline">Next</span>
            <ChevronRight className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div>
  );
}
