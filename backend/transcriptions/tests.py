import json
import tempfile
import wave
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase, override_settings
from django.test.client import BOUNDARY, MULTIPART_CONTENT, encode_multipart

from .models import Transcription


class AuthApiTests(TestCase):
    def test_registration_creates_account_and_starts_session(self):
        response = self.client.post(
            "/api/auth/register",
            data=json.dumps(
                {
                    "full_name": "Asha Sharma",
                    "email": "asha@example.com",
                    "password": "Vaani-Strong-Password-42",
                }
            ),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["user"]["email"], "asha@example.com")
        self.assertTrue(response.json()["csrfToken"])
        self.assertEqual(get_user_model().objects.count(), 1)
        self.assertEqual(self.client.get("/api/auth/session").json()["user"]["full_name"], "Asha Sharma")

    def test_registration_rejects_duplicate_email_and_weak_password(self):
        user_model = get_user_model()
        user_model.objects.create_user(
            username="asha@example.com",
            email="asha@example.com",
            password="Vaani-Strong-Password-42",
        )
        duplicate = self.client.post(
            "/api/auth/register",
            data=json.dumps(
                {
                    "full_name": "Another Asha",
                    "email": "ASHA@example.com",
                    "password": "Another-Strong-Password-99",
                }
            ),
            content_type="application/json",
        )
        weak_password = self.client.post(
            "/api/auth/register",
            data=json.dumps(
                {
                    "full_name": "Asha Sharma",
                    "email": "new@example.com",
                    "password": "password",
                }
            ),
            content_type="application/json",
        )
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(weak_password.status_code, 400)
        self.assertEqual(user_model.objects.count(), 1)

    def test_auth_mutations_require_csrf_and_login_logout_work(self):
        client = Client(enforce_csrf_checks=True)
        without_csrf = client.post(
            "/api/auth/register",
            data=json.dumps(
                {
                    "full_name": "Asha Sharma",
                    "email": "asha@example.com",
                    "password": "Vaani-Strong-Password-42",
                }
            ),
            content_type="application/json",
            HTTP_ORIGIN="http://127.0.0.1:5173",
        )
        self.assertEqual(without_csrf.status_code, 403)

        csrf = client.get("/api/auth/csrf").json()["csrfToken"]
        create = client.post(
            "/api/auth/register",
            data=json.dumps(
                {
                    "full_name": "Asha Sharma",
                    "email": "asha@example.com",
                    "password": "Vaani-Strong-Password-42",
                }
            ),
            content_type="application/json",
            HTTP_ORIGIN="http://127.0.0.1:5173",
            HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(create.status_code, 201)

        client.logout()
        csrf = client.get("/api/auth/csrf").json()["csrfToken"]
        sign_in = client.post(
            "/api/auth/login",
            data=json.dumps(
                {"email": "asha@example.com", "password": "Vaani-Strong-Password-42"}
            ),
            content_type="application/json",
            HTTP_ORIGIN="http://127.0.0.1:5173",
            HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(sign_in.status_code, 200)
        csrf = sign_in.json()["csrfToken"]
        sign_out = client.post(
            "/api/auth/logout",
            data="{}",
            content_type="application/json",
            HTTP_ORIGIN="http://127.0.0.1:5173",
            HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(sign_out.status_code, 200)
        self.assertIsNone(client.get("/api/auth/session").json()["user"])

    def test_transcriptions_require_authentication(self):
        response = self.client.get("/api/transcriptions")
        self.assertEqual(response.status_code, 401)


class TranscriptionApiTests(TestCase):
    def setUp(self):
        user = get_user_model().objects.create_user(
            username="owner@example.com",
            email="owner@example.com",
            password="Vaani-Strong-Password-42",
        )
        self.client.login(username=user.username, password="Vaani-Strong-Password-42")

    def make_wav_recording(self, sample=b"\x00\x00"):
        buffer = BytesIO()
        with wave.open(buffer, "wb") as recording:
            recording.setnchannels(1)
            recording.setsampwidth(2)
            recording.setframerate(16000)
            recording.writeframes(sample * 1600)
        return buffer.getvalue()

    def test_vite_loopback_origin_is_allowed_by_cors(self):
        response = self.client.options(
            "/api/transcriptions",
            HTTP_ORIGIN="http://127.0.0.1:5173",
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
        )
        self.assertEqual(response.status_code, 204)
        self.assertEqual(
            response["Access-Control-Allow-Origin"],
            "http://127.0.0.1:5173",
        )
        self.assertEqual(response["Access-Control-Allow-Credentials"], "true")
        self.assertIn("X-CSRFToken", response["Access-Control-Allow-Headers"])

    @override_settings(GEMINI_API_KEY="test-gemini-secret")
    def test_gemini_token_is_single_use_and_short_lived(self):
        with patch("transcriptions.views.urlopen") as provider_response:
            provider_response.return_value.__enter__.return_value.read.return_value = json.dumps(
                {"name": "ephemeral-token"}
            ).encode()
            response = self.client.post(
                "/api/speech/live-token",
                data=json.dumps({"language_code": "auto"}),
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "token": "ephemeral-token",
            "model": "gemini-3.5-transcribe-live",
        })
        self.assertEqual(response["Cache-Control"], "no-store")
        request = provider_response.call_args.args[0]
        config = json.loads(request.data)
        self.assertEqual(
            set(config),
            {"uses", "expireTime", "newSessionExpireTime"},
        )
        self.assertEqual(config["uses"], 1)
        self.assertNotIn("liveConnectConstraints", config)
        self.assertNotIn("config", config)
        self.assertNotIn("test-gemini-secret", response.content.decode())

    def test_gemini_token_rejects_missing_key_and_invalid_language(self):
        with override_settings(GEMINI_API_KEY=""):
            missing_key = self.client.post(
                "/api/speech/live-token",
                data="{}",
                content_type="application/json",
            )
        with override_settings(GEMINI_API_KEY="test-gemini-secret"):
            invalid_language = self.client.post(
                "/api/speech/live-token",
                data=json.dumps({"language_code": "fr-FR"}),
                content_type="application/json",
            )

        self.assertEqual(missing_key.status_code, 503)
        self.assertEqual(invalid_language.status_code, 400)

    @override_settings(GEMINI_API_KEY="test-gemini-secret")
    def test_gemini_token_accepts_a_hindi_language_hint(self):
        with patch("transcriptions.views.urlopen") as provider_response:
            provider_response.return_value.__enter__.return_value.read.return_value = json.dumps(
                {"name": "ephemeral-token"}
            ).encode()
            response = self.client.post(
                "/api/speech/live-token",
                data=json.dumps({"language_code": "hi-IN"}),
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["token"], "ephemeral-token")

    @override_settings(GEMINI_API_KEY="test-gemini-secret")
    def test_gemini_provider_errors_are_reported_without_leaking_details(self):
        with patch(
            "transcriptions.views.urlopen",
            side_effect=HTTPError(
                "https://generativelanguage.googleapis.com",
                429,
                "Bad Request",
                None,
                BytesIO(json.dumps({
                    "error": {
                        "message": "Invalid transcription config for key test-gemini-secret"
                    }
                }).encode()),
            ),
        ):
            response = self.client.post(
                "/api/speech/live-token",
                data=json.dumps({"language_code": "hi-IN"}),
                content_type="application/json",
            )

        self.assertEqual(response.status_code, 502)
        self.assertIn("HTTP 429", response.json()["error"])
        self.assertIn("Invalid transcription config", response.json()["error"])
        self.assertNotIn("test-gemini-secret", response.content.decode())

    def test_create_search_update_and_delete_transcription(self):
        created = self.client.post(
            "/api/transcriptions",
            data=json.dumps(
                {
                    "text": "Namaste, how are you?",
                    "language": "hi-IN",
                    "duration_seconds": 12,
                }
            ),
            content_type="application/json",
        )
        self.assertEqual(created.status_code, 201)
        transcription_id = created.json()["id"]

        search = self.client.get("/api/transcriptions?q=Namaste")
        self.assertEqual(search.json()["count"], 1)

        updated = self.client.patch(
            f"/api/transcriptions/{transcription_id}",
            data=json.dumps({"text": "Namaste, kaise ho?"}),
            content_type="application/json",
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["language"], "hi-IN")

        deleted = self.client.delete(f"/api/transcriptions/{transcription_id}")
        self.assertEqual(deleted.status_code, 204)
        self.assertFalse(Transcription.objects.exists())

    def test_create_rejects_empty_text_and_invalid_duration(self):
        for payload in (
            {"text": "  "},
            {"text": "Hello", "duration_seconds": -1},
            {"text": "Hello", "duration_seconds": True},
        ):
            response = self.client.post(
                "/api/transcriptions",
                data=json.dumps(payload),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, 400)

    def test_recording_is_private_playable_and_deleted_with_transcription(self):
        wav_data = self.make_wav_recording()
        with tempfile.TemporaryDirectory() as media_root:
            with override_settings(MEDIA_ROOT=media_root):
                created = self.client.post(
                    "/api/transcriptions",
                    data={
                        "text": "Test recording",
                        "language": "en-IN",
                        "duration_seconds": "1",
                        "audio": SimpleUploadedFile(
                            "recording.wav",
                            wav_data,
                            content_type="audio/wav",
                        ),
                    },
                )
                self.assertEqual(created.status_code, 201)
                self.assertTrue(created.json()["has_audio"])
                transcription_id = created.json()["id"]
                transcription = Transcription.objects.get(pk=transcription_id)
                stored_path = Path(media_root) / transcription.audio_file.name
                self.assertTrue(stored_path.is_file())

                playback = self.client.get(
                    f"/api/transcriptions/{transcription_id}/audio"
                )
                self.assertEqual(playback.status_code, 200)
                self.assertEqual(playback["Content-Type"], "audio/wav")
                self.assertEqual(b"".join(playback.streaming_content), wav_data)

                self.client.logout()
                other_user = get_user_model().objects.create_user(
                    username="other@example.com",
                    email="other@example.com",
                    password="Vaani-Strong-Password-42",
                )
                self.client.login(
                    username=other_user.username,
                    password="Vaani-Strong-Password-42",
                )
                self.assertEqual(
                    self.client.get(
                        f"/api/transcriptions/{transcription_id}/audio"
                    ).status_code,
                    404,
                )

                self.client.logout()
                self.client.login(
                    username="owner@example.com",
                    password="Vaani-Strong-Password-42",
                )
                deleted = self.client.delete(
                    f"/api/transcriptions/{transcription_id}"
                )
                self.assertEqual(deleted.status_code, 204)
                self.assertFalse(stored_path.exists())

    def test_updating_transcription_replaces_audio_and_json_edits_preserve_it(self):
        first_wav = self.make_wav_recording()
        second_wav = self.make_wav_recording(b"\x01\x00")
        with tempfile.TemporaryDirectory() as media_root:
            with override_settings(MEDIA_ROOT=media_root):
                created = self.client.post(
                    "/api/transcriptions",
                    data={
                        "text": "Original transcript",
                        "audio": SimpleUploadedFile(
                            "first.wav", first_wav, content_type="audio/wav"
                        ),
                    },
                )
                transcription_id = created.json()["id"]
                transcription = Transcription.objects.get(pk=transcription_id)
                previous_path = Path(media_root) / transcription.audio_file.name

                text_update = self.client.patch(
                    f"/api/transcriptions/{transcription_id}",
                    data=json.dumps({"text": "Edited transcript"}),
                    content_type="application/json",
                )
                self.assertEqual(text_update.status_code, 200)
                self.assertTrue(text_update.json()["has_audio"])
                self.assertTrue(previous_path.is_file())

                audio_update = self.client.generic(
                    "PATCH",
                    f"/api/transcriptions/{transcription_id}",
                    data=encode_multipart(
                        BOUNDARY,
                        {
                            "text": "Edited transcript",
                            "audio": SimpleUploadedFile(
                                "second.wav", second_wav, content_type="audio/wav"
                            ),
                        },
                    ),
                    content_type=MULTIPART_CONTENT,
                )
                self.assertEqual(audio_update.status_code, 200, audio_update.content.decode())
                updated = Transcription.objects.get(pk=transcription_id)
                new_path = Path(media_root) / updated.audio_file.name
                self.assertNotEqual(previous_path, new_path)
                self.assertFalse(previous_path.exists())
                self.assertTrue(new_path.is_file())
                playback = self.client.get(
                    f"/api/transcriptions/{transcription_id}/audio"
                )
                self.assertEqual(b"".join(playback.streaming_content), second_wav)

    def test_recording_upload_rejects_invalid_wav_and_oversized_files(self):
        invalid_audio = SimpleUploadedFile(
            "recording.wav",
            b"not a valid WAV",
            content_type="audio/wav",
        )
        invalid = self.client.post(
            "/api/transcriptions",
            data={"text": "Invalid audio", "audio": invalid_audio},
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertFalse(Transcription.objects.exists())

        with patch("transcriptions.views.MAX_AUDIO_FILE_BYTES", 10):
            oversized = self.client.post(
                "/api/transcriptions",
                data={
                    "text": "Oversized audio",
                    "audio": SimpleUploadedFile(
                        "recording.wav",
                        self.make_wav_recording(),
                        content_type="audio/wav",
                    ),
                },
            )
        self.assertEqual(oversized.status_code, 413)
        self.assertFalse(Transcription.objects.exists())

    def test_transcriptions_are_isolated_between_users(self):
        created = self.client.post(
            "/api/transcriptions",
            data=json.dumps({"text": "Private notes"}),
            content_type="application/json",
        )
        self.assertEqual(created.status_code, 201)

        self.client.logout()
        other_user = get_user_model().objects.create_user(
            username="other@example.com",
            email="other@example.com",
            password="Vaani-Strong-Password-42",
        )
        self.client.login(username=other_user.username, password="Vaani-Strong-Password-42")
        self.assertEqual(self.client.get("/api/transcriptions").json()["count"], 0)
        self.assertEqual(
            self.client.get(f"/api/transcriptions/{created.json()['id']}").status_code,
            404,
        )
