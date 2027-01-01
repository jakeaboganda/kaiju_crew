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
"""Record the pilots: assets/voice/pilot-lines.json -> 72 clips (.ogg + .m4a) + voice-manifest.json.

    uv run scripts/generate_pilot_vo.py

Six stations, two pilots each. Every pilot is designed once from the `direction` in the file, calm and
in combat (kept in assets/voice/anchors/pilots/), and then speaks the six lines. The takes are checked
the way the Commander's are, by the same code. The helmet radio of `dsp_profile` is baked in, so these
never sound like the Commander's desk set, which the TV adds live.

    --only aegis_m,bridge_f_hit_downed   just these pilots or clips
    --redesign                           audition new voices for them
    --force                              record again even if nothing changed
    --dry-run                            no model: placeholder tones in a temporary folder
"""
import argparse, hashlib, json, re, subprocess, tempfile
from pathlib import Path

import generate_commander_vo as vo
import numpy as np

LINES = vo.ROOT / "assets/voice/pilot-lines.json"
OUT = vo.ROOT / "web/public/assets/voice/pilots"
ANCHORS = vo.ROOT / "assets/voice/anchors/pilots"
CALM, COMBAT = "briefing", "climax"  # the Commander's tiers at the same two energies
MOOD = {"lobby_ready": CALM, "drop_ready": CALM}
DELIVERY = {
    CALM: ("Speaks over a helmet radio before a mission: confident, relaxed, brisk.", "Systems are green on my side. I have the pier in sight, and the squad is right behind me."),
    COMBAT: ("Calls out over a helmet radio in the middle of a fight: loud, urgent, fast, never screaming.", "Contact, dead ahead! Keep moving, I have your back! Hit it again, right there!"),
}
PITCH = {"male": (75, 165), "female": (160, 290)}  # Hz, calm
CLICK = 0.03


def describe(profile, gender, mood) -> str:
    return f"A {'man' if gender == 'male' else 'woman'}. {profile['direction']} {DELIVERY[mood][0]}"


def seed_of(*what) -> int:
    return int(hashlib.sha256("/".join(map(str, what)).encode()).hexdigest()[:8], 16)


def file_hash(path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def design(pilots, count, ear):
    """One calm and one combat recording for each new pilot: right words, right register."""
    import soundfile

    engine = vo.Qwen(vo.DESIGN)
    ANCHORS.mkdir(parents=True, exist_ok=True)
    for pid, gender, profile in pilots:
        for mood, (_, text) in DELIVERY.items():
            tries = []
            for k in range(count):
                raw, rate = engine.design(text, describe(profile, gender, mood), seed_of(pid, mood, k))
                x = vo.trim(raw, rate)
                m = vo.measure(x, rate, text, ear)
                lo, hi = PITCH[gender]
                cost = 30 * m["err"] + 0.1 * vo.outside(m["pitch"], lo, hi * (1.3 if mood == COMBAT else 1)) + 2 * vo.outside(m["pace"], 2.4, 4.2)
                tries.append((cost, k, x, rate, m))
            cost, k, x, rate, m = min(tries, key=lambda t: t[:2])
            soundfile.write(ANCHORS / f"{pid}-{mood}.wav", x, rate, subtype="PCM_16")
            print(f"voice {pid} {mood}: take {k + 1}, {m['pitch']:.0f} Hz, {m['pace']:.1f} words/s, cost {cost:.1f}", flush=True)
    engine.close()


def helmet(x, rate, tempo, dsp):
    """The band of a helmet set, squeezed, with its key click in the pad before the words."""
    hp, lp = dsp["highpass_hz"], dsp["lowpass_hz"]
    chain = f"atempo={tempo:.4f},highpass=f={hp},highpass=f={hp},lowpass=f={lp},lowpass=f={lp},equalizer=f=1900:t=q:w=1:g=3,acompressor=threshold=0.06:ratio=4:attack=3:release=60:makeup=3"
    raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "-", "-af", chain, "-ar", str(vo.RATE), "-f", "f32le", "-"], input=x.tobytes(), capture_output=True, check=True).stdout
    y = vo.master(np.frombuffer(raw, np.float32).copy(), vo.RATE)
    pad = np.zeros(int(vo.RATE * dsp["pre_pad_ms"] / 1000), np.float32)
    if dsp["squelch_click"]:
        n = min(len(pad), int(vo.RATE * CLICK))
        t = np.arange(n) / vo.RATE
        noise = np.random.default_rng(7).uniform(-1, 1, n)
        burst = np.exp(-t / 0.004) * np.sin(2 * np.pi * 1700 * t) + 0.35 * noise * np.minimum(1, t / 0.004) * np.minimum(1, (t[-1] - t) / 0.006)
        pad[:n] = 0.16 * burst
    y = np.concatenate([pad, y])
    ceiling = 10 ** (vo.PEAK / 20)
    return (y * min(1.0, ceiling / np.abs(y).max())).astype(np.float32)


def encode(wav, codec, path, ceiling):
    """Compress, listen to what the codec made of the peaks, and turn it down until they fit."""
    gain = 0.0
    for _ in range(5):
        data = (wav * 10 ** (gain / 20)).astype("float32").tobytes()
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(vo.RATE), "-ac", "1", "-i", "-", *codec, str(path)], input=data, check=True)
        said = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True, check=True).stderr
        over = float(re.search(r"max_volume: (\S+) dB", said)[1]) - ceiling
        if over <= 0:
            return
        gain -= over + 0.1
    raise RuntimeError(f"{path.name} will not stay under {ceiling} dBFS")


MAX_SQUEEZE = 1.3  # these are shouted over a radio, and the slot is short


# Words the voice model gets wrong now and then, in the sounds they have to have.
SOUNDS = {"aegis": r"iːdʒ[əɪᵻ][sθ]", "telemetry": r"t[əɪ]lɛm[əɪ]tɹi"}


class Phones:
    """Writes down the sounds of a take, so a mispronounced word can be told from a good one."""

    NAME = "facebook/wav2vec2-lv-60-espeak-cv-ft"

    def __init__(self):
        import torch
        from huggingface_hub import hf_hub_download
        from transformers import Wav2Vec2ForCTC

        self.torch = torch
        vocab = json.loads(Path(hf_hub_download(self.NAME, "vocab.json")).read_text(encoding="utf-8"))
        self.sound, self.blank = {i: s for s, i in vocab.items()}, vocab["<pad>"]
        self.model = Wav2Vec2ForCTC.from_pretrained(self.NAME).eval()

    def __call__(self, x, rate):
        import librosa

        y = librosa.resample(np.asarray(x, np.float32), orig_sr=rate, target_sr=16000)
        y = (y - y.mean()) / (y.std() + 1e-7)
        with self.torch.no_grad():
            ids = self.model(self.torch.tensor(y)[None]).logits[0].argmax(-1).tolist()
        return "".join(self.sound[k] for i, k in enumerate(ids) if k != self.blank and (i == 0 or k != ids[i - 1]))


def tighten(x, rate, keep=0.1):
    """Cut the breaths between sentences down to `keep` seconds; the words stay as they are."""
    hop = rate // 100
    level = np.array([np.sqrt(np.mean(x[i : i + hop] ** 2)) for i in range(0, len(x), hop)])
    quiet, out, i = level < 0.03 * level.max(), [], 0
    while i < len(level):
        j = i
        while j < len(level) and quiet[j] == quiet[i]:
            j += 1
        piece = x[i * hop : j * hop]
        n = int(keep * rate)
        if quiet[i] and len(piece) > n:
            a, b, fade = piece[: n // 2].copy(), piece[-(n - n // 2) :].copy(), min(n // 2, rate // 100)
            a[-fade:] *= np.linspace(1, 0, fade)
            b[:fade] *= np.linspace(0, 1, fade)
            piece = np.concatenate([a, b])
        out.append(piece)
        i = j
    return np.concatenate(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default="")
    ap.add_argument("--takes", type=int, default=3)
    ap.add_argument("--auditions", type=int, default=4)
    ap.add_argument("--redesign", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    cfg = json.loads(LINES.read_text(encoding="utf-8"))
    dsp = cfg["dsp_profile"]
    # The codecs overshoot a little: aim just under the ceiling.
    vo.PEAK, vo.LUFS = dsp["target_peak_dbfs"] - 0.6, -17.0
    limit = dsp["max_duration_sec"]
    out = Path(tempfile.mkdtemp(prefix="pilots-")) if args.dry_run else OUT
    out.mkdir(parents=True, exist_ok=True)
    man_path = out / "voice-manifest.json"
    old = json.loads(man_path.read_text())["clips"] if man_path.exists() else {}
    only = {x for x in args.only.split(",") if x}
    pilots = [(p["id"], g, p, role["lines"]) for role in cfg["roles"].values() for g, p in role["voice_profiles"].items()]
    want = lambda pid, lid: not only or pid in only or f"{pid}_{lid}" in only
    ear = None if args.dry_run else vo.Ear()

    if not args.dry_run:
        new = [(pid, g, p) for pid, g, p, lines in pilots if any(want(pid, x) for x in lines) and (args.redesign or not all((ANCHORS / f"{pid}-{m}.wav").exists() for m in DELIVERY))]
        if new:
            design(new, args.auditions, ear)

    def key(pid, lid, text):
        voice = "tone" if args.dry_run else [file_hash(ANCHORS / f"{pid}-{m}.wav") for m in DELIVERY]
        return hashlib.sha256(json.dumps([vo.BASE, voice, MOOD.get(lid, COMBAT), vo.spoken(text), dsp]).encode()).hexdigest()[:16]

    def save(clips):
        man_path.write_text(json.dumps({"version": 1, "engine": "tone" if args.dry_run else vo.BASE, "clips": clips}, indent=2) + "\n")

    clips, todo = {}, []
    for pid, _, _, lines in pilots:
        for lid, text in lines.items():
            cid = f"{pid}_{lid}"
            kept = old.get(cid) if all((out / f"{cid}.{e}").exists() for e in ("ogg", "m4a")) else None
            if kept and (not want(pid, lid) or (kept["key"] == key(pid, lid, text) and not args.force)):
                clips[cid] = kept
            elif want(pid, lid):
                todo.append((pid, lid, text, cid))

    engine, who, phones = None, None, None
    room = limit - dsp["pre_pad_ms"] / 1000 - 0.02
    for pid, lid, text, cid in todo:
        if engine is None:
            engine = vo.Tone() if args.dry_run else vo.Qwen(vo.BASE)
        if who != pid and not args.dry_run:
            import soundfile

            engine.hear({m: (*soundfile.read(ANCHORS / f"{pid}-{m}.wav", dtype="float32"), vo.spoken(DELIVERY[m][1])) for m in DELIVERY})
            who = pid
        takes = []
        rules = [] if args.dry_run else [r for w, r in SOUNDS.items() if w in text.lower()]
        if rules and phones is None:
            phones = Phones()
        for k in range(args.takes + 4):
            if k >= args.takes and min(t[0] for t in takes) <= 3:
                break  # extra takes only while none of them is good
            raw, rate = engine.say({"tier": MOOD.get(lid, COMBAT), "text": text}, seed_of(cid, k))
            x = vo.trim(raw, rate)
            if len(x) / rate > room:
                x = tighten(x, rate)
            tempo = min(MAX_SQUEEZE, max(1.0, len(x) / rate / room))
            if args.dry_run:
                takes.append((0.0, x, rate, tempo, ""))
                continue
            m = vo.measure(x, rate, text, ear)
            same = float(engine.print_of(x, rate) @ engine.who)
            cost = 30 * m["err"] + 25 * max(0, 0.8 - same) + 1.0 * vo.outside(m["pace"], 2.2, 5.0) + 20 * max(0, len(x) / rate / tempo - room) + 5 * (tempo - 1)
            if rules:
                said = phones(x, rate)
                wrong = sum(not re.search(r, said) for r in rules)
                cost += 40 * wrong
                m["heard"] += f"  [{said}]" + ("  MISPRONOUNCED" if wrong else "")
            takes.append((cost, x, rate, tempo, f"{m['pitch']:.0f} Hz  same voice {same:.2f}  errors {m['err']:.0%}  {m['heard']}"))
        cost, x, rate, tempo, note = min(takes, key=lambda t: t[0])
        wav = helmet(x, rate, tempo, dsp)
        for ext, codec in (("ogg", ["-c:a", "libvorbis", "-q:a", "4"]), ("m4a", ["-c:a", "aac", "-b:a", "80k", "-movflags", "+faststart"])):
            encode(wav, codec, out / f"{cid}.{ext}", dsp["target_peak_dbfs"])
        clips[cid] = {"ogg": f"/assets/voice/pilots/{cid}.ogg", "m4a": f"/assets/voice/pilots/{cid}.m4a", "durationSec": round(vo.seconds(out / f"{cid}.ogg"), 3), "key": key(pid, lid, text)}
        flag = "  TOO LONG" if clips[cid]["durationSec"] > limit + 0.01 else ""
        print(f"{cid:28} {clips[cid]['durationSec']:.2f}s  x{tempo:.2f}  cost {cost:.1f}  {note}{flag}", flush=True)
        save({**old, **clips})  # a stopped run picks up where it was
    ids = {f"{pid}_{lid}" for pid, _, _, lines in pilots for lid in lines}
    if not args.dry_run:
        for f in out.iterdir():
            if f.suffix in (".ogg", ".m4a") and f.stem not in ids:
                f.unlink()
    save(clips)
    print(f"{len(clips)} of {len(ids)} clips in {out}")


if __name__ == "__main__":
    main()
