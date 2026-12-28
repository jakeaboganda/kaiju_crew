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
    for f in ["balance", "cards", "stations", "relics", "kaijus", "cosmetics"] {
        std::fs::copy(repo_root().join(format!("content/{f}.json")), content.join(format!("{f}.json"))).expect("copy content");
    }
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
        seed: None,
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
    /// Two pilots on Blade Arm + Aegis, run started. Returns (tv, p0, p1, tokens).
    async fn crew(&self, room: &str) -> (Ws, Ws, Ws, [String; 2]) {
        let mut tv = self.tv(room).await;
        let (mut a, ta) = self.pilot(room, "ACE").await;
        let (mut b, tb) = self.pilot(room, "BEE").await;
        send(&mut a, json!({"type": "claim_station", "station": "blade_arm"})).await;
        send(&mut b, json!({"type": "claim_station", "station": "aegis"})).await;
        wait(&mut tv, |m| m["view"]["pilots"][1]["station"] == "aegis").await;
        send(&mut a, json!({"type": "start_run"})).await;
        wait(&mut tv, |m| m["view"]["phase"] == "combat_turn").await;
        wait(&mut a, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
        wait(&mut b, |m| m["view"]["shared"]["phase"] == "combat_turn").await;
        (tv, a, b, [ta, tb])
    }
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string().into())).await.expect("ws send");
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("timed out waiting for a frame").expect("socket closed").expect("ws error");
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
    assert_eq!(cat["cards"]["cards"].as_array().expect("cards").len(), 67);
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
    send(&mut b, json!({"type": "start_run"})).await;
    let m = wait(&mut tv, |m| has_event(m, "run_started")).await;
    assert_eq!(m["view"]["phase"], "combat_turn");
    assert_eq!(m["view"]["kaiju"]["id"], "razormaw");
}

#[tokio::test]
async fn appearance_updates_broadcast_live() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let mut tv = s.tv(&room).await;
    let (mut a, _) = s.pilot(&room, "ACE").await;
    let (mut b, _) = s.pilot(&room, "BEE").await;
    send(&mut a, json!({"type": "update_appearance", "patch": {"chassis_id": "jaeger_mech", "glow": "molten_red", "name": "IRON SAINT"}})).await;
    for ws in [&mut tv, &mut b] {
        let m = wait(ws, |m| has_event(m, "appearance_updated")).await;
        let ev = m["events"].as_array().expect("events").iter().find(|e| e["type"] == "appearance_updated").expect("event").clone();
        assert_eq!(ev["pilot"], 0);
        assert_eq!(ev["appearance"]["chassis_id"], "jaeger_mech");
        assert_eq!(ev["appearance"]["color_palette"]["glow"], "molten_red");
        assert_eq!(ev["appearance"]["name"], "IRON SAINT");
    }
    // Both pilots can edit without locking each other out; a bad id is rejected atomically.
    send(&mut b, json!({"type": "update_appearance", "patch": {"head_crest": "cyclops_visor"}})).await;
    let m = wait(&mut tv, |m| has_event(m, "appearance_updated")).await;
    assert_eq!(m["view"]["appearance"]["head_crest"], "cyclops_visor");
    assert_eq!(m["view"]["appearance"]["chassis_id"], "jaeger_mech");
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
    assert_eq!(m["view"]["appearance"]["chassis_id"], "mecha_kaiju");
    assert_eq!(m["view"]["appearance"]["color_palette"]["finish"], "metallic");
}

#[tokio::test]
async fn simultaneous_card_play_resolves_in_arrival_order() {
    let s = start(|_| {}).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    let hand = |m: &Value| -> Vec<Value> { m["view"]["hand"].as_array().expect("hand").iter().filter(|c| c["playable"] == true).cloned().collect() };
    send(&mut a, json!({"type": "ping"})).await;
    send(&mut a, json!({"type": "end_turn_ready"})).await; // forces a fresh frame for A
    let ma = wait(&mut a, |m| m["type"] == "update" && m["view"]["ready"] == true).await;
    let mb = {
        send(&mut b, json!({"type": "pause_timer"})).await;
        wait(&mut b, |m| m["type"] == "update" && m["timer"]["paused"] == true).await
    };
    let (ca, cb) = (hand(&ma), hand(&mb));
    assert!(ca.len() >= 2 && cb.len() >= 2, "both pilots hold playable cards");
    // Fire two cards from each phone at the same instant.
    let play = |c: &Value| json!({"type": "play_card", "card_instance_id": c["instance"], "target_part_id": 0});
    let (r1, r2) = tokio::join!(
        async {
            send(&mut a, play(&ca[0])).await;
            send(&mut a, play(&ca[1])).await;
        },
        async {
            send(&mut b, play(&cb[0])).await;
            send(&mut b, play(&cb[1])).await;
        }
    );
    let _ = (r1, r2);
    let mut played: Vec<(u64, u64)> = Vec::new();
    let mut last_seq = 0;
    while played.len() < 4 {
        let m = recv(&mut tv).await;
        let seq = m["seq"].as_u64().expect("seq");
        assert!(seq > last_seq, "frames arrive in strictly increasing order");
        last_seq = seq;
        for e in m["events"].as_array().expect("events") {
            if e["type"] == "card_played" {
                assert!(e["cue"]["vfx"].is_string(), "card plays carry a cinematic cue");
                played.push((e["pilot"].as_u64().expect("pilot"), e["instance"].as_u64().expect("inst")));
            }
        }
    }
    // Every card resolved exactly once and each pilot's own cards kept their order.
    for (pilot, cards) in [(0u64, &ca), (1u64, &cb)] {
        let mine: Vec<u64> = played.iter().filter(|p| p.0 == pilot).map(|p| p.1).collect();
        assert_eq!(mine, vec![cards[0]["instance"].as_u64().expect("i"), cards[1]["instance"].as_u64().expect("i")]);
    }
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
    // Nobody readies up: the clock alone must resolve the turn.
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

#[tokio::test]
async fn all_pilots_ready_resolves_early() {
    let s = start(|_| {}).await; // 60s turn timer: only Ready can end the turn
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "end_turn_ready"})).await;
    let m = wait(&mut tv, |m| has_event(m, "pilot_ready")).await;
    assert_eq!(m["view"]["phase"], "combat_turn", "one Ready is not enough");
    send(&mut b, json!({"type": "end_turn_ready"})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert_eq!(m["view"]["phase"], "turn_climax");
    let m = wait(&mut tv, |m| has_event(m, "turn_started")).await;
    assert_eq!(m["view"]["wave_turn"], 2);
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
    bal["scaling"]["2"]["starting_hull"] = json!(99);
    std::fs::write(&path, bal.to_string()).expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 200);
    assert_eq!(res.json::<Value>().await.expect("json")["cards"], 67);

    let room = s.create_room().await;
    let (mut tv, mut a, _b, _) = s.crew(&room).await;
    send(&mut a, json!({"type": "ping"})).await;
    send(&mut tv, json!({"type": "pause_timer"})).await;
    let m = wait(&mut tv, |m| m["timer"]["paused"] == true).await;
    assert_eq!(m["view"]["max_hull"], 99, "new rooms use the reloaded balance");

    // Broken content is rejected and the previous registry stays live.
    std::fs::write(&path, "{ not json").expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 400);
    let cat: Value = s.http.get(s.url("/api/content")).send().await.expect("get").json().await.expect("json");
    assert_eq!(cat["balance"]["scaling"]["2"]["starting_hull"], 99);
    // A cross-reference error (unknown card in a starter deck) is also rejected.
    std::fs::write(&path, bal.to_string()).expect("write");
    let stations = s.dir.join("content/stations.json");
    let st = std::fs::read_to_string(&stations).expect("read");
    std::fs::write(&stations, st.replacen("plasma_slash", "plasma_slosh", 1)).expect("write");
    let res = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert_eq!(res.status(), 400);
    assert!(res.json::<Value>().await.expect("json")["error"].as_str().expect("err").contains("plasma_slosh"));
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
    // One-hull crew: the first enemy strike ends the run.
    let path = s.dir.join("content/balance.json");
    let mut bal: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    bal["scaling"]["2"]["starting_hull"] = json!(1);
    std::fs::write(&path, bal.to_string()).expect("write");
    assert_eq!(s.http.post(s.url("/dev/reload-content")).send().await.expect("post").status(), 200);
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
    let path = s.dir.join("content/balance.json");
    let mut bal: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    let t = &mut bal["timers"];
    t["climax_base_ms"] = json!(200);
    t["climax_per_beat_ms"] = json!(100);
    t["climax_min_ms"] = json!(250);
    t["climax_max_ms"] = json!(600);
    t["climax_ack_fallback_ms"] = json!(1500);
    std::fs::write(&path, bal.to_string()).expect("write");
    let r = s.http.post(s.url("/dev/reload-content")).send().await.expect("post");
    assert!(r.status().is_success());
}

#[tokio::test]
async fn climax_length_scales_with_beats_and_waits_for_the_tv_ack() {
    let s = start(|c| c.climax_ms = None).await;
    fast_climax(&s).await;
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;

    // Turn 1: nobody plays. The only beat is the Kaiju's counter-strike.
    send(&mut a, json!({"type": "end_turn_ready"})).await;
    send(&mut b, json!({"type": "end_turn_ready"})).await;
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

    // Turn 2: one pilot hits a part, which adds a strike beat.
    let va = wait(&mut a, |m| m["view"]["shared"]["wave_turn"] == 2 && m["view"]["hand"].as_array().is_some_and(|h| !h.is_empty())).await;
    let card = va["view"]["hand"].as_array().expect("hand").iter().find(|c| c["playable"] == true && c["card_type"] == "attack" && c["target"] == "part").expect("an attack in hand").clone();
    send(&mut a, json!({"type": "play_card", "card_instance_id": card["instance"], "target_part_id": 0})).await;
    wait(&mut tv, |m| has_event(m, "damage_dealt")).await;
    send(&mut a, json!({"type": "end_turn_ready"})).await;
    send(&mut b, json!({"type": "end_turn_ready"})).await;
    let m = wait(&mut tv, |m| has_event(m, "turn_resolving")).await;
    assert_eq!(m["timer"]["climax"]["beats"], 2, "part strike + counter-strike");
    assert_eq!(m["timer"]["climax"]["budget_ms"], 400);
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
    let (tv, mut a, mut b, _) = s.crew(&room).await;
    drop(tv);
    tokio::time::sleep(Duration::from_millis(150)).await;
    send(&mut a, json!({"type": "end_turn_ready"})).await;
    send(&mut b, json!({"type": "end_turn_ready"})).await;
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
    let path = s.dir.join("content/balance.json");
    let mut bal: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    bal["timers"]["turn_ms"] = json!(5000);
    bal["timers"]["wave_ready_fallback_ms"] = json!(1200);
    std::fs::write(&path, bal.to_string()).expect("write");
    assert!(s.http.post(s.url("/dev/reload-content")).send().await.expect("post").status().is_success());
    let room = s.create_room().await;
    let (mut tv, mut a, mut b, _) = s.crew(&room).await;

    // The clock is frozen at the full turn while the TV loads the wave.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut tv2 = s.tv(&room).await;
    let snap = recv(&mut tv2).await;
    assert_eq!(snap["timer"]["holding"], true);
    assert_eq!(snap["timer"]["remaining_ms"], 5000);
    // A pilot cannot release it, nor can an ack for another wave.
    send(&mut a, json!({"type": "wave_ready", "wave": 0})).await;
    assert_eq!(wait(&mut a, |m| m["type"] == "error").await["message"], "only the TV can do that");
    send(&mut tv, json!({"type": "wave_ready", "wave": 2})).await;
    send(&mut tv, json!({"type": "wave_ready", "wave": 0})).await;
    let m = wait(&mut tv, |m| m["timer"]["holding"] == false).await;
    let left = m["timer"]["remaining_ms"].as_u64().expect("remaining");
    assert!(left > 4500 && left <= 5000, "the full turn starts at the ack ({left})");

    // Hover pings are relayed to TVs as-is and never to pilots.
    send(&mut a, json!({"type": "target_hover", "part_id": 1})).await;
    let h = wait(&mut tv, |m| m["type"] == "hover").await;
    assert_eq!((h["pilot_id"].as_u64(), h["part_id"].as_u64()), (Some(0), Some(1)));
    send(&mut a, json!({"type": "target_hover", "part_id": null})).await;
    assert!(wait(&mut tv, |m| m["type"] == "hover").await["part_id"].is_null());
    send(&mut tv, json!({"type": "target_hover", "part_id": 0})).await;
    assert_eq!(wait(&mut tv, |m| m["type"] == "error").await["message"], "only pilots can do that");
    send(&mut b, json!({"type": "end_turn_ready"})).await;
    let m = wait(&mut b, |m| m["type"] != "update" || m["view"]["shared"]["pilots"][1]["ready"] == true).await;
    assert_eq!(m["type"], "update", "no relay frame reached a pilot");
}

#[tokio::test]
async fn held_turn_starts_on_its_own_when_the_tv_never_acks() {
    let s = start(|c| c.turn_ms = None).await;
    let path = s.dir.join("content/balance.json");
    let mut bal: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
    bal["timers"]["turn_ms"] = json!(5000);
    bal["timers"]["wave_ready_fallback_ms"] = json!(600);
    std::fs::write(&path, bal.to_string()).expect("write");
    assert!(s.http.post(s.url("/dev/reload-content")).send().await.expect("post").status().is_success());
    let room = s.create_room().await;
    let (mut tv, _a, _b, _) = s.crew(&room).await;
    let t0 = std::time::Instant::now();
    let m = wait(&mut tv, |m| m["timer"]["holding"] == false).await;
    assert!(t0.elapsed() >= Duration::from_millis(400), "held until the fallback ({:?})", t0.elapsed());
    assert!(m["timer"]["remaining_ms"].as_u64().expect("remaining") > 4500);
}
