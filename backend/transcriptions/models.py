from django.conf import settings
from django.db import models
from django.db.models.signals import post_delete
from django.dispatch import receiver


class Transcription(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="transcriptions",
        null=True,
        blank=True,
    )
    text = models.TextField()
    language = models.CharField(max_length=10, default="en-IN")
    duration_seconds = models.PositiveIntegerField(default=0)
    audio_file = models.FileField(
        upload_to="transcriptions/audio/",
        blank=True,
        null=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"Transcription {self.pk} ({self.created_at:%Y-%m-%d})"


@receiver(post_delete, sender=Transcription)
def delete_transcription_audio(sender, instance, **kwargs):
    if instance.audio_file:
        instance.audio_file.delete(save=False)
