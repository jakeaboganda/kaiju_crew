#!/usr/bin/env python3
"""Move animation clips from one Mixamo-skeleton body to another, keeping each body's own rest pose.

    python3 scripts/retarget-clips.py old_rigged.glb new_rigged.glb clip.glb out.glb [clip.glb out.glb ...]
    python3 scripts/retarget-clips.py --roles trench_hound_v1 ironback old.glb new.glb clip.glb out.glb ...

With --roles the two bodies need not have the same joints: they are matched by what each joint is (hip, knee,
foot ...), from src/tv/assets/skeletons.json. A joint with no partner goes along with its parent.

Each joint turns away from the new rest pose by as much as it turned from the old one (in world space), so
a body with bent hind legs keeps them bent. The hips' travel is scaled by hip height. Needs numpy.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

FPS = 30


def read(path):
    data = Path(path).read_bytes()
    n = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + n]), data[28 + n:]


def values(doc, blob, i):
    a = doc["accessors"][i]
    if a["componentType"] != 5126:
        sys.exit("only float animation data is supported")
    w = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
    v = doc["bufferViews"][a["bufferView"]]
    if v.get("byteStride", 4 * w) != 4 * w:
        sys.exit("interleaved animation data is not supported")
    return np.frombuffer(blob, "<f4", a["count"] * w, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, w).astype(float)


def mul(a, b):
    ax, ay, az, aw = np.moveaxis(a, -1, 0)
    bx, by, bz, bw = np.moveaxis(b, -1, 0)
    return np.stack([aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz], -1)


def inv(q):
    return q * np.array([-1, -1, -1, 1.0])


def unit(q):
    return q / np.linalg.norm(q, axis=-1, keepdims=True)


def skeleton(doc):
    """Joint names in parent-first order with parents and rest rotations; anything above the joints counts too."""
    up = {c: i for i, n in enumerate(doc["nodes"]) for c in n.get("children", [])}
    order, todo = [], [i for i in range(len(doc["nodes"])) if i not in up]
    while todo:
        i = todo.pop(0)
        order.append(i)
        todo += doc["nodes"][i].get("children", [])
    return order, up, {i: np.array(doc["nodes"][i].get("rotation", (0, 0, 0, 1)), float) for i in order}


def world(order, up, local):
    out = {}
    for i in order:
        out[i] = mul(out[up[i]], local[i]) if i in up else local[i]
    return out


def sample(t, v, at):
    if v.shape[1] == 4:
        v = v.copy()
        for k in range(1, len(v)):
            if v[k] @ v[k - 1] < 0:
                v[k] *= -1
    out = np.stack([np.interp(at, t, v[:, c]) for c in range(v.shape[1])], -1)
    return unit(out) if v.shape[1] == 4 else out


def main():
    args = sys.argv[1:]
    roles = [{}, {}]
    if args[0] == "--roles":
        table = json.loads((Path(__file__).resolve().parent.parent / "src/tv/assets/skeletons.json").read_text())
        roles = [table[args[1]], table[args[2]]]
        args = args[3:]

    def role(side, name):
        # The game's loader drops the dots from joint names, and so does the table.
        return roles[side].get((name or "").replace(".", ""), None if roles[side] else name)

    old, new, *pairs = args
    od, _ = read(old)
    nd, _ = read(new)
    oo, ou, orest = skeleton(od)
    no, nu, nrest = skeleton(nd)
    oname = {role(0, od["nodes"][i].get("name")): i for i in oo}
    ow, nw = world(oo, ou, orest), world(no, nu, nrest)
    for clip, out in zip(pairs[::2], pairs[1::2]):
        cd, cb = read(clip)
        anim = cd["animations"][0]
        tracks = {}
        for ch in anim["channels"]:
            s = anim["samplers"][ch["sampler"]]
            if s.get("interpolation", "LINEAR") != "LINEAR":
                sys.exit(f"{clip}: only linear keys are supported")
            tracks[role(0, cd["nodes"][ch["target"]["node"]]["name"]), ch["target"]["path"]] = (values(cd, cb, s["input"])[:, 0], values(cd, cb, s["output"]))
        end = max(t[-1] for t, _ in tracks.values())
        at = np.linspace(0, end, max(2, round(end * FPS) + 1))
        local = {}
        for i in oo:
            got = tracks.get((role(0, od["nodes"][i].get("name")), "rotation"))
            local[i] = sample(*got, at) if got else np.tile(orest[i], (len(at), 1))
        moved = world(oo, ou, local)
        # Turn away from rest, in world space, applied to the new body's rest.
        want, chans = {}, []
        for i in no:
            name = role(1, nd["nodes"][i].get("name"))
            j = oname.get(name) if name else None
            if j is not None and (name, "rotation") in tracks:
                want[i] = unit(mul(mul(moved[j], inv(ow[j])), nw[i]))
                chans.append(i)
            else:
                own = np.tile(nrest[i], (len(at), 1))
                want[i] = mul(want[nu[i]], own) if i in nu else own
        nodes, blob, views, acc, samplers, channels = [], b"", [], [], [], []
        for n in nd["nodes"]:
            nodes.append({k: v for k, v in n.items() if k not in ("mesh", "skin")})

        def put(arr, kind):
            nonlocal blob
            raw = arr.astype("<f4").tobytes()
            views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(raw)})
            a = {"bufferView": len(views) - 1, "componentType": 5126, "count": len(arr), "type": kind}
            if kind == "SCALAR":
                a.update(min=[float(arr.min())], max=[float(arr.max())])
            acc.append(a)
            blob += raw
            return len(acc) - 1

        time = put(at, "SCALAR")

        def track(node, path, arr, kind):
            samplers.append({"input": time, "output": put(arr, kind), "interpolation": "LINEAR"})
            channels.append({"sampler": len(samplers) - 1, "target": {"node": node, "path": path}})

        for i in chans:
            q = mul(inv(want[nu[i]]), want[i]) if i in nu else want[i]
            track(i, "rotation", unit(q), "VEC4")
        hips = next(i for i in no if (role(1, nd["nodes"][i].get("name")) or "").endswith("Hips"))
        hname = role(1, nd["nodes"][hips]["name"])
        if (hname, "translation") in tracks:
            a, b = np.array(od["nodes"][oname[hname]]["translation"]), np.array(nd["nodes"][hips]["translation"])
            track(hips, "translation", b + (sample(*tracks[hname, "translation"], at) - a) * (np.abs(b).max() / np.abs(a).max()), "VEC3")
        doc = {"asset": {"version": "2.0", "generator": "retarget-clips.py"}, "scene": nd.get("scene", 0), "scenes": nd["scenes"], "nodes": nodes,
               "animations": [{"name": Path(out).stem, "samplers": samplers, "channels": channels}], "accessors": acc, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
        text = json.dumps(doc, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        Path(out).write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
        print(f"{out}: {len(chans)} joints, {end:.2f} s, {len(blob) // 1024} KB")


main()
