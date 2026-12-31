#!/usr/bin/env python3
"""Cut a rigged Kaiju's weak points out of its own mesh: web/public/assets/models/kaijus/<kaiju>_parts.glb.

    python3 scripts/cut_kaiju_parts.py razormaw

The free way to what split_kaiju_parts.py asks Meshy for. Each chunk is an outline drawn on the bind pose
(the model's own units, facing +Z), seen from the side (z, y) or the front (x, y). Options of a cut:
  within    only this close to the middle          above/below   only in front of / behind this z
  mirror    the outline is drawn on one side and holds for both; the halves come out as <name>_l and <name>_r
  no        nothing that mostly moves with these joints        only    just what does, instead of an outline
A triangle goes to the first cut that wants it. Every vertex remembers which one of the body's it was (_VERT), so
the game can take exactly that patch off the body; cap_<name> closes the hole it leaves.
Needs numpy. Shrink the result's textures with web/scripts/shrink-meshy.mjs.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

MODELS = Path(__file__).resolve().parent.parent / "web/public/assets/models"

CUTS = {
    "razormaw": {
        "jaws": {"view": "side", "within": 0.13, "outline": [(0.331, 1.281), (0.253, 1.338), (0.2175, 1.375), (0.194, 1.366), (0.15, 1.369), (0.141, 1.35), (0.159, 1.3125), (0.184, 1.28), (0.241, 1.244), (0.291, 1.197), (0.331, 1.244)]},
        "chest_plates": {"view": "front", "cap": False, "outline": [(-0.165, 1.14), (-0.1, 1.165), (0, 1.17), (0.1, 1.165), (0.165, 1.14), (0.15, 1.06), (0.06, 1.03), (0, 1.015), (-0.06, 1.03), (-0.15, 1.06)]},
    },
    "trench_hound": {
        "mandibles": {"view": "side", "within": 0.15, "outline": [(0.67, 0.15), (0.72, 0.13), (0.76, 0.09), (0.81, 0.055), (0.885, 0.045), (0.90, 0.01), (0.86, -0.06), (0.78, -0.02), (0.70, 0.0), (0.66, 0.05)]},
        "dorsal_shell": {"view": "side", "within": 0.19, "outline": [(-0.02, 0.24), (0.1, 0.235), (0.2, 0.26), (0.3, 0.29), (0.4, 0.26), (0.5, 0.225), (0.56, 0.22), (0.56, 0.5), (0.1, 0.5), (-0.02, 0.33)]},
        "chest_plates": {"view": "front", "cap": False, "above": 0.3, "no": ["head", "neck1"], "outline": [(-0.16, -0.02), (0.16, -0.02), (0.13, -0.1), (0, -0.17), (-0.13, -0.1)]},
    },
    "ironback": {
        "horn": {"view": "side", "within": 0.2, "outline": [(0.845, 0.165), (0.93, 0.115), (0.97, 0.14), (0.96, 0.24), (0.92, 0.31), (0.895, 0.3), (0.885, 0.2)]},
        "dorsal_vents": {"view": "side", "outline": [(-0.1, 0.31), (0.0, 0.3), (0.58, 0.3), (0.6, 0.36), (0.45, 0.47), (0.25, 0.5), (0.0, 0.47), (-0.12, 0.4)]},
        "chest_plates": {"view": "front", "cap": False, "above": 0.3, "no": ["head", "neck1"], "outline": [(-0.16, -0.05), (0.16, -0.05), (0.15, -0.17), (0, -0.25), (-0.15, -0.17)]},
    },
    "volt_shrike": {
        "scythe_claws": {"view": "front", "mirror": True, "outlines": [
            [(0.46, 0.66), (0.58, 0.62), (0.63, 0.48), (0.585, 0.47), (0.5, 0.6)],
            [(0.40, 0.47), (0.50, 0.42), (0.53, 0.36), (0.485, 0.345), (0.41, 0.43)],
            [(0.345, 0.335), (0.42, 0.29), (0.45, 0.22), (0.41, 0.21), (0.34, 0.30)]]},
        "storm_wings": {"mirror": True, "only": [f"spine_{i}" for i in range(11, 25)]},
        "chest_plates": {"view": "front", "cap": False, "above": 0.2, "below": 0.6, "no": ["head", "neck1"], "outline": [(-0.16, 0), (0.16, 0), (0.14, -0.1), (0, -0.17), (-0.14, -0.1)]},
    },
    "kraken_zero": {
        "maw": {"view": "side", "within": 0.16, "outline": [(0.19, 1.36), (0.26, 1.36), (0.34, 1.34), (0.42, 1.31), (0.42, 1.24), (0.3, 1.245), (0.2, 1.29)]},
        "crown": {"view": "side", "within": 0.24, "outline": [(-0.05, 1.56), (0.1, 1.55), (0.2, 1.545), (0.3, 1.53), (0.32, 1.58), (0.1, 1.7), (-0.05, 1.7)]},
        "carapace": {"view": "front", "mirror": True, "below": 0.1, "outline": [(0.2, 1.43), (0.25, 1.4), (0.34, 1.36), (0.56, 1.33), (0.56, 1.46), (0.4, 1.47), (0.52, 1.66), (0.3, 1.64), (0.22, 1.52)]},
        "chest_plates": {"view": "front", "cap": False, "above": 0.15, "no": ["mixamorigHead", "mixamorigNeck"], "outline": [(-0.18, 1.2), (0.18, 1.2), (0.16, 1.1), (0, 1.03), (-0.16, 1.1)]},
    },
}
KIND = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def inside(p, outline):
    hit = np.zeros(len(p), bool)
    for (ax, ay), (bx, by) in zip(outline, outline[1:] + outline[:1]):
        if ay != by:
            hit ^= ((p[:, 1] < ay) != (p[:, 1] < by)) & (p[:, 0] < (bx - ax) * (p[:, 1] - ay) / (by - ay) + ax)
    return hit


def main():
    kaiju = sys.argv[1]
    data = (MODELS / f"meshy/{kaiju}_rigged.glb").read_bytes()
    n = struct.unpack_from("<I", data, 12)[0]
    doc, blob = json.loads(data[20:20 + n]), data[28 + n:]

    def read(i):
        a = doc["accessors"][i]
        v, w, t = doc["bufferViews"][a["bufferView"]], WIDE[a["type"]], np.dtype(KIND[a["componentType"]])
        at, step = v.get("byteOffset", 0) + a.get("byteOffset", 0), v.get("byteStride", w * t.itemsize)
        return np.lib.stride_tricks.as_strided(np.frombuffer(blob, t, offset=at), (a["count"], w), (step, t.itemsize)).copy()

    prim = doc["meshes"][0]["primitives"][0]
    attrs = {k: read(i) for k, i in prim["attributes"].items() if k in ("POSITION", "NORMAL", "TEXCOORD_0", "TANGENT")}
    pos, normal, tris = attrs["POSITION"], attrs["NORMAL"], read(prim["indices"]).reshape(-1, 3)
    mid, face = pos[tris].mean(1), normal[tris].mean(1)
    out, views, acc, meshes, nodes = b"", [], [], [], []

    def put(arr, kind):
        nonlocal out
        raw = arr.tobytes()
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(raw)})
        a = {"bufferView": len(views) - 1, "componentType": 5125 if arr.dtype.kind == "u" else 5126, "count": len(arr), "type": kind}
        if kind == "VEC3":
            a.update(min=arr.min(0).tolist(), max=arr.max(0).tolist())
        acc.append(a)
        out += raw + b"\0" * (-len(raw) % 4)
        return len(acc) - 1

    def mesh(name, prim):
        meshes.append({"name": name, "primitives": [prim]})
        nodes.append({"name": name, "mesh": len(meshes) - 1})

    joints = [doc["nodes"][j].get("name", "").replace(".", "").replace(":", "") for j in doc["skins"][0]["joints"]]
    ji, jw = read(prim["attributes"]["JOINTS_0"]), read(prim["attributes"]["WEIGHTS_0"]).astype(float)
    if jw.max() > 1.5:
        jw /= jw.sum(1, keepdims=True)

    def share(names):
        """How much of each triangle moves with these joints."""
        who = [joints.index(n) for n in names if n in joints]
        return (np.isin(ji, who) * jw).sum(1)[tris].mean(1)

    # Seams double vertices: edges are found over places, not over vertex numbers.
    place = np.unique(np.round(pos, 5), axis=0, return_inverse=True)[1].reshape(-1)
    free = np.ones(len(tris), bool)
    rng = np.random.default_rng(7)

    def cap(name, patch):
        """A rough bowl of burnt flesh in the hole: each rim is closed inwards. Its picture lies flat across it."""
        edge = {}
        for t in patch:
            for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                back = (place[b], place[a])
                if edge.get(back):
                    edge[back].pop()
                else:
                    edge.setdefault((place[a], place[b]), []).append((a, b))
        after = {}
        for (pa, pb), es in edge.items():
            for a, b in es:
                after.setdefault(pa, []).append((a, pb))
        P, N, U, V, I = [], [], [], [], []
        left = np.unique(place[tris[free]])
        while after:
            at = start = next(iter(after))
            rim = []
            while at in after:
                a, to = after[at].pop()
                if not after[at]:
                    del after[at]
                rim.append(a)
                at = to
                if at == start:
                    break
            # Only a hole in the body needs closing, not the edge of a piece that went before.
            if len(rim) < 8 or np.isin(place[rim], left).mean() < 0.5:
                continue
            ring = pos[rim].astype(float)
            mid = ring.mean(0)
            turn = np.cross(ring - mid, np.roll(ring, -1, 0) - mid).sum(0)
            up = turn / max(np.linalg.norm(turn), 1e-9)
            size = np.linalg.norm(ring - mid, axis=1).mean()
            base, n = len(P), len(rim)
            near = rim[int(np.linalg.norm(ring - mid, axis=1).argmin())]
            side = ring[0] - mid - up * ((ring[0] - mid) @ up)
            side /= max(np.linalg.norm(side), 1e-9)
            across = np.stack([side, np.cross(up, side)], 1)
            for k, (u, deep) in enumerate(((1.0, 0.0), (0.8, 0.2), (0.45, 0.3))):
                bump = -deep * size + (rng.normal(0, 0.03, n) * size if k else 0)
                p = mid + (ring - mid) * u + np.outer(np.broadcast_to(bump, n), up)
                P += list(p)
                U += list((p - mid) @ across / (2 * size) + 0.5)
                V += rim if k == 0 else [near if u < 0.5 else v for v in rim]
            P.append(mid - up * 0.34 * size)
            U.append(np.array([0.5, 0.5]))
            V.append(near)
            for k in range(2):
                for q in range(n):
                    a, b, c, d = base + k * n + q, base + k * n + (q + 1) % n, base + (k + 1) * n + q, base + (k + 1) * n + (q + 1) % n
                    I += [a, b, c, b, d, c]
            for q in range(n):
                I += [base + 2 * n + q, base + 2 * n + (q + 1) % n, base + 3 * n]
            N += [up] * (3 * n + 1)
        if P:
            mesh(f"cap_{name}", {"attributes": {"POSITION": put(np.array(P, "<f4"), "VEC3"), "NORMAL": put(np.array(N, "<f4"), "VEC3"), "TEXCOORD_0": put(np.array(U, "<f4"), "VEC2"), "_VERT": put(np.array(V, "<f4"), "SCALAR")},
                                "indices": put(np.array(I, "<u4"), "SCALAR"), "material": 0})
        return len(P)

    for name, cut in CUTS[kaiju].items():
        x = np.abs(mid[:, 0]) if cut.get("mirror") else mid[:, 0]
        keep = free.copy()
        if "only" in cut:
            keep &= share(cut["only"]) > 0.5
        else:
            flat = mid[:, [2, 1]] if cut["view"] == "side" else np.stack([x, mid[:, 1]], 1)
            keep &= np.any([inside(flat, o) for o in cut.get("outlines") or [cut["outline"]]], axis=0)
            if cut["view"] == "front" and not cut.get("mirror"):
                keep &= (face[:, 2] > 0) & (mid[:, 2] > 0)
        if "within" in cut:
            keep &= np.abs(mid[:, 0]) < cut["within"]
        if "above" in cut:
            keep &= mid[:, 2] > cut["above"]
        if "below" in cut:
            keep &= mid[:, 2] < cut["below"]
        if "no" in cut:
            keep &= share(cut["no"]) < 0.35
        # Whatever hung on it goes with it: no scrap of hide is left in the air.
        rest = np.nonzero(free & ~keep)[0]
        label = np.arange(place.max() + 1)
        while True:
            low = label[place[tris[rest]]].min(1)
            new = label.copy()
            for c in range(3):
                np.minimum.at(new, place[tris[rest][:, c]], low)
            new = new[new]
            if (new == label).all():
                break
            label = new
        piece = label[place[tris[rest][:, 0]]]
        size = np.bincount(piece)
        scraps = rest[(size[piece] < 1500) & np.isin(piece, np.unique(label[place[tris[keep]]]))]
        keep[scraps] = True
        if len(scraps):
            print(f"  {len(scraps)} loose triangles go with {name}")
        free &= ~keep
        halves = [("_l", keep & (mid[:, 0] >= 0)), ("_r", keep & (mid[:, 0] < 0))] if cut.get("mirror") else [("", keep)]
        for side, half in halves:
            used, index = np.unique(tris[half], return_inverse=True)
            mesh(name + side, {"attributes": {**{k: put(v[used], f"VEC{v.shape[1]}") for k, v in attrs.items()}, "_VERT": put(used.astype("<f4"), "SCALAR")}, "indices": put(index.reshape(-1).astype("<u4"), "SCALAR"), "material": 0})
            print(f"{name + side}: {half.sum()} triangles, box {pos[used].min(0).round(3)} .. {pos[used].max(0).round(3)}")
        if cut.get("cap", True):
            print(f"  cap: {cap(name, tris[keep])} vertices")
    # The game lays the file over the rigged body by its box: a speck at each corner gives it the whole body's.
    lo, hi = pos.min(0), pos.max(0)
    corners = {k: np.tile(v[:1], (3, 1)) for k, v in attrs.items()} | {"POSITION": np.array([lo, hi, hi], "<f4")}
    mesh("piece_box", {"attributes": {k: put(v, f"VEC{v.shape[1]}") for k, v in corners.items()}, "material": 0})
    images = []
    for im in doc.get("images", []):
        v = doc["bufferViews"][im["bufferView"]]
        raw = blob[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(raw)})
        out += raw + b"\0" * (-len(raw) % 4)
        images.append({**im, "bufferView": len(views) - 1})
    new = {"asset": {"version": "2.0", "generator": "cut_kaiju_parts.py"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
           "materials": [{**doc["materials"][prim["material"]], "doubleSided": True}], "textures": doc["textures"], "samplers": doc.get("samplers", [{}]), "images": images,
           "accessors": acc, "bufferViews": views, "buffers": [{"byteLength": len(out)}]}
    text = json.dumps(new, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    path = MODELS / f"kaijus/{kaiju}_parts.glb"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(out)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(out), b"BIN\0") + out)
    print(path)


main()
