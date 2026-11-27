# Vaani — Speech-to-Text Studio

A React and Django speech-to-text app with Gemini Live transcription, searchable
history, and transcription CRUD. Live audio is streamed from the browser directly
to Google using a short-lived token issued by Django; the long-lived Gemini API
key remains in the backend environment. When a user saves a voice transcription,
its audio is stored privately with that history item for later playback.

## Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Edit backend/.env and set GEMINI_API_KEY to your private Gemini API key.
python manage.py migrate
python manage.py test transcriptions
python manage.py runserver 127.0.0.1:8000
```

Set `GEMINI_API_KEY` in `backend/.env`, then restart Django. Never put the key in
the frontend or commit the `.env` file. The backend creates a one-use,
short-lived token for the direct Live API WebSocket connection. The browser
sends the transcription model and requested language in its session setup. The
key itself is never returned to the frontend.

SQLite is the default for local development. To use MySQL, set `DB_ENGINE=mysql`
and configure `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, and `DB_PORT` in
the environment before running migrations. Keep `DJANGO_SECRET_KEY` private and
set `DJANGO_DEBUG=false` outside local development. With debug disabled, session
and CSRF cookies are marked secure and require HTTPS.
Saved audio files are written under `backend/media/` by default. Keep this
directory on persistent storage in deployments and include it in backups; audio
is served only through an authenticated, per-account endpoint, not as public media.

## Frontend

```powershell
cd frontend
npm install
Copy-Item .env.example .env
npm run dev
```

Open the Vite URL (normally `http://127.0.0.1:5173`) and create an account or
sign in. Microphone access requires user permission and a secure context
(`localhost` is supported for local development). Select automatic detection for
English, Hindi, or code-switching, or choose English/Hindi to provide a language
hint. Gemini returns interim and finalized transcription events; actual delay and
accuracy depend on network, microphone, environment, provider availability, and
quota. No service can guarantee perfect transcription or fixed millisecond latency.
Gemini Live transcription sessions are limited to 10 minutes; start a new
transcription after a session ends.

## API

All endpoints use Django function-based views and manual JSON validation; no
Django REST Framework or serializers are used.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/auth/csrf` | Initialize a CSRF-protected session |
| `GET` | `/api/auth/session` | Get the signed-in account, or `null` |
| `POST` | `/api/auth/register` | Register `{ "full_name", "email", "password" }` and sign in |
| `POST` | `/api/auth/login` | Sign in with `{ "email", "password", "remember_me" }` |
| `POST` | `/api/auth/logout` | End the current session |
| `POST` | `/api/speech/live-token` | Create a one-use, short-lived Gemini Live token |
| `GET` | `/api/transcriptions?q=term` | List/search saved transcripts |
| `POST` | `/api/transcriptions` | Create a transcript as JSON, or multipart form data with an optional `audio` WAV file |
| `GET` | `/api/transcriptions/<id>` | Read one transcript |
| `PUT` / `PATCH` | `/api/transcriptions/<id>` | Update transcript fields |
| `GET` | `/api/transcriptions/<id>/audio` | Stream the saved recording for that transcript |
| `DELETE` | `/api/transcriptions/<id>` | Delete a transcript |

Authentication uses Django session cookies and CSRF-protected requests.
Transcription endpoints require a signed-in user and only return that user's
records. The frontend handles the CSRF token and cookie credentials automatically.
Transcriptions created before authentication was added have no owner and are not
shown to any account.

The development CORS origins default to ports `5173` and `5176` on `127.0.0.1`
and `localhost`; set `FRONTEND_ORIGINS` to a comma-separated list if the frontend
uses other origins. The older `FRONTEND_ORIGIN` setting is also accepted and added
to the allowlist. Leave `VITE_API_URL` empty to use the same host as the frontend,
so session cookies work with either `localhost` or `127.0.0.1`.

## Frontend capabilities and API limits

The Gemini Live model handles automatic language detection and English/Hindi
code-switching. Studio and Live Transcription allow a language hint, custom
vocabulary, and verbatim or smart transcription mode. Custom vocabulary is sent
to Gemini with the live session setup. Language, mode, and vocabulary
preferences are stored in this browser per account. Favorites are also stored
in local storage per account because the Django model has no favorite field.
Verbatim is best when preserving exact phrasing matters; Smart mode can remove
fillers and lightly clean up text, so review important wording.

Account registration and sign-in use Django's built-in user model and password
hashing. Passwords are checked with Django's standard validators. The Profile
page displays account identity but does not support editing it. There is no
soft-delete/restore API: deleting a transcript is permanent and also removes its
stored recording. Voice recordings are saved as 16 kHz mono WAV files with a
24 MB upload limit. Audio playback is available on the live recording screen
and saved transcript details; older transcripts without an audio file remain
text-only. Search, date/language filters, sorting, and pagination operate on
the signed-in user's records.
