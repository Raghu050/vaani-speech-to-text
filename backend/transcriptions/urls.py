from django.urls import path

from . import views


urlpatterns = [
    path("auth/csrf", views.csrf_token, name="csrf-token"),
    path("auth/session", views.auth_session, name="auth-session"),
    path("auth/register", views.register, name="register"),
    path("auth/login", views.sign_in, name="login"),
    path("auth/logout", views.sign_out, name="logout"),
    path("speech/live-token", views.gemini_live_token, name="gemini-live-token"),
    path("transcriptions", views.transcriptions_collection, name="transcriptions"),
    path("transcriptions/<int:transcription_id>/audio", views.transcription_audio, name="transcription-audio"),
    path("transcriptions/<int:transcription_id>", views.transcription_detail, name="transcription-detail"),
]
