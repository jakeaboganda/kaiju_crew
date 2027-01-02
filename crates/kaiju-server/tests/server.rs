//! End-to-end server tests over real HTTP + WebSocket connections on an ephemeral port.

use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use kaiju_server::{serve, AppState, ServerConfig};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

struct Server {
    addr: String,
    dir: PathBuf,
    http: reqwest::Client,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Start a server on its own scratch copy of `content/` so tests can edit it freely.
async fn start(tweak: impl FnOnce(&mut ServerConfig)) -> Server {
    let dir = std::env::temp_dir().join(format!("kaiju-server-test-{}", uuid::Uuid::new_v4().simple()));
    let content = dir.join("content");
    std::fs::create_dir_all(&content).expect("mkdir");
    for f in ["balance", "cards", "stations", "relics", "waves", "campaign", "callouts", "mission-briefs", "cosmetics"] {
        std::fs::copy(repo_root().join(format!("content/{f}.json")), content.join(format!("{f}.json"))).expect("copy content");
    }
    // The crew's pauses are short here; `the_shipped_pauses` checks the real ones.
    let path = content.join("balance.json");
    let mut b: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    for (k, ms) in [("launch_ms", 150), ("agree_ms", 60), ("crew_ready_ms", 300), ("victory_lock_ms", 300), ("scan_ms", 300), ("battle_intro_ms", 400), ("scramble_ms", 250), ("rescan_ms", 300), ("all_clear_ms", 350)] {
        b["timers"][k] = json!(ms);
    }
    // Plenty of actions: turns here end when a test says so. `orders_lock_...` has the real two.
    b["actions"] = json!(40);
    std::fs::write(&path, b.to_string()).expect("write");
    let web = dir.join("web");
    std::fs::create_dir_all(web.join("assets/models/titan")).expect("mkdir");
    std::fs::write(web.join("tv.html"), "<html>TV</html>").expect("write");
    std::fs::write(web.join("play.html"), "<html>PLAY</html>").expect("write");
    std::fs::write(web.join("assets/models/titan/x.glb"), b"glTF").expect("write");
    let mut cfg = ServerConfig {
        content_dir: content,
        manifest_path: repo_root().join("assets/sculta-manifest.json"),
        web_dir: web,
        presets_dir: dir.join("presets"),
        replays_dir: dir.join("replays"),
        turn_ms: Some(60_000),
        climax_ms: Some(100),
        pick_ms: Some(60_000),
        briefing_ms: None,
        seed: None,
        animations_dir: dir.join("animations"),
        studio: false,
    };
    tweak(&mut cfg);
    let app = AppState::new(cfg).expect("content loads");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr").to_string();
    tokio::spawn(async move {
        let _ = serve(listener, app).await;
    });
    Server { addr, dir, http: reqwest::Client::new() }
}

impl Server {
    fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.addr)
    }
    /// Edit one content file and hot-reload it.
    async fn tweak(&self, file: &str, f: impl FnOnce(&mut Value)) {
        let path = self.dir.join(format!("content/{file}.json"));
        let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
        f(&mut v);
        std::fs::write(&path, v.to_string()).expect("write");
        let r = self.http.post(self.url("/dev/reload-content")).send().await.expect("post");
        assert!(r.status().is_success(), "{}", r.text().await.unwrap_or_default());
    }
    async fn create_room(&self) -> String {
        let v: Value = self.http.post(self.url("/api/rooms")).send().await.expect("post").json().await.expect("json");
        v["code"].as_str().expect("code").to_string()
    }
    async fn ws(&self, query: &str) -> Ws {
        let (ws, _) = tokio_tungstenite::connect_async(format!("ws://{}/ws?{query}", self.addr)).await.expect("ws connect");
        ws
    }
    /// Connect a pilot; returns the socket and its reconnect token.
    async fn pilot(&self, room: &str, name: &str) -> (Ws, String) {
        let mut ws = self.ws(&format!("room={room}&role=pilot&name={name}")).await;
        let welcome = recv(&mut ws).await;
        assert_eq!(welcome["type"], "welcome");
        let token = welcome["token"].as_str().expect("token").to_string();
        (ws, token)
    }
    async fn tv(&self, room: &str) -> Ws {
        let mut ws = self.ws(&format!("room={room}&role=tv")).await;
        assert_eq!(recv(&mut ws).await["type"], "welcome");
        ws
    }
    /// Two pilots on Blade Arm + Aegis, run started and the squad on the ground. Returns (tv, p0, p1, tokens).
    async fn crew(&self, room: &str) -> (Ws, Ws, Ws, [String; 2]) {
        let (mut tv, mut a, mut b, t) = self.dropping(room).await;
        // The TV has the wave loaded (a pinned clock does not wait for that).
        send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
        wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
        wait(&mut a, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
        wait(&mut b, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
        (tv, a, b, t)
    }
    /// The same crew, still on the helicopter.
    async fn dropping(&self, room: &str) -> (Ws, Ws, Ws, [String; 2]) {
        let mut tv = self.tv(room).await;
        let (mut a, ta) = self.pilot(room, "ACE").await;
        let (mut b, tb) = self.pilot(room, "BEE").await;
        send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
        send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
        wait(&mut tv, |m| m["view"]["pilots"][1]["station"] == "aegis").await;
        send(&mut a, json!({"type": "set_briefing", "enabled": false})).await;
        launch(&mut [&mut a, &mut b], "gauntlet").await;
        wait(&mut tv, |m| m["view"]["phase"] == "recon_hold").await;
        (tv, a, b, [ta, tb])
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.expect("ws send");
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(8), ws.next()).await.expect("timed out waiting for a frame").expect("socket closed").expect("ws error");
        if let Message::Text(t) = msg {
            return serde_json::from_str(t.as_str()).expect("json frame");
        }
    }
}

/// Read frames until one satisfies `pred`.
async fn wait(ws: &mut Ws, pred: impl Fn(&Value) -> bool) -> Value {
    loop {
        let m = recv(ws).await;
        if pred(&m) {
            return m;
        }
    }
}

/// Everybody says yes to what the screen asks.
async fn all_ready(crew: &mut [&mut Ws]) {
    for ws in crew.iter_mut() {
        send(ws, json!({"type": "ready", "ready": true})).await;
    }
}

/// READY all round, then one pilot picks the mission.
async fn launch(crew: &mut [&mut Ws], mission: &str) {
    all_ready(crew).await;
    wait(crew[0], |m| m["crew"]["agreed"] == true).await;
    send(crew[0], json!({"type": "launch", "mission": mission})).await;
}

fn has_event(m: &Value, ty: &str) -> bool {
    m["events"].as_array().is_some_and(|ev| ev.iter().any(|e| e["type"] == ty))
}

#[tokio::test]
async fn room_creation_and_lookup() {
    let s = start(|_| {}).await;
    let v: Value = s.http.post(s.url("/api/rooms")).send().await.expect("post").json().await.expect("json");
    let code = v["code"].as_str().expect("code");
    assert_eq!(code.len(), 4);
    assert!(code.chars().all(|c| c.is_ascii_uppercase()));
    assert!(v["tv_url"].as_str().expect("tv_url").ends_with(&format!("/tv?room={code}")));
    assert!(v["join_url"].as_str().expect("join_url").ends_with(&format!("/play?room={code}")));

    let room: Value = s.http.get(s.url(&format!("/api/rooms/{code}"))).send().await.expect("get").json().await.expect("json");
    assert_eq!(room["phase"], "lobby");
    assert_eq!(room["stations"].as_array().expect("stations").len(), 6);
    let cat: Value = s.http.get(s.url("/api/content")).send().await.expect("get").json().await.expect("json");
    assert_eq!(room["appearance"]["chassis_id"], cat["cosmetics"]["defaults"]["chassis_id"]);
    // Codes are case-insensitive; unknown rooms 404.
    assert_eq!(s.http.get(s.url(&format!("/api/rooms/{}", code.to_lowercase()))).send().await.expect("get").status(), 200);
    assert_eq!(s.http.get(s.url("/api/rooms/QQQQ")).send().await.expect("get").status(), 404);
    let mut ws = s.ws("room=QQQQ&role=tv").await;
    assert_eq!(recv(&mut ws).await["type"], "error");
}

#[tokio::test]
async fn static_files_and_catalog() {
    let s = start(|_| {}).await;
    assert_eq!(s.http.get(s.url("/tv")).send().await.expect("get").text().await.expect("text"), "<html>TV</html>");
    assert_eq!(s.http.get(s.url("/play?room=ABCD")).send().await.expect("get").text().await.expect("text"), "<html>PLAY</html>");
    assert_eq!(s.http.get(s.url("/assets/models/titan/x.glb")).send().await.expect("get").bytes().await.expect("bytes").as_ref(), b"glTF");
    let cat: Value = s.http.get(s.url("/api/content")).send().await.expect("get").json().await.expect("json");
    assert_eq!(cat["cards"]["cards"].as_array().expect("cards").len(), 34);
    assert!(cat["manifest"]["assets"].as_array().expect("assets").len() >= 52);
}

#[tokio::test]
async fn station_claiming_and_conflicts() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "reactor"})).await;
    let m = wait(&mut tv, |m| has_event(m, "station_claimed")).await;
    assert_eq!(m["view"]["pilots"][0]["station"], "reactor");
    assert_eq!(m["view"]["stations"][1]["claimed_by"], 0);
    // Second pilot cannot take the same station and is told why; state is unchanged.
    send(&mut b, json!({"type": "claim_station", "station": "reactor"})).await;
    let e = wait(&mut b, |m| m["type"] == "error").await;
    assert!(e["message"].as_str().expect("msg").contains("claimed"));
    send(&mut b, json!({"type": "claim_station", "station": "thrusters"})).await;
    let m = wait(&mut b, |m| m["type"] == "update" && m["view"]["station"] == "thrusters").await;
    assert_eq!(m["view"]["pilot"], 1);
    // Cannot start with an unclaimed pilot? Both claimed now, so the run starts.
    launch(&mut [&mut b, &mut a], "gauntlet").await;
    let m = wait(&mut tv, |m| has_event(m, "run_started")).await;
    assert_eq!(m["view"]["phase"], "briefing");
    assert_eq!(m["timer"]["slides"], json!([5800, 5800, 5800]), "5.8 s a slide when no voice is recorded");
    // Only the host (first pilot) may force it on, a slide at a time.
    send(&mut b, json!({"type": "force_advance"})).await;
    assert!(wait(&mut b, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("host"));
    for _ in 0..3 {
        send(&mut a, json!({"type": "force_advance"})).await;
    }
    let m = wait(&mut tv, |m| has_event(m, "wave_started")).await;
    assert_eq!(m["view"]["phase"], "recon_hold");
    assert_eq!(m["view"]["kaiju"]["id"], "razormaw_scout");
    assert_eq!((m["view"]["wave_index"].as_u64(), m["view"]["total_waves"].as_u64(), m["view"]["pilots"][0]["plates"].as_u64()), (Some(1), Some(5), Some(3)));
}

#[tokio::test]
async fn appearance_updates_broadcast_live() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "update_appearance", "patch": {"chassis_id": "vanguard_mech", "glow": "molten_red", "name": "IRON SAINT"}})).await;
    for ws in [&mut tv, &mut b] {
        let m = wait(ws, |m| has_event(m, "appearance_updated")).await;
        let ev = m["events"].as_array().expect("events").iter().find(|e| e["type"] == "appearance_updated").expect("event").clone();
        assert_eq!(ev["pilot"], 0);
        assert_eq!(ev["appearance"]["chassis_id"], "vanguard_mech");
        assert_eq!(ev["appearance"]["color_palette"]["glow"], "molten_red");
        assert_eq!(ev["appearance"]["name"], "IRON SAINT");
    }
    // Both pilots can edit without locking each other out; a bad id is rejected atomically.
    send(&mut b, json!({"type": "update_appearance", "patch": {"head_crest": "cyclops_visor"}})).await;
    let m = wait(&mut tv, |m| has_event(m, "appearance_updated")).await;
    assert_eq!(m["view"]["appearance"]["head_crest"], "cyclops_visor");
    assert_eq!(m["view"]["appearance"]["chassis_id"], "vanguard_mech");
    send(&mut b, json!({"type": "update_appearance", "patch": {"dorsal_mount": "winged_thrusters", "glow": "nope"}})).await;
    assert_eq!(wait(&mut b, |m| m["type"] == "error").await["type"], "error");
    let room_now: Value = s.http.get(s.url(&format!("/api/rooms/{room}"))).send().await.expect("get").json().await.expect("json");
    assert_ne!(room_now["appearance"]["dorsal_mount"], "winged_thrusters");
}

#[tokio::test]
async fn presets_save_load_and_apply() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    send(&mut a, json!({"type": "update_appearance", "patch": {"chassis_id": "mecha_kaiju", "glow": "toxic_emerald", "finish": "metallic"}})).await;
    let m = wait(&mut tv, |m| has_event(m, "appearance_updated")).await;
    let look = m["view"]["appearance"].clone();

    let res = s.http.post(s.url("/api/presets")).json(&json!({"name": "Green Machine!", "appearance": look})).send().await.expect("post");
    assert_eq!(res.status(), 200);
    assert_eq!(res.json::<Value>().await.expect("json")["id"], "green-machine");
    assert!(s.dir.join("presets/green-machine.json").exists());

    let list: Value = s.http.get(s.url("/api/presets")).send().await.expect("get").json().await.expect("json");
    let p = &list["presets"][0];
    assert_eq!(p["name"], "Green Machine!");
    assert_eq!(p["appearance"]["chassis_id"], "mecha_kaiju");
    assert_eq!(p["appearance"]["color_palette"]["glow"], "toxic_emerald");

    // Invalid cosmetics never reach disk.
    let mut bad = look.clone();
    bad["chassis_id"] = json!("unicorn");
    assert_eq!(s.http.post(s.url("/api/presets")).json(&json!({"name": "bad", "appearance": bad})).send().await.expect("post").status(), 400);
    assert!(!s.dir.join("presets/bad.json").exists());

    // A fresh room starts on defaults and can load the preset live.
    let room2 = s.create_room().await;
    let mut tv2 = s.tv(&room2).await;
    let (mut c, _) = s.pilot(&room2, "CAT").await;
    send(&mut c, json!({"type": "load_preset", "id": "green-machine"})).await;
    let m = wait(&mut tv2, |m| has_event(m, "appearance_updated")).await;
    assert_eq!(m["view"]["appearance"]["chassis_id"], "vanguard_mech", "a preset leaves the body alone");
    assert_eq!(m["view"]["appearance"]["color_palette"]["glow"], "toxic_emerald");
    assert_eq!(m["view"]["appearance"]["color_palette"]["finish"], "metallic");
}

/// First legal play in a pilot's frame, as a message.
fn legal(m: &Value) -> Option<Value> {
    m["view"]["hand"].as_array()?.iter().find_map(|c| Some(json!({"type": "play_card", "card_instance_id": c["instance"], "target_bucket_id": c["targets"].get(0)?})))
}

#[tokio::test]
async fn cards_fill_buckets_in_arrival_order_and_hands_refill_at_once() {
    // Seeded: on some deals both would aim at the same last slot, and the second play is rightly refused.
    let s = start(|c| c.seed = Some(7)).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    let mut seen = 0;
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "ping"})).await;
        send(ws, json!({"type": "target_hover", "bucket_id": null})).await;
    }
    send(&mut tv, json!({"type": "pause_timer"})).await;
    let (ma, mb) = (wait(&mut a, |m| m["timer"]["paused"] == true).await, wait(&mut b, |m| m["timer"]["paused"] == true).await);
    let (pa, pb) = (legal(&ma).expect("a play"), legal(&mb).expect("a play"));
    tokio::join!(send(&mut a, pa.clone()), send(&mut b, pb.clone()));
    let mut last = 0;
    while seen < 2 {
        let m = wait(&mut tv, |m| m["type"] == "update" || m["type"] == "hover").await;
        if m["type"] == "hover" {
            continue;
        }
        let seq = m["seq"].as_u64().expect("seq");
        assert!(seq > last, "frames arrive in strictly increasing order");
        last = seq;
        for e in m["events"].as_array().expect("events").iter().filter(|e| e["type"] == "card_played") {
            let want = if e["pilot"] == 0 { &pa } else { &pb };
            assert_eq!(e["instance"], want["card_instance_id"]);
            assert!(!e["fills"].as_array().expect("fills").is_empty());
            seen += 1;
        }
    }
    let m = wait(&mut a, |m| m["view"]["cards_left"] == 10).await;
    assert_eq!(m["view"]["hand"].as_array().expect("hand").len(), 4);
    // The same card twice is refused.
    send(&mut a, pa).await;
    assert!(wait(&mut a, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("hand"));
}

#[tokio::test]
async fn combat_timer_runs_out_into_turn_climax_then_next_turn() {
    let s = start(|c| {
        c.turn_ms = Some(400);
        c.climax_ms = Some(250);
    })
    .await;
    let room = s.create_room().await;
    let (mut tv, _a, _b, _) = s.crew(&room).await;
    let t0 = std::time::Instant::now();
    // Nobody plays: the clock alone must resolve the turn.
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert!(t0.elapsed() >= Duration::from_millis(300), "resolved only after the turn timer ({:?})", t0.elapsed());
    assert_eq!(m["view"]["phase"], "turn_climax");
    assert_eq!(m["timer"]["total_ms"], 250);
    assert!(has_event(&m, "enemy_attack"));
    let t1 = std::time::Instant::now();
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert!(t1.elapsed() >= Duration::from_millis(200), "climax window was held ({:?})", t1.elapsed());
    assert_eq!(m["view"]["phase"], "combat_turn");
    assert_eq!(m["view"]["wave_turn"], 2);
    assert_eq!(m["timer"]["total_ms"], 400);
}

/// Tiny buckets, so a test can clear them by hand.
async fn small_buckets(s: &Server) {
    s.tweak("waves", |w| {
        for wave in w["waves"].as_array_mut().expect("waves") {
            for row in wave["slots"].as_object_mut().expect("slots").values_mut() {
                *row = json!({"turns": 40, "danger": 2, "dual": 2, "attacks": 2, "part": 2, "core": 2});
            }
        }
    })
    .await;
}

/// Both pilots play whatever they can until `done` is true of a TV frame, which is returned.
async fn play_until(tv: &mut Ws, a: &mut Ws, b: &mut Ws, done: impl Fn(&Value) -> bool) -> Value {
    let mut turn = 0usize;
    loop {
        turn += 1;
        assert!(turn < 60, "never got there");
        for (i, ws) in [&mut *a, &mut *b].into_iter().enumerate() {
            // A hold is only used to get a frame that is certainly newer than the last play.
            send(ws, json!({"type": "cannon_hold", "holding": true})).await;
            let m = wait(ws, |m| m["type"] == "update" && m["cannon"]["pilots"][i] == true).await;
            send(ws, json!({"type": "cannon_hold", "holding": false})).await;
            wait(ws, |m| m["type"] == "update" && m["cannon"]["pilots"][i] == false).await;
            if let Some(play) = legal(&m) {
                send(ws, play).await;
            }
        }
        while let Ok(m) = tokio::time::timeout(Duration::from_millis(30), recv(tv)).await {
            if done(&m) {
                return m;
            }
        }
    }
}

#[tokio::test]
async fn clearing_everything_flashes_all_clear_then_snaps_into_the_climax() {
    let s = start(|_| {}).await; // 60s turn timer: only clearing the board can end the turn
    small_buckets(&s).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    let m = play_until(&mut tv, &mut a, &mut b, |m| has_event(m, "all_clear")).await;
    let t0 = std::time::Instant::now();
    assert_eq!(m["timer"]["snap"], true);
    assert_eq!(m["view"]["phase"], "combat_turn", "the flash comes first");
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert!(t0.elapsed() >= Duration::from_millis(250) && t0.elapsed() < Duration::from_millis(800), "{:?}", t0.elapsed());
    assert!(has_event(&m, "perfect_block") && has_event(&m, "part_broken"));
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert!(has_event(&m, "core_exposed"));
}

#[tokio::test]
async fn a_lesson_stops_the_clock_once_per_room() {
    let s = start(|c| c.turn_ms = Some(20_000)).await;
    s.tweak("callouts", |c| {
        for x in c["callouts"].as_array_mut().expect("callouts") {
            x["pause_ms"] = json!(700);
        }
    })
    .await;
    // Specials after a single card, so the lesson comes at once.
    s.tweak("balance", |b| b["special_max"] = json!(1)).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "cannon_hold", "holding": true})).await;
    let m = wait(&mut a, |m| m["cannon"]["pilots"][0] == true).await;
    send(&mut a, legal(&m).expect("a play")).await;
    let m = wait(&mut tv, |m| has_event(m, "jit_callout")).await;
    let e = m["events"].as_array().expect("events").iter().find(|e| e["type"] == "jit_callout").expect("event").clone();
    assert_eq!((e["id"].as_str(), e["voice_key"].as_str(), e["pilot"].as_u64()), (Some("first_special_ready"), Some("jit_first_special"), Some(0)));
    assert_eq!(m["timer"]["teaching"], true);
    let frozen = m["timer"]["remaining_ms"].as_u64().expect("remaining");
    let t0 = std::time::Instant::now();
    let m = wait(&mut tv, |m| m["timer"]["teaching"] == false).await;
    assert!(t0.elapsed() >= Duration::from_millis(600), "{:?}", t0.elapsed());
    let left = m["timer"]["remaining_ms"].as_u64().expect("remaining");
    assert!(left <= frozen && left + 60 > frozen, "the clock stood still: {frozen} -> {left}");
    // The second pilot's special does not teach again.
    send(&mut b, json!({"type": "cannon_hold", "holding": true})).await;
    let m = wait(&mut b, |m| m["cannon"]["pilots"][1] == true).await;
    send(&mut b, legal(&m).expect("a play")).await;
    let m = wait(&mut tv, |m| has_event(m, "special_ready")).await;
    assert!(!has_event(&m, "jit_callout"));
}

/// Two-slot buckets and a core that opens on turn two.
async fn to_the_cannon(s: &Server) -> (Ws, Ws, Ws, Value) {
    small_buckets(s).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    let m = play_until(&mut tv, &mut a, &mut b, |m| m["view"]["phase"] == "chest_cannon").await;
    (tv, a, b, m)
}

#[tokio::test]
async fn the_chest_cannon_waits_for_every_connected_pilot_to_hold() {
    let s = start(|_| {}).await;
    let (mut tv, mut a, mut b, m) = to_the_cannon(&s).await;
    assert!(has_event(&m, "core_shattered"));
    assert_eq!(m["timer"]["total_ms"], 6000);
    // The helper taps the button to get fresh frames; its last release may still be on the way.
    send(&mut b, json!({"type": "cannon_hold", "holding": true})).await;
    wait(&mut b, |m| m["cannon"]["pilots"][1] == true).await;
    send(&mut b, json!({"type": "cannon_hold", "holding": false})).await;
    wait(&mut b, |m| m["cannon"]["pilots"] == json!([false, false])).await;
    send(&mut a, json!({"type": "cannon_hold", "holding": true})).await;
    let quiet = tokio::time::timeout(Duration::from_millis(1100), wait(&mut tv, |m| has_event(m, "chest_cannon_fired"))).await;
    assert!(quiet.is_err(), "one thumb is not enough");
    let t0 = std::time::Instant::now();
    send(&mut b, json!({"type": "cannon_hold", "holding": true})).await;
    wait(&mut tv, |m| m["cannon"]["firing"] == true).await;
    let m = wait(&mut tv, |m| has_event(m, "chest_cannon_fired")).await;
    assert!(t0.elapsed() >= Duration::from_millis(600), "{:?}", t0.elapsed());
    assert!(has_event(&m, "core_destroyed"));
    assert_eq!(m["view"]["phase"], "turn_climax");
    // The victory shot waits for everybody; a tap while the Kaiju is still falling does not count.
    let m = wait(&mut a, |m| m["view"]["shared"]["phase"] == "wave_victory").await;
    assert!(m["crew"]["locked_ms"].as_u64().unwrap() > 0 && m["timer"]["remaining_ms"].is_null(), "no clock");
    all_ready(&mut [&mut a, &mut b]).await;
    let m = wait(&mut a, |m| m["crew"]["locked_ms"] == 0).await;
    assert_eq!(m["crew"]["ready"], json!([false, false]));
    send(&mut a, json!({"type": "ready", "ready": true})).await;
    let quiet = tokio::time::timeout(Duration::from_millis(900), wait(&mut tv, |m| m["view"]["phase"] == "wave_outro")).await;
    assert!(quiet.is_err(), "one pilot cannot drag the crew on");
    send(&mut b, json!({"type": "ready", "ready": true})).await;
    // Only then the doors, and only behind them the full hangar clock.
    let m = wait(&mut a, |m| m["view"]["shared"]["phase"] == "wave_outro").await;
    let t0 = std::time::Instant::now();
    assert_eq!(m["timer"]["total_ms"], 1200);
    let m = wait(&mut a, |m| m["view"]["shared"]["phase"] == "card_draft").await;
    assert!(t0.elapsed() >= Duration::from_millis(1100), "{:?}", t0.elapsed());
    assert!(m["timer"]["remaining_ms"].as_u64().unwrap() + 100 >= m["timer"]["total_ms"].as_u64().unwrap());
    // Both lock a card in: CREW READY stays up for a moment before the next wave.
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "draft_pick", "choice": 0})).await;
    }
    wait(&mut a, |m| m["crew"]["agreed"] == true && !m["crew"]["go_ms"].is_null()).await;
    let t0 = std::time::Instant::now();
    wait(&mut a, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
    assert!(t0.elapsed() >= Duration::from_millis(250), "{:?}", t0.elapsed());
}

#[tokio::test]
async fn the_chest_cannon_fires_by_itself_when_the_crew_does_not() {
    let s = start(|_| {}).await;
    s.tweak("balance", |b| b["timers"]["cannon_failsafe_ms"] = json!(900)).await;
    let (mut tv, mut a, _b, _) = to_the_cannon(&s).await;
    send(&mut a, json!({"type": "cannon_hold", "holding": true})).await;
    let t0 = std::time::Instant::now();
    wait(&mut tv, |m| has_event(m, "chest_cannon_fired")).await;
    assert!(t0.elapsed() < Duration::from_millis(1500), "{:?}", t0.elapsed());
}

#[tokio::test]
async fn slides_and_lessons_wait_for_the_recorded_voice() {
    let s = start(|c| c.turn_ms = Some(60_000)).await;
    let voice = s.dir.join("web/assets/voice/commander");
    std::fs::create_dir_all(&voice).expect("mkdir");
    std::fs::write(voice.join("voice-manifest.json"), json!({"clips": {"briefing_1": {"durationSec": 7.0}, "briefing_2": {"durationSec": 2.0}, "jit_first_special": {"durationSec": 5.0}}}).to_string()).expect("write");
    s.tweak("balance", |b| b["special_max"] = json!(1)).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    wait(&mut tv, |m| m["view"]["pilots"][1]["station"] == "aegis").await;
    launch(&mut [&mut a, &mut b], "gauntlet").await;
    let m = wait(&mut tv, |m| m["view"]["phase"] == "briefing").await;
    // 7.0 s of speech + 0.5 s of radio + 1.5 s to read; the short and the missing line get the minimum.
    assert_eq!(m["timer"]["slides"], json!([9000, 5800, 5800]));
    assert_eq!(m["timer"]["total_ms"], 34_000, "and 25 s for an idle crew");
    // Every phone is told, not only the host's.
    wait(&mut b, |m| m["view"]["shared"]["phase"] == "briefing").await;
    for _ in 0..3 {
        send(&mut a, json!({"type": "force_advance"})).await;
    }
    let m = wait(&mut a, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
    send(&mut a, legal(&m).expect("a play")).await;
    let m = wait(&mut tv, |m| has_event(m, "jit_callout")).await;
    let e = m["events"].as_array().expect("events").iter().find(|e| e["type"] == "jit_callout").expect("event").clone();
    assert_eq!(e["pause_ms"], 6700, "5.0 + 0.5 + 1.2");
}

#[tokio::test]
async fn rematch_returns_the_same_crew_to_the_lobby_without_a_briefing() {
    let s = start(|c| {
        c.turn_ms = Some(40);
        c.climax_ms = Some(20);
    })
    .await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    wait(&mut tv, |m| has_event(m, "run_ended")).await;
    // One pilot alone cannot leave the end screen for everybody.
    send(&mut a, json!({"type": "ready", "ready": true})).await;
    assert!(tokio::time::timeout(Duration::from_millis(300), wait(&mut tv, |m| m["view"]["phase"] == "lobby")).await.is_err());
    send(&mut b, json!({"type": "ready", "ready": true})).await;
    let m = wait(&mut tv, |m| m["view"]["phase"] == "lobby").await;
    assert_eq!(m["view"]["briefing_enabled"], false);
    assert_eq!(m["view"]["pilots"][1]["station"], "aegis");
    launch(&mut [&mut a, &mut b], "gauntlet").await;
    assert_eq!(wait(&mut tv, |m| has_event(m, "run_started")).await["view"]["phase"], "recon_hold");
}

#[tokio::test]
async fn pause_and_resume_timer() {
    let s = start(|c| c.turn_ms = Some(500)).await;
    let room = s.create_room().await;
    let (mut tv, _a, _b, _) = s.crew(&room).await;
    send(&mut tv, json!({"type": "pause_timer"})).await;
    let m = wait(&mut tv, |m| m["timer"]["paused"] == true).await;
    let left = m["timer"]["remaining_ms"].as_u64().expect("remaining");
    assert!(left > 0 && left <= 500);
    tokio::time::sleep(Duration::from_millis(900)).await;
    let room_now: Value = s.http.get(s.url(&format!("/api/rooms/{room}"))).send().await.expect("get").json().await.expect("json");
    assert_eq!(room_now["phase"], "combat_turn", "a paused clock never resolves the turn");
    assert_eq!(room_now["timer"]["remaining_ms"].as_u64(), Some(left));
    send(&mut tv, json!({"type": "resume_timer"})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert_eq!(m["view"]["phase"], "turn_climax");
}

#[tokio::test]
async fn reload_content_hot_swaps_and_rejects_bad_json() {
    let s = start(|_| {}).await;
    let path = s.dir.join("content/balance.json");
    let original = std::fs::read_to_string(&path).expect("read");
    let mut bal: Value = serde_json::from_str(&original).expect("json");
    bal["max_plates"] = json!(9);
    std::fs::write(&path, bal.to_string()).expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 200);
    assert_eq!(res.json::<Value>().await.expect("json")["cards"], 34);

    let room = s.create_room().await;
    let (mut tv, mut a, _b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "ping"})).await;
    send(&mut tv, json!({"type": "pause_timer"})).await;
    let m = wait(&mut tv, |m| m["timer"]["paused"] == true).await;
    assert_eq!(m["view"]["max_plates"], 9, "new rooms use the reloaded balance");

    // Broken content is rejected and the previous registry stays live.
    std::fs::write(&path, "{ not json").expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 400);
    let cat: Value = s.http.get(s.url("/api/content")).send().await.expect("get").json().await.expect("json");
    assert_eq!(cat["balance"]["max_plates"], 9);
    // A cross-reference error (unknown card in a starter deck) is also rejected.
    std::fs::write(&path, bal.to_string()).expect("write");
    let stations = s.dir.join("content/stations.json");
    let st = std::fs::read_to_string(&stations).expect("read");
    std::fs::write(&stations, st.replacen("heavy_strike", "heavy_stroke", 1)).expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 400);
    assert!(res.json::<Value>().await.expect("json")["error"].as_str().expect("err").contains("heavy_stroke"));
}

#[tokio::test]
async fn pilot_reconnects_with_token_and_recovers_hand() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let (mut tv, mut a, _b, tokens) = s.crew(&room).await;
    send(&mut a, json!({"type": "pause_timer"})).await;
    let before = wait(&mut a, |m| m["type"] == "update" && m["timer"]["paused"] == true).await;
    let hand_before = before["view"]["hand"].clone();
    assert!(!hand_before.as_array().expect("hand").is_empty());
    drop(a);
    let m = wait(&mut tv, |m| m["connected"][0] == false).await;
    assert_eq!(m["view"]["pilots"].as_array().expect("pilots").len(), 2, "a dropped pilot keeps their seat");

    let mut a2 = s.ws(&format!("room={room}&role=pilot&token={}", tokens[0])).await;
    let welcome = recv(&mut a2).await;
    assert_eq!(welcome["token"], tokens[0].as_str());
    let after = wait(&mut a2, |m| m["type"] == "update").await;
    assert_eq!(after["view"]["pilot"], 0);
    assert_eq!(after["view"]["station"], "blade_arm");
    assert_eq!(after["view"]["hand"], hand_before);
    wait(&mut tv, |m| m["connected"][0] == true).await;

    // A stranger cannot join a run in progress, and cannot take a seat with a bad token.
    let mut x = s.ws(&format!("room={room}&role=pilot&token=bogus")).await;
    assert_eq!(recv(&mut x).await["type"], "error");
}

#[tokio::test]
async fn leaving_the_lobby_keeps_sessions_aligned() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    let (mut c, _) = s.pilot(&room, "CAT").await;
    send(&mut c, json!({"type": "claim_station", "station": "bridge"})).await;
    wait(&mut tv, |m| has_event(m, "station_claimed")).await;
    send(&mut a, json!({"type": "leave"})).await;
    let m = wait(&mut tv, |m| m["view"]["pilots"].as_array().is_some_and(|p| p.len() == 2)).await;
    assert_eq!(m["view"]["pilots"][0]["name"], "BEE");
    assert_eq!(m["view"]["pilots"][1]["station"], "bridge");
    assert_eq!(wait(&mut a, |m| m["type"] == "kicked").await["type"], "kicked");
    // CAT is now pilot 1 and still controls their own seat.
    send(&mut c, json!({"type": "claim_station", "station": "artillery"})).await;
    let m = wait(&mut c, |m| m["type"] == "update" && m["view"]["station"] == "artillery").await;
    assert_eq!(m["view"]["pilot"], 1);
    send(&mut b, json!({"type": "claim_station", "station": "reactor"})).await;
    let m = wait(&mut b, |m| m["type"] == "update" && m["view"]["station"] == "reactor").await;
    assert_eq!(m["view"]["pilot"], 0);
}

#[tokio::test]
async fn finished_run_is_saved_as_a_replay() {
    let s = start(|c| {
        c.turn_ms = Some(40);
        c.climax_ms = Some(20);
    })
    .await;
    // One-plate crew: the first enemy strike ends the run.
    s.tweak("balance", |b| b["max_plates"] = json!(1)).await;
    let room = s.create_room().await;
    let (mut tv, _a, _b, _) = s.crew(&room).await;
    let m = wait(&mut tv, |m| has_event(m, "run_ended")).await;
    assert_eq!(m["view"]["phase"], "defeat");
    let files: Vec<_> = std::fs::read_dir(s.dir.join("replays")).expect("replays dir").flatten().collect();
    assert_eq!(files.len(), 1);
    let replay: Value = serde_json::from_str(&std::fs::read_to_string(files[0].path()).expect("read")).expect("json");
    assert_eq!(replay["room"], room.as_str());
    assert_eq!(replay["players"], 2);
    assert_eq!(replay["victory"], false);
    let cmds = replay["commands"].as_array().expect("commands");
    assert_eq!(cmds[0]["type"], "add_pilot");
    assert!(cmds.iter().any(|c| c["type"] == "resolve_turn"));
}

/// Shrinks the dynamic Turn Climax timers (hot-reloaded) so the tests below run fast.
async fn fast_climax(s: &Server) {
    s.tweak("balance", |bal| {
        let t = &mut bal["timers"];
        t["climax_base_ms"] = json!(200);
        t["climax_per_beat_ms"] = json!(100);
        t["climax_min_ms"] = json!(250);
        t["climax_max_ms"] = json!(600);
        t["climax_ack_fallback_ms"] = json!(1500);
    })
    .await;
}

#[tokio::test]
async fn climax_length_scales_with_beats_and_waits_for_the_tv_ack() {
    let s = start(|c| c.climax_ms = None).await;
    fast_climax(&s).await;
    let room = s.create_room().await;
    let (mut tv, mut a, _b, _) = s.crew(&room).await;

    // Turn 1: nobody plays. The only beat is the Kaiju's counter-strike.
    send(&mut a, json!({"type": "force_advance"})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert_eq!(m["timer"]["climax"]["beats"], 1);
    assert_eq!(m["timer"]["climax"]["budget_ms"], 300, "200 + 100 * 1 beat");
    assert_eq!(m["timer"]["total_ms"], 300);
    let turn = m["view"]["total_turns"].as_u64().expect("turn");
    // A TV is connected, so the budget alone does not end the climax…
    let quiet = tokio::time::timeout(Duration::from_millis(700), wait(&mut tv, |m| has_event(m, "turn_started"))).await;
    assert!(quiet.is_err(), "the server waits for the TV's ack past the budget");
    // …a stale ack is ignored, a pilot may not send one, and the real ack advances at once.
    send(&mut tv, json!({"type": "climax_complete", "turn": turn + 7})).await;
    send(&mut a, json!({"type": "climax_complete", "turn": turn})).await;
    assert_eq!(wait(&mut a, |m| m["type"] == "error").await["message"], "only the TV can do that");
    let t0 = std::time::Instant::now();
    send(&mut tv, json!({"type": "climax_complete", "turn": turn})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert!(t0.elapsed() < Duration::from_millis(500), "ack advanced immediately ({:?})", t0.elapsed());
    assert_eq!(m["view"]["wave_turn"], 2);
    assert!(m["timer"]["climax"].is_null());

    // Turn 2: one pilot hits the part, which adds a strike beat.
    let weak = m["view"]["active_buckets"].as_array().expect("buckets").iter().find(|b| b["kind"] == "part").expect("a part").clone();
    let (part, part_slots) = (weak["id"].clone(), weak["total"].as_u64().expect("total"));
    let va = wait(&mut a, |m| m["view"]["shared"]["wave_turn"] == 2 && m["view"]["phase"] != "turn_climax").await;
    let hand = va["view"]["hand"].as_array().expect("hand").clone();
    let card = hand.iter().find(|c| c["targets"].as_array().is_some_and(|t| t.contains(&part))).expect("a card for the part");
    send(&mut a, json!({"type": "play_card", "card_instance_id": card["instance"], "target_bucket_id": part})).await;
    // Its second icon may have spilled into the other weak point: a strike there too.
    let m = wait(&mut tv, |m| has_event(m, "card_played")).await;
    let played = m["events"].as_array().expect("events").iter().find(|e| e["type"] == "card_played").expect("played").clone();
    let struck: std::collections::HashSet<u64> = played["fills"].as_array().expect("fills").iter().filter(|f| f["kind"] == "part").filter_map(|f| f["bucket"].as_u64()).collect();
    send(&mut a, json!({"type": "force_advance"})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    // A doubled pair of blades can take the whole part off: a beat of its own, and as it is the only one
    // the core comes open too.
    let broken = played["fills"].as_array().expect("fills").iter().filter(|f| f["bucket"] == part).count() as u64 >= part_slots;
    let beats = struck.len() as u64 + 2 * u64::from(broken) + 1;
    assert_eq!(m["timer"]["climax"]["beats"], beats, "part strikes + breaks + counter-strike");
    assert_eq!(m["timer"]["climax"]["budget_ms"], 200 + 100 * beats);
    // No ack this time: the fallback ends the climax.
    let t1 = std::time::Instant::now();
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert!(t1.elapsed() >= Duration::from_millis(1300), "held until the ack fallback ({:?})", t1.elapsed());
    assert_eq!(m["view"]["wave_turn"], 3);
}

#[tokio::test]
async fn climax_runs_its_budget_when_no_tv_is_connected() {
    let s = start(|c| c.climax_ms = None).await;
    fast_climax(&s).await;
    let room = s.create_room().await;
    let (tv, mut a, _b, _) = s.crew(&room).await;
    drop(tv);
    tokio::time::sleep(Duration::from_millis(150)).await;
    send(&mut a, json!({"type": "force_advance"})).await;
    let t0 = std::time::Instant::now();
    wait(&mut a, |m| has_event(m, "turn_resolving")).await;
    let m = wait(&mut a, |m| has_event(m, "turn_started")).await;
    let took = t0.elapsed();
    assert!(took >= Duration::from_millis(250) && took < Duration::from_millis(1200), "ran the 300ms budget, not the 1500ms fallback ({took:?})");
    assert_eq!(m["view"]["shared"]["wave_turn"], 2);
}

#[tokio::test]
async fn first_turn_of_a_wave_holds_for_the_tv_and_hover_pings_reach_only_tvs() {
    let s = start(|c| c.turn_ms = None).await;
    s.tweak("waves", |w| w["waves"][0]["turn_ms"] = json!(5000)).await;
    s.tweak("balance", |b| b["timers"]["wave_ready_fallback_ms"] = json!(1200)).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.dropping(&room).await;

    // Nobody drops while the TV loads the wave.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut tv2 = s.tv(&room).await;
    let snap = recv(&mut tv2).await;
    assert_eq!(snap["timer"]["holding"], true);
    assert_eq!((snap["view"]["phase"].as_str(), snap["timer"]["holding"].as_bool()), (Some("recon_hold"), Some(true)));
    // A pilot cannot release it, nor can an ack for another wave.
    send(&mut a, json!({"type": "wave_ready", "wave": 0})).await;
    assert_eq!(wait(&mut a, |m| m["type"] == "error").await["message"], "only the TV can do that");
    send(&mut tv, json!({"type": "wave_ready", "wave": 2})).await;
    send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
    let m = wait(&mut tv, |m| m["timer"]["holding"] == false).await;
    assert_eq!((m["view"]["phase"].as_str(), m["view"]["kaiju"]["core_exposed"].as_bool()), (Some("recon_hold"), Some(false)));
    // Now it is up to the crew.
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "confirm_drop_ready"})).await;
    }
    let m = wait(&mut tv, |m| has_event(m, "drop_initiated")).await;
    assert_eq!((m["view"]["phase"].as_str(), m["timer"]["total_ms"].as_u64()), (Some("battle_intro"), Some(400)));
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert_eq!((m["view"]["phase"].as_str(), m["timer"]["scan_total_ms"].as_u64()), (Some("combat_turn"), Some(300)));
    assert!(m["timer"]["scan_ms"].as_u64().expect("scan") > 0, "first a look at the targets");
    assert_eq!(m["timer"]["remaining_ms"], 5000, "with the clock still full");
    // A card played before the phones unlock goes nowhere.
    let v = wait(&mut a, |m| !m["timer"]["scan_ms"].is_null()).await;
    send(&mut a, legal(&v).expect("a play")).await;
    let m = wait(&mut tv, |m| m["timer"]["scan_ms"].is_null()).await;
    assert_eq!(m["view"]["pilots"][0]["cards_left"], 11);
    let left = m["timer"]["remaining_ms"].as_u64().expect("remaining");
    assert!(left > 4500 && left <= 5000, "then the full turn starts ({left})");

    // Hover pings are relayed to TVs as-is and never to pilots.
    send(&mut a, json!({"type": "target_hover", "bucket_id": 1})).await;
    let h = wait(&mut tv, |m| m["type"] == "hover").await;
    assert_eq!((h["pilot_id"].as_u64(), h["bucket_id"].as_u64()), (Some(0), Some(1)));
    send(&mut a, json!({"type": "target_hover", "bucket_id": null})).await;
    assert!(wait(&mut tv, |m| m["type"] == "hover").await["bucket_id"].is_null());
    send(&mut tv, json!({"type": "target_hover", "bucket_id": 0})).await;
    assert_eq!(wait(&mut tv, |m| m["type"] == "error").await["message"], "only pilots can do that");
    send(&mut b, json!({"type": "cannon_hold", "holding": true})).await;
    let m = wait(&mut b, |m| m["type"] != "update" || m["cannon"]["pilots"][1] == true).await;
    assert_eq!(m["type"], "update", "no relay frame reached a pilot");
}

#[tokio::test]
async fn held_turn_starts_on_its_own_when_the_tv_never_acks() {
    let s = start(|c| c.turn_ms = None).await;
    s.tweak("waves", |w| w["waves"][0]["turn_ms"] = json!(5000)).await;
    s.tweak("balance", |b| b["timers"]["wave_ready_fallback_ms"] = json!(600)).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.dropping(&room).await;
    let t0 = std::time::Instant::now();
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "confirm_drop_ready"})).await;
    }
    let m = wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
    assert!(t0.elapsed() >= Duration::from_millis(400), "held until the fallback ({:?})", t0.elapsed());
    assert!(m["timer"]["remaining_ms"].as_u64().expect("remaining") > 3300);
}

#[tokio::test]
async fn a_display_that_is_gone_does_not_hold_up_the_wave_but_a_reload_does() {
    let s = start(|c| c.turn_ms = None).await;
    s.tweak("balance", |b| {
        b["timers"]["wave_ready_fallback_ms"] = json!(60_000);
        b["timers"]["tv_back_ms"] = json!(500);
    })
    .await;
    let room = s.create_room().await;
    let (tv, mut a, mut b, _) = s.dropping(&room).await;
    // A reload: gone and back within the grace, and the wave still waits for it.
    drop(tv);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut tv = s.tv(&room).await;
    tokio::time::sleep(Duration::from_millis(900)).await;
    let snap = recv(&mut tv).await;
    assert_eq!((snap["timer"]["holding"].as_bool(), snap["view"]["phase"].as_str()), (Some(true), Some("recon_hold")));
    let mut late = s.tv(&room).await;
    assert_eq!(recv(&mut late).await["timer"]["holding"], true, "still waiting well past the grace");
    // Gone for good.
    drop(late);
    drop(tv);
    let t0 = std::time::Instant::now();
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "confirm_drop_ready"})).await;
    }
    wait(&mut a, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
    assert!(t0.elapsed() < Duration::from_secs(8), "the crew plays on ({:?})", t0.elapsed());
}

// ------------------------------------------------------------------ moving on together

#[test]
fn the_shipped_pauses() {
    let b: Value = serde_json::from_str(&std::fs::read_to_string(repo_root().join("content/balance.json")).expect("read")).expect("json");
    let t = &b["timers"];
    let got: Vec<u64> = ["launch_ms", "battle_intro_ms", "scan_ms", "scramble_ms", "rescan_ms", "all_clear_ms", "grace_ms", "briefing_read_ms", "briefing_idle_ms", "victory_lock_ms", "crew_ready_ms", "wave_outro_ms", "draft_ms", "sim_turn_ms"].iter().map(|k| t[k].as_u64().expect(k)).collect();
    assert_eq!(got, [3000, 3000, 2500, 1200, 2000, 1500, 5000, 1500, 25_000, 1200, 1000, 1200, 15_000, 15_000]);
}

#[tokio::test]
async fn nobody_launches_alone_and_anybody_can_call_it_off() {
    let s = start(|_| {}).await;
    s.tweak("balance", |b| b["timers"]["launch_ms"] = json!(700)).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "ready", "ready": true})).await;
    assert!(wait(&mut a, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("station"));
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    send(&mut a, json!({"type": "ready", "ready": true})).await;
    wait(&mut tv, |m| m["crew"]["ready"] == json!([true, false])).await;
    send(&mut a, json!({"type": "launch", "mission": "live"})).await;
    assert!(wait(&mut a, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("whole crew"));
    // All ready alone starts nothing: somebody still has to pick the mission.
    send(&mut b, json!({"type": "ready", "ready": true})).await;
    let m = wait(&mut tv, |m| m["crew"]["agreed"] == true).await;
    assert!(m["crew"]["go_ms"].is_null());
    send(&mut b, json!({"type": "launch", "mission": "live"})).await;
    let m = wait(&mut tv, |m| !m["crew"]["go_ms"].is_null()).await;
    assert_eq!(m["crew"]["mission"], "live");
    send(&mut a, json!({"type": "ready", "ready": false})).await;
    let m = wait(&mut tv, |m| m["crew"]["go_ms"].is_null()).await;
    assert!(m["crew"]["mission"].is_null());
    assert!(tokio::time::timeout(Duration::from_millis(1000), wait(&mut tv, |m| m["view"]["phase"] != "lobby")).await.is_err(), "called off");
    // Only the host can force it, and that fills an empty seat.
    let (mut c, _) = s.pilot(&room, "CAT").await;
    send(&mut b, json!({"type": "force_advance"})).await;
    assert!(wait(&mut b, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("host"));
    send(&mut a, json!({"type": "force_advance", "mission": "live"})).await;
    let m = wait(&mut c, |m| m["view"]["shared"]["phase"] == "briefing").await;
    assert!(!m["view"]["station"].is_null());
}

#[tokio::test]
async fn briefing_slides_wait_for_every_got_it() {
    let s = start(|c| c.briefing_ms = Some(600)).await;
    s.tweak("balance", |b| b["timers"]["briefing_idle_ms"] = json!(900)).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    launch(&mut [&mut a, &mut b], "gauntlet").await;
    let m = wait(&mut tv, |m| has_event(m, "briefing_started")).await;
    assert_eq!((m["timer"]["slide"].as_u64(), &m["crew"]["ready"]), (Some(0), &json!([false, false])), "READY does not carry over");
    // Too early: the Commander is still talking.
    all_ready(&mut [&mut a, &mut b]).await;
    let m = wait(&mut tv, |m| m["crew"]["locked_ms"] == 0).await;
    assert_eq!((m["timer"]["slide"].as_u64(), &m["crew"]["ready"]), (Some(0), &json!([false, false])));
    all_ready(&mut [&mut a]).await;
    assert!(tokio::time::timeout(Duration::from_millis(400), wait(&mut tv, |m| m["timer"]["slide"] == 1)).await.is_err(), "not without BEE");
    all_ready(&mut [&mut b]).await;
    wait(&mut tv, |m| has_event(m, "briefing_slide") && m["timer"]["slide"] == 1).await;
    // An idle crew is moved on in the end.
    let t0 = std::time::Instant::now();
    wait(&mut tv, |m| m["timer"]["slide"] == 2).await;
    assert!(t0.elapsed() >= Duration::from_millis(1000), "{:?}", t0.elapsed());
    // A phone that leaves is not waited for.
    wait(&mut tv, |m| m["crew"]["locked_ms"] == 0).await;
    all_ready(&mut [&mut a]).await;
    drop(b);
    wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
}

#[tokio::test]
async fn the_first_turn_after_a_briefing_waits_for_the_crew() {
    let s = start(|c| {
        c.turn_ms = None;
        c.briefing_ms = Some(3);
    })
    .await;
    small_buckets(&s).await;
    s.tweak("waves", |w| w["waves"][0]["turn_ms"] = json!(5000)).await;
    s.tweak("balance", |b| b["timers"]["grace_ms"] = json!(4500)).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    launch(&mut [&mut a, &mut b], "gauntlet").await;
    wait(&mut tv, |m| m["view"]["phase"] == "briefing").await;
    for _ in 0..3 {
        send(&mut a, json!({"type": "force_advance"})).await;
    }
    wait(&mut tv, |m| m["timer"]["holding"] == true).await;
    send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
    for ws in [&mut a, &mut b] {
        send(ws, json!({"type": "confirm_drop_ready"})).await;
    }
    let m = wait(&mut tv, |m| m["timer"]["grace"] == true).await;
    assert_eq!(m["timer"]["remaining_ms"], 4500);
    assert!(tokio::time::timeout(Duration::from_millis(4700), wait(&mut tv, |m| m["timer"]["snap"] == true)).await.is_err(), "nobody is hit on a first touch");
    play_until(&mut tv, &mut a, &mut b, |m| has_event(m, "all_clear")).await;
    // The second turn has a normal clock, after the squad has run to its new marks.
    wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    let m = wait(&mut tv, |m| !m["timer"]["scan_ms"].is_null()).await;
    assert_eq!((m["timer"]["scan_total_ms"].as_u64(), &m["view"]["turn_slot_order"], m["view"]["formation_preset"].as_str()), (Some(550), &json!([1, 0]), Some("v_wedge_pincer")));
    let m = wait(&mut tv, |m| m["timer"]["snap"] == true).await;
    assert_eq!((m["timer"]["remaining_ms"].as_u64(), m["view"]["wave_turn"].as_u64()), (Some(0), Some(2)));
    let t0 = std::time::Instant::now();
    wait(&mut tv, |m| has_event(m, "enemy_attack")).await;
    assert!(t0.elapsed() >= Duration::from_millis(300), "{:?}", t0.elapsed());
}

#[tokio::test]
async fn the_drill_runs_from_lobby_to_lobby() {
    let s = start(|c| c.turn_ms = None).await;
    s.tweak("callouts", |c| c["callouts"].as_array_mut().expect("callouts").iter_mut().for_each(|x| x["pause_ms"] = json!(200))).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    launch(&mut [&mut a, &mut b], "sim").await;
    let m = wait(&mut tv, |m| has_event(m, "sim_step")).await;
    assert_eq!((m["view"]["mode"].as_str(), m["view"]["phase"].as_str(), m["view"]["sim_step"].as_u64()), (Some("training_sim"), Some("combat_turn"), Some(1)));
    send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
    let m = wait(&mut tv, |m| has_event(m, "jit_callout")).await;
    assert_eq!(m["events"][0]["id"], "sim_step_1");
    // The TV can hold the lesson back while the Commander finishes a sentence.
    let t0 = std::time::Instant::now();
    send(&mut tv, json!({"type": "lesson_delay", "ms": 400})).await;
    let m = wait(&mut tv, |m| m["timer"]["teaching"] == false).await;
    assert!(t0.elapsed() >= Duration::from_millis(500), "{:?}", t0.elapsed());
    assert!(!m["timer"]["scan_ms"].is_null(), "after the lesson, a look at the target");
    let m = wait(&mut tv, |m| m["timer"]["scan_ms"].is_null()).await;
    assert!(m["timer"]["untimed"] == true && m["timer"]["remaining_ms"].is_null(), "no clock on step one");
    for step in [2, 3] {
        let m = play_until(&mut tv, &mut a, &mut b, |m| m["timer"]["snap"] == true).await;
        assert!(m["timer"]["remaining_ms"].as_u64() > Some(0), "cleared without a clock is ALL CLEAR, not TIME UP");
        let m = wait(&mut tv, |m| has_event(m, "sim_step")).await;
        assert_eq!(m["view"]["sim_step"], step);
        assert!(has_event(&m, "jit_callout"));
        let m = wait(&mut tv, |m| m["timer"]["teaching"] == false && m["timer"]["scan_ms"].is_null()).await;
        assert_eq!(m["timer"]["untimed"], step == 2);
    }
    let m = play_until(&mut tv, &mut a, &mut b, |m| m["view"]["phase"] == "chest_cannon").await;
    assert_eq!((m["view"]["sim_step"].as_u64(), m["view"]["pilots"][0]["plates"].as_u64()), (Some(4), Some(3)));
    send(&mut a, json!({"type": "force_advance"})).await;
    wait(&mut tv, |m| m["view"]["phase"] == "wave_victory").await;
    wait(&mut tv, |m| m["crew"]["locked_ms"] == 0).await;
    all_ready(&mut [&mut a, &mut b]).await;
    let m = wait(&mut tv, |m| m["view"]["phase"] == "lobby").await;
    assert_eq!((m["view"]["briefing_enabled"].as_bool(), m["view"]["sim_done"].as_bool(), m["view"]["mode"].as_str()), (Some(false), Some(true), Some("live")));
    assert!(!s.dir.join("replays").exists(), "a drill is not a run");
}

// ------------------------------------------------------------------ the squad

#[tokio::test]
async fn orders_lock_when_everybody_has_acted_or_ended_the_turn() {
    let s = start(|_| {}).await; // 60 s on the clock
    s.tweak("balance", |b| b["actions"] = json!(1)).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "end_turn"})).await;
    let m = wait(&mut tv, |m| has_event(m, "pilot_held")).await;
    assert_eq!((m["timer"]["snap"].as_bool(), m["view"]["pilots"][0]["holding"].as_bool()), (Some(false), Some(true)));
    send(&mut b, json!({"type": "end_turn"})).await;
    let m = wait(&mut tv, |m| has_event(m, "orders_locked")).await;
    let t0 = std::time::Instant::now();
    assert_eq!((m["timer"]["snap"].as_bool(), m["timer"]["locked"].as_bool()), (Some(true), Some(true)));
    let m = wait(&mut tv, |m| has_event(m, "enemy_attack")).await;
    assert!(t0.elapsed() >= Duration::from_millis(300) && t0.elapsed() < Duration::from_millis(1500), "{:?}", t0.elapsed());
    let hurt: Vec<u64> = m["view"]["pilots"].as_array().expect("pilots").iter().map(|p| p["plates"].as_u64().expect("plates")).collect();
    assert_eq!(hurt.iter().sum::<u64>(), 5, "one mech, one plate: {hurt:?}");
    // A phone that has dropped out is not waited for.
    drop(b);
    wait(&mut tv, |m| m["connected"][1] == false && m["view"]["phase"] == "combat_turn").await;
    send(&mut a, json!({"type": "end_turn"})).await;
    wait(&mut tv, |m| m["timer"]["locked"] == true).await;
}

#[tokio::test]
async fn a_downed_pilot_can_flare_but_not_spam_and_is_not_needed_for_the_cannon() {
    let s = start(|_| {}).await;
    s.tweak("balance", |b| {
        b["max_plates"] = json!(1);
        b["timers"]["cannon_failsafe_ms"] = json!(20_000);
    })
    .await;
    s.tweak("stations", |v| {
        for kit in ["guard", "breaker", "mobility"] {
            v["kits"][kit] = json!(["wild", "wild", "wild"]);
        }
        for st in v["stations"].as_array_mut().expect("stations") {
            st["core"] = json!([["wild", 2], ["strike", 1], ["shield", 1], ["charge", 1], ["thrust", 1]]);
            st["modules"] = json!({"overdrive": ["wild", "wild"], "combo": ["wild", "wild"], "wildcard": ["wild", "wild"]});
        }
    })
    .await;
    s.tweak("callouts", |c| {
        for x in c["callouts"].as_array_mut().expect("callouts") {
            x["pause_ms"] = json!(100);
        }
    })
    .await;
    small_buckets(&s).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "ping_reboot"})).await; // still standing: nothing happens
    send(&mut a, json!({"type": "force_advance"})).await;
    let m = wait(&mut tv, |m| has_event(m, "mech_downed")).await;
    let down = usize::from(m["view"]["pilots"][1]["downed"] == true);
    wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
    let (gone, up) = if down == 0 { (&mut a, &mut b) } else { (&mut b, &mut a) };
    wait(gone, |m| m["view"]["shared"]["phase"] == "combat_turn" && m["view"]["shared"]["wave_turn"] == 2).await;
    send(gone, json!({"type": "ping_reboot"})).await;
    send(gone, json!({"type": "ping_reboot"})).await;
    let m = wait(up, |m| has_event(m, "reboot_ping")).await;
    assert_eq!(m["events"][0]["pilot"], down);
    assert!(tokio::time::timeout(Duration::from_millis(300), wait(up, |m| has_event(m, "reboot_ping"))).await.is_err());
    // The pilot who is still up clears attack and part, then the core, and fires alone. The reboot is left.
    for _ in 0..60 {
        send(up, json!({"type": "cannon_hold", "holding": true})).await;
        let m = wait(up, |m| m["type"] == "update" && m["cannon"]["pilots"][1 - down] == true).await;
        send(up, json!({"type": "cannon_hold", "holding": false})).await;
        wait(up, |m| m["type"] == "update" && m["cannon"]["pilots"][1 - down] == false).await;
        let shared = &m["view"]["shared"];
        if shared["phase"] == "chest_cannon" {
            break;
        }
        if shared["phase"] != "combat_turn" {
            tokio::time::sleep(Duration::from_millis(40)).await;
            continue;
        }
        let open = |kind: &str| shared["active_buckets"].as_array().expect("buckets").iter().find(|b| b["kind"] == kind && b["cleared"] != true).map(|b| b["id"].clone());
        match open("core").or_else(|| open("danger")).or_else(|| open("part")) {
            Some(t) => {
                let hand = m["view"]["hand"].as_array().expect("hand");
                let card = hand.iter().find(|c| c["targets"].as_array().is_some_and(|x| x.contains(&t))).expect("a card that fits");
                send(up, json!({"type": "play_card", "card_instance_id": card["instance"], "target_bucket_id": t})).await;
            }
            None if down == 0 => send(gone, json!({"type": "force_advance"})).await,
            None => send(up, json!({"type": "force_advance"})).await,
        }
    }
    send(up, json!({"type": "cannon_hold", "holding": false})).await;
    send(up, json!({"type": "cannon_hold", "holding": true})).await;
    let m = tokio::time::timeout(Duration::from_secs(4), wait(&mut tv, |m| has_event(m, "chest_cannon_fired"))).await.expect("one standing thumb is enough");
    assert_eq!(m["view"]["pilots"][down]["downed"], true);
}

// ------------------------------------------------------------------ the War Room

/// A live run in its first War Room, with the real pacing in miniature.
async fn war_room(s: &Server) -> (Ws, Ws, Ws) {
    s.tweak("campaign", |c| {
        for (k, ms) in [("aftermath_ms", 300), ("alert_ms", 300), ("vote_ms", 60_000), ("prep_idle_ms", 60_000), ("lock_ms", 150), ("tie_ms", 200), ("verdict_ms", 200), ("launch_ms", 50)] {
            c["timers"][k] = json!(ms);
        }
    })
    .await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
    send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
    wait(&mut tv, |m| m["view"]["pilots"][1]["station"] == "aegis").await;
    send(&mut a, json!({"type": "set_briefing", "enabled": false})).await;
    launch(&mut [&mut a, &mut b], "live").await;
    (tv, a, b)
}

fn breaches(m: &Value) -> Vec<String> {
    m["view"]["war"]["sectors"].as_array().expect("sectors").iter().filter(|x| !x["breach"].is_null()).map(|x| x["id"].as_str().expect("id").to_string()).collect()
}

#[tokio::test]
async fn the_war_room_waits_for_the_aftermath_then_a_unanimous_vote_launches() {
    let s = start(|c| c.pick_ms = None).await;
    let (mut tv, mut a, mut b) = war_room(&s).await;
    let m = wait(&mut tv, |m| m["view"]["phase"] == "war_room").await;
    assert!(m["crew"]["locked_ms"].as_u64().expect("ms") > 0);
    assert!(m["timer"]["remaining_ms"].is_null());
    let to = breaches(&m);
    assert_eq!(to.len(), 2);
    // Too early: the TV has the floor.
    send(&mut a, json!({"type": "sector_vote", "sector": to[0]})).await;
    let m = wait(&mut tv, |m| m["timer"]["voting"] == true).await;
    assert!(m["view"]["war"]["pilots"][0]["vote"].is_null());
    assert!(m["timer"]["remaining_ms"].as_u64().expect("clock") > 50_000, "nothing to upgrade yet, so the clock runs at once");
    // Votes show live, and may change.
    send(&mut a, json!({"type": "sector_vote", "sector": to[0]})).await;
    wait(&mut tv, |m| m["view"]["war"]["pilots"][0]["vote"] == to[0].as_str()).await;
    send(&mut b, json!({"type": "sector_vote", "sector": to[1]})).await;
    let m = wait(&mut tv, |m| m["view"]["war"]["pilots"][1]["vote"] == to[1].as_str()).await;
    assert!(m["crew"]["go_ms"].is_null(), "split");
    send(&mut b, json!({"type": "sector_vote", "sector": to[0]})).await;
    let m = wait(&mut tv, |m| has_event(m, "deployment_locked")).await;
    assert_eq!((m["view"]["phase"].as_str(), m["view"]["war"]["deployment"]["sector"].as_str()), (Some("war_room"), Some(to[0].as_str())));
    let v = &m["view"]["war"]["verdict"];
    assert_eq!((v["winning_sector"].as_str(), v["vote_summary"].as_str(), v["hold_ms"].as_u64()), (Some(to[0].as_str()), Some("UNANIMOUS"), Some(250)));
    assert_eq!(m["timer"]["total_ms"], 250, "it stands for its whole time");
    let m = wait(&mut tv, |m| m["view"]["phase"] == "recon_hold").await;
    assert_eq!(m["view"]["war"]["drop"], 1);
    // The orders are the ones written for this place and this Kaiju.
    let file: Value = serde_json::from_str(&std::fs::read_to_string(repo_root().join("content/mission-briefs.json")).expect("read")).expect("json");
    let (brief, place, kaiju) = (&m["recon"]["brief"], &file["sectors"][&to[0]], m["view"]["kaiju"]["id"].as_str().expect("kaiju"));
    assert_eq!((&brief["code"], &brief["sector_name"], &brief["sector_modifier"]), (&place["code"], &place["display_name"], &place["modifier_tag"]));
    assert_eq!(brief["flavor_text"], file["dispatches"][&to[0]][kaiju]);
    assert!(brief["flavor_text"].as_str().is_some_and(|t| !t.is_empty()));
}

#[tokio::test]
async fn a_split_vote_runs_out_the_clock_or_the_host_closes_it() {
    for force in [true, false] {
        let s = start(|c| c.pick_ms = None).await;
        let (mut tv, mut a, mut b) = war_room(&s).await;
        if !force {
            s.tweak("campaign", |c| c["timers"]["vote_ms"] = json!(500)).await;
        }
        let m = wait(&mut tv, |m| m["timer"]["voting"] == true).await;
        let to = breaches(&m);
        send(&mut a, json!({"type": "sector_vote", "sector": to[0]})).await;
        send(&mut b, json!({"type": "sector_vote", "sector": to[1]})).await;
        if force {
            wait(&mut tv, |m| !m["view"]["war"]["pilots"][1]["vote"].is_null()).await;
            send(&mut a, json!({"type": "force_advance"})).await;
        }
        let m = wait(&mut tv, |m| has_event(m, "deployment_locked")).await;
        assert_eq!(m["view"]["war"]["tied"].as_array().map(Vec::len), Some(2));
        assert!(m["timer"]["total_ms"].as_u64().expect("ms") == 450, "a tie adds its flicker to the launch");
        wait(&mut tv, |m| m["view"]["phase"] == "recon_hold").await;
    }
}

// ------------------------------------------------------------------ the helicopter, voices, the studio

#[tokio::test]
async fn nobody_drops_until_every_pilot_is_go_or_the_host_forces_it() {
    let s = start(|c| c.turn_ms = None).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.dropping(&room).await;
    send(&mut a, json!({"type": "confirm_drop_ready"})).await;
    let m = wait(&mut tv, |m| has_event(m, "drop_ready")).await;
    assert_eq!((m["view"]["phase"].as_str(), &m["recon"]["drop_ready"]), (Some("recon_hold"), &json!([true, false])));
    // The host cannot force a drop onto a stage that is still loading.
    send(&mut a, json!({"type": "force_advance"})).await;
    assert!(tokio::time::timeout(Duration::from_millis(300), wait(&mut tv, |m| m["view"]["phase"] == "battle_intro")).await.is_err());
    send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
    let m = wait(&mut tv, |m| m["timer"]["holding"] == false).await;
    assert!(m["timer"]["remaining_ms"].is_null(), "no clock runs up there");
    // Saying it twice changes nothing, and one pilot is not a crew.
    send(&mut a, json!({"type": "confirm_drop_ready"})).await;
    assert!(tokio::time::timeout(Duration::from_millis(400), wait(&mut tv, |m| m["view"]["phase"] == "battle_intro")).await.is_err());
    send(&mut b, json!({"type": "force_advance"})).await;
    assert!(wait(&mut b, |m| m["type"] == "error").await["message"].as_str().expect("msg").contains("host"));
    send(&mut a, json!({"type": "force_advance"})).await;
    let m = wait(&mut tv, |m| has_event(m, "drop_initiated")).await;
    assert_eq!(m["view"]["phase"], "battle_intro");
    wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
}

#[tokio::test]
async fn a_station_has_a_voice_until_its_pilot_picks_another() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let file: Value = serde_json::from_str(&std::fs::read_to_string(repo_root().join("assets/voice/pilot-lines.json")).expect("read")).expect("json");
    for station in ["aegis", "blade_arm"] {
        send(&mut a, json!({"type": "claim_station", "station": station})).await;
        let m = wait(&mut tv, |m| m["view"]["pilots"][0]["station"] == station).await;
        assert_eq!(m["view"]["pilots"][0]["voice_gender"], file["roles"][station]["default_gender"]);
    }
    send(&mut a, json!({"type": "select_voice_gender", "gender": "male"})).await;
    let m = wait(&mut tv, |m| has_event(m, "voice_changed")).await;
    assert_eq!(m["view"]["pilots"][0]["voice_gender"], "male");
}

#[tokio::test]
async fn the_studio_saves_only_when_it_was_switched_on() {
    let clip = json!({"modelId": "volt_shrike", "clipName": "idle", "duration": 1.0, "keyframes": [{"time": 0.0, "bones": {"Head": {"rotQuat": [0.0, 0.0, 0.0, 1.0]}}}]});
    for on in [false, true] {
        let s = start(|c| c.studio = on).await;
        let url = s.url("/api/studio/animations/volt_shrike/idle");
        let r = s.http.post(&url).json(&clip).send().await.expect("post");
        assert_eq!(r.status().is_success(), on, "{}", r.status());
        let got = s.http.get(&url).send().await.expect("get");
        assert_eq!(got.status().is_success(), on);
        if on {
            assert_eq!(got.json::<Value>().await.expect("json")["modelId"], "volt_shrike");
            let bad = s.http.post(s.url("/api/studio/animations/volt_shrike/..%2F..%2Fx")).json(&clip).send().await.expect("post");
            assert!(!bad.status().is_success(), "a name is not a path");
            let far = s.http.post(&url).header("origin", "http://elsewhere.example").json(&clip).send().await.expect("post");
            assert!(!far.status().is_success(), "another site cannot write");
        }
    }
}
