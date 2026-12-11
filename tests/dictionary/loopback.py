"""Capture the default WASAPI playback endpoint, without opening any microphones."""
import hashlib
import json
import sys
import wave

import numpy as np
import soundcard as sc


speaker = sc.default_speaker()
endpoint = sc.get_microphone(speaker.id, include_loopback=True)
if not endpoint.isloopback:
    raise RuntimeError("The selected device must be a playback loopback endpoint")
with endpoint.recorder(samplerate=48000, channels=2, blocksize=2048) as recorder:
    print("ready", flush=True)
    frames = recorder.record(numframes=120000)
pcm = (np.clip(frames, -1, 1) * 32767).astype("<i2").tobytes()
with wave.open(sys.argv[1], "wb") as file:
    file.setparams((2, 2, 48000, 0, "NONE", "not compressed"))
    file.writeframes(pcm)
print(json.dumps({
    "device": speaker.name,
    "peak": float(np.max(np.abs(frames))),
    "rms": float(np.sqrt(np.mean(np.square(frames)))),
    "frames": len(frames),
    "sha256": hashlib.sha256(pcm).hexdigest(),
}))
