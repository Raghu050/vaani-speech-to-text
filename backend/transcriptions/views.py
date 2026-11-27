import json
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.password_validation import validate_password
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.files.storage import default_storage
from django.core.validators import validate_email
from django.db import DatabaseError, IntegrityError, transaction
from django.http import FileResponse, HttpResponse, JsonResponse
from django.http.multipartparser import MultiPartParser, MultiPartParserError
from django.shortcuts import get_object_or_404
from django.middleware.csrf import get_token
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from .models import Transcription


GEMINI_AUTH_TOKENS_URL = "https://generativelanguage.googleapis.com/v1beta/auth_tokens"
TRANSCRIPTION_LANGUAGE_CODES = {"auto": [], "en-IN": ["en-IN"], "hi-IN": ["hi-IN"]}
MAX_AUDIO_FILE_BYTES = 24 * 1024 * 1024


def _gemini_error_detail(cause):
    try:
        payload = json.loads(cause.read())
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return cause.reason or "The provider rejected the request."

    error = payload.get("error") if isinstance(payload, dict) else None
    detail = error.get("message") if isinstance(error, dict) else None
    if not isinstance(detail, str) or not detail:
        return cause.reason or "The provider rejected the request."

    if settings.GEMINI_API_KEY:
        detail = detail.replace(settings.GEMINI_API_KEY, "[redacted]")
    return detail[:500]


def _user_data(user):
    return {
        "id": user.pk,
        "full_name": user.first_name or user.get_username(),
        "email": user.email,
    }


def _auth_response(request, user, status=200):
    return JsonResponse({"user": _user_data(user), "csrfToken": get_token(request)}, status=status)


def _require_authenticated(view):
    @wraps(view)
    def wrapped(request, *args, **kwargs):
        if not request.user.is_authenticated:
            return JsonResponse({"error": "Sign in to access this resource."}, status=401)
        return view(request, *args, **kwargs)

    return wrapped


@ensure_csrf_cookie
@require_GET
def csrf_token(request):
    return JsonResponse({"csrfToken": get_token(request)})


@require_GET
def auth_session(request):
    user = request.user
    return JsonResponse({"user": _user_data(user) if user.is_authenticated else None})


@csrf_protect
@require_POST
def register(request):
    data, error = _request_data(request)
    if error:
        return error

    full_name = data.get("full_name")
    email = data.get("email")
    password = data.get("password")
    if not isinstance(full_name, str) or not full_name.strip() or len(full_name.strip()) > 150:
        return JsonResponse({"error": "Enter a name of 1 to 150 characters."}, status=400)
    if not isinstance(email, str) or not email.strip() or len(email.strip()) > 254:
        return JsonResponse({"error": "Enter a valid email address."}, status=400)
    email = email.strip().lower()
    try:
        validate_email(email)
    except ValidationError:
        return JsonResponse({"error": "Enter a valid email address."}, status=400)
    if not isinstance(password, str):
        return JsonResponse({"error": "Enter a password."}, status=400)

    User = get_user_model()
    if User.objects.filter(email__iexact=email).exists():
        return JsonResponse({"error": "An account with this email already exists."}, status=409)

    user = User(username=email, email=email, first_name=full_name.strip())
    try:
        validate_password(password, user)
    except ValidationError as cause:
        return JsonResponse({"error": " ".join(cause.messages)}, status=400)

    try:
        with transaction.atomic():
            user.set_password(password)
            user.save()
    except IntegrityError:
        return JsonResponse({"error": "An account with this email already exists."}, status=409)

    login(request, user)
    return _auth_response(request, user, status=201)


@csrf_protect
@require_POST
def sign_in(request):
    data, error = _request_data(request)
    if error:
        return error
    email = data.get("email")
    password = data.get("password")
    remember_me = data.get("remember_me", False)
    if not isinstance(email, str) or not isinstance(password, str):
        return JsonResponse({"error": "Email and password are required."}, status=400)
    if not isinstance(remember_me, bool):
        return JsonResponse({"error": "Remember me must be true or false."}, status=400)

    user = authenticate(
        request,
        username=email.strip().lower(),
        password=password,
    )
    if user is None:
        return JsonResponse({"error": "Email or password is incorrect."}, status=401)

    login(request, user)
    request.session.set_expiry(1209600 if remember_me else 0)
    return _auth_response(request, user)


@csrf_protect
@require_POST
@_require_authenticated
def sign_out(request):
    logout(request)
    return JsonResponse({"user": None})


@csrf_protect
@require_POST
@_require_authenticated
def gemini_live_token(request):
    if not settings.GEMINI_API_KEY:
        return JsonResponse(
            {"error": "Gemini is not configured. Add GEMINI_API_KEY to backend/.env and restart Django."},
            status=503,
        )

    data, error = _request_data(request)
    if error:
        return error

    language_code = data.get("language_code", "auto")
    if not isinstance(language_code, str) or language_code not in TRANSCRIPTION_LANGUAGE_CODES:
        return JsonResponse({"error": "Choose automatic detection, English, or Hindi."}, status=400)

    now = datetime.now(timezone.utc)
    token_config = {
        "uses": 1,
        "expireTime": (now + timedelta(minutes=30)).isoformat().replace("+00:00", "Z"),
        "newSessionExpireTime": (now + timedelta(minutes=1)).isoformat().replace("+00:00", "Z"),
    }
    gemini_request = Request(
        GEMINI_AUTH_TOKENS_URL,
        data=json.dumps(token_config).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Goog-Api-Key": settings.GEMINI_API_KEY,
        },
        method="POST",
    )
    try:
        with urlopen(gemini_request, timeout=12) as response:
            result = json.loads(response.read())
    except HTTPError as cause:
        detail = _gemini_error_detail(cause)
        return JsonResponse(
            {"error": f"Gemini token creation failed (HTTP {cause.code}): {detail}"},
            status=502,
        )
    except (TimeoutError, URLError):
        return JsonResponse({"error": "Could not reach Gemini to start transcription. Check your connection."}, status=502)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return JsonResponse({"error": "Gemini returned an invalid token response."}, status=502)

    token = result.get("name") if isinstance(result, dict) else None
    if not isinstance(token, str) or not token:
        return JsonResponse({"error": "Gemini did not return a usable live session token."}, status=502)

    token_response = JsonResponse({"token": token, "model": settings.GEMINI_LIVE_TRANSCRIBE_MODEL})
    token_response["Cache-Control"] = "no-store"
    token_response["Pragma"] = "no-cache"
    return token_response


def _transcription_data(transcription):
    return {
        "id": transcription.pk,
        "text": transcription.text,
        "language": transcription.language,
        "duration_seconds": transcription.duration_seconds,
        "has_audio": bool(transcription.audio_file),
        "created_at": transcription.created_at.isoformat(),
        "updated_at": transcription.updated_at.isoformat(),
    }


def _request_data(request):
    try:
        data = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None, JsonResponse({"error": "Request body must be valid JSON."}, status=400)
    if not isinstance(data, dict):
        return None, JsonResponse({"error": "Request body must be a JSON object."}, status=400)
    return data, None


def _transcription_request_data(request):
    if request.content_type and request.content_type.startswith("multipart/form-data"):
        try:
            if request.method == "POST":
                form_data = request.POST
                files = request.FILES
            else:
                form_data, files = MultiPartParser(
                    request.META,
                    request,
                    request.upload_handlers,
                    request.encoding,
                ).parse()
        except MultiPartParserError:
            return None, None, JsonResponse({"error": "Recording upload is malformed."}, status=400)

        data = form_data.dict()
        if "duration_seconds" in data:
            try:
                data["duration_seconds"] = int(data["duration_seconds"])
            except ValueError:
                pass
        return data, files.get("audio"), None

    data, error = _request_data(request)
    return data, None, error


def _validate_audio_file(audio_file):
    if audio_file is None:
        return None
    if audio_file.size > MAX_AUDIO_FILE_BYTES:
        return "Recording must be 24 MB or smaller."

    header = audio_file.read(44)
    audio_file.seek(0)
    if (
        len(header) != 44
        or header[:4] != b"RIFF"
        or header[8:12] != b"WAVE"
        or header[12:16] != b"fmt "
        or int.from_bytes(header[16:20], "little") != 16
        or int.from_bytes(header[20:22], "little") != 1
        or int.from_bytes(header[22:24], "little") != 1
        or int.from_bytes(header[24:28], "little") != 16000
        or int.from_bytes(header[28:32], "little") != 32000
        or int.from_bytes(header[32:34], "little") != 2
        or int.from_bytes(header[34:36], "little") != 16
        or header[36:40] != b"data"
    ):
        return "Recording must be a 16 kHz, mono, 16-bit PCM WAV file."

    data_size = int.from_bytes(header[40:44], "little")
    if (
        data_size == 0
        or data_size % 2
        or audio_file.size != data_size + 44
        or int.from_bytes(header[4:8], "little") != audio_file.size - 8
    ):
        return "Recording is incomplete or invalid."
    return None


def _store_transcription_audio(transcription, audio_file):
    previous_name = transcription.audio_file.name if transcription.audio_file else ""
    audio_file.seek(0)
    transcription.audio_file.save(f"{uuid.uuid4().hex}.wav", audio_file, save=False)
    new_name = transcription.audio_file.name
    try:
        transcription.save()
    except DatabaseError:
        default_storage.delete(new_name)
        transcription.audio_file.name = previous_name
        raise
    return previous_name, new_name


def _validated_fields(data, existing=None):
    text = data.get("text", existing.text if existing else None)
    if not isinstance(text, str) or not text.strip():
        return None, "Text is required."
    text = text.strip()
    if len(text) > 50000:
        return None, "Text must be 50,000 characters or fewer."

    language = data.get("language", existing.language if existing else "en-IN")
    if not isinstance(language, str) or not language.strip() or len(language.strip()) > 10:
        return None, "Language must be a non-empty language code of at most 10 characters."

    duration = data.get(
        "duration_seconds", existing.duration_seconds if existing else 0
    )
    if isinstance(duration, bool) or not isinstance(duration, int) or duration < 0:
        return None, "Duration must be a non-negative integer."

    return {
        "text": text,
        "language": language.strip(),
        "duration_seconds": duration,
    }, None


@require_http_methods(["GET", "POST"])
@csrf_protect
@_require_authenticated
def transcriptions_collection(request):
    if request.method == "GET":
        query = request.GET.get("q", "").strip()
        transcriptions = Transcription.objects.filter(user=request.user)
        if query:
            transcriptions = transcriptions.filter(text__icontains=query)
        results = [_transcription_data(item) for item in transcriptions]
        return JsonResponse({"results": results, "count": len(results)})

    data, audio_file, error = _transcription_request_data(request)
    if error:
        return error
    fields, validation_error = _validated_fields(data)
    if validation_error:
        return JsonResponse({"error": validation_error}, status=400)
    audio_error = _validate_audio_file(audio_file)
    if audio_error:
        return JsonResponse({"error": audio_error}, status=413 if audio_file.size > MAX_AUDIO_FILE_BYTES else 400)

    new_audio_name = ""
    try:
        with transaction.atomic():
            transcription = Transcription.objects.create(user=request.user, **fields)
            if audio_file:
                _, new_audio_name = _store_transcription_audio(transcription, audio_file)
    except (DatabaseError, OSError):
        if new_audio_name:
            default_storage.delete(new_audio_name)
        return JsonResponse({"error": "Could not save this transcription and its recording. Please try again."}, status=500)
    return JsonResponse(_transcription_data(transcription), status=201)


@require_http_methods(["GET", "PUT", "PATCH", "DELETE"])
@csrf_protect
@_require_authenticated
def transcription_detail(request, transcription_id):
    transcription = get_object_or_404(Transcription, pk=transcription_id, user=request.user)

    if request.method == "GET":
        return JsonResponse(_transcription_data(transcription))
    if request.method == "DELETE":
        transcription.delete()
        return HttpResponse(status=204)

    data, audio_file, error = _transcription_request_data(request)
    if error:
        return error
    fields, validation_error = _validated_fields(data, existing=transcription)
    if validation_error:
        return JsonResponse({"error": validation_error}, status=400)
    audio_error = _validate_audio_file(audio_file)
    if audio_error:
        return JsonResponse({"error": audio_error}, status=413 if audio_file.size > MAX_AUDIO_FILE_BYTES else 400)

    previous_audio_name = transcription.audio_file.name if transcription.audio_file else ""
    new_audio_name = ""
    try:
        with transaction.atomic():
            for field, value in fields.items():
                setattr(transcription, field, value)
            if audio_file:
                _, new_audio_name = _store_transcription_audio(transcription, audio_file)
            else:
                transcription.save()
    except (DatabaseError, OSError):
        if new_audio_name:
            default_storage.delete(new_audio_name)
        return JsonResponse({"error": "Could not update this transcription. Please try again."}, status=500)

    if previous_audio_name and new_audio_name and previous_audio_name != new_audio_name:
        default_storage.delete(previous_audio_name)
    return JsonResponse(_transcription_data(transcription))


@require_GET
@csrf_protect
@_require_authenticated
def transcription_audio(request, transcription_id):
    transcription = get_object_or_404(Transcription, pk=transcription_id, user=request.user)
    if not transcription.audio_file:
        return JsonResponse({"error": "No recording is stored for this transcription."}, status=404)

    try:
        audio = transcription.audio_file.open("rb")
    except FileNotFoundError:
        return JsonResponse({"error": "The stored recording is unavailable."}, status=404)

    response = FileResponse(audio, content_type="audio/wav")
    response["Cache-Control"] = "private, no-store"
    response["Content-Disposition"] = 'inline; filename="recording.wav"'
    response["X-Content-Type-Options"] = "nosniff"
    return response
