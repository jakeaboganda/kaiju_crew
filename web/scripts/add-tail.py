#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "scipy"]
# ///
"""Give a biped's tail bones of its own.

The auto-rigger knows two arms and two legs: a tail ends up skinned to the nearest shin and swings
with every step. This walks the skin from the tail's tip to where it leaves the back, lays a chain
Tail, Tail1, Tail2 ... down the middle (the names the game's tail motion looks for) and hands the
skin over to it, fading into the old weights at the root. Nothing else in the file changes.

  web/scripts/add-tail.py IN.glb OUT.glb --tip 0.67,0.03,-0.29 --root 0,0.72,-0.04 [--joints 6]

A body with several (a kraken) takes one run each, with a name for the chain. `--from` says which joint
it grows out of; a tail that forks is the whole tail first and then the second tip, from a tail joint:

  ... --name LeftTentacle --tip ... --root ...
  ... --name TailFork --from Tail4 --tip ... --root ...

`--tip` and `--root` are points near the tip and in the middle of the root, in the model's own units.
"""
import argparse, json, struct
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra

TYPES = {5126: np.float32, 5123: np.uint16, 5121: np.uint8, 5125: np.uint32}
SIZES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}

ap = argparse.ArgumentParser()
ap.add_argument("src"), ap.add_argument("dst")
point = lambda s: np.array([float(x) for x in s.split(",")])
ap.add_argument("--tip", type=point, required=True)
ap.add_argument("--root", type=point, required=True)
ap.add_argument("--joints", type=int, default=6)
ap.add_argument("--name", default="Tail")
ap.add_argument("--from", dest="stem", default="Hips")
args = ap.parse_args()

raw = open(args.src, "rb").read()
size = struct.unpack("<I", raw[12:16])[0]
doc, blob = json.loads(raw[20 : 20 + size]), bytearray(raw[28 + size :])
nodes, skin = doc["nodes"], doc["skins"][0]
short = lambda i: nodes[i].get("name", "").split(":")[-1]
if any(short(i) == args.name for i in skin["joints"]):
    raise SystemExit(f"it has a {args.name} already")


def read(i):
    a = doc["accessors"][i]
    v, t, n = doc["bufferViews"][a["bufferView"]], TYPES[a["componentType"]], SIZES[a["type"]]
    assert v.get("byteStride", 0) in (0, n * np.dtype(t).itemsize), "interleaved"
    return np.frombuffer(bytes(blob), t, a["count"] * n, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, n)


def store(i, data, component):
    """New bytes for an accessor, at the end of the file."""
    while len(blob) % 4:
        blob.append(0)
    a = doc["accessors"][i]
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": data.nbytes})
    a.update(bufferView=len(doc["bufferViews"]) - 1, componentType=component, count=len(data))
    for k in ("byteOffset", "normalized", "min", "max"):
        a.pop(k, None)
    blob.extend(data.tobytes())


prims = [p for m in doc["meshes"] for p in m["primitives"]]
assert len(prims) == 1, "one mesh, one material"
at = prims[0]["attributes"]
P, I = read(at["POSITION"]).astype(float), read(prims[0]["indices"]).reshape(-1, 3)
J, W = read(at["JOINTS_0"]).astype(int), read(at["WEIGHTS_0"]).astype(float)
W = W / W.sum(1, keepdims=True)

# Along the skin from the tip: corners that were split for the texture are one again.
spots, back = np.unique(np.round(P, 5), axis=0, return_inverse=True)
back = back.ravel()
T = back[I]
E = np.vstack([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
graph = coo_matrix((np.linalg.norm(spots[E[:, 0]] - spots[E[:, 1]], axis=1) + 1e-9, (E[:, 0], E[:, 1])), shape=(len(spots),) * 2).tocsr()
tip = np.linalg.norm(spots - args.tip, axis=1).argmin()
far, came = dijkstra(graph, False, tip, return_predecessors=True)
ring = np.linalg.norm(spots - args.root, axis=1)
length = np.median(far[np.argsort(ring)[:40]])  # from the tip to the root, over the skin

# The middle of the tail, ring by ring, then evenly spaced joints on it.
cuts = np.linspace(0, length, 41)
walk = [int(ring.argmin())]  # from the root back to the tip: what else is this far from the tip is another limb
while walk[-1] != tip:
    walk.append(int(came[walk[-1]]))
walk = np.array(walk)
mid, wide = [], []
for a, b in zip(cuts[:-1], cuts[1:]):
    band = np.flatnonzero((far >= a) & (far < b))
    lab = connected_components(graph[band][:, band], False)[1]
    here = spots[walk[np.abs(far[walk] - (a + b) / 2).argmin()]]
    sets = [band[lab == k] for k in np.unique(lab)]
    sets = [s for s in sets if len(s) >= 8] or [band]
    own = min(sets, key=lambda s: np.linalg.norm(spots[s] - here, axis=1).min())
    mid.append(spots[own].mean(0)), wide.append(np.sqrt(((spots[own] - mid[-1]) ** 2).sum(1).mean()))
mid = np.array(mid)[::-1]
wide = np.array([np.median(wide[max(0, i - 3) : i + 4]) for i in range(len(wide))])
mid = np.vstack([args.root, mid, spots[tip]])
for _ in range(3):
    mid[1:-1] = (mid[:-2] + 2 * mid[1:-1] + mid[2:]) / 4
run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(mid, axis=0), axis=1))]
n = args.joints
joint = np.array([[np.interp(k * run[-1] / n, run, mid[:, c]) for c in range(3)] for k in range(n)])

# Where a point of skin is on that line: 0 at the root, n at the tip.
dense = np.linspace(0, run[-1], 400)
line = np.array([[np.interp(d, run, mid[:, c]) for c in range(3)] for d in dense])
reach = 1.18 * length
mine = np.flatnonzero(far < reach)
along, off = np.zeros(len(spots)), np.zeros(len(spots))
for v in mine:
    guess = (length - far[v]) / length * run[-1]  # spikes lean over their neighbours: stay near the walked distance
    near = np.abs(dense - guess) < 0.12 * run[-1]
    near = near if near.any() else dense <= 0.05 * run[-1]
    gap = np.linalg.norm(line[near] - spots[v], axis=1)
    along[v] = dense[near][gap.argmin()] / run[-1] * n
    off[v] = gap.min() / np.interp(far[v], (cuts[:-1] + cuts[1:]) / 2, wide)
ease = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))
hold = ease((reach - far) / (reach - 0.9 * length)) * (far < reach) * (1 - ease(off - 2.4))  # and not what merely lies at the same distance

first = len(skin["joints"])
new = np.zeros((len(spots), n))
for v in mine:
    s = np.clip(along[v] - 0.5, 0, n - 1)
    a = min(int(s), n - 1)
    k = ease(s - a)
    new[v, a] += 1 - k
    if k > 0:
        new[v, a + 1] += k
full = np.zeros((len(P), first + n))
np.add.at(full, (np.repeat(np.arange(len(P)), 4), J.ravel()), W.ravel())
k = hold[back][:, None]
full[:, :first] *= 1 - k
full[:, first:] = new[back] * k
J2 = np.argsort(-full, axis=1)[:, :4]
W2 = np.take_along_axis(full, J2, 1)
W2 /= W2.sum(1, keepdims=True)
J2[W2 == 0] = 0
touched = (k[:, 0] > 0)
assert np.allclose(np.sort(W2[~touched]), np.sort(W[~touched]), atol=1e-4), "the rest of the body keeps its weights"

# The bones: turned like the hips, so only their places differ.
ibm = read(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
hips, stem = (next(k for k, i in enumerate(skin["joints"]) if short(i) == x) for x in ("Hips", args.stem))
frame = np.linalg.inv(ibm[hips])
prefix = nodes[skin["joints"][hips]]["name"][: -len("Hips")]
parent, was, extra = skin["joints"][stem], np.linalg.inv(ibm[stem]), []
for k in range(n):
    here = frame.copy()
    here[:3, 3] = joint[k]
    nodes.append({"name": f"{prefix}{args.name}{k or ''}", "translation": (np.linalg.inv(was) @ here)[:3, 3].tolist()})
    nodes[parent].setdefault("children", []).append(len(nodes) - 1)
    parent, was = len(nodes) - 1, here
    skin["joints"].append(parent)
    extra.append(np.linalg.inv(here))
store(skin["inverseBindMatrices"], np.concatenate([ibm, extra]).transpose(0, 2, 1).reshape(-1, 16).astype(np.float32), 5126)
store(at["JOINTS_0"], J2.astype(np.uint16), 5123)
store(at["WEIGHTS_0"], W2.astype(np.float32), 5126)

# Only what is still asked for goes into the file.
users = [a for a in doc["accessors"] if "bufferView" in a] + [i for i in doc.get("images", []) if "bufferView" in i]
assert not any("sparse" in a for a in doc["accessors"]) and not any("extensions" in v for v in doc["bufferViews"])
keep, packed = sorted({u["bufferView"] for u in users}), bytearray()
for i in keep:
    v = doc["bufferViews"][i]
    a = v.get("byteOffset", 0)
    packed.extend(b"\0" * (-len(packed) % 4))
    v["byteOffset"] = len(packed)
    packed.extend(blob[a : a + v["byteLength"]])
for u in users:
    u["bufferView"] = keep.index(u["bufferView"])
doc["bufferViews"], blob = [doc["bufferViews"][i] for i in keep], packed
while len(blob) % 4:
    blob.append(0)
doc["buffers"][0]["byteLength"] = len(blob)
text = json.dumps(doc, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
with open(args.dst, "wb") as f:
    f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob)
print(f"{args.name} {run[-1]:.2f} long, {n} joints at", *(tuple(float(round(c, 2)) for c in j) for j in joint), f"; {int(touched.sum())} of {len(P)} corners")
