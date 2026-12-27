# KAIJU CREW — Sculta 3D asset pipeline

Every 3D model in the game is authored as a **Sculta script** (`assets/sculta/<category>/<name>.sculta`)
and listed in `assets/sculta-manifest.json`. No Three.js primitive geometry is used for game objects.

```
.sculta script ──sculta eval --scene──▶ raw GLB (geometry, UVs, tangents, PBR factors)
               ──bake (web/scripts/lib/bake.mjs)──▶ web/public/assets/models/<category>/<name>.glb
                                                     (+ baseColor, normal, metallicRoughness, emissive maps, socket empties)
```

Sculta 0.5.x cannot embed image textures, so the bake stage rasterises each part's Sculta UV atlas
and writes PBR maps from the surface recipe named by the Sculta material.

## Commands (run from `web/`)

| Command | What it does |
| --- | --- |
| `npm run build:assets` | Build every stale asset in the manifest (parallel). `-- --only titan/` filters by id substring, `-- --force` rebuilds. |
| `npm run verify:assets` | Fails unless every manifest asset exists, is a Sculta export, has UVs + baseColor/normal/metallicRoughness maps on every mesh, required emissive maps and required sockets. |
| `npm run preview:asset -- titan/bio_kaiju.glb` | Headless-Chrome PBR render (front 3/4 + back 3/4) to a PNG. `--attach socket_head:cosmetics/crest_horned_crown.glb,...` mounts other assets on sockets, `--axes` draws socket axes, `--out file.png`. |
| `npx sculta eval --no-strict --scene --render /tmp/x.png --size 768 <file.sculta>` | Fast untextured shape check straight from Sculta. `npx sculta spec [patterns|deform|curves|uv|scene|remesh|limits]` prints the language reference. |

## Authoring conventions

**Axes and units.** Sculta is Z-up. Author every model **standing on z = 0, facing −Y** (the exporter maps
this to glTF Y-up facing +Z). A character's right hand is therefore at **−X**. Units are world units: the crew
Titan is 10 units tall.

**Parts.** A model is a handful of named parts (ideally 2–6), each ending in
`| unwrap() | mat("<role>__<recipe>", color=(r,g,b), metallic=…, roughness=…[, emissive=(r,g,b)]) | group("<path>")`.
Union everything that shares a surface into one part before `unwrap()` — each part gets its own texture set,
so many tiny parts waste memory. Helper meshes start with `_`. Keep each asset under ~40k triangles
(hero bodies) / ~8k (attachments).

**Material name = `<role>__<recipe>[__s<scale>]`.**

- `role` drives lobby tinting at runtime: `primary` (hull tint), `secondary` (plate tint), `glow`
  (emissive glow colour), `fixed` (never re-tinted — use for enemy Kaiju, arenas, bone, rubber…).
  The baked albedo is a neutral detail map multiplied by the authored `color`, so tinting keeps the detail.
- `recipe` is a surface program from `web/scripts/lib/recipes.mjs`:
  `hide` (reptile scales), `flesh` (wrinkled membrane + veins), `bone`, `chitin` (carapace), `plate`
  (panelled armour metal), `painted` (chipped industrial paint), `brushed` (spun metal), `ceramic`
  (glazed / gold plating crackle), `frost`, `rubber`, `core` (plasma), `crystal`, `hardlight` (hex lattice),
  `neon`, `rock`, `lava`, `concrete`, `building` (lit window facade), `rust`, `asphalt`, `water`.
- `core`, `crystal`, `hardlight`, `neon`, `lava` always get an emissive map. Other recipes get an emissive
  map (glowing seams / veins / cracks / lit windows) only when the material has a non-zero `emissive=`.
- `__s2` doubles the pattern frequency (smaller features); `__s0.5` halves it.

**Sockets.** A socket is a tiny marker part named `socket_<name>`:
`socket_head = box(0.05,0.05,0.05, at=(0,-0.3,9.7)) | group("rig/body")`. The bake stage replaces it with an
empty node at the marker centre, parented to the same group. Attachments are authored with their **own origin
at the mount point**, so they drop straight onto the socket.

**Animated groups.** `group("rig/arm_r", pivot=(x,y,z))` creates a transform node the TV director can rotate
(shoulder swings, jaw snaps, tail whips). Sockets that should follow that limb go in the same group.

### Crew Titan rig (all three chassis must hit these coordinates)

Height 10. Shoulders at z ≈ 7.6, x = ±2.6. Chest front surface y ≈ −1.5 at z ≈ 6.6. Back surface y ≈ +1.5 for
z 5–7.5. Skull top z ≈ 9.7. Fists at (∓3.3, −0.9, 4.3). Calves around (∓1.3, 0.3, 1.6). Feet on z = 0.

Groups: `rig/body` (torso, head, legs, tail), `rig/arm_r` pivot (−2.6, 0, 7.6), `rig/arm_l` pivot (2.6, 0, 7.6).

| Socket | Position (x, y, z) | Group | Used by |
| --- | --- | --- | --- |
| `socket_head` | (0, −0.3, 9.7) | body | head crests, Apex Crown evolution |
| `socket_dorsal` | (0, 1.5, 7.0) | body | dorsal mounts |
| `socket_chest` | (0, −1.5, 6.6) | body | Reactor station gear, evolution plating / conduits |
| `socket_weapon_r` | (−3.3, −0.9, 4.3) | arm_r | Blade Arm weapon |
| `socket_weapon_l` | (3.3, −0.9, 4.3) | arm_l | Aegis shield |
| `socket_station_artillery` | (−2.0, 1.0, 8.3) | body | Artillery weapon (behind right shoulder) |
| `socket_station_bridge` | (2.0, 1.0, 8.3) | body | Bridge / Comms gear (behind left shoulder) |
| `socket_hips_back` | (0, 1.3, 4.2) | body | Thrusters station gear |
| `socket_relic_fist_r` / `_l` | (∓3.3, −0.7, 4.6) | arm_r / arm_l | Tungsten Knuckles gauntlet (left is mirrored) |
| `socket_relic_shoulder_r` / `_l` | (∓2.9, 0, 8.0) | body | Ablative Plating pauldron (left mirrored) |
| `socket_relic_back` | (0, 1.6, 5.8) | body | Supercharger Coil |
| `socket_relic_halo` | (0, 0.4, 10.4) | body | Neural Link halo |
| `socket_relic_flank_r` / `_l` | (∓1.9, 0.2, 5.6) | body | Auto-Cooler Fins (left mirrored) |
| `socket_relic_calf_r` / `_l` | (∓1.3, 0.7, 1.6) | body | Emergency Ejectors thruster flare (left mirrored) |
| `socket_trophy_shoulder` | (3.0, 0, 8.6) | body | Razormaw jaw-plate pauldron |
| `socket_trophy_back` | (0, 1.7, 5.0) | body | Ironback dorsal spike rack |
| `socket_trophy_crown` | (0, 0.9, 9.3) | body | Apex plasma crown |

Mirrored mounts: the asset is authored for the **right** side (−X) and the loader flips X for the left socket.

### Attachment envelopes (origin = mount point)

- **Head crest**: sits on top of the skull, footprint ≤ 1.8 wide × 1.8 deep, rises ≤ 2.2.
- **Dorsal mount**: mounts flat against the back; extends toward +Y (≤ 2.5) and up/down (z −2…+3), width ≤ 4.5.
- **Hand weapon** (`socket_weapon_r`): grip at origin, business end points forward (−Y) and slightly up, length ≤ 6.
- **Shield** (`socket_weapon_l`): face toward −Y, centred ~0.4 in front of the origin, ≤ 4 wide × 5 tall.
- **Shoulder-back station gear**: bolts on at origin, rises ≤ 3 above it, ≤ 2 wide.
- **Chest gear**: mounts flush on the chest plane (origin on the chest surface, model extends to −Y ≤ 0.9), ≤ 3 wide.
- **Relics / trophies**: ≤ 2.5 in any direction unless the manifest spec says otherwise.

### Enemy Kaiju

Body faces −Y, feet on z = 0, origin under its centre of mass. Each breakable part is a **separate asset**
authored at its own origin and mounted on the body socket `socket_<mesh_socket>` named in `content/kaijus.json`.
Bodies must look complete *without* the part (a stump / socket plate where it tears off).

### Arenas

One GLB per arena, origin at the centre of the fight. Keep a clear disc of radius 16 at the origin
(the Titan stands at x = −8, the Kaiju at x = +8). Props sit at radius 20–70; the ground is a disc/plate
of radius ~90 with its top at z = 0. Use named parts per prop family (ground, skyline, cranes…).
