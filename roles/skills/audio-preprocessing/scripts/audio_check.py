"""Summary of the WAV files under a folder: rate, channels, length, peak, clipping. Standard library only.
Usage: python3 audio_check.py FOLDER [limit]"""
import array
import sys
import wave
from collections import Counter
from pathlib import Path

root = Path(sys.argv[1])
limit = int(sys.argv[2]) if len(sys.argv) > 2 else 2000
rates, channels, seconds, clipped, silent, bad = Counter(), Counter(), [], [], [], []
for path in sorted(root.rglob("*.wav"))[:limit]:
    try:
        with wave.open(str(path)) as w:
            rates[w.getframerate()] += 1
            channels[w.getnchannels()] += 1
            seconds.append(w.getnframes() / w.getframerate())
            if w.getsampwidth() != 2:
                continue  # levels are read for 16-bit files only
            data = array.array("h", w.readframes(w.getnframes()))
            peak = max((abs(x) for x in data), default=0)
            if sum(1 for x in data if abs(x) >= 32767) >= 3:
                clipped.append(str(path))
            if peak < 100:
                silent.append(str(path))
    except Exception as error:
        bad.append(f"{path}: {error}")
print("files", len(seconds), "unreadable", len(bad))
print("sample rates", dict(rates), "channels", dict(channels))
if seconds:
    seconds.sort()
    print(f"seconds min {seconds[0]:.2f} median {seconds[len(seconds) // 2]:.2f} max {seconds[-1]:.2f} total hours {sum(seconds) / 3600:.2f}")
for name, items in (("clipped", clipped), ("near silent", silent), ("unreadable", bad)):
    print(name, len(items), *items[:5], sep="\n  ")
