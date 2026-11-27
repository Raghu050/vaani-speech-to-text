export interface Transcription {
  id: number;
  text: string;
  language: string;
  duration_seconds: number;
  has_audio: boolean;
  created_at: string;
  updated_at: string;
}

export interface AuthUser {
  id: number;
  full_name: string;
  email: string;
}

export interface GeminiLiveToken {
  token: string;
  model: string;
}

const API_URL = (import.meta.env.VITE_API_URL || `http://${window.location.hostname || "127.0.0.1"}:8000/api`)
  .replace(/\/+$/, "");
let csrfToken = "";

async function getCsrfToken() {
  if (csrfToken) return csrfToken;

  const response = await fetch(`${API_URL}/auth/csrf`, { credentials: "include" });
  const body = await response.json().catch(() => null);
  if (!response.ok || typeof body?.csrfToken !== "string") {
    throw new Error(body?.error ?? `Could not initialize secure session (${response.status})`);
  }
  csrfToken = body.csrfToken;
  return csrfToken;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const csrf = ["POST", "PUT", "PATCH", "DELETE"].includes(method)
    ? await getCsrfToken()
    : "";
  const isFormData = init?.body instanceof FormData;
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...(csrf ? { "X-CSRFToken": csrf } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json() as T & { csrfToken?: unknown };
  if (typeof body.csrfToken === "string") csrfToken = body.csrfToken;
  return body;
}

export function getCurrentSession() {
  return Promise.all([
    request<{ user: AuthUser | null }>("/auth/session"),
    getCsrfToken(),
  ]).then(([session]) => session);
}

export function registerAccount(data: { full_name: string; email: string; password: string }) {
  return request<{ user: AuthUser }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function signIn(data: { email: string; password: string; remember_me: boolean }) {
  return request<{ user: AuthUser }>("/auth/login", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function signOut() {
  return request<{ user: null }>("/auth/logout", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function createGeminiLiveToken(languageCode: string, signal?: AbortSignal) {
  return request<GeminiLiveToken>("/speech/live-token", {
    method: "POST",
    body: JSON.stringify({ language_code: languageCode }),
    signal,
  });
}

export async function listTranscriptions(query = "") {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  const suffix = params.size ? `?${params.toString()}` : "";
  return request<{ results: Transcription[]; count: number }>(
    `/transcriptions${suffix}`,
  );
}

export function createTranscription(
  data: Pick<Transcription, "text" | "language" | "duration_seconds">,
  audio?: Blob | null,
) {
  const body = audio
    ? transcriptionFormData(data, audio)
    : JSON.stringify(data);
  return request<Transcription>("/transcriptions", {
    method: "POST",
    body,
  });
}

export function getTranscription(id: number) {
  return request<Transcription>(`/transcriptions/${id}`);
}

export function updateTranscription(
  id: number,
  data: Partial<Pick<Transcription, "text" | "language" | "duration_seconds">>,
  audio?: Blob | null,
) {
  const body = audio
    ? transcriptionFormData(data, audio)
    : JSON.stringify(data);
  return request<Transcription>(`/transcriptions/${id}`, {
    method: "PATCH",
    body,
  });
}

function transcriptionFormData(
  data: Partial<Pick<Transcription, "text" | "language" | "duration_seconds">>,
  audio: Blob,
) {
  const formData = new FormData();
  if (data.text !== undefined) formData.append("text", data.text);
  if (data.language !== undefined) formData.append("language", data.language);
  if (data.duration_seconds !== undefined) {
    formData.append("duration_seconds", String(data.duration_seconds));
  }
  formData.append("audio", audio, "recording.wav");
  return formData;
}

export async function getTranscriptionAudio(id: number) {
  const response = await fetch(`${API_URL}/transcriptions/${id}/audio`, {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? `Could not load recording (${response.status})`);
  }
  return response.blob();
}

export function deleteTranscription(id: number) {
  return request<void>(`/transcriptions/${id}`, { method: "DELETE" });
}
