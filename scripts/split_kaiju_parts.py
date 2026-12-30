#!/usr/bin/env python3
"""Cut a Kaiju into the chunks its weak points tear off: web/public/assets/models/kaijus/<kaiju>_parts.glb.

    MESHY_API_KEY=... python3 scripts/split_kaiju_parts.py razormaw --task <meshy task id> --yes   # 10 credits
    python3 scripts/split_kaiju_parts.py razormaw --from downloaded.glb                            # a split you already have
    python3 scripts/split_kaiju_parts.py razormaw --from downloaded.glb --name 4=jaws              # correct a label

`content/waves.json` (breakable_mesh_map) says which file a wave uses and which chunks it needs. Meshy's Auto
Split (docs.meshy.ai/en/api/v2/auto-split) returns the pieces unnamed, so each needed chunk is matched to the
piece nearest to where it belongs on the body, and its node is named after it. Everything else is left as it is.

Only a file ending in _parts.glb is ever written: the rigged bodies are read-only here. The task must be a
finished Meshy 6/7 model; smart-topology and uploaded models cannot be split. Without the file the game uses
its stand-ins. Standard library only.
"""
import argparse
import json
import os
import struct
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "web/public/assets/models"
API = "https://api.meshy.ai/openapi/v2"
COST = 10

# Where each chunk's middle lies in the body's box: left..right, feet..crown, back..front (0..1), and how it
# is described to the splitter.
PLACE = {
    "jaws": ((0.5, 0.86, 0.85), "jaws"),
    "mandibles": ((0.5, 0.6, 0.95), "mandibles"),
    "dorsal_shell": ((0.5, 0.9, 0.4), "shell on the back"),
    "horn": ((0.5, 0.95, 0.8), "large horn on the head"),
    "dorsal_vents": ((0.5, 0.85, 0.15), "vents on the back"),
    "scythe_claws": ((0.5, 0.45, 0.85), "scythe claws"),
    "storm_wings": ((0.5, 0.75, 0.2), "wings"),
    "maw": ((0.5, 0.84, 0.85), "mouth"),
    "crown": ((0.5, 0.97, 0.5), "crown horns"),
    "carapace": ((0.5, 0.5, 0.8), "belly carapace"),
    "chest_plates": ((0.5, 0.68, 0.85), "chest plates"),
}


def read_glb(path):
    data = Path(path).read_bytes()
    if data[:4] != b"glTF":
        sys.exit(f"{path} is not a GLB file")
    doc, blob, at = None, b"", 12
    while at + 8 <= len(data):
        size, kind = struct.unpack_from("<I4s", data, at)
        body = data[at + 8 : at + 8 + size]
        if kind == b"JSON":
            doc = json.loads(body)
        elif kind == b"BIN\0":
            blob = body
        at += 8 + size
    return doc, blob


def write_glb(path, doc, blob):
    path = Path(path)
    if not path.name.endswith("_parts.glb"):
        sys.exit(f"refusing to write {path.name}: only *_parts.glb files are made here")
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    blob += b"\0" * (-len(blob) % 4)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".tmp")
    part.write_bytes(
        struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob))
        + struct.pack("<I4s", len(text), b"JSON") + text
        + struct.pack("<I4s", len(blob), b"BIN\0") + blob
    )
    part.replace(path)


def matrix(node):
    if "matrix" in node:
        m = node["matrix"]
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    x, y, z, w = node.get("rotation", (0, 0, 0, 1))
    s, t = node.get("scale", (1, 1, 1)), node.get("translation", (0, 0, 0))
    r = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]
    return [[r[i][j] * s[j] for j in range(3)] + [t[i]] for i in range(3)] + [[0, 0, 0, 1]]


def times(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def pieces(doc):
    """Every node with a mesh: its index and its box in the world."""
    out = []

    def walk(i, up):
        node = doc["nodes"][i]
        m = times(up, matrix(node))
        if "mesh" in node:
            lo, hi = [1e9] * 3, [-1e9] * 3
            for prim in doc["meshes"][node["mesh"]]["primitives"]:
                acc = doc["accessors"][prim["attributes"]["POSITION"]]
                for c in range(8):
                    p = [acc["max" if c >> k & 1 else "min"][k] for k in range(3)] + [1]
                    for k in range(3):
                        v = sum(m[k][j] * p[j] for j in range(4))
                        lo[k], hi[k] = min(lo[k], v), max(hi[k], v)
            out.append((i, lo, hi))
        for c in node.get("children", []):
            walk(c, m)

    unit = [[float(i == j) for j in range(4)] for i in range(4)]
    for i in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        walk(i, unit)
    return out


def label(doc, wanted, fixed):
    """Name the wanted chunks. Returns {name: piece number}."""
    parts = pieces(doc)
    lo = [min(p[1][k] for p in parts) for k in range(3)]
    span = [max(1e-6, max(p[2][k] for p in parts) - lo[k]) for k in range(3)]
    middle = [[((a[k] + b[k]) / 2 - lo[k]) / span[k] for k in range(3)] for _, a, b in parts]
    size = [max((b[k] - a[k]) / span[k] for k in range(3)) for _, a, b in parts]
    names = dict(fixed)
    for name in wanted:
        if name in names:
            continue
        own = [n for n, (i, _, _) in enumerate(parts) if doc["nodes"][i].get("name", "").lower().replace(" ", "_").startswith(name)]
        if own:
            names[name] = own[0]
    # Closest pairs first, so two chunks never claim one piece. The trunk itself is no chunk.
    pairs = sorted(
        (sum((middle[n][k] - PLACE[name][0][k]) ** 2 for k in range(3)) ** 0.5, name, n)
        for name in wanted if name not in names for n in range(len(parts)) if size[n] < 0.85
    )
    for _, name, n in pairs:
        if name not in names and n not in names.values():
            names[name] = n
    for i, (node, _, _) in enumerate(parts):
        got = [k for k, v in names.items() if v == i]
        doc["nodes"][node]["name"] = got[0] if got else f"piece_{i}"
        print(f"  piece {i:2}  middle {' '.join(f'{v:.2f}' for v in middle[i])}  size {size[i]:.2f}  {got[0] if got else ''}")
    return names


def call(key, path, body=None):
    req = urllib.request.Request(API + path, json.dumps(body).encode() if body else None, {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r), int(r.headers.get("Retry-After") or 5)
    except urllib.error.HTTPError as e:
        sys.exit(f"Meshy answered {e.code}: {e.read().decode(errors='replace')[:400]}")


def split(key, task, wanted):
    prompt = ", ".join(PLACE[n][1] for n in wanted)
    made, pause = call(key, "/print/split", {"input_task_id": task, "mode": "by_parts", "prompt": prompt, "keep_texture": True, "target_formats": ["glb"]})
    print(f"split task {made['id']}: {prompt}")
    deadline = time.monotonic() + 1200
    while made["status"] in ("PENDING", "IN_PROGRESS"):
        if time.monotonic() > deadline:
            sys.exit(f"task {made['id']} is still running; fetch it later and use --from")
        time.sleep(pause)
        made, pause = call(key, f"/tasks/{made['id']}")
    if made["status"] != "SUCCEEDED":
        sys.exit(f"task {made['id']} {made['status']}: {made.get('task_error')}")
    raw = ROOT / "scripts/.cache/split" / f"{made['id']}.glb"
    raw.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(made["output"]["model_urls"]["glb"], timeout=300) as r:
        raw.write_bytes(r.read())
    print(f"{made['output'].get('part_count')} pieces in {raw}")
    return raw


def main():
    waves = json.loads((ROOT / "content/waves.json").read_text())
    waves = waves["waves"] if isinstance(waves, dict) else waves
    maps = {Path(w["breakable_mesh_map"]["file"]).name[: -len("_parts.glb")]: w["breakable_mesh_map"] for w in waves if w.get("breakable_mesh_map")}
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kaiju", choices=sorted(maps))
    ap.add_argument("--task", help="the finished Meshy task to split")
    ap.add_argument("--from", dest="source", type=Path, help="label this split GLB instead of asking Meshy")
    ap.add_argument("--name", action="append", default=[], metavar="N=CHUNK", help="piece number N is CHUNK")
    ap.add_argument("--yes", action="store_true", help=f"spend the {COST} credits")
    ap.add_argument("--out", type=Path, help="write somewhere else (must end in _parts.glb)")
    args = ap.parse_args()
    wanted = [n for names in maps[args.kaiju]["meshes"].values() for n in names]
    fixed = {}
    for pair in args.name:
        n, _, name = pair.partition("=")
        if name not in wanted or not n.isdigit():
            ap.error(f"--name {pair}: expected a piece number and one of {', '.join(wanted)}")
        fixed[name] = int(n)
    source = args.source
    if source is None:
        key = os.environ.get("MESHY_API_KEY")
        if not key:
            sys.exit("MESHY_API_KEY is not set. Nothing was changed; the game keeps using its stand-ins.")
        if not args.task:
            ap.error("--task or --from is needed")
        if not args.yes:
            sys.exit(f"This spends {COST} Meshy credits. Run it again with --yes.")
        source = split(key, args.task, wanted)
    doc, blob = read_glb(source)
    found = label(doc, wanted, fixed)
    out = args.out or MODELS / maps[args.kaiju]["file"]
    write_glb(out, doc, blob)
    missing = [n for n in wanted if n not in found]
    print(f"wrote {out}" + (f"; NOT FOUND: {', '.join(missing)}" if missing else ""))
    print("Check the labels above against the model, then run `npm run build` in web/.")


if __name__ == "__main__":
    main()
