# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["kokoro-onnx>=0.4.9", "soundfile>=0.12", "numpy"]
# ///
"""Record the Shatterdome Commander: assets/voice/commander-lines.json -> .ogg + .m4a + voice-manifest.json.

    uv run scripts/generate_commander_vo.py

Speech is made on this machine (Kokoro, ONNX, CPU). The model is downloaded once (~120 MB) into
scripts/.cache/. `--engine piper` uses a local `piper` binary and voice; `--engine edge` sends the
lines to Microsoft's online voices and only runs when asked for by name. The radio sound is not
baked in: the TV adds it live, so clips stay clean.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LINES = ROOT / "assets/voice/commander-lines.json"
OUT = ROOT / "web/public/assets/voice/commander"
CACHE = ROOT / "scripts/.cache/kokoro"
BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
FILES = {"kokoro-v1.0.int8.onnx": 60_000_000, "voices-v1.0.bin": 10_000_000}


def fetch(name: str, least: int) -> Path:
    path = CACHE / name
    if path.exists() and path.stat().st_size >= least:
        return path
    CACHE.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(path.suffix + ".part")
    print(f"downloading {name} ...", flush=True)
    req = urllib.request.Request(BASE + name, headers={"User-Agent": "python"})
    with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    if part.stat().st_size < least:
        sys.exit(f"{name}: download is too small ({part.stat().st_size} bytes)")
    part.rename(path)
    return path


def spoken(text: str) -> str:
    """Dashes become commas so every engine takes a breath there."""
    return re.sub(r"\s*—\s*", ", ", text)


def kokoro(cfg, args):
    import soundfile as sf
    from kokoro_onnx import Kokoro

    tts = Kokoro(str(fetch("kokoro-v1.0.int8.onnx", FILES["kokoro-v1.0.int8.onnx"])), str(fetch("voices-v1.0.bin", FILES["voices-v1.0.bin"])))
    voice = args.voice or cfg["voice"]["kokoro"]
    lang = "en-gb" if voice.startswith("b") else "en-us"

    def say(text, speed, wav):
        samples, rate = tts.create(spoken(text), voice=voice, speed=speed, lang=lang)
        sf.write(wav, samples, rate)

    return voice, say


def piper(cfg, args):
    if not shutil.which("piper"):
        sys.exit("piper is not installed")
    voice = args.voice or cfg["voice"]["piper"]

    def say(text, speed, wav):
        subprocess.run(["piper", "--model", voice, "--length_scale", f"{1 / speed:.3f}", "--output_file", wav], input=spoken(text).encode(), check=True, capture_output=True)

    return voice, say


def edge(cfg, args):
    if not shutil.which("edge-tts"):
        sys.exit("edge-tts is not installed")
    voice = args.voice or cfg["voice"]["edge"]

    def say(text, speed, wav):
        subprocess.run(["edge-tts", "--voice", voice, f"--rate={round((speed - 1) * 100):+d}%", "--text", spoken(text), "--write-media", wav], check=True, capture_output=True)

    return voice, say


def seconds(path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True)
    return float(r.stdout)


# Trim the silence at both ends, then level every line to the same loudness.
TRIM = "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--engine", choices=["kokoro", "piper", "edge"], default="kokoro")
    ap.add_argument("--voice", help="override the voice in commander-lines.json")
    ap.add_argument("--force", action="store_true", help="re-record lines that have not changed")
    args = ap.parse_args()
    cfg = json.loads(LINES.read_text())
    OUT.mkdir(parents=True, exist_ok=True)
    man_path = OUT / "voice-manifest.json"
    old = json.loads(man_path.read_text())["clips"] if man_path.exists() else {}
    voice = say = None
    clips = {}
    for line in cfg["lines"]:
        lid = line["id"]
        chosen = args.voice or cfg["voice"][args.engine]
        key = hashlib.sha256(json.dumps([args.engine, chosen, cfg["speed"], line.get("max_ms"), line["text"]]).encode()).hexdigest()[:16]
        ogg, m4a = OUT / f"{lid}.ogg", OUT / f"{lid}.m4a"
        if not args.force and old.get(lid, {}).get("key") == key and ogg.exists() and m4a.exists():
            clips[lid] = old[lid]
            continue
        if say is None:
            voice, say = {"kokoro": kokoro, "piper": piper, "edge": edge}[args.engine](cfg, args)
        with tempfile.TemporaryDirectory() as tmp:
            raw, cut, wav = (os.path.join(tmp, n) for n in ("raw.wav", "cut.wav", "out.wav"))
            speed = cfg["speed"]
            limit = line.get("max_ms", 1e9) / 1000
            for _ in range(4):  # speak faster until the line fits the time the game gives it
                say(line["text"], speed, raw)
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-af", TRIM, cut], check=True)
                sec = seconds(cut)
                if sec <= limit or speed >= 1.5:
                    break
                speed = min(1.5, speed * sec / limit * 1.02)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", cut, "-af", "loudnorm=I=-16:TP=-1.5:LRA=7", "-ar", "48000", "-ac", "1", wav], check=True)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "libvorbis", "-q:a", "5", str(ogg)], check=True)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(m4a)], check=True)
        dur = seconds(ogg)
        clips[lid] = {"ogg": f"/assets/voice/commander/{lid}.ogg", "m4a": f"/assets/voice/commander/{lid}.m4a", "durationSec": round(dur, 3), "key": key}
        print(f"{lid:22} {dur:5.2f}s  x{speed:.2f}{'  OVER ' + str(limit) if dur > limit + 0.05 else ''}", flush=True)
    for f in OUT.iterdir():
        if f.suffix in (".ogg", ".m4a") and f.stem not in clips:
            f.unlink()
    man_path.write_text(json.dumps({"version": 1, "engine": args.engine, "voice": args.voice or cfg["voice"][args.engine], "clips": clips}, indent=2) + "\n")
    print(f"{len(clips)} lines in {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
