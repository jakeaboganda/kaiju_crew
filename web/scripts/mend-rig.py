#!/usr/bin/env python3
"""Mend an auto-rigged body before the game uses it.

    python3 scripts/mend-rig.py raw.glb out.glb [--hang joint=parent ...]

Hangs joints that were left on the root under the bone they belong to (a tail on the root stays behind when
the hips move), and drops crumbs: tiny loose pieces of mesh floating clear of the body. The bind pose does not
change. Needs numpy.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

KIND = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def to_matrix(n):
    if "matrix" in n:
        return np.array(n["matrix"], float).reshape(4, 4).T
    x, y, z, w = n.get("rotation", (0, 0, 0, 1))
    m = np.eye(4)
    m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                          [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                          [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * np.array(n.get("scale", (1, 1, 1)))
    m[:3, 3] = n.get("translation", (0, 0, 0))
    return m


def to_trs(m):
    s = np.linalg.norm(m[:3, :3], axis=0)
    r = m[:3, :3] / s
    k = np.array([[r[0, 0] - r[1, 1] - r[2, 2], 0, 0, 0], [r[0, 1] + r[1, 0], r[1, 1] - r[0, 0] - r[2, 2], 0, 0],
                  [r[0, 2] + r[2, 0], r[1, 2] + r[2, 1], r[2, 2] - r[0, 0] - r[1, 1], 0],
                  [r[2, 1] - r[1, 2], r[0, 2] - r[2, 0], r[1, 0] - r[0, 1], r[0, 0] + r[1, 1] + r[2, 2]]]) / 3
    q = np.linalg.eigh(k, UPLO="L")[1][:, -1]
    return {"translation": m[:3, 3].tolist(), "rotation": (q / np.linalg.norm(q)).tolist(), "scale": s.tolist()}


def main():
    src, out, *rest = sys.argv[1:]
    hang = dict(a.split("=") for a in rest if a != "--hang")
    data = Path(src).read_bytes()
    n = struct.unpack_from("<I", data, 12)[0]
    doc, blob = json.loads(data[20:20 + n]), bytearray(data[28 + n:])
    nodes = doc["nodes"]
    up = {c: i for i, x in enumerate(nodes) for c in x.get("children", [])}
    name = {x.get("name"): i for i, x in enumerate(nodes)}

    def world(i):
        m = to_matrix(nodes[i])
        return world(up[i]) @ m if i in up else m

    for joint, parent in hang.items():
        i, p = name[joint], name[parent]
        trs = to_trs(np.linalg.inv(world(p)) @ world(i))
        nodes[up[i]]["children"].remove(i)
        nodes[i].pop("matrix", None)
        nodes[i].update(trs)
        nodes[p].setdefault("children", []).append(i)
        up[i] = p
        print(f"{joint} now hangs on {parent}")

    prim = doc["meshes"][0]["primitives"][0]

    def view(i):
        a = doc["accessors"][i]
        v = doc["bufferViews"][a["bufferView"]]
        t, w = np.dtype(KIND[a["componentType"]]), WIDE[a["type"]]
        return np.lib.stride_tricks.as_strided(np.frombuffer(blob, t, offset=v.get("byteOffset", 0) + a.get("byteOffset", 0)), (a["count"], w), (v.get("byteStride", w * t.itemsize), t.itemsize))

    pos, idx = view(prim["attributes"]["POSITION"]).copy(), view(prim["indices"]).copy().reshape(-1, 3)
    # Seams double vertices: pieces are found over places, not over vertex numbers.
    place = np.unique(np.round(pos, 5), axis=0, return_inverse=True)[1].reshape(-1)
    tri, label = place[idx], np.arange(place.max() + 1)
    while True:
        low = label[tri].min(1)
        new = label.copy()
        for c in range(3):
            np.minimum.at(new, tri[:, c], low)
        new = new[new]
        if (new == label).all():
            break
        label = new
    piece, count = label[tri[:, 0]], np.bincount(label[tri[:, 0]])
    main_piece = count.argmax()
    body = pos[idx[piece == main_piece]].reshape(-1, 3)
    drop = np.zeros(len(idx), bool)
    for p in np.nonzero(count)[0]:
        if p == main_piece or count[p] > 200:
            continue
        mine = pos[idx[piece == p]].reshape(-1, 3)
        gap = min(np.linalg.norm(body[::3] - v, axis=1).min() for v in (mine.mean(0), mine[0], mine[-1]))
        if gap > 0.03:
            drop |= piece == p
    if drop.any():
        kept = idx[~drop]
        a = doc["accessors"][prim["indices"]]
        v = doc["bufferViews"][a["bufferView"]]
        at = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        raw = kept.astype(KIND[a["componentType"]]).tobytes()
        blob[at:at + len(raw)] = raw
        a["count"] = kept.size
        # The box of the body goes with what is still drawn.
        used = pos[np.unique(kept)]
        doc["accessors"][prim["attributes"]["POSITION"]].update(min=used.min(0).tolist(), max=used.max(0).tolist())
    print(f"{Path(src).name}: {len(np.nonzero(count)[0])} pieces, {drop.sum()} triangles of crumbs dropped")
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    Path(out).write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + bytes(blob))


main()
