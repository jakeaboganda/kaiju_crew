# The iPhone and iPad app

One device is the TV: the app runs the game server and shows `/tv?q=mobile` in a web view. Players join from their
own phones over the same Wi-Fi with the QR code; they need no app.

| Where | What |
|---|---|
| `ios/Sources/HostServer.swift` | starts the server, finds the Wi-Fi address for the QR code, reopens the socket after sleep |
| `ios/Sources/Stage.swift` | the web view: sound without a first tap, reload into the same room if the page dies |
| `ios/Sources/KaijuHostApp.swift` | the screen around it, notices, the menu |
| `crates/kaiju-ios` | `kaiju-server` as a static library, with the three C functions in `ios/Support/kaiju.h` |
| `web/src/shared/device.ts` | device tier, model folder, resolution that follows the GPU |
| `web/scripts/mobile-models.mjs` | the lighter models, made at the end of `npm run build` |

`ios/KaijuHost.xcodeproj` and `ios/build/` are generated. Change `ios/project.yml`, not the project.

## Set up

You need a Mac with Xcode, Node, Rust through rustup, and XcodeGen (last built with Xcode 27.2, XcodeGen 2.46).

```sh
brew install xcodegen
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
cp ios/local.env.example ios/local.env   # your own Apple team and app ID; Git ignores this file
ios/build.sh                             # libraries, web client, Xcode project; enough for the simulator
ios/build.sh ipa                         # and a development-signed IPA in ios/build/ipa
```

An IPA installs only on devices registered with your team. `ios/ota.sh serve` offers it on your own Tailscale
network, `ios/ota.sh stop` ends that. Raise `CURRENT_PROJECT_VERSION` in `ios/project.yml` for every build you hand out.

## What to check when you change something

**Models and assets**
- [ ] Load models from `MODEL_ROOT` (`web/src/shared/device.ts`), never a literal `/assets/models/`. The app ships only
      `models-mobile`, and a missing optional model fails silently: a stand-in appears and nothing is logged as an error.
- [ ] The app works offline. No fonts, scripts or media from the internet.
- [ ] `du -sh ios/build/game` after a build: everything in it goes onto the player's device.

**Screens**, on the phone page and on the TV page, upright and sideways
- [ ] Small-screen rules sit at the end of `play.css` and `tv.css`. Keep them last, or new rules win over them.
- [ ] Renamed or new class? Look for it in those blocks too. Old names there do nothing, and no build step notices.
- [ ] A new screen needs a sideways iPhone layout (about 340 px high), an iPad one, and an upright TV one.
- [ ] Add it to `web/scripts/device-check.mjs`, which knows only the screens it is told about.
- [ ] Tap targets of at least 34 px (the check fails below that); 44 is better. Text inputs of 16 px or more, or Safari zooms in.
- [ ] Nothing may depend on hover, a keyboard or a mouse.

**Sound and life cycle**, on a real device
- [ ] Sound plays without a tap, with Silent Mode on, and comes back after a call or the Home Screen.
- [ ] Lock the device for a minute in mid-game: the room and the phones come back.
- [ ] First launch asks for the local network. Join from a second phone after allowing it, and see what happens after refusing.
- [ ] The QR code shows the Wi-Fi address, also with mobile data or a VPN on.

**Speed and memory**, on the oldest device you have
- [ ] A whole night without "The picture is gone". That notice means the web page died several times in a row.
- [ ] Mobile textures stay at 1024 px or less; iOS closes a page that uses too much memory.

## Checks to run

```sh
cargo test
cd web
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
npm run build && npm run check:devices   # 12 iPhone and iPad sizes; shots in demo/work/devices/
node scripts/stage.mjs                   # the checks below use this copy
node scripts/phone-fit-check.mjs
node scripts/loadout-check.mjs
```

`check:devices` tests `web/dist`, so build first. Look at the shots as well: the script finds things cut off or
covered, not things that look wrong.

Then play a run on the app itself. Start it in a simulator, read the room code off the screen, and:

```sh
node scripts/host-check.mjs http://127.0.0.1:8080 ABCD
```

Two scripted players play for real. It can end in `lost the run`, which is the game being hard, not a fault. **It only
watches the players**: keep an eye on the simulator, because the picture can die while they play on. Page crashes are
in `~/Library/Logs/DiagnosticReports/` as `com.apple.WebKit.WebContent-*.ips`.

## Known

- On the iPadOS 26.2 simulator under macOS 27.2 the page crashes, often before it has loaded anything, inside
  WebKit or the system loader. The same build ran a whole game on the 27.2 simulator without a crash. We think it is that
  simulator; nobody has confirmed it on an iPad running 26 yet.
- Sound has not been confirmed on a real iPad yet.
- On an upright iPhone used as the TV, long role names in the cut-ins are shortened.

## Before you push

This repository is public.

- [ ] No `ios/local.env`, provisioning profiles, certificates, `.p8` keys, IPAs or archives. `.gitignore` covers the
      usual names; `git status` before every commit covers the rest.
- [ ] No team ID, private host name, home address or e-mail in code, scripts, screenshots or commit messages.
- [ ] `git diff --cached` once from top to bottom.
