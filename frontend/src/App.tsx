import { FormEvent, useEffect, useMemo, useRef, useState } from "react";

import {
  AuthUser,
  createTranscription,
  deleteTranscription,
  getCurrentSession,
  getTranscription,
  getTranscriptionAudio,
  listTranscriptions,
  registerAccount,
  signIn,
  signOut,
  Transcription,
  updateTranscription,
} from "./api";
import { GeminiLiveTranscriber, TranscriptionMode } from "./geminiLive";

type Page =
  | { name: "studio" | "live" | "all" | "favorites" | "trash" | "profile" | "login" | "register" }
  | { name: "details"; id: number };
type RecordingState = "idle" | "connecting" | "recording" | "paused";
interface SpeechPreferences {
  language: string;
  mode: TranscriptionMode;
  customVocabulary: string;
}

const languageOptions = [
  { code: "auto", label: "Auto-detect · English, Hindi, Hinglish" },
  { code: "en-IN", label: "English (India)" },
  { code: "hi-IN", label: "Hindi · Hinglish" },
];
const navItems = [
  { name: "studio", label: "Studio", icon: "mic" },
  { name: "live", label: "Live Transcription", icon: "wave" },
  { name: "all", label: "All Transcriptions", icon: "file" },
  { name: "favorites", label: "My Favorites", icon: "star" },
  { name: "trash", label: "Trash", icon: "trash" },
] as const;

function routeFromPath(path: string): Page {
  if (path === "/login") return { name: "login" };
  if (path === "/register") return { name: "register" };
  if (path === "/live") return { name: "live" };
  if (path === "/transcriptions") return { name: "all" };
  if (path === "/favorites") return { name: "favorites" };
  if (path === "/trash") return { name: "trash" };
  if (path === "/profile") return { name: "profile" };
  const detail = path.match(/^\/transcriptions\/(\d+)$/);
  if (detail) return { name: "details", id: Number(detail[1]) };
  return { name: "studio" };
}

function routePath(page: Page) {
  if (page.name === "details") return `/transcriptions/${page.id}`;
  return {
    studio: "/",
    live: "/live",
    all: "/transcriptions",
    favorites: "/favorites",
    trash: "/trash",
    profile: "/profile",
    login: "/login",
    register: "/register",
  }[page.name];
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-4 0h8",
    wave: "M2 10v4m4-8v12m4-16v20m4-14v8m4-11v14m4-10v6",
    file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8m-8 4h8",
    star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z",
    trash: "M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v6m4-6v6",
    user: "M20 21a8 8 0 0 0-16 0m8-10a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z",
    search: "m20 20-4.3-4.3M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z",
    clock: "M12 8v4l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
    calendar: "M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Z",
    copy: "M8 8V4h12v12h-4M4 8h12v12H4Z",
    download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m4-5 5 5 5-5m-5 5V3",
    edit: "m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z",
    eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    plus: "M12 5v14m-7-7h14",
    check: "m5 12 4 4L19 6",
    play: "m8 5 12 7-12 7Z",
    pause: "M8 5v14m8-14v14",
    stop: "M6 6h12v12H6z",
    arrow: "M19 12H5m7 7-7-7 7-7",
    close: "m18 6-12 12M6 6l12 12",
    menu: "M4 6h16M4 12h16M4 18h16",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-10-10h20M12 2a15 15 0 0 1 0 20m0-20a15 15 0 0 0 0 20",
    info: "M12 16v-4m0-4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
  };
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name] ?? paths.file} />
    </svg>
  );
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function languageLabel(code: string) {
  if (code === "auto") return "Auto-detect";
  if (code === "hi-IN") return "Hindi · Hinglish";
  if (code === "en-IN") return "English (India)";
  return code;
}

function recordingLabel(state: RecordingState) {
  if (state === "recording") return "Recording";
  if (state === "connecting") return "Connecting";
  if (state === "paused") return "Paused";
  return "Ready";
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function countWords(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function favoriteStorageKey(userId: number) {
  return `vaani-favorites-${userId}`;
}

function speechPreferencesStorageKey(userId: number) {
  return `vaani-speech-preferences-${userId}`;
}

function isLanguageCode(value: unknown): value is string {
  return typeof value === "string" && languageOptions.some((option) => option.code === value);
}

function isTranscriptionMode(value: unknown): value is TranscriptionMode {
  return value === "VERBATIM" || value === "SMART";
}

function readSpeechPreferences(userId: number): SpeechPreferences {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(speechPreferencesStorageKey(userId)) ?? "null",
    );
    if (typeof saved !== "object" || saved === null) {
      return { language: "auto", mode: "VERBATIM", customVocabulary: "" };
    }

    const values = saved as Record<string, unknown>;
    return {
      language: isLanguageCode(values.language) ? values.language : "auto",
      mode: isTranscriptionMode(values.mode) ? values.mode : "VERBATIM",
      customVocabulary: typeof values.customVocabulary === "string"
        ? values.customVocabulary.slice(0, 500)
        : "",
    };
  } catch {
    return { language: "auto", mode: "VERBATIM", customVocabulary: "" };
  }
}

function readFavorites(userId: number) {
  try {
    const saved = JSON.parse(localStorage.getItem(favoriteStorageKey(userId)) ?? "[]") as unknown;
    return Array.isArray(saved)
      ? saved.filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
}

function titleFor(record: Transcription) {
  const firstLine = record.text.trim().split(/\n|[.!?]/)[0] || record.text.trim();
  return firstLine.length > 48 ? `${firstLine.slice(0, 48).trim()}…` : firstLine;
}

const MAX_RECORDING_AUDIO_BYTES = 24 * 1024 * 1024;

function pcmChunksToWav(chunks: ArrayBuffer[]) {
  const dataSize = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  if (!dataSize) return null;

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeText = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  writeText(0, "RIFF");
  view.setUint32(4, dataSize + 36, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataSize, true);
  return new Blob([header, ...chunks], { type: "audio/wav" });
}

function App() {
  const [page, setPage] = useState<Page>(() => routeFromPath(window.location.pathname));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [records, setRecords] = useState<Transcription[]>([]);
  const [favorites, setFavorites] = useState<number[]>([]);
  const [selectedRecord, setSelectedRecord] = useState<Transcription | null>(null);
  const [draft, setDraft] = useState("");
  const [language, setLanguage] = useState("auto");
  const [transcriptionMode, setTranscriptionMode] = useState<TranscriptionMode>("VERBATIM");
  const [customVocabulary, setCustomVocabulary] = useState("");
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [recordingAudio, setRecordingAudio] = useState<Blob | null>(null);
  const [recordingAudioError, setRecordingAudioError] = useState("");
  const [duration, setDuration] = useState(0);
  const [interim, setInterim] = useState("");
  const [search, setSearch] = useState("");
  const [languageFilter, setLanguageFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("all");
  const [sortOrder, setSortOrder] = useState("newest");
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [authError, setAuthError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [formName, setFormName] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formConfirmPassword, setFormConfirmPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const geminiSessionRef = useRef<GeminiLiveTranscriber | null>(null);
  const connectGenerationRef = useRef(0);
  const connectAbortControllerRef = useRef<AbortController | null>(null);
  const segmentStartedAtRef = useRef<number | null>(null);
  const elapsedBeforeSegmentRef = useRef(0);
  const recordingPcmChunksRef = useRef<ArrayBuffer[]>([]);
  const recordingPcmBytesRef = useRef(0);
  const recordingAudioRef = useRef<Blob | null>(null);
  const audioCaptureLimitReachedRef = useRef(false);

  const go = (nextPage: Page) => {
    const leavingAuth = (page.name === "login" || page.name === "register")
      && nextPage.name !== "login"
      && nextPage.name !== "register";
    window.history.pushState({}, "", routePath(nextPage));
    setPage(nextPage);
    setMobileNavOpen(false);
    setCurrentPage(1);
    setSelectedRows([]);
    setError("");
    setNotice("");
    if (leavingAuth) loadRecords();
  };
  const setRecording = setRecordingState;

  function captureAudioChunk(chunk: ArrayBuffer) {
    if (audioCaptureLimitReachedRef.current) return;
    if (recordingPcmBytesRef.current + chunk.byteLength + 44 > MAX_RECORDING_AUDIO_BYTES) {
      audioCaptureLimitReachedRef.current = true;
      setRecordingAudioError("This recording exceeded the 24 MB audio limit. Save the transcript text only or start a shorter recording.");
      return;
    }
    const copy = chunk.slice(0);
    recordingPcmChunksRef.current.push(copy);
    recordingPcmBytesRef.current += copy.byteLength;
  }

  function refreshRecordingAudio() {
    const audio = pcmChunksToWav(recordingPcmChunksRef.current);
    recordingAudioRef.current = audio;
    setRecordingAudio(audio);
  }

  function clearCapturedAudio() {
    recordingPcmChunksRef.current = [];
    recordingPcmBytesRef.current = 0;
    recordingAudioRef.current = null;
    audioCaptureLimitReachedRef.current = false;
    setRecordingAudio(null);
    setRecordingAudioError("");
  }

  async function loadRecords() {
    setLoading(true);
    try {
      const response = await listTranscriptions();
      setRecords(response.results);
      setError("");
    } catch (cause) {
      setError(`Could not load transcriptions: ${cause instanceof Error ? cause.message : "API unavailable"}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      setAuthChecking(true);
      try {
        const session = await getCurrentSession();
        if (!active) return;
        setUser(session.user);
        setFavorites(session.user ? readFavorites(session.user.id) : []);
        const nextPage = routeFromPath(window.location.pathname);
        const isAuthPage = nextPage.name === "login" || nextPage.name === "register";
        if (session.user && isAuthPage) {
          window.history.replaceState({}, "", "/");
          setPage({ name: "studio" });
          await loadRecords();
        } else if (!session.user && !isAuthPage) {
          window.history.replaceState({}, "", "/login");
          setPage({ name: "login" });
          setRecords([]);
          setLoading(false);
        } else {
          setPage(nextPage);
          if (session.user) await loadRecords();
          else setLoading(false);
        }
      } catch (cause) {
        if (!active) return;
        const nextPage = routeFromPath(window.location.pathname);
        if (nextPage.name !== "login" && nextPage.name !== "register") {
          window.history.replaceState({}, "", "/login");
          setPage({ name: "login" });
        }
        setAuthError(cause instanceof Error ? cause.message : "Could not verify your account session.");
        setLoading(false);
      } finally {
        if (active) setAuthChecking(false);
      }
    };

    const onPopState = () => { void restoreSession(); };
    void restoreSession();
    window.addEventListener("popstate", onPopState);
    return () => {
      active = false;
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setLanguage("auto");
      setTranscriptionMode("VERBATIM");
      setCustomVocabulary("");
      return;
    }

    const preferences = readSpeechPreferences(user.id);
    setLanguage(preferences.language);
    setTranscriptionMode(preferences.mode);
    setCustomVocabulary(preferences.customVocabulary);
  }, [user?.id]);

  useEffect(() => () => {
    connectGenerationRef.current += 1;
    connectAbortControllerRef.current?.abort();
    void geminiSessionRef.current?.dispose();
  }, []);

  function updateSpeechPreferences(update: Partial<SpeechPreferences>) {
    const next = {
      language,
      mode: transcriptionMode,
      customVocabulary,
      ...update,
    };
    setLanguage(next.language);
    setTranscriptionMode(next.mode);
    setCustomVocabulary(next.customVocabulary);

    if (user) {
      try {
        localStorage.setItem(speechPreferencesStorageKey(user.id), JSON.stringify(next));
      } catch {
        setError("Could not save speech settings in this browser.");
      }
    }
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthError("");
    const isRegister = page.name === "register";
    if (isRegister && !formName.trim()) {
      setAuthError("Enter your full name.");
      return;
    }
    if (isRegister && formPassword !== formConfirmPassword) {
      setAuthError("Passwords do not match.");
      return;
    }

    setAuthBusy(true);
    try {
      const response = isRegister
        ? await registerAccount({
          full_name: formName.trim(),
          email: formEmail.trim(),
          password: formPassword,
        })
        : await signIn({
          email: formEmail.trim(),
          password: formPassword,
          remember_me: rememberMe,
        });
      setUser(response.user);
      setFavorites(readFavorites(response.user.id));
      setFormPassword("");
      setFormConfirmPassword("");
      go({ name: "studio" });
      setNotice(isRegister ? "Your account is ready. Welcome to Vaani." : "You are signed in.");
    } catch (cause) {
      setAuthError(cause instanceof Error ? cause.message : "Could not complete your account request.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    setAuthBusy(true);
    setAuthError("");
    try {
      await stopRecording();
      await signOut();
      setUser(null);
      setRecords([]);
      setFavorites([]);
      setSelectedRecord(null);
      setDraft("");
      setInterim("");
      setDuration(0);
      clearCapturedAudio();
      elapsedBeforeSegmentRef.current = 0;
      segmentStartedAtRef.current = null;
      setSearch("");
      window.history.replaceState({}, "", "/login");
      setPage({ name: "login" });
    } catch (cause) {
      setAuthError(cause instanceof Error ? cause.message : "Could not sign out.");
    } finally {
      setAuthBusy(false);
    }
  }

  useEffect(() => {
    if (page.name !== "details") {
      setSelectedRecord(null);
      return;
    }
    const fromList = records.find((item) => item.id === page.id);
    if (fromList) {
      setSelectedRecord(fromList);
      setDraft(fromList.text);
      setLanguage(fromList.language);
      setDuration(fromList.duration_seconds);
    } else {
      getTranscription(page.id).then((record) => {
        setSelectedRecord(record);
        setDraft(record.text);
        setLanguage(record.language);
        setDuration(record.duration_seconds);
      }).catch((cause) => setError(cause instanceof Error ? cause.message : "Could not load transcription."));
    }
  }, [page, records]);

  useEffect(() => {
    if (recordingState !== "recording") return;
    const timer = window.setInterval(() => {
      if (segmentStartedAtRef.current !== null) {
        setDuration(elapsedBeforeSegmentRef.current + Math.floor((Date.now() - segmentStartedAtRef.current) / 1000));
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [recordingState]);

  useEffect(() => {
    if (
      recordingState !== "recording"
      || segmentStartedAtRef.current === null
      || Date.now() - segmentStartedAtRef.current < 600_000
    ) return;
    setNotice("Gemini Live sessions are limited to 10 minutes. Start a new transcript to continue.");
    void stopRecording();
  }, [recordingState, duration]);

  const filteredRecords = useMemo(() => {
    const now = Date.now();
    const query = search.trim().toLocaleLowerCase();
    return records
      .filter((record) => page.name !== "favorites" || favorites.includes(record.id))
      .filter((record) => !query || record.text.toLocaleLowerCase().includes(query))
      .filter((record) => languageFilter === "all" || record.language === languageFilter)
      .filter((record) => {
        if (dateFilter === "all") return true;
        const days = Number(dateFilter);
        return now - new Date(record.created_at).getTime() <= days * 24 * 60 * 60 * 1000;
      })
      .sort((a, b) => sortOrder === "newest"
        ? new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        : new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  }, [records, favorites, page, search, languageFilter, dateFilter, sortOrder]);
  const pageCount = Math.max(1, Math.ceil(filteredRecords.length / 7));
  const paginatedRecords = filteredRecords.slice((currentPage - 1) * 7, currentPage * 7);

  useEffect(() => {
    if (currentPage > pageCount) setCurrentPage(pageCount);
  }, [currentPage, pageCount]);

  const thisWeekCount = records.filter((record) =>
    Date.now() - new Date(record.created_at).getTime() <= 7 * 24 * 60 * 60 * 1000,
  ).length;
  const totalDuration = records.reduce((sum, item) => sum + item.duration_seconds, 0);
  const wordTotal = records.reduce((sum, item) => sum + countWords(item.text), 0);
  const displayedText = `${draft}${interim ? `${draft && !/\s$/.test(draft) ? " " : ""}${interim}` : ""}`;
  const wordCount = countWords(displayedText);

  function settleRecordingSegment() {
    if (segmentStartedAtRef.current !== null) {
      elapsedBeforeSegmentRef.current += Math.floor((Date.now() - segmentStartedAtRef.current) / 1000);
      segmentStartedAtRef.current = null;
      setDuration(elapsedBeforeSegmentRef.current);
    }
  }

  async function stopGeminiSession(session: GeminiLiveTranscriber | null) {
    try {
      await session?.stop();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not finish the Gemini Live session.");
    } finally {
      if (session) refreshRecordingAudio();
    }
  }

  async function startListening() {
    const generation = ++connectGenerationRef.current;
    const controller = new AbortController();
    const smartSessionBase = draft.trimEnd();
    const vocabulary = [...new Set(
      customVocabulary.split(/[\n,;]+/).map((term) => term.trim()).filter(Boolean),
    )];
    connectAbortControllerRef.current = controller;
    setError("");
    setNotice("");
    setRecording("connecting");
    try {
      const session = await GeminiLiveTranscriber.connect(language, {
        onReady: () => {
          if (generation !== connectGenerationRef.current) return;
          segmentStartedAtRef.current = Date.now();
          setRecording("recording");
        },
        onAudioChunk: captureAudioChunk,
        onInterim: (text) => {
          if (generation === connectGenerationRef.current) setInterim(text);
        },
        onFinal: (text) => {
          if (generation !== connectGenerationRef.current) return;
          if (text.trim()) {
            if (transcriptionMode === "SMART") {
              setDraft(`${smartSessionBase}${smartSessionBase ? " " : ""}${text.trim()}`);
            } else {
              setDraft((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${text.trim()}`);
            }
          }
          setInterim("");
        },
        onError: (message) => {
          if (generation !== connectGenerationRef.current) return;
          settleRecordingSegment();
          setRecording("idle");
          setInterim("");
          setError(message);
          refreshRecordingAudio();
          const failedSession = geminiSessionRef.current;
          geminiSessionRef.current = null;
          void failedSession?.dispose();
        },
      }, controller.signal, {
        mode: transcriptionMode,
        customVocabulary: vocabulary,
      });
      if (generation !== connectGenerationRef.current) {
        await session.dispose();
        return;
      }
      geminiSessionRef.current = session;
    } catch (cause) {
      if (generation !== connectGenerationRef.current) return;
      settleRecordingSegment();
      setRecording("idle");
      setInterim("");
      setError(cause instanceof Error ? cause.message : "Could not start Gemini live transcription.");
    } finally {
      if (connectAbortControllerRef.current === controller) connectAbortControllerRef.current = null;
    }
  }

  async function toggleRecording() {
    if (recordingState === "recording") {
      settleRecordingSegment();
      setRecording("paused");
      setInterim("");
      const session = geminiSessionRef.current;
      geminiSessionRef.current = null;
      await stopGeminiSession(session);
      return;
    }
    if (recordingState === "connecting") return;
    await startListening();
  }

  async function stopRecording() {
    if (recordingState === "connecting" || (!geminiSessionRef.current && connectAbortControllerRef.current)) {
      connectGenerationRef.current += 1;
      connectAbortControllerRef.current?.abort();
      connectAbortControllerRef.current = null;
    }
    if (recordingState === "recording") {
      settleRecordingSegment();
    }
    const session = geminiSessionRef.current;
    geminiSessionRef.current = null;
    setRecording("idle");
    setInterim("");
    await stopGeminiSession(session);
  }

  async function restartRecording() {
    connectGenerationRef.current += 1;
    connectAbortControllerRef.current?.abort();
    connectAbortControllerRef.current = null;
    const session = geminiSessionRef.current;
    geminiSessionRef.current = null;
    await session?.dispose();
    setRecording("idle");
    setDraft("");
    setInterim("");
    clearCapturedAudio();
    elapsedBeforeSegmentRef.current = 0;
    segmentStartedAtRef.current = null;
    setDuration(0);
    setError("");
    setNotice("Transcript cleared. Start a new recording when you are ready.");
  }

  async function startNew() {
    connectGenerationRef.current += 1;
    connectAbortControllerRef.current?.abort();
    connectAbortControllerRef.current = null;
    const session = geminiSessionRef.current;
    geminiSessionRef.current = null;
    await session?.dispose();
    setRecording("idle");
    setInterim("");
    clearCapturedAudio();
    setSelectedRecord(null);
    setDraft("");
    setDuration(0);
    elapsedBeforeSegmentRef.current = 0;
    segmentStartedAtRef.current = null;
    setError("");
    setNotice("");
    go({ name: "live" });
  }

  async function persistTranscription(includeAudio: boolean) {
    if (!draft.trim()) {
      setError("Record or enter some text before saving.");
      return;
    }
    if (recordingState === "recording" || recordingState === "connecting") {
      setError("Stop recording before saving the transcript.");
      return;
    }
    if (includeAudio && recordingAudioError) {
      setError(recordingAudioError);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = { text: draft.trim(), language, duration_seconds: duration };
      const audio = includeAudio ? recordingAudioRef.current : null;
      const saved = selectedRecord
        ? await updateTranscription(selectedRecord.id, data, audio)
        : await createTranscription(data, audio);
      setSelectedRecord(saved);
      setDraft(saved.text);
      setRecords((current) => [saved, ...current.filter((record) => record.id !== saved.id)]);
      if (!includeAudio) clearCapturedAudio();
      setNotice(selectedRecord ? "Changes saved." : "Transcription saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save transcription.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTranscription() {
    await persistTranscription(true);
  }

  async function saveTextOnly() {
    await persistTranscription(false);
  }

  function openRecord(record: Transcription) {
    clearCapturedAudio();
    setSelectedRecord(record);
    setDraft(record.text);
    setLanguage(record.language);
    setDuration(record.duration_seconds);
    setInterim("");
    setError("");
    go({ name: "details", id: record.id });
  }

  async function removeRecord(record: Transcription) {
    if (!window.confirm("Delete this transcription and its saved recording permanently? Deleted items cannot be restored.")) return;
    try {
      await deleteTranscription(record.id);
      setRecords((current) => current.filter((item) => item.id !== record.id));
      setFavorites((current) => {
        const next = current.filter((id) => id !== record.id);
        if (user) localStorage.setItem(favoriteStorageKey(user.id), JSON.stringify(next));
        return next;
      });
      setNotice("Transcription deleted permanently.");
      if (page.name === "details") go({ name: "all" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete transcription.");
    }
  }

  function toggleFavorite(id: number) {
    if (!user) return;
    const next = favorites.includes(id)
      ? favorites.filter((favoriteId) => favoriteId !== id)
      : [...favorites, id];
    setFavorites(next);
    localStorage.setItem(favoriteStorageKey(user.id), JSON.stringify(next));
    setNotice(next.includes(id) ? "Added to favorites on this browser." : "Removed from favorites.");
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Transcript copied to clipboard.");
    } catch {
      setError("Could not access the clipboard. Check your browser permissions.");
    }
  }

  function downloadText(record: Transcription) {
    const file = new Blob([record.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `vaani-transcription-${record.id}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function clearHistoryFilters() {
    setSearch("");
    setLanguageFilter("all");
    setDateFilter("all");
    setSortOrder("newest");
    setCurrentPage(1);
  }

  function deleteSelected() {
    if (!selectedRows.length || !window.confirm(`Permanently delete ${selectedRows.length} selected transcription(s)?`)) return;
    Promise.all(selectedRows.map((id) => deleteTranscription(id)))
      .then(() => {
        setRecords((current) => current.filter((item) => !selectedRows.includes(item.id)));
        setFavorites((current) => {
          const next = current.filter((id) => !selectedRows.includes(id));
          if (user) localStorage.setItem(favoriteStorageKey(user.id), JSON.stringify(next));
          return next;
        });
        setSelectedRows([]);
        setNotice("Selected transcriptions deleted permanently.");
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "Could not delete selected records."));
  }

  if (authChecking) {
    return <main className="auth-loading" role="status">Loading your workspace…</main>;
  }

  if (page.name === "login" || page.name === "register") {
    const isRegister = page.name === "register";
    return (
      <div className="auth-page">
        <section className="auth-story">
          <a className="brand" href="/" onClick={(event) => { event.preventDefault(); go({ name: "studio" }); }}>
            <span className="brand-icon"><Icon name="wave" size={23} /></span><span className="brand-name">Vaani<span>.</span><small>Speech to Text</small></span>
          </a>
          <div className="auth-story-copy">
            <span className="eyebrow">YOUR VOICE, YOUR WORDS</span>
            <h1>{isRegister ? "Get started with Vaani" : "Convert speech to text in real time"}</h1>
            <p>A calm, simple space for your thoughts—with live transcription in English and Hindi.</p>
            <div className="auth-language-pills"><span>EN English</span><span>अ Hindi</span><span>↔ Hinglish</span></div>
            <div className="auth-wave"><Waveform active /></div>
          </div>
          <p className="auth-footnote">Real-time transcription <i /> Multilingual support <i /> Your words, organized</p>
        </section>
        <section className="auth-form-wrap">
          <div className="auth-form">
            <a className="auth-brand-mobile" href="/" onClick={(event) => { event.preventDefault(); go({ name: "studio" }); }}>
              <span className="brand-icon"><Icon name="wave" size={22} /></span><span className="brand-name">Vaani<span>.</span></span>
            </a>
            <div className="auth-heading"><span className="eyebrow">{isRegister ? "CREATE YOUR ACCOUNT" : "WELCOME BACK"}</span><h2>{isRegister ? "Create your account" : "Sign in to Vaani"}</h2><p>{isRegister ? "Create an account to start transcribing." : "Sign in to continue to your speech studio."}</p></div>
            <form onSubmit={submitAuth}>
              {isRegister && <label>Full name<input required maxLength={150} autoComplete="name" value={formName} onChange={(event) => setFormName(event.target.value)} placeholder="Your full name" /></label>}
              <label>Email address<input required type="email" maxLength={254} autoComplete="email" value={formEmail} onChange={(event) => setFormEmail(event.target.value)} placeholder="you@example.com" /></label>
              <label>Password<div className="password-field"><input required minLength={8} type={showPassword ? "text" : "password"} autoComplete={isRegister ? "new-password" : "current-password"} value={formPassword} onChange={(event) => setFormPassword(event.target.value)} placeholder="At least 8 characters" /><button type="button" onClick={() => setShowPassword((value) => !value)}>{showPassword ? "Hide" : "Show"}</button></div></label>
              {isRegister && <label>Confirm password<input required minLength={8} type={showPassword ? "text" : "password"} autoComplete="new-password" value={formConfirmPassword} onChange={(event) => setFormConfirmPassword(event.target.value)} placeholder="Re-enter your password" /></label>}
              {!isRegister && <label className="remember-row"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} /> Remember me</label>}
              {authError && <p className="auth-error" role="alert">{authError}</p>}
              <button className="button primary full-width" type="submit" disabled={authBusy}>{authBusy ? "Please wait…" : isRegister ? "Create account" : "Sign in"} <span>→</span></button>
            </form>
            <p className="auth-switch">{isRegister ? "Already have an account?" : "Don't have an account?"} <button type="button" onClick={() => { setAuthError(""); go({ name: isRegister ? "login" : "register" }); }}>{isRegister ? "Sign in" : "Create account"}</button></p>
            <div className="auth-api-note"><Icon name="info" size={16} /> Your account and transcriptions are private to you.</div>
          </div>
        </section>
      </div>
    );
  }

  const pageTitle = page.name === "studio" ? "Studio" : page.name === "live" ? "Live Transcription" : page.name === "all" ? "All Transcriptions" : page.name === "favorites" ? "My Favorites" : page.name === "trash" ? "Trash" : page.name === "profile" ? "Profile" : "Transcription Details";

  return (
    <div className="app-shell">
      {mobileNavOpen && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <a className="brand" href="/" onClick={(event) => { event.preventDefault(); go({ name: "studio" }); }}>
          <span className="brand-icon"><Icon name="wave" size={23} /></span>
          <span className="brand-name">Vaani<span>.</span><small>Speech to Text</small></span>
        </a>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Workspace">
          {navItems.map((item) => (
            <button key={item.name} className={`nav-link ${page.name === item.name || (page.name === "details" && item.name === "all") ? "active" : ""}`} onClick={() => go({ name: item.name })}>
              <Icon name={item.icon} size={19} /><span>{item.label}</span>
              {item.name === "all" && <span className="nav-count">{records.length}</span>}
            </button>
          ))}
        </nav>
        <div className="nav-caption account-caption">ACCOUNT</div>
        <button className={`nav-link ${page.name === "profile" ? "active" : ""}`} onClick={() => go({ name: "profile" })}><Icon name="user" size={19} /><span>Profile</span></button>
        <div className="sidebar-bottom">
          <div className="sidebar-tip"><span className="tip-mark">✳</span><strong>Speak naturally.</strong><p>Automatic language detection supports English, Hindi, and mixed-language speech.</p></div>
          <button className="sidebar-user" onClick={() => go({ name: "profile" })}><span className="avatar">{user?.full_name.charAt(0).toUpperCase() ?? "V"}</span><span><strong>{user?.full_name ?? "My workspace"}</strong><small>{user?.email ?? "Speech studio"}</small></span><Icon name="more" size={18} /></button>
          <button className="sidebar-signout" onClick={handleSignOut} disabled={authBusy}>Sign out</button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Icon name="menu" /></button>
          <div className="breadcrumb"><span>Workspace</span><b>/</b><strong>{pageTitle}</strong></div>
          <button className="top-profile" onClick={() => go({ name: "profile" })}><span className="status-dot" /> {user?.full_name ?? "Workspace"} <i className="avatar avatar-small">{user?.full_name.charAt(0).toUpperCase() ?? "V"}</i><span className="profile-name">My account</span></button>
        </header>

        <div className="page-content">
          {(error || notice) && <div className={`feedback ${error ? "error" : "success"}`} role={error ? "alert" : "status"}><span>{error || notice}</span><button aria-label="Dismiss message" onClick={() => { setError(""); setNotice(""); }}><Icon name="close" size={15} /></button></div>}

          {page.name === "studio" && (
            <>
              <section className="welcome-row">
                <div><span className="eyebrow"><span className="sparkle">✳</span> YOUR VOICE, IN TEXT</span><h1>Good afternoon<span className="accent">,</span> let&apos;s capture a thought.</h1><p>A quiet space for the things you want to say.</p></div>
                <button className="button secondary" onClick={startNew}><Icon name="plus" size={17} /> New transcription</button>
              </section>
              <div className="stats-grid">
                <StatCard label="Saved transcriptions" value={loading ? "—" : records.length} icon="mic" accent />
                <StatCard label="This week" value={loading ? "—" : thisWeekCount} icon="calendar" />
                <StatCard label="Total duration" value={loading ? "—" : `${Math.floor(totalDuration / 60)} min`} icon="clock" />
                <StatCard label="Favorites · this browser" value={favorites.length} icon="star" />
              </div>
              <div className="studio-grid">
                <section className="panel studio-panel">
                  <div className="panel-heading"><div><span className="eyebrow muted-eyebrow">GEMINI LIVE TRANSCRIPTION</span><h2>Speech studio</h2><p>Stream speech to Gemini and see live transcription as you speak.</p></div><span className={`status-pill ${recordingState === "recording" ? "is-recording" : ""}`}><i />{recordingLabel(recordingState)}</span></div>
                  <LanguagePicker language={language} onChange={(value) => updateSpeechPreferences({ language: value })} disabled={recordingState === "recording" || recordingState === "connecting"} />
                  <TranscriptionOptions
                    mode={transcriptionMode}
                    onModeChange={(value) => updateSpeechPreferences({ mode: value })}
                    vocabulary={customVocabulary}
                    onVocabularyChange={(value) => updateSpeechPreferences({ customVocabulary: value })}
                    disabled={recordingState === "recording" || recordingState === "connecting"}
                  />
                  <div className={`transcript-box ${recordingState === "recording" ? "recording-box" : ""}`}>
                    {displayedText ? <textarea aria-label="Transcription text" value={displayedText} onChange={(event) => { setDraft(event.target.value); setInterim(""); }} placeholder="Your words will appear here…" /> : <div className="empty-prompt"><Waveform active={recordingState === "recording"} /><strong>Your words will find their way here.</strong><span>Press Start speaking and begin whenever you are ready.</span></div>}
                    {recordingState === "recording" && <span className="listening-tag"><i /> Listening</span>}
                  </div>
                  <div className="studio-controls">
                    <div className="record-meta"><strong>{formatDuration(duration)}</strong><span>{wordCount} words</span></div>
                    <button className={`button record-button ${recordingState === "recording" ? "danger" : "primary"}`} disabled={recordingState === "connecting"} onClick={toggleRecording}>
                      <Icon name={recordingState === "recording" ? "pause" : recordingState === "paused" ? "play" : "mic"} size={17} />
                      {recordingState === "connecting" ? "Connecting…" : recordingState === "recording" ? "Pause" : recordingState === "paused" ? "Resume" : "Start speaking"}
                    </button>
                    <button className="button tertiary" disabled={!draft.trim() || busy || recordingState === "connecting" || recordingState === "recording"} onClick={saveTranscription}>
                      {busy ? "Saving…" : "Save transcript"}<Icon name="download" size={16} />
                    </button>
                    {recordingAudioError && <button className="button secondary" disabled={!draft.trim() || busy} onClick={saveTextOnly}>Save text only</button>}
                  </div>
                  {recordingAudio && recordingState !== "recording" && recordingState !== "connecting" && (
                    <div className="audio-playback"><strong>Listen to recording</strong><LocalAudioPlayback audio={recordingAudio} /></div>
                  )}
                  {recordingAudioError && <p className="audio-error" role="alert">{recordingAudioError}</p>}
                  <p className="privacy-note"><Icon name="info" size={14} /> Audio is streamed to Gemini and saved privately with history when you save a recording.</p>
                </section>
                <section className="panel recent-panel"><div className="section-title"><div><span className="eyebrow muted-eyebrow">PICK UP WHERE YOU LEFT OFF</span><h2>Recent transcriptions</h2></div><button className="text-button" onClick={() => go({ name: "all" })}>View all <span>→</span></button></div>
                  {loading ? <LoadingState /> : records.length ? <div className="recent-list">{records.slice(0, 5).map((record) => <RecentItem key={record.id} record={record} onOpen={openRecord} />)}</div> : <EmptyState title="Your library is waiting" message="Save your first transcription and it will appear here." />}
                </section>
              </div>
              <div className="feature-strip"><Feature icon="mic" title="Real-time transcription" text="Interim text streams in as you speak." /><Feature icon="globe" title="English, Hindi, Hinglish" text="Automatic detection supports code-switching." /><Feature icon="file" title="Manage transcripts" text="Save, edit, search and organize." /></div>
            </>
          )}

          {page.name === "live" && (
            <>
              <PageHeading eyebrow="SPEAK, WE'RE LISTENING" title="Live transcription" subtitle="Your words, in text—as you speak." />
              <div className="live-layout">
                <section className="panel live-panel">
                  <div className="live-toolbar"><LanguagePicker language={language} onChange={(value) => updateSpeechPreferences({ language: value })} disabled={recordingState === "recording" || recordingState === "connecting"} /><span className={`status-pill ${recordingState === "recording" ? "is-recording" : ""}`}><i />{recordingState === "recording" ? "Recording live" : recordingLabel(recordingState)}</span></div>
                  <TranscriptionOptions
                    mode={transcriptionMode}
                    onModeChange={(value) => updateSpeechPreferences({ mode: value })}
                    vocabulary={customVocabulary}
                    onVocabularyChange={(value) => updateSpeechPreferences({ customVocabulary: value })}
                    disabled={recordingState === "recording" || recordingState === "connecting"}
                  />
                  <div className={`record-stage ${recordingState === "recording" ? "record-stage-active" : ""}`}><Waveform active={recordingState === "recording"} large /><div className="timer-chip"><i className={recordingState === "recording" ? "pulse-dot" : ""} />{formatDuration(duration)}</div><div className="record-actions"><button className="round-control" aria-label="Stop recording" title="Stop" disabled={recordingState === "idle" || recordingState === "connecting"} onClick={stopRecording}><Icon name="stop" /></button><button className="round-control round-primary" aria-label={recordingState === "recording" ? "Pause recording" : recordingState === "paused" ? "Resume recording" : recordingState === "connecting" ? "Connecting" : "Start recording"} title={recordingState === "recording" ? "Pause" : recordingState === "paused" ? "Resume" : recordingState === "connecting" ? "Connecting" : "Start"} disabled={recordingState === "connecting"} onClick={toggleRecording}><Icon name={recordingState === "recording" ? "pause" : recordingState === "paused" ? "play" : recordingState === "connecting" ? "wave" : "mic"} size={22} /></button><button className="round-control" aria-label="Restart recording" title="Restart" disabled={recordingState === "connecting"} onClick={restartRecording}><span className="restart-mark">↻</span></button></div><div className="record-action-labels"><span>Stop</span><span>{recordingState === "connecting" ? "Connecting" : recordingState === "recording" ? "Pause" : recordingState === "paused" ? "Resume" : "Start"}</span><span>Restart</span></div></div>
                  <div className="editor-heading"><div><Icon name="file" size={18} /><strong>Live transcription</strong></div><div><button className="text-button" disabled={!displayedText} onClick={() => copyText(displayedText)}><Icon name="copy" size={15} /> Copy</button><button className="text-button" disabled={!displayedText} onClick={() => { setDraft(""); setInterim(""); setNotice("Transcript cleared."); }}><Icon name="trash" size={15} /> Clear</button></div></div>
                  <textarea className="live-editor" aria-label="Live transcription text" value={displayedText} onChange={(event) => { setDraft(event.target.value); setInterim(""); }} placeholder="Your transcription will appear here…" />
                  {recordingAudio && recordingState !== "recording" && recordingState !== "connecting" && (
                    <div className="audio-playback"><strong>Listen to recording</strong><LocalAudioPlayback audio={recordingAudio} /></div>
                  )}
                  {recordingAudioError && <p className="audio-error" role="alert">{recordingAudioError}</p>}
                  <div className="live-footer">
                    <span><Icon name="wave" size={16} /> {recordingState === "recording" ? "Live" : recordingLabel(recordingState)}</span>
                    <span><Icon name="file" size={15} /> {wordCount} words</span>
                    <button className="button primary" disabled={!draft.trim() || busy || recordingState === "connecting" || recordingState === "recording"} onClick={saveTranscription}>
                      {busy ? "Saving…" : selectedRecord ? "Save changes" : "Save transcription"}<Icon name="download" size={16} />
                    </button>
                    {recordingAudioError && <button className="button secondary" disabled={!draft.trim() || busy} onClick={saveTextOnly}>Save text only</button>}
                  </div>
                </section>
                <aside className="live-side">
                  <div className="panel"><div className="panel-title"><span className="icon-tile"><Icon name="info" /></span><h3>Session details</h3></div><InfoRow icon="calendar" label="Date" value={new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date())} /><InfoRow icon="clock" label="Duration" value={formatDuration(duration)} /><InfoRow icon="globe" label="Language" value={languageLabel(language)} /><InfoRow icon="file" label="Words" value={String(wordCount)} /></div>
                  <div className="panel"><div className="panel-title"><span className="icon-tile"><Icon name="wave" /></span><h3>Actions</h3></div><button className="action-row" onClick={() => copyText(displayedText)} disabled={!displayedText}><Icon name="copy" /> Copy text</button><button className="action-row" onClick={startNew}><Icon name="plus" /> New transcription</button></div>
                  <div className="tip-panel"><strong>A little tip</strong><p>Automatic detection handles English, Hindi, and mixed-language speech. Choose a language hint when you want to guide recognition.</p></div>
                </aside>
              </div>
            </>
          )}

          {(page.name === "all" || page.name === "favorites") && (
            <>
              <PageHeading eyebrow="YOUR LIBRARY" title={page.name === "favorites" ? "My favorites" : "All transcriptions"} subtitle={page.name === "favorites" ? "Your starred transcripts, saved on this browser." : "Search, review and edit your saved transcriptions."} action={<button className="button primary" onClick={startNew}><Icon name="plus" /> New transcription</button>} />
              <div className="stats-grid stats-grid-compact"><StatCard label={page.name === "favorites" ? "Favorites · this browser" : "Saved transcriptions"} value={page.name === "favorites" ? favorites.length : records.length} icon={page.name === "favorites" ? "star" : "file"} accent /><StatCard label="This week" value={thisWeekCount} icon="calendar" /><StatCard label="Total duration" value={`${Math.floor(totalDuration / 60)} min`} icon="clock" /><StatCard label="Total words" value={wordTotal.toLocaleString()} icon="wave" /></div>
              <section className="panel table-panel">
                <div className="filter-bar"><form className="search-field" onSubmit={(event) => event.preventDefault()}><Icon name="search" size={17} /><input value={search} onChange={(event) => { setSearch(event.target.value); setCurrentPage(1); }} placeholder={page.name === "favorites" ? "Search favorites…" : "Search transcriptions…"} aria-label="Search transcriptions" />{search && <button type="button" className="clear-search" aria-label="Clear search" onClick={() => { setSearch(""); setCurrentPage(1); }}><Icon name="close" size={14} /></button>}</form><label className="select-field"><Icon name="calendar" size={16} /><select value={dateFilter} onChange={(event) => { setDateFilter(event.target.value); setCurrentPage(1); }}><option value="all">All dates</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select></label><label className="select-field"><Icon name="globe" size={16} /><select value={languageFilter} onChange={(event) => { setLanguageFilter(event.target.value); setCurrentPage(1); }}><option value="all">All languages</option>{languageOptions.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}</select></label><label className="select-field sort-field"><span className="sort-glyph">↕</span><select value={sortOrder} onChange={(event) => { setSortOrder(event.target.value); setCurrentPage(1); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>{(search || languageFilter !== "all" || dateFilter !== "all" || sortOrder !== "newest") && <button className="button tertiary" onClick={clearHistoryFilters}>Clear filters</button>}{page.name === "all" && selectedRows.length > 0 && <button className="button danger-outline" onClick={deleteSelected}><Icon name="trash" size={15} /> Delete {selectedRows.length}</button>}</div>
                {loading ? <LoadingState /> : paginatedRecords.length ? (
                  <>
                    <div className="table-scroll"><table><thead><tr><th><input type="checkbox" aria-label="Select all rows" checked={paginatedRecords.length > 0 && paginatedRecords.every((record) => selectedRows.includes(record.id))} onChange={(event) => setSelectedRows(event.target.checked ? [...new Set([...selectedRows, ...paginatedRecords.map((record) => record.id)])] : selectedRows.filter((id) => !paginatedRecords.some((record) => record.id === id)))} /></th><th>Transcription</th><th>Language</th><th>Date &amp; time</th><th>Duration</th><th>Words</th><th>Actions</th></tr></thead><tbody>{paginatedRecords.map((record) => <tr key={record.id}><td><input type="checkbox" aria-label={`Select ${titleFor(record)}`} checked={selectedRows.includes(record.id)} onChange={(event) => setSelectedRows(event.target.checked ? [...selectedRows, record.id] : selectedRows.filter((id) => id !== record.id))} /></td><td><button className="record-cell" onClick={() => openRecord(record)}><span className="file-tile"><Icon name="file" size={18} /></span><span><strong>{titleFor(record)}</strong><small>{record.text.slice(0, 62)}{record.text.length > 62 ? "…" : ""}</small></span></button></td><td><span className="language-chip"><Icon name="globe" size={13} />{languageLabel(record.language)}</span></td><td className="date-cell">{formatDate(record.created_at)}</td><td className="duration-cell">{formatDuration(record.duration_seconds)}</td><td>{countWords(record.text)}</td><td><div className="row-actions">{record.has_audio && <button aria-label="Listen to recording" title="Listen" onClick={() => openRecord(record)}><Icon name="play" /></button>}<button aria-label="View transcription" title="View" onClick={() => openRecord(record)}><Icon name="eye" /></button><button aria-label="Edit transcription" title="Edit" onClick={() => openRecord(record)}><Icon name="edit" /></button><button className={favorites.includes(record.id) ? "is-favorite" : ""} aria-label={favorites.includes(record.id) ? "Remove favorite" : "Add favorite"} title="Favorite (stored on this browser)" onClick={() => toggleFavorite(record.id)}><Icon name="star" /></button><button aria-label="Delete transcription" title="Delete permanently" onClick={() => removeRecord(record)}><Icon name="trash" /></button></div></td></tr>)}</tbody></table></div>
                    <div className="table-pagination"><span>Showing {(currentPage - 1) * 7 + 1}–{Math.min(currentPage * 7, filteredRecords.length)} of {filteredRecords.length}</span><div><button disabled={currentPage === 1} onClick={() => setCurrentPage((value) => value - 1)}>‹</button><strong>{currentPage} / {pageCount}</strong><button disabled={currentPage >= pageCount} onClick={() => setCurrentPage((value) => value + 1)}>›</button></div></div>
                  </>
                ) : <EmptyState title={page.name === "favorites" && !favorites.length ? "No favorites yet" : search ? "No matching transcriptions" : "No transcriptions found"} message={page.name === "favorites" && !favorites.length ? "Star a transcript to keep it close. Favorites are stored only in this browser." : "Try changing the filters or save a new transcript."} />}
              </section>
            </>
          )}

          {page.name === "details" && (
            <>
              <div className="details-heading"><button className="back-button" aria-label="Back to transcriptions" onClick={() => go({ name: "all" })}><Icon name="arrow" /></button><div className="details-title"><span className="eyebrow muted-eyebrow">TRANSCRIPTION DETAILS</span><h1>{selectedRecord ? titleFor(selectedRecord) : "Loading transcription…"}</h1><p>View and update your saved transcript.</p></div>{selectedRecord && <div className="details-actions"><button className="button tertiary" onClick={() => copyText(draft)}><Icon name="copy" /> Copy</button><button className="button tertiary" onClick={() => downloadText(selectedRecord)}><Icon name="download" /> Download</button><button className="button danger-outline" onClick={() => removeRecord(selectedRecord)}><Icon name="trash" /> Delete</button></div>}</div>
              {selectedRecord && <div className="detail-grid"><section className="panel detail-editor"><div className="detail-meta"><span className="language-chip"><Icon name="globe" size={13} />{languageLabel(selectedRecord.language)}</span><button className={`favorite-button ${favorites.includes(selectedRecord.id) ? "is-favorite" : ""}`} onClick={() => toggleFavorite(selectedRecord.id)}><Icon name="star" />{favorites.includes(selectedRecord.id) ? "Favorited" : "Add to favorites"}</button></div><textarea className="detail-textarea" value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Edit transcription text" /><div className="detail-editor-footer"><span>{countWords(draft)} words</span><button className="button primary" disabled={busy || !draft.trim()} onClick={saveTranscription}>{busy ? "Saving…" : "Save changes"}<Icon name="check" /></button></div></section><aside className="panel detail-info"><div className="panel-title"><span className="icon-tile"><Icon name="info" /></span><h3>Transcription information</h3></div><InfoRow icon="calendar" label="Recorded" value={formatDate(selectedRecord.created_at)} /><InfoRow icon="clock" label="Duration" value={formatDuration(selectedRecord.duration_seconds)} /><InfoRow icon="globe" label="Language" value={languageLabel(selectedRecord.language)} /><InfoRow icon="file" label="Word count" value={String(countWords(draft))} />{selectedRecord.has_audio ? <div className="saved-recording"><strong>Saved recording</strong><SavedAudioPlayback key={selectedRecord.id} recordId={selectedRecord.id} /></div> : <div className="audio-unavailable"><Icon name="info" size={16} /> No audio was saved with this transcription.</div>}</aside></div>}
            </>
          )}

          {page.name === "trash" && <><PageHeading eyebrow="TRANSCRIPTION MANAGEMENT" title="Trash" subtitle="Manage deleted transcripts." /><section className="panel unsupported-panel"><span className="unsupported-icon"><Icon name="trash" size={25} /></span><h2>Trash and restore are not available</h2><p>The current Django API permanently deletes a transcription. It does not provide a trash, restore, or retention feature, so deleted records cannot be listed or recovered here.</p><button className="button secondary" onClick={() => go({ name: "all" })}>Back to transcriptions</button></section></>}

          {page.name === "profile" && <><PageHeading eyebrow="ACCOUNT" title="Profile" subtitle="Your account details." /><section className="panel account-panel"><div className="panel-title"><span className="icon-tile"><Icon name="user" /></span><h3>Personal information</h3></div><InfoRow icon="user" label="Full name" value={user?.full_name ?? ""} /><InfoRow icon="info" label="Email address" value={user?.email ?? ""} /><button className="button secondary account-signout" onClick={handleSignOut} disabled={authBusy}>Sign out</button></section></>}
        </div>
      </main>
    </div>
  );
}

function Waveform({ active, large = false }: { active: boolean; large?: boolean }) {
  const heights = [10, 17, 26, 13, 30, 20, 38, 22, 46, 28, 17, 36, 24, 50, 29, 42, 18, 33, 22, 14, 30, 18, 39, 24, 13];
  return <div className={`waveform ${large ? "waveform-large" : ""} ${active ? "waveform-active" : ""}`} aria-hidden="true">{heights.map((height, index) => <i key={index} style={{ height: `${large ? height * 1.3 : height}px`, animationDelay: `${(index % 9) * 0.08}s` }} />)}</div>;
}

function LocalAudioPlayback({ audio }: { audio: Blob }) {
  const [source, setSource] = useState("");

  useEffect(() => {
    const url = URL.createObjectURL(audio);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [audio]);

  return <audio aria-label="Listen to recorded audio" controls preload="metadata" src={source || undefined} />;
}

function SavedAudioPlayback({ recordId }: { recordId: number }) {
  const [source, setSource] = useState("");
  const [loadingAudio, setLoadingAudio] = useState(true);
  const [audioError, setAudioError] = useState("");

  useEffect(() => {
    let active = true;
    let url = "";
    setLoadingAudio(true);
    setAudioError("");
    setSource("");

    getTranscriptionAudio(recordId)
      .then((audio) => {
        url = URL.createObjectURL(audio);
        if (active) setSource(url);
        else URL.revokeObjectURL(url);
      })
      .catch((cause) => {
        if (active) setAudioError(cause instanceof Error ? cause.message : "Could not load this recording.");
      })
      .finally(() => {
        if (active) setLoadingAudio(false);
      });

    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [recordId]);

  if (source) return <audio aria-label="Listen to saved recording" controls preload="metadata" src={source} />;
  if (loadingAudio) return <span className="audio-loading">Loading saved recording…</span>;
  return <p className="audio-error" role="alert">{audioError || "The saved recording is unavailable."}</p>;
}

function LanguagePicker({ language, onChange, disabled }: { language: string; onChange: (value: string) => void; disabled?: boolean }) {
  const hint = language === "auto"
    ? "Automatically detect English, Hindi, and code-switching"
    : language === "hi-IN"
      ? "Hindi and mixed Hindi-English speech"
      : "English speech";
  return <label className="language-picker"><span>Spoken language</span><span className="language-select"><Icon name="globe" size={16} /><select value={language} disabled={disabled} onChange={(event) => onChange(event.target.value)}>{languageOptions.map((option) => <option value={option.code} key={option.code}>{option.label}</option>)}</select></span><small>{hint}</small></label>;
}

function TranscriptionOptions({
  mode,
  onModeChange,
  vocabulary,
  onVocabularyChange,
  disabled,
}: {
  mode: TranscriptionMode;
  onModeChange: (mode: TranscriptionMode) => void;
  vocabulary: string;
  onVocabularyChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="transcription-options">
      <label className="transcription-mode">
        <span>Transcription style</span>
        <select
          value={mode}
          disabled={disabled}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "VERBATIM" || value === "SMART") onModeChange(value);
          }}
        >
          <option value="VERBATIM">Verbatim · preserve spoken wording</option>
          <option value="SMART">Smart · clean up filler words</option>
        </select>
        <small>Verbatim keeps wording closest to speech; Smart adds light cleanup and formatting.</small>
      </label>
      <label className="vocabulary-field">
        <span>Custom vocabulary</span>
        <textarea
          value={vocabulary}
          maxLength={500}
          rows={2}
          disabled={disabled}
          onChange={(event) => onVocabularyChange(event.target.value)}
          placeholder="Names, acronyms, or specialist terms"
          aria-label="Custom vocabulary terms"
        />
        <small>Separate terms with commas or new lines to help recognition of names and jargon.</small>
      </label>
    </div>
  );
}

function StatCard({ label, value, icon, accent = false }: { label: string; value: string | number; icon: string; accent?: boolean }) {
  return <div className={`stat-card ${accent ? "stat-accent" : ""}`}><span className="stat-icon"><Icon name={icon} size={20} /></span><span className="stat-content"><strong>{value}</strong><small>{label}</small></span></div>;
}

function PageHeading({ eyebrow, title, subtitle, action }: { eyebrow: string; title: string; subtitle: string; action?: React.ReactNode }) {
  return <div className="page-heading"><div><span className="eyebrow muted-eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>;
}

function RecentItem({ record, onOpen }: { record: Transcription; onOpen: (record: Transcription) => void }) {
  return <button className="recent-item" onClick={() => onOpen(record)}><span className="file-tile"><Icon name="file" size={17} /></span><span className="recent-copy"><strong>{titleFor(record)}</strong><small>{formatDate(record.created_at)} <i /> {languageLabel(record.language)}{record.has_audio && <><i /><span className="audio-badge">Audio saved</span></>}</small></span><span className="recent-duration">{formatDuration(record.duration_seconds)}</span></button>;
}

function Feature({ icon, title, text }: { icon: string; title: string; text: string }) {
  return <div className="feature-item"><span className="icon-tile"><Icon name={icon} /></span><span><strong>{title}</strong><small>{text}</small></span></div>;
}

function InfoRow({ icon, label, value }: { icon: string; label: string; value: string }) {
  return <div className="info-row"><span><Icon name={icon} size={16} />{label}</span><strong>{value}</strong></div>;
}

function EmptyState({ title, message }: { title: string; message: string }) {
  return <div className="empty-state"><span className="empty-icon"><Icon name="file" size={22} /></span><strong>{title}</strong><p>{message}</p></div>;
}

function LoadingState() {
  return <div className="loading-state"><span className="spinner" /> Loading transcriptions…</div>;
}

export default App;
