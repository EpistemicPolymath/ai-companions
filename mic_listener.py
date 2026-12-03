import time
import numpy as np
import requests
import sounddevice as sd
from faster_whisper import WhisperModel

MIC_DEVICE_INDEX = 9  # Other options include 3, 10, 44, 94
SAMPLE_RATE = 16000
BLOCK_SECONDS = 0.25
SILENCE_THRESHOLD = 0.012
SILENCE_HANG_SECONDS = 0.55 # Old 0.8 Tightens transcription
MIN_SPEECH_SECONDS = 0.5
ENDPOINT = "http://127.0.0.1:3777/mic"

print("[Mic] Loading Faster-Whisper 'base.en' model...")
model = WhisperModel("base.en", device="cpu", compute_type="int8")
print("[Mic] Listening! Speak normally (say 'Vex', 'Zuzu', or ask a question to trigger).")

speech_chunks = []
silence_duration = 0.0
is_speaking = False

def callback(indata, frames, time_info, status):
    global speech_chunks, silence_duration, is_speaking
    mono = indata[:, 0].copy()
    rms = float(np.sqrt(np.mean(mono ** 2)))

    if rms >= SILENCE_THRESHOLD:
        is_speaking = True
        silence_duration = 0.0
        speech_chunks.append(mono)
    elif is_speaking:
        silence_duration += BLOCK_SECONDS
        speech_chunks.append(mono)

with sd.InputStream(
    device=MIC_DEVICE_INDEX,
    samplerate=SAMPLE_RATE,
    channels=1,
    dtype="float32",
    blocksize=int(SAMPLE_RATE * BLOCK_SECONDS),
    callback=callback,
):
    while True:
        time.sleep(0.1)
        if is_speaking and silence_duration >= SILENCE_HANG_SECONDS:
            audio = np.concatenate(speech_chunks)
            speech_chunks = []
            is_speaking = False
            silence_duration = 0.0

            if len(audio) / SAMPLE_RATE < MIN_SPEECH_SECONDS:
                continue

            segments, _ = model.transcribe(audio, language="en")
            text = " ".join(seg.text.strip() for seg in segments).strip()
            if text:
                print(f"[Heard] {text}")
                try:
                    requests.post(ENDPOINT, json={"text": text}, timeout=2)
                except Exception as e:
                    print(f"[Mic] Could not reach index.js: {e}")