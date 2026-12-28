#!/usr/bin/env python3
"""Record Meshy task ids in assets/meshy-manifest.json as they are created.
   Reads lines from stdin:  <model-id> <key>=<value> ...   (keys land under "tasks";
   keys prefixed with "@" are set on the entry itself; "motion:<clip>" ids go in "motions")."""
import json, sys, pathlib, fcntl
p = pathlib.Path(__file__).resolve().parents[2] / 'assets' / 'meshy-manifest.json'
lock = open(str(p) + '.lock', 'w')
fcntl.flock(lock, fcntl.LOCK_EX)  # the manifest is written from more than one session
m = json.loads(p.read_text())
for line in sys.stdin:
    parts = line.split()
    if not parts:
        continue
    mid, rest = parts[0], parts[1:]
    e = next((x for x in m['models'] if x['id'] == mid), None)
    if e is None:
        e = {'id': mid, 'tasks': {}}
        m['models'].append(e)
    for a in rest:
        k, v = a.split('=', 1)
        if k.startswith('@'):
            e[k[1:]] = v
        else:
            e.setdefault('tasks', {})[k] = v
p.write_text(json.dumps(m, indent=2) + '\n')
print(len(m['models']), 'models in manifest')
