# KAIJU CREW

A couch co-op party game for 2–6 players. The TV shows the fight; every phone is a cockpit.
Every player pilots their own mech. Match the icons on your cards to the targets on the TV, fill the red
ones before they hit somebody, break the gold parts, then finish the core together. A night is four
drops across the Pacific and one apex Kaiju, about 35 minutes.

## Play

```sh
cd web && npm install && npm run build && cd ..
cargo run --release -p kaiju-server          # port 8080
```

Open `http://<this computer's LAN address>:8080/tv` on the TV and scan the QR code with each phone.
The code points at the address the TV page was opened with, so use one the phones can reach.
Click the TV page once to turn the sound on.

Pick a station, tap **READY**. When the whole crew is ready, choose **RUN TRAINING SIM** (about 90 seconds,
nothing to lose) or **DEPLOY LIVE**. The lobby, the briefing, and the victory shots all wait
for every connected pilot; the host can hold **FORCE** for 0.6 s if a phone has died.

## The rules

- **Cards** carry one to three icons. Tap a card, then a target. Or drag it, or double-tap to play it on the best target. Icons that do not fit spill into the next one.
- **Two actions a turn**: each card or Special costs one. The turn ends when everybody has acted, tapped END TURN, or run out of time (30 s against the first Kaiju, 22 s against the apex).
- **Your mech** has three hearts (`♥`) of its own. The bay gives one back after each drop.
- **Incoming attack** (red) is aimed at one mech: follow the red laser. Anybody can block it. Left unfilled, that mech loses a heart.
- **Mech down**: at zero hearts you can only call for help. Any icons on the cyan **REBOOT** target bring you back with one heart. Everybody down: run over.
- **Rampage**: a fight that drags on ends in an attack on the whole squad, two hearts each.
- **Weak point** (gold) filled: that part breaks. The pilots who did it get a cut-in on the TV, and the one who did the most lands the blow. All parts broken: the **core** opens. Fill it.
- **Squad Cannon**: the core shatters, everyone still standing holds their phone together, and all the beams meet in the Kaiju. It fires by itself after six seconds.
- **Padlocks** (Ironback, Kraken-Zero and every Armored strain): fill the front icons first.
- **Special**: charges as you play cards, one tap to use.
- **Passive**: every station has one, always on (table below).
- **Pace**: 2.5 s to look before the clock starts, 1.5 s to look up after it. Phones lock whenever the TV has the show.
- **Magazine empty** (11 cards a fight): Emergency Reload costs one of your own hearts.

| Station | Passive | Stops an attack with |
| --- | --- | --- |
| Aegis, Guardian | shield icons count twice on incoming attacks | shield block |
| Thrusters, Evader | thrust icons are Wild on incoming attacks | jet evade |
| Blade Arm, Breaker | strike icons count twice on weak points | counter-slash |
| Artillery, Siege | a card with a charge icon also hits one other open target | interrupt |
| Reactor, Support | every card gives one card back to the ally with the fewest left | interrupt |
| Bridge, Tactician | the first card of each turn is Wild on every open target | interrupt |

A squad without an Aegis meets attacks with few shield icons, and has its own slot table (`slots_no_aegis`).
Pilot portraits are `web/public/assets/pilots/<station>.png`; without a file, a drawn helmet stands in.

## The War Room

Between fights the TV shows the Pacific and two or three breaches. Each phone does its own repair and upgrade
first, then votes. Majority wins, a tie is drawn, and the clock is 45 s once half the crew has finished upgrading.

- **Saving a sector** pays its reward, and its modifier applies to the fight there.
- **A breach left alone** mutates into a strain. Left alone twice, its sector goes dark for the rest of the night and Doom rises.
- **Doom** has six pips. At 3 every new breach arrives mutated. At 4 the base itself is attacked, once a night, and holding it takes 2 pips off. At 6 the apex comes early.
- **Map actions**: one per pilot per night, on the vote screen. One that finds nothing to do is handed back.

| Sector | Fight there | Saved | Dark |
| --- | --- | --- | --- |
| Naval Drydock | first reload free | +1 ♥ repair | no more repairs |
| Power Grid | Specials in 2 actions | Specials start charged | Specials need 1 more |
| Munitions Depot | a broken part hits a second target | +2 ammo next drop | 2 less ammo |
| Comms Array | free salvo after turn 2 | +1 card choice | strains are hidden |
| Storm Barrier | 4 s less per turn | -2 Doom | the apex comes to the harbor |

| Strain | Twist |
| --- | --- |
| Cryo | freezes a card in every hand each turn, until you play a Wild |
| Magma | an unblocked attack also burns 2 ammo |
| EMP | open icons are scrambled at the end of a turn |
| Armored | one more padlock |

The numbers live in `content/`; `content/campaign.json` holds the sectors, strains, rewards and War Room clocks, and `content/waves.json` the slot tables
for each crew size.

## The Commander's voice

Edit `assets/voice/commander-lines.json`, then record it again on this machine:

```sh
uv run scripts/generate_commander_vo.py --takes 3
```

This runs Qwen3-TTS locally. The Commander has three ways of speaking, and every line belongs to one (`tier`):

| Tier | Sounds like | Used for |
| --- | --- | --- |
| `briefing` | quiet steel | briefing slides, victory, defeat |
| `tactical` | clipped orders | lessons, part breaks, blocks, wave cleared |
| `climax` | a projected bark | core exposed, heart lost, mech down, Squad Cannon |

The first run auditions a voice for each tier, keeps the three that sound most like one person, and stores them in
`assets/voice/anchors/`. Every line is then cloned from its own tier's reference, and the best take is kept. It downloads
several GB of models into `scripts/.cache/` and takes over an hour; after that only changed lines are recorded.

- **Your own voice:** put `briefing.wav`, `tactical.wav` and `climax.wav` (10 to 20 s each, one person, quiet room) in
  `assets/voice/refs/`, or point `--ref-dir` at another folder. Get the speaker's permission first.
- `--redesign` auditions new voices. `--mode voicedesign` skips cloning and speaks from the written description.
- `--only hull_lost,cannon_fire --takes 8 --force` records just those lines again.
- `--dry-run` tests the chain with placeholder tones in a temporary folder.

Restart the server afterwards: slide and lesson timings follow the clip lengths.

Without clips the TV falls back to the browser's own speech.

## Music

Put raw tracks in `assets/music_raw/`, then turn them into looping stems:

```sh
uv sync --project scripts --extra cpu        # or --extra cuda
scripts/.venv/bin/python scripts/process_music.py
```

## Combat effects

Sparks, smoke and blasts are built in. An Effekseer file dropped into `web/public/assets/vfx/` replaces one;
the README in that folder lists the slot names.

## Trying things out

- `/tv?demo=climax` has a button for every moment: briefing, lessons, all five waves, the Squad Cannon, part breaks and each effect slot. `H` hides the buttons. `&crew=3&stations=aegis,thrusters,bridge` picks the squad.
- The speaker button on the TV also switches the surveillance look on and off (`CCTV FEED`). The TV remembers it.
- `&strain=cryo` (or `magma`, `emp`, `armored`) puts a strain on the Kaiju, `&alert=1` sets the Base Defense lighting.
- `/tv?demo=sockets` is the tool for placing equipment.

## iPhone and iPad

The host app runs the server and the TV screen on one device. How to build it, and what to check when a change
touches a screen: [ios/README.md](ios/README.md).

## Checks

```sh
cargo test
cargo run --release -p kaiju-sim -- sim      # balance of the five fights in a row, 10,000 runs per crew size
cargo run --release -p kaiju-sim -- night    # balance of whole nights, with and without an Aegis
cd web
node scripts/stage.mjs                       # build into demo/work/stage, leaving web/dist alone
node scripts/phone-check.mjs                 # two phones, no TV
node scripts/phone-fit-check.mjs             # every crowd of targets, 2 to 6 pilots, normal and small phone
node scripts/war-check.mjs --crew blade_arm,aegis --tie  # a whole night on a TV and its phones, 8 to 12 minutes
node scripts/sim-check.mjs                   # the training sim on a TV and two phones
node scripts/role-check.mjs                  # six role cards, and every passive on wave 1, turn 1
node scripts/live-check.mjs --crew blade_arm,artillery,thrusters  # real turns: what each climax told, and how long
node scripts/climax-shots.mjs "Jet Evade"    # stills of a climax: cut-in, blow, stamp
node scripts/beat-shots.mjs --run "Full Volley" # film strip of one sandbox beat
node scripts/tv-check.mjs battle             # or: teach, outro, waves, breaks, vfx
node scripts/framing-check.mjs               # the raid frame on every wave, for 2, 4 and 6 mechs
node scripts/raid-shots.mjs a 'b=Armor Hit@1500'  # stills of any sandbox moment
npm run e2e                                  # TV and two phones, the five fights in a row, about ten minutes
```

Run the browser checks one at a time; two at once skew each other's timing.
