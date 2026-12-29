# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["qwen-tts==0.1.1", "torch>=2.6,<2.9", "torchaudio>=2.6,<2.9", "faster-whisper>=1.1,<2", "pyloudnorm>=0.1.1", "soundfile>=0.12", "numpy"]
# [tool.uv.sources]
# torch = { index = "pytorch-cuda" }
# torchaudio = { index = "pytorch-cuda" }
# [[tool.uv.index]]
# name = "pytorch-cuda"
# url = "https://download.pytorch.org/whl/cu126"
# explicit = true
# ///
"""Record the base commander: assets/voice/commander-lines.json -> .ogg + .m4a + voice-manifest.json.

    uv run scripts/generate_commander_vo.py --takes 4

Speech is made on this machine with Qwen3-TTS (NVIDIA GPU in bfloat16, or the CPU if there is none),
in two stages. The models (~4.5 GB each) are downloaded once into scripts/.cache/.

  1. The voice, once: VoiceDesign invents a speaker from "voice_design" in commander-lines.json. Of
     several auditions the clearest, deepest one whose sentences fall at the end is kept as
     assets/voice/commander_ref.wav (its words are in commander_ref.txt).
  2. The lines: Base clones that recording for every line, so the commander is always the same person.
     A small speech recogniser checks the words of every take and the pitch tracker its cadence.

The radio sound is not baked in: the TV adds it live.

    --ref-wav FILE        clone this recording instead (5-20 s of one person speaking, quiet room)
    --ref-text "..."      the words spoken in it (default: FILE.txt next to it, or the recogniser's guess)
    --redesign            audition a new voice even though commander_ref.wav exists
    --only id,id          just these lines
    --force               record again even if nothing changed
    --dry-run             no model: write placeholder tones, to test trimming, levels and the manifest
"""
import argparse, hashlib, json, os, re, subprocess, sys, tempfile, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LINES = ROOT / "assets/voice/commander-lines.json"
OUT = ROOT / "web/public/assets/voice/commander"
os.environ.setdefault("HF_HOME", str(ROOT / "scripts/.cache/huggingface"))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

import numpy as np

DESIGN, BASE = "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign", "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
REF = ROOT / "assets/voice/commander_ref.wav"
RATE = 48000
LEAD, TAIL = 0.040, 0.090  # seconds of air kept around the words
LUFS, PEAK = -16.0, -1.5


def spoken(text: str) -> str:
    """What the model is given. Capitals, "!" and "..." are for the captions: they make it spell, cheer
    or laugh. A sentence break gives the same beat, a dash is a breath."""
    text = re.sub(r"\b[A-Z]{2,}(?:['’][A-Z]+)?\b", lambda m: m[0].lower(), text).replace("!", ".")
    text = re.sub(r"\s*\.\.\.\s*", " ", re.sub(r"\s*—\s*", ", ", text))
    return re.sub(r"(^|[.?]\s+)([a-z])", lambda m: m[1] + m[2].upper(), text)


def words(text: str) -> list[str]:
    return re.sub(r"[^a-z0-9 ]", "", re.sub(r"[-—.]+", " ", text.lower())).replace("category 5", "category five").split()


def word_errors(want: list[str], got: list[str]) -> float:
    row = list(range(len(got) + 1))
    for i, w in enumerate(want, 1):
        prev, row[0] = row[0], i
        for j, g in enumerate(got, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (w != g))
    return row[-1] / max(1, len(want))


def cadence(x, rate) -> tuple[float, float]:
    """(median pitch in Hz, semitones the phrase endings sit below it; negative = they rise)."""
    import librosa

    y = librosa.resample(np.asarray(x, np.float32), orig_sr=rate, target_sr=16000)
    f0, voiced, _ = librosa.pyin(y, fmin=50, fmax=350, sr=16000, frame_length=1024, hop_length=160)
    f0 = np.where(voiced, f0, np.nan)
    if np.isfinite(f0).sum() < 20:
        return 0.0, 0.0
    mid = float(np.nanmedian(f0))
    level = librosa.feature.rms(y=y, frame_length=1024, hop_length=160)[0][: len(f0)]
    quiet = level < level.max() * 0.04
    falls, run = [], 0
    ends = [i for i in range(len(f0)) if quiet[i] and i and not quiet[i - 1] and quiet[i : i + 15].all()] or [len(f0)]
    for e in ends:
        tail = f0[max(run, e - 60) : e]
        tail = tail[np.isfinite(tail)][-14:]
        if len(tail) >= 5:
            falls.append(12 * np.log2(mid / np.median(tail)))
        run = e
    return mid, float(np.mean(falls)) if falls else 0.0


class Qwen:
    def __init__(self, name):
        import torch
        from qwen_tts import Qwen3TTSModel

        self.torch = torch
        cuda = torch.cuda.is_available()
        where = {"device_map": "cuda:0", "dtype": torch.bfloat16} if cuda else {"device_map": "cpu", "dtype": torch.float32}
        try:
            import flash_attn  # noqa: F401
            attn = "flash_attention_2" if cuda else "sdpa"
        except ImportError:
            attn = "sdpa"
        print(f"{name} on {'GPU' if cuda else 'CPU'} ({attn})", flush=True)
        self.model = Qwen3TTSModel.from_pretrained(name, attn_implementation=attn, **where)

    def common(self, text, seed):
        self.torch.manual_seed(seed)
        # 12.5 frames per second: enough for a slow reading, short enough to stop a runaway.
        return {"text": spoken(text), "language": "English", "max_new_tokens": int(12.5 * (4 + 0.7 * len(words(text)))), "temperature": 0.7}

    def design(self, text, voice, seed):
        wavs, rate = self.model.generate_voice_design(instruct=voice, **self.common(text, seed))
        return np.asarray(wavs[0], dtype=np.float32), rate

    def hear(self, wav, text):
        self.prompt = self.model.create_voice_clone_prompt(ref_audio=str(wav), ref_text=text)

    def say(self, line, seed):
        wavs, rate = self.model.generate_voice_clone(voice_clone_prompt=self.prompt, **self.common(line["text"], seed))
        return np.asarray(wavs[0], dtype=np.float32), rate

    def close(self):
        import gc

        del self.model
        gc.collect()
        if self.torch.cuda.is_available():
            self.torch.cuda.empty_cache()


class Ear:
    def __init__(self):
        from faster_whisper import WhisperModel

        self.model = WhisperModel("small.en", device="cpu", compute_type="int8")

    def __call__(self, x, rate) -> str:
        import librosa

        y = librosa.resample(np.asarray(x, np.float32), orig_sr=rate, target_sr=16000)
        return " ".join(s.text.strip() for s in self.model.transcribe(y, language="en", beam_size=5)[0])


def audition(cfg, count, ear):
    """Stage 1: invent the speaker, keep the best audition as the reference recording."""
    import soundfile

    engine, tries = Qwen(DESIGN), []
    for k in range(count):
        raw, rate = engine.design(cfg["reference_text"], cfg["voice_design"], 1000 + k)
        x = trim(raw, rate)
        err = word_errors(words(cfg["reference_text"]), words(ear(x, rate)))
        pitch, fall = cadence(x, rate)
        # Clear words first; then low, with sentences that come down at the end.
        score = 40 * max(0, err - 0.04) + 12 * np.log2(max(pitch, 50) / 80) - min(fall, 4)
        tries.append((score, k, x, rate))
        print(f"  voice {k + 1}: {len(x) / rate:.1f}s  {pitch:.0f} Hz  endings fall {fall:+.1f} st  errors {err:.0%}  score {score:.1f}", flush=True)
    engine.close()
    _, k, x, rate = min(tries, key=lambda t: t[0])
    soundfile.write(REF, x, rate, subtype="PCM_16")
    REF.with_suffix(".txt").write_text(spoken(cfg["reference_text"]) + "\n")
    print(f"voice {k + 1} is the commander: {REF.relative_to(ROOT)}", flush=True)


class Tone:
    """Stand-in for the model: a tone as long as the line would take, with silence round it."""

    def say(self, line, seed):
        rate, sec = 24000, 0.32 * len(words(line["text"]))
        t = np.arange(int(rate * sec)) / rate
        quiet = np.zeros(int(rate * (0.3 + 0.1 * (seed % 3))), np.float32)
        return np.concatenate([quiet, (0.2 * np.sin(2 * np.pi * 180 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t))).astype(np.float32), quiet]), rate


def trim(x, rate):
    """Cut the silence at both ends, keeping a little air so no consonant is clipped."""
    n = int(rate * 0.010)
    frames = x[: len(x) // n * n].reshape(-1, n)
    level = np.sqrt((frames**2).mean(1) + 1e-12)
    loud = np.flatnonzero(level > max(level.max() * 0.02, 1e-4))
    a, b = max(0, loud[0] * n - int(rate * LEAD)), min(len(x), (loud[-1] + 1) * n + int(rate * TAIL))
    y = x[a:b].copy()
    f = int(rate * 0.006)
    y[:f] *= np.linspace(0, 1, f)
    y[-f:] *= np.linspace(1, 0, f)
    # Too little silence in the recording itself: add what is missing.
    return np.concatenate([np.zeros(max(0, int(rate * LEAD) - (loud[0] * n - a)), np.float32), y])


def master(x, rate):
    """One loudness for every line. Peaks above the ceiling are limited, not clipped."""
    import pyloudnorm

    meter = pyloudnorm.Meter(rate, block_size=min(0.4, len(x) / rate * 0.9))
    gain = 0.0
    for _ in range(4):  # the limiter takes a little level back; make it up
        y = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-", "-af",
                            f"volume={gain:.3f}dB,aresample={RATE * 4},alimiter=limit={10 ** (PEAK / 20):.4f}:attack=2:release=40:level=0:latency=1,aresample={RATE}",
                            "-f", "f32le", "-"], input=x.tobytes(), capture_output=True, check=True).stdout
        y = np.frombuffer(y, np.float32)
        off = LUFS - pyloudnorm.Meter(RATE, block_size=meter.block_size).integrated_loudness(y)
        if abs(off) < 0.15:
            break
        gain += off
    return y


def seconds(path) -> float:
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], check=True, capture_output=True, text=True).stdout)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ref-wav", type=Path)
    ap.add_argument("--ref-text", default="")
    ap.add_argument("--redesign", action="store_true")
    ap.add_argument("--auditions", type=int, default=8)
    ap.add_argument("--takes", type=int, default=3)
    ap.add_argument("--only", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out", type=Path, default=OUT, help="another folder, for trying voices")
    args = ap.parse_args()
    cfg = json.loads(LINES.read_text())
    out = args.out
    if args.dry_run and out == OUT:
        out = Path(tempfile.mkdtemp(prefix="commander-"))
    out.mkdir(parents=True, exist_ok=True)
    man_path = out / "voice-manifest.json"
    old = json.loads(man_path.read_text())["clips"] if man_path.exists() else {}
    only = {x for x in args.only.split(",") if x}
    engine = None
    ear = None if args.dry_run else Ear()
    ref = args.ref_wav or REF
    if args.dry_run:
        voice = "tone"
    else:
        if not args.ref_wav and (args.redesign or not REF.exists()):
            audition(cfg, args.auditions, ear)
        beside = ref.with_suffix(".txt")
        if not args.ref_text:
            if beside.exists():
                args.ref_text = beside.read_text().strip()
            else:
                import soundfile
                x, rate = soundfile.read(ref, dtype="float32", always_2d=True)
                args.ref_text = ear(x.mean(1), rate)
                print(f"heard in {ref.name}: {args.ref_text}", flush=True)
        voice = f"{ref.stem} {hashlib.sha256(ref.read_bytes()).hexdigest()[:12]}"
    clips = {}
    for line in cfg["lines"]:
        lid = line["id"]
        key = hashlib.sha256(json.dumps([BASE, voice, spoken(line["text"])]).encode()).hexdigest()[:16]
        ogg, m4a = out / f"{lid}.ogg", out / f"{lid}.m4a"
        kept = old.get(lid) if ogg.exists() and m4a.exists() else None
        if (only and lid not in only) or (kept and kept["key"] == key and not args.force):
            if kept:
                clips[lid] = kept
            continue
        if engine is None:
            engine = Tone() if args.dry_run else Qwen(BASE)
            if not args.dry_run:
                engine.hear(ref, args.ref_text)
        want, takes = words(line["text"]), []
        for k in range(args.takes + 5):
            if k >= args.takes and min(t[0] for t in takes) <= 0.1:
                break  # extra takes only while none of them is clean
            started = time.monotonic()
            seed = int(hashlib.sha256(f"{lid}/{k}".encode()).hexdigest()[:8], 16)
            raw, rate = engine.say(line, seed)
            x = trim(raw, rate)
            heard, err, pitch, fall = "", 0.0, 0.0, 0.0
            if ear:
                heard = ear(x, rate)
                err = word_errors(want, words(heard))
                pitch, fall = cadence(x, rate)
            takes.append((round(err, 2), fall, pitch, x, rate))
            print(f"  {lid} take {k + 1}: {len(x) / rate:.2f}s  errors {err:.0%}  {pitch:.0f} Hz  fall {fall:+.1f}  {heard}  [{time.monotonic() - started:.0f}s]", flush=True)
        # The clearest take; between equals, the one whose endings come down the furthest.
        err, fall, pitch, x, rate = min(takes, key=lambda t: (t[0], -t[1]))
        wav = master(x, rate)
        for path, codec in ((ogg, ["-c:a", "libvorbis", "-q:a", "5"]), (m4a, ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"])):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "-", *codec, str(path)], input=wav.tobytes(), check=True)
        clips[lid] = {"ogg": f"/assets/voice/commander/{lid}.ogg", "m4a": f"/assets/voice/commander/{lid}.m4a", "durationSec": round(seconds(ogg), 3), "key": key}
        print(f"{lid:22} {clips[lid]['durationSec']:5.2f}s  errors {err:.0%}  {pitch:.0f} Hz  fall {fall:+.1f}", flush=True)
        # Saved after every line: a stopped run picks up where it was.
        man_path.write_text(json.dumps({"version": 2, "engine": "tone" if args.dry_run else BASE, "voice": voice, "clips": {**old, **clips}}, indent=2) + "\n")
    ids = {line["id"] for line in cfg["lines"]}
    if out == OUT:
        for f in out.iterdir():
            if f.suffix in (".ogg", ".m4a") and f.stem not in ids:
                f.unlink()
    man_path.write_text(json.dumps({"version": 2, "engine": "tone" if args.dry_run else BASE, "voice": voice, "clips": clips}, indent=2) + "\n")
    print(f"{len(clips)} of {len(ids)} lines in {out}")


if __name__ == "__main__":
    main()
