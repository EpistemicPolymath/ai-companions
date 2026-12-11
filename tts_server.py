import io
import os
import signal
import threading
import time
import numpy as np
import soundfile as sf
from fastapi import FastAPI, Response
from pydantic import BaseModel
from kokoro import KPipeline

app = FastAPI()

# Load American English pipeline once into system RAM on CPU (0 MB VRAM)
pipeline = KPipeline(lang_code="a", device="cpu")


class TTSRequest(BaseModel):
    text: str
    voice: str = "af_heart"
    speed: float = 1.0


@app.post("/shutdown")
def shutdown_server():
    def _exit_soon():
        time.sleep(0.2)
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=_exit_soon, daemon=True).start()
    return {"ok": True, "message": "Shutting down TTS server..."}


@app.post("/tts")
def generate_tts(req: TTSRequest):
    audio_chunks = []
    for idx, (_, _, audio) in enumerate(pipeline(req.text, voice=req.voice, speed=req.speed)):
        audio_chunks.append(audio)

    if not audio_chunks:
        print("[TTS] No audio chunks generated; returning 204.")
        return Response(status_code=204)

    full_audio = np.concatenate(audio_chunks)

    buf = io.BytesIO()
    sf.write(buf, full_audio, 24000, format="WAV")
    wav_bytes = buf.getvalue()
    return Response(content=wav_bytes, media_type="audio/wav")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8880)