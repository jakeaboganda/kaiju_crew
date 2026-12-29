# Combat effect slots

Drop an Effekseer effect here under one of these names and run `npm run build`. It replaces the built-in effect.

| File | Plays when |
|---|---|
| `melee_clash.efkefc` | a blade or claw lands |
| `shield_grapple.efkefc` | the Kaiju is locked against the shield (0.45 s, sustained) |
| `part_break.efkefc` | a part comes off |
| `chest_cannon.efkefc` | the reactor fires |
| `foot_dust.efkefc` | a giant foot comes down |

- Author effects facing +Z. One unit is 8 m; the Titan is 10 units tall.
- `.efk` works too. Put textures at the relative paths the effect expects.
- Size: edit `scale` for the slot in `vfx-manifest.json`. The build keeps your value.
- The runtime is EffekseerForWebGL 1.70. Files saved by a newer editor may not load; the slot then keeps the built-in effect and the browser console says why.
- To preview: open `/tv?demo=climax`, press `H`, use the "Test VFX Slots" row.
