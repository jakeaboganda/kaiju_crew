# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["qwen-tts==0.1.1", "torch>=2.6,<2.9", "torchaudio>=2.6,<2.9", "faster-whisper>=1.1,<2", "pyloudnorm>=0.1.1", "soundfile>=0.12", "numpy>=2,<2.3", "numba>=0.61"]
# [tool.uv.sources]
# torch = { index = "pytorch-cuda" }
# torchaudio = { index = "pytorch-cuda" }
# [[tool.uv.index]]
# name = "pytorch-cuda"
# url = "https://download.pytorch.org/whl/cu126"
# explicit = true
# ///
"""Record the Commander: assets/voice/commander-lines.json -> .ogg + .m4a + voice-manifest.json.

    uv run scripts/generate_commander_vo.py --takes 3

Speech is made on this machine with Qwen3-TTS (NVIDIA GPU in bfloat16, or the CPU if there is none).
The models (~4.5 GB each) are downloaded once into scripts/.cache/.

One man, three energies. Every line belongs to a tier: briefing (quiet steel), tactical (clipped
directive) or climax (a bark from the diaphragm).

  1. The anchors, once: VoiceDesign speaks one passage per tier from the same description of the man
     plus that tier's delivery. The set that sounds most like one person, and climbs in energy from
     tier to tier, is kept in assets/voice/anchors/.
  2. The lines: Base continues the anchor of the line's tier, so it picks up its energy, while the
     voice print always comes from the briefing anchor, so it stays the same man. Every take is
     checked for words (speech recogniser), voice print, pace, force and falling endings.

The radio sound is not baked in: the TV adds it live.

    --ref-dir DIR         your own recordings instead: briefing.wav, tactical.wav, climax.wav (5-20 s
                          of one person each, quiet room; words in .txt next to them, or recognised).
                          assets/voice/refs/ is used by itself when it holds all three.
    --mode voicedesign    no cloning: design every line directly, keep the takes nearest the anchor
    --redesign            audition new anchors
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
ANCHORS, USER_REFS = ROOT / "assets/voice/anchors", ROOT / "assets/voice/refs"
TIERS = ("briefing", "tactical", "climax")
MAX_SQUEEZE = 1.2  # a line with a "max_sec" may be sped up this much, pitch kept
RATE = 48000
LEAD, TAIL = 0.040, 0.090  # seconds of air kept around the words
LUFS, PEAK = -16.0, -1.5


def spoken(text: str) -> str:
    """What the model is given. Capitals would be spelt out; a dash is a breath."""
    text = re.sub(r"\b[A-Z]{2,}(?:['’][A-Z]+)?\b", lambda m: m[0].lower(), text)
    text = re.sub(r"\s*—\s*", ", ", text)
    return re.sub(r"(^|[.?!]\s+)([a-z])", lambda m: m[1] + m[2].upper(), text)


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


def force(x, rate) -> float:
    """How hard the voice is pushed: dB of 1-4 kHz against everything below. Independent of volume."""
    p = np.abs(np.fft.rfft(np.asarray(x, np.float64))) ** 2
    f = np.fft.rfftfreq(len(x), 1 / rate)
    return float(10 * np.log10(p[(f > 1000) & (f < 4000)].sum() / p[(f > 60) & (f <= 1000)].sum()))


def outside(v, lo, hi) -> float:
    return max(0.0, lo - v, v - hi)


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

    def print_of(self, x, rate):
        """Voice print of a recording (Base only), as a unit vector."""
        e = self.model.create_voice_clone_prompt(ref_audio=(np.asarray(x, np.float32), rate), x_vector_only_mode=True)[0].ref_spk_embedding
        return e / e.norm()

    def hear(self, refs):
        """refs: tier -> (samples, rate, words). Energy from each tier's recording, identity from the first."""
        self.prompts = {t: self.model.create_voice_clone_prompt(ref_audio=(x, r), ref_text=w) for t, (x, r, w) in refs.items()}
        who = self.prompts[TIERS[0]][0].ref_spk_embedding
        for p in self.prompts.values():
            p[0].ref_spk_embedding = who
        self.who = who / who.norm()

    def say(self, line, seed):
        wavs, rate = self.model.generate_voice_clone(voice_clone_prompt=self.prompts[line["tier"]], **self.common(line.get("say", line["text"]), seed))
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


def describe(cfg, tier) -> str:
    return f"{cfg['identity']} {cfg['tiers'][tier]['delivery']}"


def measure(x, rate, text, ear) -> dict:
    heard = ear(x, rate)
    pitch, fall = cadence(x, rate)
    return {"heard": heard, "err": word_errors(words(text), words(heard)), "pitch": pitch, "fall": fall, "pace": len(words(text)) / (len(x) / rate - LEAD - TAIL), "force": force(x, rate)}


def audition(cfg, count, ear):
    """Stage 1: one anchor per tier that together sound like one man getting louder."""
    import itertools
    import soundfile

    engine, tries = Qwen(DESIGN), {t: [] for t in TIERS}
    for t in TIERS:
        text = cfg["tiers"][t]["reference_text"]
        for k in range(count):
            raw, rate = engine.design(text, describe(cfg, t), 4800 + k)
            x = trim(raw, rate)
            m = measure(x, rate, text, ear) | {"x": x, "rate": rate, "k": k}
            tries[t].append(m)
            print(f"  {t} {k + 1}: {len(x) / rate:.1f}s  {m['pitch']:.0f} Hz  fall {m['fall']:+.1f}  {m['pace']:.1f} words/s  force {m['force']:+.1f}  errors {m['err']:.0%}", flush=True)
    engine.close()
    base = Qwen(BASE)
    for t in TIERS:
        for m in tries[t]:
            m["who"] = base.print_of(m["x"], m["rate"])
            lo, hi = cfg["tiers"][t]["pace"]
            m["cost"] = 30 * max(0, m["err"] - 0.05) + 2 * outside(m["pace"], lo, hi) + 0.4 * max(0, 1.5 - m["fall"])
    base.close()

    def cost(trio):
        b, c, d = trio
        same = [float(p["who"] @ q["who"]) for p, q in ((b, c), (b, d), (c, d))]
        low = max(0, 12 * np.log2(max(b["pitch"], 50) / 95))  # a baritone at rest
        climb = outside(c["force"] - b["force"], 1, 9) + outside(d["force"] - c["force"], 1, 9)
        high = max(0, 12 * np.log2(max(d["pitch"], 50) / max(b["pitch"], 50)) - 9)  # force, not squealing
        return sum(m["cost"] for m in trio) + 14 * (3 - sum(same)) + 0.6 * climb + 0.8 * low + high

    best = min(itertools.product(*tries.values()), key=cost)
    ANCHORS.mkdir(parents=True, exist_ok=True)
    for t, m in zip(TIERS, best):
        soundfile.write(ANCHORS / f"{t}.wav", m["x"], m["rate"], subtype="PCM_16")
        (ANCHORS / f"{t}.txt").write_text(spoken(cfg["tiers"][t]["reference_text"]) + "\n")
        print(f"anchor {t}: take {m['k'] + 1}, {m['pitch']:.0f} Hz, {m['pace']:.1f} words/s, force {m['force']:+.1f}, same voice {float(m['who'] @ best[0]['who']):.2f}", flush=True)


def references(folder, ear) -> dict:
    import soundfile

    refs = {}
    for t in TIERS:
        x, rate = soundfile.read(folder / f"{t}.wav", dtype="float32", always_2d=True)
        x, beside = x.mean(1), folder / f"{t}.txt"
        text = beside.read_text().strip() if beside.exists() else ear(x, rate)
        if not beside.exists():
            print(f"heard in {t}.wav: {text}", flush=True)
        refs[t] = (x, rate, text)
    return refs


class Tone:
    """Stand-in for the model: a tone as long as the line would take, with silence round it."""

    def say(self, line, seed):
        rate, sec = 24000, 0.32 * len(words(line["text"]))
        t = np.arange(int(rate * sec)) / rate
        quiet = np.zeros(int(rate * (0.3 + 0.1 * (seed % 3))), np.float32)
        return np.concatenate([quiet, (0.2 * np.sin(2 * np.pi * 180 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t))).astype(np.float32), quiet]), rate


def trim(x, rate, lead=LEAD):
    """Cut the silence at both ends, keeping a little air so no consonant is clipped."""
    n = int(rate * 0.010)
    frames = x[: len(x) // n * n].reshape(-1, n)
    level = np.sqrt((frames**2).mean(1) + 1e-12)
    loud = np.flatnonzero(level > max(level.max() * 0.02, 1e-4))
    a, b = max(0, loud[0] * n - int(rate * lead)), min(len(x), (loud[-1] + 1) * n + int(rate * TAIL))
    y = x[a:b].copy()
    f = int(rate * 0.006)
    y[:f] *= np.linspace(0, 1, f)
    y[-f:] *= np.linspace(1, 0, f)
    # Too little silence in the recording itself: add what is missing.
    return np.concatenate([np.zeros(max(0, int(rate * lead) - (loud[0] * n - a)), np.float32), y])


def master(x, rate, tempo=1.0):
    """One loudness for every line. Peaks above the ceiling are limited, not clipped."""
    import pyloudnorm

    meter = pyloudnorm.Meter(rate, block_size=min(0.4, len(x) / rate / tempo * 0.9))
    gain = 0.0
    for _ in range(4):  # the limiter takes a little level back; make it up
        y = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-", "-af",
                            f"atempo={tempo:.4f},volume={gain:.3f}dB,aresample={RATE * 4},alimiter=limit={10 ** (PEAK / 20):.4f}:attack=2:release=40:level=0:latency=1,aresample={RATE}",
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
    ap.add_argument("--ref-dir", type=Path)
    ap.add_argument("--mode", choices=("clone", "voicedesign"), default="clone")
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
    ear = None if args.dry_run else Ear()
    refs, prints, name = {}, {t: "tone" for t in TIERS}, "tone"
    if not args.dry_run:
        folder = args.ref_dir or (USER_REFS if all((USER_REFS / f"{t}.wav").exists() for t in TIERS) else ANCHORS)
        if folder == ANCHORS and (args.redesign or not all((ANCHORS / f"{t}.wav").exists() for t in TIERS)):
            audition(cfg, args.auditions, ear)
        refs = references(folder, ear)
        who = hashlib.sha256((folder / "briefing.wav").read_bytes()).hexdigest()[:12]
        prints = {t: f"{who} {hashlib.sha256((folder / f'{t}.wav').read_bytes()).hexdigest()[:12]}" for t in TIERS}
        name = f"{folder.name} {who}"
        level = {t: force(x, r) for t, (x, r, _) in refs.items()}
    model = {"clone": BASE, "voicedesign": DESIGN}[args.mode]

    def key(line):
        how = [prints[line["tier"]]] if args.mode == "clone" else [prints["briefing"], describe(cfg, line["tier"])]
        return hashlib.sha256(json.dumps([model, *how, spoken(line.get("say", line["text"])), line.get("max_sec"), *([line["lead_ms"]] if "lead_ms" in line else [])]).encode()).hexdigest()[:16]

    def save(clips):
        man_path.write_text(json.dumps({"version": 3, "engine": "tone" if args.dry_run else model, "voice": name, "clips": clips}, indent=2) + "\n")

    clips, todo = {}, []
    for line in cfg["lines"]:
        lid = line["id"]
        kept = old.get(lid) if (out / f"{lid}.ogg").exists() and (out / f"{lid}.m4a").exists() else None
        if (only and lid not in only) or (kept and kept["key"] == key(line) and not args.force):
            if kept:
                clips[lid] = kept
        else:
            todo.append(line)

    seed = lambda line, k: int(hashlib.sha256(f"{line['id']}/{k}".encode()).hexdigest()[:8], 16)
    drafts = {}
    if todo and args.mode == "voicedesign" and not args.dry_run:
        # Both models do not fit on one card: speak everything first, compare voice prints after.
        engine = Qwen(DESIGN)
        for line in todo:
            drafts[line["id"]] = [engine.design(line["text"], describe(cfg, line["tier"]), seed(line, k)) for k in range(args.takes + 3)]
        engine.close()
    engine = None
    for line in todo:
        lid, tier, limit = line["id"], line["tier"], line.get("max_sec")
        lead = line.get("lead_ms", 1000 * LEAD) / 1000
        if engine is None:
            engine = Tone() if args.dry_run else Qwen(BASE)
            if not args.dry_run:
                engine.hear(refs)
        takes = []
        for k in range(len(drafts[lid]) if lid in drafts else args.takes + 5):
            if lid not in drafts and k >= args.takes and min(t[0] for t in takes) <= 3:
                break  # extra takes only while none of them is good
            started = time.monotonic()
            raw, rate = drafts[lid][k] if lid in drafts else engine.say(line, seed(line, k))
            x = trim(raw, rate, lead)
            tempo = min(MAX_SQUEEZE, max(1.0, len(x) / rate / (limit - 0.02))) if limit else 1.0
            if args.dry_run:
                takes.append((0.0, x, rate, tempo, ""))
                continue
            m = measure(x, rate, line["text"], ear)
            same = float(engine.print_of(x, rate) @ engine.who)
            lo, hi = cfg["tiers"][tier]["pace"]
            cost = 30 * m["err"] + 25 * max(0, 0.85 - same) + 0.5 * max(0, 1 - m["fall"]) + 0.5 * outside(m["force"], level[tier] - 3, level[tier] + 5)
            if len(words(line["text"])) > 3:  # a single bark has no pace
                cost += 1.5 * outside(m["pace"], lo, hi)
            # A bark may climb, but it stays a baritone's: past about 230 Hz it turns into a yelp.
            cost += 0.03 * max(0, m["pitch"] - 230)
            if limit:
                cost += 20 * max(0, len(x) / rate / tempo - limit) + 5 * (tempo - 1)
            note = f"{m['pitch']:.0f} Hz  fall {m['fall']:+.1f}  {m['pace']:.1f} words/s  force {m['force']:+.1f}  same voice {same:.2f}"
            takes.append((cost, x, rate, tempo, note))
            print(f"  {lid} take {k + 1}: {len(x) / rate:.2f}s  errors {m['err']:.0%}  {note}  cost {cost:.1f}  {m['heard']}  [{time.monotonic() - started:.0f}s]", flush=True)
        cost, x, rate, tempo, note = min(takes, key=lambda t: t[0])
        wav = master(x, rate, tempo)
        ogg, m4a = out / f"{lid}.ogg", out / f"{lid}.m4a"
        for path, codec in ((ogg, ["-c:a", "libvorbis", "-q:a", "5"]), (m4a, ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"])):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "-", *codec, str(path)], input=wav.tobytes(), check=True)
        clips[lid] = {"ogg": f"/assets/voice/commander/{lid}.ogg", "m4a": f"/assets/voice/commander/{lid}.m4a", "durationSec": round(seconds(ogg), 3), "tier": tier, "key": key(line)}
        long = f"  LONGER THAN {limit}s" if limit and clips[lid]["durationSec"] > limit else ""
        print(f"{lid:22} {tier:9} {clips[lid]['durationSec']:5.2f}s  x{tempo:.2f}  {note}  cost {cost:.1f}{long}", flush=True)
        # Saved after every line: a stopped run picks up where it was.
        save({**old, **clips})
    ids = {line["id"] for line in cfg["lines"]}
    if out == OUT:
        for f in out.iterdir():
            if f.suffix in (".ogg", ".m4a") and f.stem not in ids:
                f.unlink()
    save(clips)
    print(f"{len(clips)} of {len(ids)} lines in {out}")


if __name__ == "__main__":
    main()
