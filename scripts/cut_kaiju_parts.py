#!/usr/bin/env python3
"""Cut a rigged Kaiju's weak points out of its own mesh: web/public/assets/models/kaijus/<kaiju>_parts.glb.

    python3 scripts/cut_kaiju_parts.py razormaw

The free way to what split_kaiju_parts.py asks Meshy for. Each chunk is an outline drawn on the bind pose
(metres in the model's own space, feet on 0, facing +Z), seen from the side (z, y) or the front (x, y).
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
        "chest_plates": {"view": "front", "outline": [(-0.165, 1.14), (-0.1, 1.165), (0, 1.17), (0.1, 1.165), (0.165, 1.14), (0.15, 1.06), (0.06, 1.03), (0, 1.015), (-0.06, 1.03), (-0.15, 1.06)]},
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

    for name, cut in CUTS[kaiju].items():
        if cut["view"] == "side":
            keep = inside(mid[:, [2, 1]], cut["outline"]) & (np.abs(mid[:, 0]) < cut["within"])
        else:
            keep = inside(mid[:, [0, 1]], cut["outline"]) & (face[:, 2] > 0) & (mid[:, 2] > 0)
        used, index = np.unique(tris[keep], return_inverse=True)
        mesh(name, {"attributes": {k: put(v[used], f"VEC{v.shape[1]}") for k, v in attrs.items()}, "indices": put(index.reshape(-1).astype("<u4"), "SCALAR"), "material": 0})
        print(f"{name}: {keep.sum()} triangles, box {pos[used].min(0).round(3)} .. {pos[used].max(0).round(3)}")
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
