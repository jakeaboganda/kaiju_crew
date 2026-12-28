#!/usr/bin/env python3
"""Local stem-splitting and seamless-loop mastering for the KAIJU CREW soundtrack.

Raw stereo .wav/.flac tracks in assets/music_raw/ -> Demucs stems -> one bar-aligned loop window
shared by every stem -> tail wrap -> one loudness gain for the summed mix -> .ogg + .m4a + manifest.

    uv sync --project scripts --extra cpu        # or --extra cuda
    scripts/.venv/bin/python scripts/process_music.py [--generate-fixtures] [--track ID] [--force] [--dry-run]

Everything is deterministic: same input + same options = same loop window, gain and samples.
Heavy imports (torch, demucs, librosa) happen only when a track really has to be processed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CACHE = REPO / ".cache"
HASHES = CACHE / "music-pipeline-hashes.json"
STEM_CACHE = CACHE / "music-stems"

PIPELINE = 1  # bump when the processing changes: invalidates every cached result
SR = 48_000
TRACK_IDS = ["hangar", "wave1_razormaw", "wave2_ironback", "wave3_kraken"]
STINGER_IDS = ["part_break", "perfect_block", "sync_finisher", "wave_clear", "defeat"]
STEMS = ["drums", "bass", "other", "choir"]
BPM_RANGE = (80.0, 150.0)
MIN_START = 6.0  # seconds of intro never used
MIN_TAIL = 2.0  # seconds of audio left after the loop
PREROLL = 0.030  # the cut sits just before the downbeat, so the 25 ms fade never blunts its attack
PAD = 0.100  # circular padding around the encoded loop (codec delay cannot move the seam off it)
CHOIR_DBFS = -42.0
PEAK_TARGET = -1.5  # dBTP before encoding
PEAK_LIMIT = -1.0  # dBFS of the decoded files
AUDIO_EXT = (".wav", ".flac")


class TrackError(Exception):
    pass


def db(x: float) -> float:
    return 20 * math.log10(x) if x > 0 else -math.inf


def rel(p: Path) -> str:
    try:
        return str(p.resolve().relative_to(REPO))
    except ValueError:
        return str(p)


# ------------------------------------------------------------------------------------------ io


def ffmpeg(*args: str) -> None:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args], capture_output=True, text=True)
    if r.returncode:
        raise TrackError(f"ffmpeg failed: {r.stderr.strip()[-400:]}")


def check_ffmpeg() -> None:
    if not shutil.which("ffmpeg"):
        sys.exit("error: ffmpeg was not found on PATH")
    out = subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout
    missing = [e for e in ("libvorbis", "aac") if not re.search(rf"^\s*A\S*\s+{e}\s", out, re.M)]
    if missing:
        sys.exit(f"error: this ffmpeg has no {', '.join(missing)} encoder")


def read_audio(path: Path, sr: int):
    """Stereo float32 (n, 2) at `sr`."""
    import numpy as np
    import soundfile as sf
    import soxr

    x, rate = sf.read(path, dtype="float32", always_2d=True)
    if len(x) == 0:
        raise TrackError("file is empty")
    if not np.isfinite(x).all():
        raise TrackError("file contains NaN or infinite samples")
    x = np.repeat(x, 2, axis=1) if x.shape[1] == 1 else x[:, :2]
    return x if rate == sr else soxr.resample(x, rate, sr, quality="VHQ").astype("float32")


def encode(x, ogg: Path, m4a: Path) -> None:
    import soundfile as sf

    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        wav = Path(tmp) / "in.wav"
        sf.write(wav, x, SR, subtype="FLOAT")
        common = ["-i", str(wav), "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"]
        ffmpeg(*common, "-c:a", "libvorbis", "-q:a", "6", str(ogg))
        ffmpeg(*common, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(m4a))


def decode(path: Path):
    import numpy as np

    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-nostdin", "-i", str(path), "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True)
    if r.returncode:
        raise TrackError(f"cannot decode {path.name}")
    return np.frombuffer(r.stdout, dtype="<f4").reshape(-1, 2)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    os.replace(tmp, path)


def read_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text())
    except json.JSONDecodeError as e:
        sys.exit(f"error: {rel(path)} is not valid JSON: {e}")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def find_input(folder: Path, name: str) -> Path | None:
    return next((p for e in AUDIO_EXT if (p := folder / f"{name}{e}").is_file()), None)


# ----------------------------------------------------------------------------------- loudness


def loudness(x) -> float:
    """Integrated loudness (ITU-R BS.1770-4, stereo, 48 kHz)."""
    import numpy as np
    from scipy.signal import lfilter

    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585], x, axis=0)
    y = lfilter([1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621], y, axis=0)
    size, hop = int(0.4 * SR), int(0.1 * SR)
    if len(y) < size:
        y = np.pad(y, ((0, size - len(y)), (0, 0)))
    acc = np.concatenate([[0.0], np.cumsum((y.astype("float64") ** 2).sum(axis=1))])
    starts = np.arange(0, len(y) - size + 1, hop)
    power = np.maximum((acc[starts + size] - acc[starts]) / size, 1e-15)
    level = -0.691 + 10 * np.log10(power)
    keep = level > -70
    if not keep.any():
        return -math.inf
    gate = -0.691 + 10 * math.log10(power[keep].mean()) - 10
    return -0.691 + 10 * math.log10(power[keep & (level > gate)].mean())


def true_peak(x) -> float:
    """Peak of the 4x oversampled signal, in dBTP."""
    import numpy as np
    from scipy.signal import resample_poly

    return db(float(np.abs(resample_poly(x.astype("float64"), 4, 1, axis=0)).max()))


# ---------------------------------------------------------------------------------- separation


def separate(path: Path, digest: str, model_name: str, model_box: dict) -> dict:
    """Demucs stems at 48 kHz, all the same length. Raw stems are cached so that re-mastering
    (new loudness target, new bars override) does not separate again."""
    import numpy as np
    import soundfile as sf
    import soxr

    folder = STEM_CACHE / f"{path.stem}-{digest[:16]}-{model_name}"
    names = ["drums", "bass", "other", "vocals"]
    if all((folder / f"{n}.wav").is_file() for n in names):
        print("    stems: reusing the cached separation")
        return {n: sf.read(folder / f"{n}.wav", dtype="float32", always_2d=True)[0] for n in names}

    import torch
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    if "model" not in model_box:
        device = "cuda" if torch.cuda.is_available() else "cpu"
        print(f"    loading {model_name} on {device}" + (f" ({torch.cuda.get_device_name(0)})" if device == "cuda" else ""))
        model_box.update(model=get_model(model_name).eval(), device=device)
    model, device = model_box["model"], model_box["device"]
    mix = torch.from_numpy(read_audio(path, model.samplerate).T.copy())
    ref = mix.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    # No random shifts: the same input always separates into the same samples.
    def run(dev):
        with torch.no_grad():
            return apply_model(model, ((mix - mean) / std)[None], device=dev, shifts=0, split=True, overlap=0.25, progress=False)[0]
    try:
        out = run(device)
    except torch.cuda.OutOfMemoryError:
        print("    GPU ran out of memory: falling back to CPU")
        torch.cuda.empty_cache()
        model_box["device"] = "cpu"
        out = run("cpu")
    out = (out * std + mean).cpu().numpy()
    stems = {n: soxr.resample(out[model.sources.index(n)].T, model.samplerate, SR, quality="VHQ").astype("float32") for n in names}
    n = min(len(s) for s in stems.values())
    stems = {k: np.ascontiguousarray(s[:n]) for k, s in stems.items()}
    folder.mkdir(parents=True, exist_ok=True)
    for k, s in stems.items():
        tmp = folder / f"{k}.part.wav"
        sf.write(tmp, s, SR, subtype="FLOAT")
        os.replace(tmp, folder / f"{k}.wav")
    return stems


# ------------------------------------------------------------------------- tempo and loop window


def fold(bpm: float) -> float:
    """Undo half / double time: bring a tempo into the preferred range."""
    while bpm < BPM_RANGE[0]:
        bpm *= 2
    while bpm > BPM_RANGE[1]:
        bpm /= 2
    return bpm


def beat_grid(rhythm, pinned: float | None):
    """(bpm, time of the first downbeat) of drums + bass."""
    import librosa
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    rate, hop = 22_050, 128
    mono = librosa.resample(rhythm.mean(axis=1), orig_sr=SR, target_sr=rate)
    env = librosa.onset.onset_strength(y=mono, sr=rate, hop_length=hop, aggregate=np.median)
    if env.max() <= 1e-6:
        raise TrackError("no rhythm found in drums + bass; pin bpm, bars and start_sec in tracks.json")
    env = env / env.max()
    fps = rate / hop
    frames = np.arange(len(env))
    span = len(env) / fps

    def comb(bpm: float, phases: int = 48):
        """Best mean onset strength on a beat grid of this tempo, and that grid's offset (s)."""
        period = 60 / bpm
        beats = np.arange(int(span / period) - 1) * period
        offs = np.arange(phases) * period / phases
        hit = np.interp((beats[None, :] + offs[:, None]) * fps, frames, env).mean(axis=1)
        i = int(hit.argmax())
        return float(hit[i]), float(offs[i])

    near = np.convolve(env, np.ones(2 * int(0.03 * fps) + 1), "same")

    def explained(bpm: float) -> float:
        """Share of all onset energy that sits on this grid's beats and half-beats. A grid 1.5x too
        wide also lands on an onset every time, but leaves most of the rhythm off its half-beats."""
        half = 30 / bpm
        at = np.arange(comb(bpm)[1] % half, span - half, half)
        chance = 0.06 / half
        return max(0.0, float(np.interp(at * fps, frames, near).sum() / env.sum()) - chance) / (1 - chance)

    if pinned:
        bpm = pinned
    else:
        wide = librosa.onset.onset_strength(y=mono, sr=rate, hop_length=512)
        ac = librosa.autocorrelate(wide - wide.mean(), max_size=int(4 * rate / 512))
        found = [float(librosa.feature.tempo(onset_envelope=wide, sr=rate, hop_length=512, start_bpm=115)[0])]
        for lag in np.argsort(ac[8:])[::-1][:12] + 8:
            found += [60 * rate / 512 / float(lag) * m for m in (1, 1.5, 2 / 3)]
        # A looser estimate wins only if the grid it draws really lands on more onsets.
        def refine(b: float) -> float:
            for width in (0.03, 0.004, 0.0006, 0.0001):
                grid = b * (1 + np.linspace(-width, width, 61))
                b = float(grid[int(np.argmax([comb(g)[0] for g in grid]))])
            return b

        # Every candidate is refined before it is judged: a tempo 0.3% off smears over a minute.
        cands = {round(fold(b)) for b in found if BPM_RANGE[0] - 1 <= fold(b) <= BPM_RANGE[1] + 1}
        fits = [refine(float(b)) for b in sorted(cands)]
        bpm = max(fits, key=lambda b: comb(b)[0] * explained(b) * (1 - 0.15 * abs(math.log2(b / 115))))
        # Generated music sits on a round tempo more often than not: take it when it fits as well.
        for q in (1.0, 0.5):
            near = round(bpm / q) * q
            if abs(near - bpm) / bpm < 0.0015 and comb(near)[0] >= comb(bpm)[0] * 0.985:
                bpm = near
                break
    _, off = comb(bpm, 240)

    # Downbeat: the beat of four that carries the most new low end.
    sos = butter(4, 150, "lowpass", fs=rate, output="sos")
    low = np.abs(sosfiltfilt(sos, mono))
    period = 60 / bpm
    beats = off + np.arange(int((span - off) / period) - 1) * period
    k = int(0.09 * rate)
    kick = np.array([low[int(t * rate) : int(t * rate) + k].mean() for t in beats])
    flux = np.interp(beats * fps, frames, env)
    score = [kick[i::4].mean() / (kick.mean() + 1e-9) + 0.5 * flux[i::4].mean() / (flux.mean() + 1e-9) for i in range(4)]
    return bpm, off + int(np.argmax(score)) * period


def choose_window(mix, rhythm, pin: dict):
    """(start_sample, end_sample, bpm, bars), identical for every stem."""
    import numpy as np

    total = len(mix) / SR
    if pin.get("bpm") and pin.get("start_sec") is not None:
        bpm, down = float(pin["bpm"]), float(pin["start_sec"])
    else:
        bpm, down = beat_grid(rhythm, pin.get("bpm"))
        if pin.get("start_sec") is not None:
            down = float(pin["start_sec"])
    bar = 240 / bpm
    sizes = [int(pin["bars"])] if pin.get("bars") else [16, 8, 4]
    power = np.concatenate([[0.0], np.cumsum((mix.astype("float64") ** 2).mean(axis=1))])
    level = lambda a, b: 10 * np.log10((power[int(b * SR)] - power[int(a * SR)]) / max(1, int(b * SR) - int(a * SR)) + 1e-12)
    for bars in sizes:
        length = bars * bar
        if pin.get("start_sec") is not None:
            starts = [down]
        else:
            first = down + math.ceil((MIN_START + PREROLL - down) / bar - 1e-6) * bar
            starts = [first + i * bar for i in range(max(0, int((total - MIN_TAIL - length - first + PREROLL) / bar + 1e-6) + 1))]
        starts = [s for s in starts if s - PREROLL >= 0 and s - PREROLL + length <= total]
        if starts:
            break
    else:
        need = MIN_START + MIN_TAIL + sizes[-1] * bar
        raise TrackError(f"too short: {total:.1f}s, but {sizes[-1]} bars at {bpm:.1f} BPM need about {need:.0f}s")
    if bars < 8 and not pin.get("bars"):
        print(f"    warning: only {bars} bars fit; a longer source gives a better loop")

    every = [level(t, t + bar) for t in np.arange(max(0, starts[0] % bar), total - bar, bar)]
    typical = float(np.percentile(every, 70))
    def cost(s: float) -> float:
        lv = np.array([level(s + i * bar, s + (i + 1) * bar) for i in range(bars)])
        # Even level, matching ends, and not a quiet passage of a louder track.
        return float(lv.std() + 0.5 * abs(lv[0] - lv[-1]) + 0.7 * max(0.0, typical - lv.mean()))
    start = min(starts, key=lambda s: (round(cost(s), 3), s))
    a = max(0, round((start - PREROLL) * SR))
    n = round(bars * bar * SR)

    if not pin.get("bpm"):
        # Line the seam up on the waveform: what follows the loop should sit where its start does.
        m, w = int(0.012 * SR), min(int(2 * bar * SR), len(mix) - (a + n) - int(0.012 * SR))
        if w > SR // 4 and a + n - m > a:
            from scipy.signal import correlate

            ref = rhythm[a : a + w].mean(axis=1)
            seg = rhythm[a + n - m : a + n + w + m].mean(axis=1)
            c = correlate(seg, ref, mode="valid")
            i = int(c.argmax())
            norm = float(np.linalg.norm(ref) * np.linalg.norm(seg[i : i + w])) + 1e-9
            if c[i] / norm > 0.6 and 0 < i < len(c) - 1:
                n += i - m
                bpm = bars * 240 * SR / n
    return a, a + n, bpm, bars


# ------------------------------------------------------------------------------------ loop seam


def wrap(stem, start: int, end: int):
    """Loop body whose end runs into its start without a click. Returns (body, tail seconds, seam step)."""
    import numpy as np

    body = stem[start:end].astype("float64")
    level = float(np.sqrt((body**2).mean())) + 1e-9
    fade = int(0.025 * SR)
    faded = body.copy()
    faded[:fade] *= (np.sin(np.linspace(0, math.pi / 2, fade)) ** 2)[:, None]
    win = int(0.05 * SR)
    rms = lambda x: np.sqrt((x[: len(x) // win * win].reshape(-1, win * 2) ** 2).mean(axis=1))
    # The tail continues the music past the cut, so the join itself is continuous. It should carry
    # ringing notes over the seam, not a second copy of the next bar: use the longest one (up to
    # 1.5 s) that does not make the start of the loop audibly louder than it was.
    for secs in (1.5, 1.0, 0.75, 0.5, 0.35, 0.2, 0.1, 0.05):
        size = min(int(secs * SR), len(stem) - end, len(body))
        if size <= 0:
            out, size = body.copy(), 0
            break
        tail = stem[end : end + size].astype("float64") * (np.cos(np.linspace(0, math.pi / 2, size)) ** 2)[:, None]
        out = faded.copy()
        out[:size] += tail
        look = max(win * 2, size)
        if secs == 0.05 or (rms(out[:look]) <= np.maximum(rms(body[:look]) * 1.12, 0.3 * level)).all():
            break
    # 5 ms edge ramps: spread whatever step is left between the last and the first sample. (Ramps
    # down to silence would leave a 10 ms hole on every downbeat.)
    n = int(0.005 * SR)
    gap = out[0] - out[-1]
    ramp = np.linspace(0, 1, n)[:, None]
    out[-n:] += ramp * gap / 2
    out[:n] -= ramp[::-1] * gap / 2
    return out.astype("float32"), size / SR, float(np.abs(out[0] - out[-1]).max())


# -------------------------------------------------------------------------------------- mastering


def export(parts: dict, folder: Path, gain_db: float, ceiling: float) -> float:
    """Encode every part with the same gain; back off together if a codec overshoots. Returns the gain."""
    import numpy as np

    folder.mkdir(parents=True, exist_ok=True)
    for _ in range(4):
        g = 10 ** (gain_db / 20)
        worst = -math.inf
        for name, x in parts.items():
            files = folder / f"{name}.ogg", folder / f"{name}.m4a"
            encode(x * g, *files)
            for f in files:
                y = decode(f)
                if len(y) < len(x):
                    raise TrackError(f"{f.name} lost samples in encoding")
                worst = max(worst, db(float(np.abs(y).max())))
        if worst <= ceiling:
            return gain_db
        gain_db -= worst - ceiling + 0.1
    raise TrackError("could not bring the encoded peak under the ceiling")


def swap_in(tmp: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.move(str(tmp), str(dest))


def process_track(tid: str, path: Path, digest: str, pin: dict, opt, box: dict) -> dict:
    import numpy as np

    stems = separate(path, digest, opt.model, box)
    vocals = stems.pop("vocals")
    choir_db = db(float(np.sqrt((vocals.astype("float64") ** 2).mean())))
    if choir_db > CHOIR_DBFS:
        stems["choir"] = vocals
    a, b, bpm, bars = choose_window(sum(stems.values()), stems["drums"] + stems["bass"], pin)
    loops, tails, steps = {}, {}, {}
    for name, s in stems.items():
        loops[name], tails[name], steps[name] = wrap(s, a, b)
    mix = sum(loops.values())
    lufs = loudness(np.concatenate([mix, mix]))
    if not math.isfinite(lufs):
        raise TrackError("the loop is silent")
    peak = max(true_peak(np.concatenate([x[-SR // 10 :], x, x[: SR // 10]])) for x in (mix, *loops.values()))
    gain = min(opt.target_lufs - lufs, PEAK_TARGET - peak)
    pad = int(PAD * SR)
    parts = {k: np.concatenate([x[-pad:], x, x[:pad]]) for k, x in loops.items()}
    tmp = Path(tempfile.mkdtemp(dir=CACHE))
    try:
        gain = export(parts, tmp / tid, gain, PEAK_LIMIT)
        swap_in(tmp / tid, opt.output_dir / tid)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    n = b - a
    print(f"    {bpm:.2f} BPM, {bars} bars, {a / SR:.3f}s -> {b / SR:.3f}s ({n} samples in every stem)")
    print("    tails: " + ", ".join(f"{k} {t:.2f}s" for k, t in tails.items()) + f" | largest seam step {max(steps.values()):.1e} | vocals {choir_db:.0f} dBFS")
    return {
        "id": tid, "bpm": round(bpm, 4), "bars": bars, "durationSec": round(n / SR, 6),
        # Where the loop sits inside each file, and the first downbeat inside the loop.
        "loopStartSec": PAD, "beatOffsetSec": PREROLL,
        "stems": {k: {e: f"/assets/music/{tid}/{k}.{e}" for e in ("ogg", "m4a")} for k in STEMS if k in loops},
        "_report": {"lufs": round(lufs + gain, 2), "peak": round(peak + gain, 2), "gain": round(gain, 2)},
    }


def process_stinger(sid: str, path: Path, opt) -> dict:
    import numpy as np

    x = read_audio(path, SR).astype("float64")
    loud = np.flatnonzero(np.abs(x).max(axis=1) > 10 ** (-60 / 20))
    if not len(loud):
        raise TrackError("the stinger is silent")
    x = x[max(0, loud[0] - int(0.002 * SR)) : loud[-1] + 1]
    n, f = min(int(0.002 * SR), len(x)), min(int(0.03 * SR), len(x))
    x[:n] *= np.linspace(0, 1, n)[:, None]
    x[-f:] *= np.linspace(1, 0, f)[:, None]
    lufs, peak = loudness(x), true_peak(x)
    gain = min(opt.target_lufs + 2 - lufs, PEAK_TARGET - peak) if math.isfinite(lufs) else PEAK_TARGET - peak
    tmp = Path(tempfile.mkdtemp(dir=CACHE))
    try:
        gain = export({sid: x.astype("float32")}, tmp, gain, PEAK_LIMIT)
        (opt.output_dir / "stingers").mkdir(parents=True, exist_ok=True)
        for e in ("ogg", "m4a"):
            shutil.move(str(tmp / f"{sid}.{e}"), str(opt.output_dir / "stingers" / f"{sid}.{e}"))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return {**{e: f"/assets/music/stingers/{sid}.{e}" for e in ("ogg", "m4a")}, "_report": {"lufs": round(lufs + gain, 2), "peak": round(peak + gain, 2), "gain": round(gain, 2), "sec": round(len(x) / SR, 2)}}


# --------------------------------------------------------------------------------------- fixtures


def generate_fixtures(folder: Path) -> None:
    """Short synthetic test tracks (24 s) and two stingers. Never overwrites a file."""
    import numpy as np
    import soundfile as sf
    from scipy.signal import butter, sosfilt

    def filt(x, kind, hz, order=2):
        return sosfilt(butter(order, hz, kind, fs=SR, output="sos"), x)

    def track(bpm: float, root: float, chords, seed: int, heat: float, choir: bool):
        rng = np.random.default_rng(seed)
        n = 24 * SR
        t = np.arange(n) / SR
        beat = 60 / bpm
        lead = (MIN_START + 0.06) % (4 * beat)  # so that eight bars fit between the intro and the tail
        out = {k: np.zeros(n) for k in ("drums", "bass", "other", "vox")}

        def put(dst, at, sound):
            i = round(at * SR)
            if 0 <= i < n:
                m = min(len(sound), n - i)
                dst[i : i + m] += sound[:m]

        k = np.arange(int(0.32 * SR)) / SR
        kick = np.sin(2 * np.pi * (46 * k + 26 * (1 - np.exp(-k * 32)) / 8)) * np.exp(-k * 13) + 0.3 * rng.normal(size=len(k)) * np.exp(-k * 400)
        s = np.arange(int(0.24 * SR)) / SR
        snare = (0.75 * filt(rng.normal(size=len(s)), "highpass", 1400) + 0.6 * np.sin(2 * np.pi * 188 * s)) * np.exp(-s * 21)
        h = np.arange(int(0.06 * SR)) / SR
        hat = filt(rng.normal(size=len(h)), "highpass", 7500) * np.exp(-h * 75)
        for b in range(-4, int(24 / beat) + 1):
            at = lead + b * beat
            put(out["drums"], at, kick * (1.15 if b % 4 == 0 else 0.85 if b % 2 == 0 else 0.35 * heat))
            if b % 4 in (1, 3):
                put(out["drums"], at, snare * 0.6)
            for j in range(2 + 2 * round(heat)):
                put(out["drums"], at + j * beat / (2 + 2 * round(heat)), hat * (0.3 if j else 0.18))
        for b in range(-8, int(48 / beat) + 1):
            hz = root * 2 ** (chords[(b // 8) % len(chords)] / 12)
            m = np.arange(int(beat * 0.46 * SR)) / SR
            saw = sum(np.sin(2 * np.pi * hz * q * m) / q for q in range(1, 9))
            put(out["bass"], lead + b * beat / 2, filt(saw, "lowpass", 520) * np.minimum(1, m * 250) * np.exp(-m * 4.5) * 0.5)
        for c in range(-1, int(24 / (4 * beat)) + 1):
            base = root * 4 * 2 ** (chords[c % len(chords)] / 12)
            m = np.arange(int(4 * beat * 1.12 * SR)) / SR
            env = np.minimum(1, m / 0.08) * np.minimum(1, np.maximum(0, (m[-1] - m) / (0.45 * beat)))
            pad = sum(np.sin(2 * np.pi * base * r * d * m + q) for q, r in enumerate((1, 1.1892, 1.4983, 2)) for d in (0.997, 1.003))
            put(out["other"], lead + c * 4 * beat, pad * env * 0.075)
            for j in range(16):
                p = np.arange(int(0.22 * SR)) / SR
                note = base * 2 * (1, 1.1892, 1.4983, 2)[(j * 3) % 4]
                put(out["other"], lead + (c * 4 + j / 4) * beat, np.sign(np.sin(2 * np.pi * note * p)) * np.exp(-p * 18) * 0.05)
            if choir:
                f0 = base * (1 + 0.006 * np.sin(2 * np.pi * 5.1 * m))
                ph = 2 * np.pi * np.cumsum(f0) / SR
                buzz = sum(np.sin(ph * q) / q for q in range(1, 24))
                put(out["vox"], lead + c * 4 * beat, sum(sosfilt(butter(2, (f * 0.9, f * 1.1), "bandpass", fs=SR, output="sos"), buzz) * g for f, g in ((700, 1), (1150, 0.6), (2600, 0.3))) * env * 0.35)
        side = np.sin(2 * np.pi * 0.11 * t) * 0.18
        left = out["drums"] * 0.75 + out["bass"] * 0.7 + out["other"] * (1 + side) + out["vox"]
        right = out["drums"] * 0.75 + out["bass"] * 0.7 + out["other"] * (1 - side) + out["vox"]
        x = np.stack([left, right], axis=1)
        edge = np.minimum(1, np.minimum(t / 0.01, (t[-1] - t) / 0.01))[:, None]
        return x * edge * 0.7 / np.abs(x).max()

    def boom(seed: int, hz: float, tone: bool):
        rng = np.random.default_rng(seed)
        t = np.arange(int(1.8 * SR)) / SR
        x = np.sin(2 * np.pi * hz * t) * np.exp(-t * 3) + 0.5 * filt(rng.normal(size=len(t)), "lowpass", 2500) * np.exp(-t * 7)
        if tone:
            x += sum(np.sin(2 * np.pi * f * t) * np.exp(-t * d) * 0.3 for f, d in ((523, 2.5), (1187, 3.5), (2093, 5)))
        return np.stack([x, x], axis=1) * 0.7 / np.abs(x).max()

    jobs = {
        "hangar": lambda: track(125, 41.20, (0, 5, 3, 5), 1, 0.2, False),
        "wave1_razormaw": lambda: track(124, 43.65, (0, 0, 3, 5), 2, 0.6, False),
        "wave2_ironback": lambda: track(130, 38.89, (0, 1, 0, 6), 3, 1.0, False),
        "wave3_kraken": lambda: track(138, 36.71, (0, 1, 6, 5), 4, 1.0, True),
        "stingers/part_break": lambda: boom(5, 48, False),
        "stingers/perfect_block": lambda: boom(6, 65, True),
    }
    for name, make in jobs.items():
        have = find_input((folder / name).parent, Path(name).name)
        if have:
            print(f"  fixture {name}: kept the existing {rel(have)}")
            continue
        path = folder / f"{name}.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, make(), SR, subtype="PCM_24")
        print(f"  fixture {name}: wrote {rel(path)}")


# ------------------------------------------------------------------------------------------- main


def load_pins(folder: Path) -> dict:
    pins = read_json(folder / "tracks.json", {})
    rules = {"bpm": (lambda v: 30 <= v <= 300), "bars": (lambda v: 1 <= v <= 64 and v == int(v)), "start_sec": (lambda v: v >= 0)}
    for tid, pin in pins.items():
        for k, v in pin.items():
            if k not in rules or isinstance(v, bool) or not isinstance(v, (int, float)) or not rules[k](v):
                sys.exit(f"error: tracks.json: {tid}.{k} = {v!r} is not valid (bpm 30-300, bars 1-64, start_sec >= 0)")
    return pins


def files_of(entry: dict, out: Path) -> list[Path]:
    urls = [u for s in entry["stems"].values() for u in s.values()] if "stems" in entry else [entry[e] for e in ("ogg", "m4a")]
    return [out / u.removeprefix("/assets/music/") for u in urls]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input-dir", type=Path, default=REPO / "assets/music_raw")
    ap.add_argument("--output-dir", type=Path, default=REPO / "web/public/assets/music")
    ap.add_argument("--model", default="htdemucs_ft")
    ap.add_argument("--target-lufs", type=float, default=-16.0)
    ap.add_argument("--track", action="append", choices=TRACK_IDS, help="only this track (repeatable); stingers are skipped")
    ap.add_argument("--force", action="store_true", help="re-master even if nothing changed")
    ap.add_argument("--dry-run", action="store_true", help="say what would be done, write nothing")
    ap.add_argument("--generate-fixtures", action="store_true", help="create synthetic test tracks where none exist")
    opt = ap.parse_args()
    check_ffmpeg()
    if opt.generate_fixtures:
        if opt.dry_run:
            print("dry run: fixtures would be generated for missing tracks")
        else:
            generate_fixtures(opt.input_dir)

    pins = load_pins(opt.input_dir)
    manifest_path = opt.output_dir / "music-manifest.json"
    old = read_json(manifest_path, {})
    manifest = {"version": 1, "sampleRate": SR, "targetLufs": opt.target_lufs, "tracks": dict(old.get("tracks", {})), "stingers": dict(old.get("stingers", {}))}
    cache = read_json(HASHES, {})
    jobs = [("tracks", t, find_input(opt.input_dir, t)) for t in (opt.track or TRACK_IDS)]
    if not opt.track:
        jobs += [("stingers", s, find_input(opt.input_dir / "stingers", s)) for s in STINGER_IDS]
    if not opt.dry_run:
        CACHE.mkdir(exist_ok=True)

    rows, failed, box = [], 0, {}
    for kind, name, path in jobs:
        if path is None:
            if kind == "tracks":
                rows.append((name, "no input", "", "", "", "", ""))
            continue
        digest = sha256(path)
        options = {"pipeline": PIPELINE, "lufs": opt.target_lufs}
        if kind == "tracks":
            options |= {"model": opt.model, "pin": pins.get(name, {})}
        key = hashlib.sha256((digest + json.dumps(options, sort_keys=True)).encode()).hexdigest()
        slot = f"{rel(opt.output_dir)}:{kind}/{name}"
        entry = manifest[kind].get(name)
        fresh = cache.get(slot, {}).get("key") == key and entry and all(f.is_file() for f in files_of(entry, opt.output_dir))
        if fresh and not opt.force:
            status, report = "cached", cache[slot].get("report", {})
        elif opt.dry_run:
            status, report = "would process", {}
        else:
            print(f"  {name}: processing {rel(path)}", flush=True)
            try:
                entry = process_track(name, path, digest, pins.get(name, {}), opt, box) if kind == "tracks" else process_stinger(name, path, opt)
            except (TrackError, RuntimeError, OSError) as e:
                failed += 1
                print(f"    FAILED: {e}", file=sys.stderr)
                rows.append((name, "FAILED", "", "", "", "", ""))
                continue
            status, report = "processed", entry.pop("_report")
            manifest[kind][name] = entry
            cache[slot] = {"key": key, "report": report}
            # Saved after every item: an interrupted run keeps what it finished.
            write_json(manifest_path, manifest)
            write_json(HASHES, cache)
        e = entry or {}
        track = kind == "tracks" and "bpm" in e
        rows.append((name, status, f"{e['bpm']:.2f}" if track else "", str(e["bars"]) if track else "", f"{e['durationSec']:.3f}" if track else str(report.get("sec", "")),
                     f"{report['lufs']:.1f}" if report else "", f"{report['peak']:.1f}" if report else ""))
    if not opt.dry_run:
        for kind in ("tracks", "stingers"):
            manifest[kind] = {k: v for k, v in manifest[kind].items() if all(f.is_file() for f in files_of(v, opt.output_dir))}
        if manifest != old:
            write_json(manifest_path, manifest)

    head = ("track", "status", "BPM", "bars", "seconds", "LUFS", "dBTP")
    width = [max(len(r[i]) for r in [head, *rows]) for i in range(len(head))]
    print()
    for r in [head, *rows]:
        print("  " + "  ".join(c.ljust(w) if i < 2 else c.rjust(w) for i, (c, w) in enumerate(zip(r, width))))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
