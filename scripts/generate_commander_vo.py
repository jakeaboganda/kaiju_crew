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
"""Record the Shatterdome Commander: assets/voice/commander-lines.json -> .ogg + .m4a + voice-manifest.json.

    uv run scripts/generate_commander_vo.py --takes 3

Speech is made on this machine with Qwen3-TTS (NVIDIA GPU in bfloat16, or the CPU if there is none).
The model (~4.5 GB) is downloaded once into scripts/.cache/. Each line is spoken `--takes` times
with its own `instruct` acting direction; a small speech recogniser listens to every take and the one
that says the words best is kept. The radio sound is not baked in: the TV adds it live.

    --speaker NAME        one of the model's built-in voices (default: the one in commander-lines.json)
    --mode voicedesign    invent the voice from "voice_design" in commander-lines.json instead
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

MODELS = {"custom": "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", "voicedesign": "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"}
RATE = 48000
LEAD, TAIL = 0.040, 0.090  # seconds of air kept around the words
LUFS, PEAK = -16.0, -1.5


def spoken(text: str) -> str:
    """What the model is given. Capitals and "..." are for the captions: they make it spell, stutter
    or laugh. A sentence break gives the same beat, a dash is a breath."""
    text = re.sub(r"\b[A-Z]{2,}(?:['’][A-Z]+)?\b", lambda m: m[0].lower(), text)
    text = re.sub(r"\s*\.\.\.\s*", " ", re.sub(r"\s*—\s*", ", ", text))
    return re.sub(r"(^|[.!?]\s+)([a-z])", lambda m: m[1] + m[2].upper(), text)


def words(text: str) -> list[str]:
    # "Hull plate" and "whole plate" sound the same to the recogniser.
    return re.sub(r"[^a-z0-9 ]", "", re.sub(r"[-—.]+", " ", text.lower())).replace("whole", "hull").replace("category 5", "category five").split()


def word_errors(want: list[str], got: list[str]) -> float:
    row = list(range(len(got) + 1))
    for i, w in enumerate(want, 1):
        prev, row[0] = row[0], i
        for j, g in enumerate(got, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (w != g))
    return row[-1] / max(1, len(want))


class Qwen:
    def __init__(self, cfg, args):
        import torch
        from qwen_tts import Qwen3TTSModel

        self.torch, self.cfg, self.args = torch, cfg, args
        cuda = torch.cuda.is_available()
        where = {"device_map": "cuda:0", "dtype": torch.bfloat16} if cuda else {"device_map": "cpu", "dtype": torch.float32}
        try:
            import flash_attn  # noqa: F401
            attn = "flash_attention_2" if cuda else "sdpa"
        except ImportError:
            attn = "sdpa"
        print(f"{MODELS[args.mode]} on {'GPU' if cuda else 'CPU'} ({attn})", flush=True)
        self.model = Qwen3TTSModel.from_pretrained(MODELS[args.mode], attn_implementation=attn, **where)

    def say(self, line, seed):
        self.torch.manual_seed(seed)
        # 12.5 frames per second: enough for a slow reading, short enough to stop a runaway.
        limit = int(12.5 * (4 + 0.7 * len(words(line["text"]))))
        common = {"text": spoken(line["text"]), "language": "English", "max_new_tokens": limit, "temperature": 0.7}
        if self.args.mode == "voicedesign":
            wavs, rate = self.model.generate_voice_design(instruct=f"{self.cfg['voice_design']} {line['instruct']}", **common)
        else:
            wavs, rate = self.model.generate_custom_voice(speaker=self.args.speaker, instruct=line["instruct"], **common)
        return np.asarray(wavs[0], dtype=np.float32), rate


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
    ap.add_argument("--speaker")
    ap.add_argument("--mode", choices=list(MODELS), default="custom")
    ap.add_argument("--takes", type=int, default=2)
    ap.add_argument("--only", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out", type=Path, default=OUT, help="another folder, for trying voices")
    args = ap.parse_args()
    cfg = json.loads(LINES.read_text())
    args.speaker = args.speaker or cfg["speaker"]
    out = args.out
    if args.dry_run and out == OUT:
        out = Path(tempfile.mkdtemp(prefix="commander-"))
    out.mkdir(parents=True, exist_ok=True)
    man_path = out / "voice-manifest.json"
    old = json.loads(man_path.read_text())["clips"] if man_path.exists() else {}
    only = {x for x in args.only.split(",") if x}
    for line in cfg["lines"]:
        if not line.get("instruct", "").strip():
            sys.exit(f"{line['id']}: every line needs an `instruct` acting direction")
    engine = ear = None
    clips = {}
    for line in cfg["lines"]:
        lid = line["id"]
        voice = cfg["voice_design"] if args.mode == "voicedesign" else args.speaker
        key = hashlib.sha256(json.dumps([MODELS[args.mode], voice, line["instruct"], line["text"]]).encode()).hexdigest()[:16]
        ogg, m4a = out / f"{lid}.ogg", out / f"{lid}.m4a"
        kept = old.get(lid) if ogg.exists() and m4a.exists() else None
        if (only and lid not in only) or (kept and kept["key"] == key and not args.force):
            if kept:
                clips[lid] = kept
            continue
        if engine is None:
            engine = Tone() if args.dry_run else Qwen(cfg, args)
            if not args.dry_run:
                from faster_whisper import WhisperModel
                ear = WhisperModel("small.en", device="cpu", compute_type="int8")
        want, takes = words(line["text"]), []
        for k in range(args.takes + 5):
            if k >= args.takes and min(t[0] for t in takes) <= 0.1:
                break  # extra takes only while none of them is clean
            started = time.monotonic()
            seed = int(hashlib.sha256(f"{lid}/{k}".encode()).hexdigest()[:8], 16)
            raw, rate = engine.say(line, seed)
            wav = master(trim(raw, rate), rate)
            heard, err = "", 0.0
            if ear:
                mono16 = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "-", "-ar", "16000", "-f", "f32le", "-"], input=wav.tobytes(), capture_output=True, check=True).stdout
                heard = " ".join(s.text.strip() for s in ear.transcribe(np.frombuffer(mono16, np.float32), language="en", beam_size=5)[0])
                err = word_errors(want, words(heard))
            takes.append((round(err, 2), len(wav) / RATE, wav, heard))
            print(f"  {lid} take {k + 1}: {len(wav) / RATE:.2f}s  errors {err:.0%}  {heard}  [{time.monotonic() - started:.0f}s]", flush=True)
        # The clearest take; between equals, the one of middling length (neither rushed nor dragged).
        best = min(t[0] for t in takes)
        clear = sorted((t for t in takes if t[0] == best), key=lambda t: t[1])
        err, _, wav, _ = clear[(len(clear) - 1) // 2]
        for path, codec in ((ogg, ["-c:a", "libvorbis", "-q:a", "5"]), (m4a, ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"])):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "-", *codec, str(path)], input=wav.tobytes(), check=True)
        clips[lid] = {"ogg": f"/assets/voice/commander/{lid}.ogg", "m4a": f"/assets/voice/commander/{lid}.m4a", "durationSec": round(seconds(ogg), 3), "key": key}
        print(f"{lid:22} {clips[lid]['durationSec']:5.2f}s  errors {err:.0%}", flush=True)
        # Saved after every line: a stopped run picks up where it was.
        man_path.write_text(json.dumps({"version": 2, "engine": "tone" if args.dry_run else MODELS[args.mode], "voice": voice, "clips": {**old, **clips}}, indent=2) + "\n")
    ids = {line["id"] for line in cfg["lines"]}
    if out == OUT:
        for f in out.iterdir():
            if f.suffix in (".ogg", ".m4a") and f.stem not in ids:
                f.unlink()
    man_path.write_text(json.dumps({"version": 2, "engine": "tone" if args.dry_run else MODELS[args.mode], "voice": cfg["voice_design"] if args.mode == "voicedesign" else args.speaker, "clips": clips}, indent=2) + "\n")
    print(f"{len(clips)} of {len(ids)} lines in {out}")


if __name__ == "__main__":
    main()
