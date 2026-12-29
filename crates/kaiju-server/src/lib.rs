//! KAIJU CREW authoritative LAN server.
//!
//! One process serves the built web client (`/tv`, `/play`, `/assets/models/*`), the JSON API
//! (`/api/*`, `/dev/reload-content`) and the game WebSocket (`/ws`). All rules live in
//! `kaiju-engine`; this crate only owns rooms, sessions, wall-clock pacing and persistence.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use kaiju_engine::view::{pilot_view, tv_view};
use kaiju_engine::engine::special_ready;
use kaiju_engine::{anyone_can_act, apply_command, can_reload, AppearancePatch, BucketKind, Command, ContentRegistry, ContentSources, EventKind, GameState, Phase, TitanAppearance};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{broadcast, Notify};
use tokio::time::Instant;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

// ------------------------------------------------------------------ config

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub content_dir: PathBuf,
    pub manifest_path: PathBuf,
    pub web_dir: PathBuf,
    pub presets_dir: PathBuf,
    pub replays_dir: PathBuf,
    /// Dev / test overrides for the timers in `content/`.
    pub turn_ms: Option<u64>,
    pub climax_ms: Option<u64>,
    /// Overrides the hangar timers (card draft, relic vote).
    pub pick_ms: Option<u64>,
    pub briefing_ms: Option<u64>,
    /// Fixed RNG seed for every room (reproducible runs for demos / debugging). Random when unset.
    pub seed: Option<u64>,
}

impl ServerConfig {
    /// Conventional layout relative to the repository root.
    pub fn for_root(root: impl AsRef<Path>) -> Self {
        let root = root.as_ref();
        Self {
            content_dir: root.join("content"),
            manifest_path: root.join("assets").join("sculta-manifest.json"),
            web_dir: root.join("web").join("dist"),
            presets_dir: root.join("presets"),
            replays_dir: root.join("replays"),
            turn_ms: None,
            climax_ms: None,
            pick_ms: None,
            briefing_ms: None,
            seed: None,
        }
    }
}

// ------------------------------------------------------------------ state

struct Session {
    token: String,
    connections: usize,
    /// Thumb on FIRE CHEST CANNON.
    holding: bool,
}

struct RoomInner {
    state: GameState,
    /// Index == pilot id (kept in step with the engine when a pilot leaves the lobby).
    sessions: Vec<Session>,
    log: Vec<Command>,
    deadline: Option<Instant>,
    total_ms: u64,
    paused: Option<Duration>,
    seq: u64,
    replay_saved: bool,
    /// Connected TV sockets: with one present the Turn Climax waits for its `climax_complete`.
    tvs: usize,
    /// What has happened this combat turn, for sizing the Turn Climax.
    beats: TurnBeats,
    /// `(beats, budget_ms)` of the Turn Climax in progress.
    climax: Option<(u32, u64)>,
    /// The first turn of a wave is held (clock frozen at this many ms) until the TV reports the
    /// wave's models loaded and compiled with `wave_ready`, or the fallback deadline passes.
    hold: Option<u64>,
    /// Everything is clear: the "ALL CLEAR!" flash is up and the clock is frozen at this value.
    snap: Option<Duration>,
    /// Teaching callout on screen; the clock waits at the given value until `deadline`.
    jit: Option<(usize, Duration)>,
    /// Callouts waiting for a moment when they can be shown: (index, pilot it is about).
    jit_queue: VecDeque<(usize, Option<u8>)>,
    /// Callouts this room has already had (a rematch does not repeat them).
    jit_seen: HashSet<String>,
    /// When the held Chest Cannon goes off.
    cannon_at: Option<Instant>,
    /// How long each briefing slide stays up, while the briefing runs.
    slides: Vec<u64>,
}

/// The coalesced beats the TV stages at the Turn Climax: one strike per part hit, each part break,
/// the Kaiju's counter-strike, the Chest Cannon and the kill.
#[derive(Default)]
struct TurnBeats {
    hit: HashSet<u32>,
    breaks: u32,
    cannon: bool,
    counter: bool,
    kill: bool,
}

impl TurnBeats {
    fn note(&mut self, e: &EventKind) {
        match e {
            EventKind::TurnStarted { .. } => *self = Self::default(),
            EventKind::CardPlayed { fills, .. } | EventKind::SlotsFilled { fills, .. } => self.hit.extend(fills.iter().filter(|f| f.kind != BucketKind::Danger).map(|f| f.bucket)),
            EventKind::PartBroken { .. } => self.breaks += 1,
            // The cannon shot replaces the strikes of that turn.
            EventKind::CoreShattered { .. } => self.hit.clear(),
            EventKind::ChestCannonFired => self.cannon = true,
            EventKind::EnemyAttack { .. } | EventKind::DangerBlocked { .. } => self.counter = true,
            EventKind::CoreDestroyed { .. } => self.kill = true,
            _ => {}
        }
    }
    fn count(&self) -> u32 {
        self.hit.len() as u32 + self.breaks + u32::from(self.cannon) + u32::from(self.counter) + 2 * u32::from(self.kill)
    }
}

/// One "just in time" lesson (`content/callouts.json`).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Callout {
    id: String,
    title: String,
    subtitle: String,
    voice_key: String,
    spotlight_target: String,
    pause_ms: u64,
}

/// Everything that is not a rule: what is taught, and how long the Commander takes to say it.
struct Script {
    callouts: Vec<Callout>,
    /// Voice line id -> milliseconds, from the recorded clips. Empty when nothing is recorded.
    voice: HashMap<String, u64>,
}

/// Radio clicks around a voice line, plus the hand-over from a line it had to interrupt.
const RADIO_MS: u64 = 500;
const BRIEFING_LINES: [&str; 3] = ["briefing_1", "briefing_2", "briefing_3"];

impl Script {
    /// At least `min_ms`, and always `read_ms` of quiet after the voice line has ended.
    fn beat(&self, line: &str, min_ms: u64, read_ms: u64) -> u64 {
        self.voice.get(line).map_or(min_ms, |ms| min_ms.max(ms + RADIO_MS + read_ms))
    }
}

const CALLOUT_IDS: [&str; 5] = ["first_special_ready", "first_deck_empty", "wave3_ordered_locks", "wave4_dual_dangers", "wave5_apex_combined"];

pub struct Room {
    code: String,
    inner: Mutex<RoomInner>,
    /// (sequence number, events) — the number is fixed at publish time so frames stay ordered.
    tx: broadcast::Sender<Arc<(u64, Vec<Value>)>>,
    wake: Notify,
    /// Ephemeral frames relayed to TVs only (target-hover pings). Never replayed.
    side: broadcast::Sender<Arc<str>>,
}

struct Shared {
    cfg: ServerConfig,
    content: Arc<RwLock<ContentRegistry>>,
    /// Raw JSON catalog handed to clients (`/api/content`).
    catalog: RwLock<Arc<Value>>,
    script: RwLock<Script>,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
}

#[derive(Clone)]
pub struct AppState(Arc<Shared>);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn load_content(cfg: &ServerConfig) -> Result<(ContentRegistry, Value, Script), String> {
    let read = |p: PathBuf| std::fs::read_to_string(&p).map_err(|e| format!("{}: {e}", p.display()));
    let d = &cfg.content_dir;
    let src = ContentSources {
        balance: read(d.join("balance.json"))?,
        cards: read(d.join("cards.json"))?,
        stations: read(d.join("stations.json"))?,
        relics: read(d.join("relics.json"))?,
        waves: read(d.join("waves.json"))?,
        cosmetics: read(d.join("cosmetics.json"))?,
        manifest: read(cfg.manifest_path.clone())?,
    };
    let registry = ContentRegistry::from_sources(&src).map_err(|e| e.to_string())?;
    let v = |s: &str| serde_json::from_str::<Value>(s).map_err(|e| e.to_string());
    let catalog = json!({
        "balance": v(&src.balance)?, "cards": v(&src.cards)?, "stations": v(&src.stations)?,
        "relics": v(&src.relics)?, "waves": v(&src.waves)?["waves"], "cosmetics": v(&src.cosmetics)?,
        "manifest": v(&src.manifest)?,
    });
    #[derive(Deserialize)]
    struct File {
        callouts: Vec<Callout>,
    }
    let callouts = serde_json::from_str::<File>(&read(d.join("callouts.json"))?).map_err(|e| format!("callouts.json: {e}"))?.callouts;
    if let Some(id) = CALLOUT_IDS.iter().find(|id| !callouts.iter().any(|c| c.id == **id)) {
        return Err(format!("callouts.json: `{id}` is missing"));
    }
    // Lengths of the recorded lines; without recordings the minimum times apply.
    let voice = std::fs::read_to_string(cfg.web_dir.join("assets/voice/commander/voice-manifest.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| Some(v["clips"].as_object()?.iter().filter_map(|(id, c)| Some((id.clone(), (c["durationSec"].as_f64()? * 1000.0) as u64))).collect()))
        .unwrap_or_default();
    Ok((registry, catalog, Script { callouts, voice }))
}

impl AppState {
    pub fn new(cfg: ServerConfig) -> Result<Self, String> {
        let (registry, catalog, script) = load_content(&cfg)?;
        Ok(Self(Arc::new(Shared { cfg, content: Arc::new(RwLock::new(registry)), catalog: RwLock::new(Arc::new(catalog)), script: RwLock::new(script), rooms: Mutex::new(HashMap::new()) })))
    }

    pub fn content(&self) -> Arc<RwLock<ContentRegistry>> {
        self.0.content.clone()
    }

    fn room(&self, code: &str) -> Option<Arc<Room>> {
        lock(&self.0.rooms).get(&code.to_ascii_uppercase()).cloned()
    }

    fn create_room(&self) -> Arc<Room> {
        const ALPHABET: &[u8] = b"BCDFGHJKLMNPQRSTVWXZ";
        let mut rooms = lock(&self.0.rooms);
        let (code, seed) = loop {
            let id = uuid::Uuid::new_v4();
            let b = id.as_bytes();
            let code: String = b[..4].iter().map(|x| ALPHABET[*x as usize % ALPHABET.len()] as char).collect();
            if !rooms.contains_key(&code) {
                let mut s = [0u8; 8];
                s.copy_from_slice(&b[8..16]);
                break (code, self.0.cfg.seed.unwrap_or(u64::from_le_bytes(s)));
            }
        };
        let state = {
            let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
            GameState::new(seed, &c)
        };
        let (tx, _) = broadcast::channel(256);
        let room = Arc::new(Room {
            code: code.clone(),
            inner: Mutex::new(RoomInner { state, sessions: Vec::new(), log: Vec::new(), deadline: None, total_ms: 0, paused: None, seq: 0, replay_saved: false, tvs: 0, beats: TurnBeats::default(), climax: None, hold: None, snap: None, jit: None, jit_queue: VecDeque::new(), jit_seen: HashSet::new(), cannon_at: None, slides: Vec::new() }),
            tx,
            side: broadcast::channel(64).0,
            wake: Notify::new(),
        });
        rooms.insert(code, room.clone());
        tokio::spawn(timer_task(self.clone(), room.clone()));
        room
    }

    // -------------------------------------------------------------- rules plumbing

    fn arm_timer(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        let t = &c.balance.timers;
        let cfg = &self.0.cfg;
        inner.climax = None;
        inner.hold = None;
        inner.snap = None;
        inner.jit = None;
        inner.cannon_at = None;
        inner.slides.clear();
        let mut wait = None;
        let ms = match inner.state.phase {
            Phase::Briefing => {
                let script = self.0.script.read().unwrap_or_else(|e| e.into_inner());
                inner.slides = BRIEFING_LINES.iter().map(|l| cfg.briefing_ms.map_or_else(|| script.beat(l, t.briefing_slide_ms, t.briefing_read_ms), |ms| ms / 3)).collect();
                Some(inner.slides.iter().sum())
            }
            Phase::CombatTurn => {
                let ms = cfg.turn_ms.unwrap_or(c.waves[inner.state.wave].turn_ms);
                // A wave's first turn does not start counting until the TV has the wave on screen.
                // A `turn_ms` override pins the clock, like `climax_ms` does for the climax.
                if cfg.turn_ms.is_none() && inner.tvs > 0 && inner.state.wave_turn <= 1 {
                    inner.hold = Some(ms);
                    wait = Some(t.wave_ready_fallback_ms);
                }
                Some(ms)
            }
            Phase::TurnClimax => {
                // The climax is as long as it has beats to stage. With a TV connected the server
                // waits for its `climax_complete` (up to the fallback); without one it just runs
                // the budget. A `climax_ms` override pins both.
                let beats = inner.beats.count();
                let budget = cfg.climax_ms.unwrap_or_else(|| (t.climax_base_ms + t.climax_per_beat_ms * u64::from(beats)).clamp(t.climax_min_ms, t.climax_max_ms));
                inner.climax = Some((beats, budget));
                if cfg.climax_ms.is_none() && inner.tvs > 0 {
                    wait = Some(t.climax_ack_fallback_ms.max(budget));
                }
                Some(budget)
            }
            Phase::ChestCannon => {
                // Everybody presses again: a thumb left over from an earlier shot does not count.
                for s in &mut inner.sessions {
                    s.holding = false;
                }
                Some(t.cannon_failsafe_ms)
            }
            // The hangar clock starts when the doors open, not while the Kaiju is still falling.
            Phase::WaveOutro => Some(t.wave_outro_ms),
            Phase::CardDraft => Some(cfg.pick_ms.unwrap_or(t.draft_ms)),
            Phase::RelicVote => Some(cfg.pick_ms.unwrap_or(t.relic_vote_ms)),
            Phase::Lobby | Phase::Victory | Phase::Defeat => None,
        };
        inner.paused = None;
        inner.total_ms = ms.unwrap_or(0);
        inner.deadline = wait.or(ms).map(|m| Instant::now() + Duration::from_millis(m));
    }

    /// Apply one command and broadcast the resulting events.
    fn apply(&self, room: &Room, inner: &mut RoomInner, cmd: Command) -> Result<(), String> {
        let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
        let events = apply_command(&mut inner.state, &c, cmd.clone()).map_err(|e| e.to_string())?;
        if matches!(cmd, Command::Rematch) {
            // A replay is one run: the log starts over from the crew as it stands.
            inner.log.clear();
            inner.replay_saved = false;
        }
        inner.log.push(cmd);
        for e in &events {
            inner.beats.note(&e.kind);
        }
        if events.iter().any(|e| matches!(e.kind, EventKind::PhaseChanged { .. })) {
            self.arm_timer(inner, &c);
        }
        for e in &events {
            match e.kind {
                EventKind::ClockExtended { ms } if inner.state.phase == Phase::CombatTurn => {
                    let ms = Duration::from_millis(ms.into());
                    if let Some(h) = &mut inner.hold {
                        *h += ms.as_millis() as u64;
                    } else if let Some((_, left)) = &mut inner.jit {
                        *left += ms;
                    } else if let Some(p) = &mut inner.paused {
                        *p += ms;
                    } else if let Some(d) = &mut inner.deadline {
                        *d += ms;
                    }
                }
                EventKind::SpecialReady { pilot } => self.lesson(inner, "first_special_ready", Some(pilot)),
                EventKind::DeckEmpty { pilot } => self.lesson(inner, "first_deck_empty", Some(pilot)),
                EventKind::WaveStarted { wave: 2 } => self.lesson(inner, "wave3_ordered_locks", None),
                EventKind::Phase2Triggered if inner.state.wave == 3 => self.lesson(inner, "wave4_dual_dangers", None),
                EventKind::WaveStarted { wave: 4 } => self.lesson(inner, "wave5_apex_combined", None),
                _ => {}
            }
        }
        if inner.state.phase == Phase::CombatTurn {
            let now = Instant::now();
            if inner.snap.is_none() && inner.state.all_clear() {
                // Nothing left to do: flash and go, whatever the clock says.
                inner.snap = Some(Self::remaining(inner).unwrap_or_default());
                inner.hold = None;
                inner.jit = None;
                inner.paused = None;
                inner.deadline = Some(now + Duration::from_millis(c.balance.timers.all_clear_ms));
            } else if inner.snap.is_none() && inner.hold.is_none() && inner.jit.is_none() && inner.paused.is_none() && !anyone_can_act(&inner.state, &c) {
                let soon = now + Duration::from_millis(c.balance.timers.stranded_ms);
                inner.deadline = inner.deadline.map(|d| d.min(soon));
            }
        }
        if inner.state.is_over() && !inner.replay_saved {
            inner.replay_saved = true;
            self.save_replay(room, inner);
        }
        self.check_cannon(inner, &c);
        let mut out: Vec<Value> = events.iter().filter_map(|e| serde_json::to_value(e).ok()).collect();
        out.extend(self.next_lesson(inner, &c));
        self.publish(room, inner, out);
        Ok(())
    }

    // ---- just-in-time teaching

    /// Queue a lesson unless this room has had it. The TV is the only teacher: no TV, no lesson.
    fn lesson(&self, inner: &mut RoomInner, id: &str, pilot: Option<u8>) {
        if inner.tvs == 0 || inner.jit_seen.contains(id) || (id == "first_deck_empty" && !pilot.is_some_and(|p| can_reload(&inner.state, p.into()))) {
            return;
        }
        let script = self.0.script.read().unwrap_or_else(|e| e.into_inner());
        let list = &script.callouts;
        if let Some(i) = list.iter().position(|c| c.id == id) {
            inner.jit_seen.insert(id.to_string());
            inner.jit_queue.push_back((i, pilot));
        }
    }

    /// If the turn clock is running, stop it for the next queued lesson and return its event.
    fn next_lesson(&self, inner: &mut RoomInner, content: &ContentRegistry) -> Option<Value> {
        if inner.state.phase != Phase::CombatTurn || inner.hold.is_some() || inner.snap.is_some() || inner.jit.is_some() || inner.paused.is_some() {
            return None;
        }
        let script = self.0.script.read().unwrap_or_else(|e| e.into_inner());
        let list = &script.callouts;
        while let Some((i, pilot)) = inner.jit_queue.pop_front() {
            let c = list.get(i)?;
            // It may have waited out a climax: only teach what is still true.
            let s = &inner.state;
            let valid = match c.id.as_str() {
                "first_special_ready" => pilot.is_some_and(|p| special_ready(s, content, p.into())),
                "first_deck_empty" => pilot.is_some_and(|p| can_reload(s, p.into())),
                _ => true,
            };
            if !valid {
                inner.jit_seen.remove(&c.id);
                continue;
            }
            let left = Self::remaining(inner).unwrap_or_default();
            inner.jit = Some((i, left));
            let pause = script.beat(&c.voice_key, c.pause_ms, content.balance.timers.callout_read_ms);
            inner.deadline = Some(Instant::now() + Duration::from_millis(pause));
            let mut v = serde_json::to_value(c).ok()?;
            v["pause_ms"] = json!(pause);
            v["type"] = json!("jit_callout");
            v["pilot"] = json!(pilot);
            return Some(v);
        }
        None
    }

    // ---- chest cannon

    /// Arm the shot while every connected pilot holds the button, disarm it when one lets go.
    fn check_cannon(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        let mut crew = inner.sessions.iter().filter(|s| s.connections > 0).peekable();
        let all = crew.peek().is_some() && crew.all(|s| s.holding);
        if inner.state.phase != Phase::ChestCannon || !all {
            inner.cannon_at = None;
        } else if inner.cannon_at.is_none() {
            inner.cannon_at = Some(Instant::now() + Duration::from_millis(c.balance.timers.cannon_hold_ms));
        }
    }

    /// Start the held first-turn clock of a wave (TV ack or fallback).
    fn release_hold(&self, room: &Room, inner: &mut RoomInner) {
        if let Some(ms) = inner.hold.take() {
            inner.paused = None;
            inner.deadline = Some(Instant::now() + Duration::from_millis(ms));
            let lesson = self.next_lesson(inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner())).into_iter().collect();
            self.publish(room, inner, lesson);
        }
    }

    fn publish(&self, room: &Room, inner: &mut RoomInner, events: Vec<Value>) {
        inner.seq += 1;
        let _ = room.tx.send(Arc::new((inner.seq, events)));
        room.wake.notify_one();
    }

    fn save_replay(&self, room: &Room, inner: &RoomInner) {
        let dir = &self.0.cfg.replays_dir;
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let replay = json!({
            "room": room.code, "seed": inner.state.seed, "players": inner.state.pilots.len(),
            "victory": inner.state.phase == Phase::Victory, "total_turns": inner.state.total_turns,
            "commands": inner.log,
        });
        let path = dir.join(format!("{stamp}-{}.json", room.code));
        let res = std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&path, serde_json::to_vec_pretty(&replay).unwrap_or_default()));
        match res {
            Ok(()) => tracing::info!(room = %room.code, path = %path.display(), "replay saved"),
            Err(e) => tracing::warn!(room = %room.code, "could not save replay: {e}"),
        }
    }

    /// What the turn clock shows.
    fn remaining(inner: &RoomInner) -> Option<Duration> {
        inner
            .hold
            .map(Duration::from_millis)
            .or(inner.snap)
            .or(inner.jit.map(|j| j.1))
            .or(inner.paused)
            .or_else(|| inner.deadline.map(|d| d.saturating_duration_since(Instant::now())))
    }

    fn timer_json(inner: &RoomInner) -> Value {
        let climax = inner.climax.map(|(beats, budget_ms)| json!({ "beats": beats, "budget_ms": budget_ms }));
        json!({
            "remaining_ms": Self::remaining(inner).map(|d| d.as_millis() as u64), "total_ms": inner.total_ms,
            "paused": inner.paused.is_some(), "holding": inner.hold.is_some(), "snap": inner.snap.is_some(), "teaching": inner.jit.is_some(),
            "climax": climax, "slides": inner.slides,
        })
    }

    /// Full update frame for one client. `None` when a pilot's session no longer exists.
    fn frame(&self, room: &Room, who: &Who, seq: Option<u64>, events: &[Value]) -> Option<String> {
        let inner = lock(&room.inner);
        let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
        let view = match who {
            Who::Tv => serde_json::to_value(tv_view(&inner.state, &c)).ok()?,
            Who::Pilot(token) => {
                let id = inner.sessions.iter().position(|s| &s.token == token)?;
                serde_json::to_value(pilot_view(&inner.state, &c, id as u8)?).ok()?
            }
        };
        let holding: Vec<bool> = inner.sessions.iter().map(|s| s.holding && s.connections > 0).collect();
        let connected: Vec<bool> = inner.sessions.iter().map(|s| s.connections > 0).collect();
        Some(json!({ "type": "update", "room": room.code, "seq": seq.unwrap_or(inner.seq), "events": events, "view": view, "timer": Self::timer_json(&inner), "connected": connected, "cannon": { "pilots": holding, "firing": inner.cannon_at.is_some() } }).to_string())
    }
}

/// Whatever is due next in a room: the held Chest Cannon or the current deadline.
fn on_time(app: &AppState, room: &Room) {
    let mut inner = lock(&room.inner);
    let inner = &mut *inner;
    let now = Instant::now();
    if inner.cannon_at.take_if(|t| *t <= now).is_some() {
        if let Err(e) = app.apply(room, inner, Command::FireChestCannon) {
            tracing::warn!(room = %room.code, "chest cannon failed: {e}");
        }
        return;
    }
    if !inner.deadline.is_some_and(|d| d <= now) {
        return;
    }
    if inner.hold.is_some() {
        tracing::warn!(room = %room.code, "no wave_ready from the TV; starting the turn clock");
        app.release_hold(room, inner);
        return;
    }
    if let Some((_, left)) = inner.jit.take() {
        // Lesson over: the clock carries on where it stopped.
        inner.deadline = Some(now + left);
        let next = app.next_lesson(inner, &app.0.content.read().unwrap_or_else(|e| e.into_inner())).into_iter().collect();
        app.publish(room, inner, next);
        return;
    }
    inner.deadline = None;
    let cmd = match inner.state.phase {
        Phase::Briefing => Command::EndBriefing,
        Phase::CombatTurn => Command::ResolveTurn,
        Phase::TurnClimax | Phase::WaveOutro => Command::AdvanceTurn,
        // Nobody loses a wave they already won.
        Phase::ChestCannon => Command::FireChestCannon,
        Phase::CardDraft | Phase::RelicVote => Command::ForceAdvance,
        _ => return,
    };
    if let Err(e) = app.apply(room, inner, cmd) {
        tracing::warn!(room = %room.code, "timer command failed: {e}");
    }
}

async fn timer_task(app: AppState, room: Arc<Room>) {
    loop {
        let next = {
            let inner = lock(&room.inner);
            [inner.deadline, inner.cannon_at].into_iter().flatten().min()
        };
        match next {
            None => room.wake.notified().await,
            Some(d) => {
                tokio::select! {
                    _ = tokio::time::sleep_until(d) => on_time(&app, &room),
                    _ = room.wake.notified() => {}
                }
            }
        }
    }
}

// ------------------------------------------------------------------ websocket protocol

enum Who {
    Tv,
    Pilot(String),
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMsg {
    ClaimStation { station: String },
    UpdateAppearance { patch: AppearancePatch },
    LoadPreset { id: String },
    /// Lobby toggle.
    SetBriefing { enabled: bool },
    StartRun,
    /// Host (the first connected pilot) only.
    SkipBriefing,
    PlayCard { card_instance_id: u32, target_bucket_id: u32 },
    UseSpecial,
    EmergencyReload,
    /// Thumb on or off the Chest Cannon button.
    CannonHold { holding: bool },
    DraftPick { choice: usize },
    RelicVote { choice: usize },
    Rematch,
    Leave,
    Kick { pilot_id: u8 },
    PauseTimer,
    ResumeTimer,
    ForceAdvance,
    /// TV only: it has finished staging the Turn Climax of combat turn `turn`.
    ClimaxComplete { turn: u32 },
    /// TV only: wave `wave` (0-based) is loaded and on screen; start its first turn's clock.
    WaveReady { wave: usize },
    /// Pilot only, ephemeral: the bucket this pilot is aiming at (relayed to TVs, not stored).
    TargetHover {
        #[serde(default)]
        bucket_id: Option<u32>,
    },
    Ping,
}

#[derive(Debug, Deserialize)]
struct WsQuery {
    room: String,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    token: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

async fn ws_handler(State(app): State<AppState>, Query(q): Query<WsQuery>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| client(app, q, socket))
}

fn err_frame(message: impl Into<String>) -> Message {
    Message::Text(json!({ "type": "error", "message": message.into() }).to_string().into())
}

impl AppState {
    /// Resolve (or create) the pilot session for a connecting phone.
    fn join(&self, room: &Room, q: &WsQuery) -> Result<String, String> {
        let mut inner = lock(&room.inner);
        if let Some(tok) = &q.token {
            if let Some(s) = inner.sessions.iter_mut().find(|s| &s.token == tok) {
                s.connections += 1;
                let token = s.token.clone();
                self.publish(room, &mut inner, Vec::new());
                return Ok(token);
            }
        }
        if inner.state.phase != Phase::Lobby {
            return Err("run already in progress — rejoin from the phone that was playing".into());
        }
        let name = q.name.clone().unwrap_or_default();
        let name: String = name.trim().chars().filter(|c| !c.is_control()).take(14).collect();
        let name = if name.is_empty() { format!("PILOT-{}", inner.sessions.len() + 1) } else { name };
        let token = uuid::Uuid::new_v4().simple().to_string();
        // Register the session first so the broadcast triggered by AddPilot already sees it.
        inner.sessions.push(Session { token: token.clone(), connections: 1, holding: false });
        if let Err(e) = self.apply(room, &mut inner, Command::AddPilot { name }) {
            inner.sessions.pop();
            return Err(e);
        }
        Ok(token)
    }

    fn remove_pilot(&self, room: &Room, inner: &mut RoomInner, id: usize) -> Result<(), String> {
        if inner.state.phase != Phase::Lobby {
            return Err("pilots can only leave from the lobby".into());
        }
        if id >= inner.sessions.len() {
            return Err("unknown pilot".into());
        }
        let removed = inner.sessions.remove(id);
        if let Err(e) = self.apply(room, inner, Command::RemovePilot { pilot_id: id as u8 }) {
            inner.sessions.insert(id, removed);
            return Err(e);
        }
        Ok(())
    }

    fn handle(&self, room: &Room, who: &Who, msg: ClientMsg) -> Result<(), String> {
        let mut inner = lock(&room.inner);
        let pilot = match who {
            Who::Tv => None,
            Who::Pilot(tok) => Some(inner.sessions.iter().position(|s| &s.token == tok).ok_or("session ended")? as u8),
        };
        let need = || pilot.ok_or_else(|| "only pilots can do that".to_string());
        let host = inner.sessions.iter().position(|s| s.connections > 0);
        let host_only = || if pilot.map(usize::from) == host { Ok(()) } else { Err("only the host can skip the briefing".to_string()) };
        let cmd = match msg {
            ClientMsg::Ping => return Ok(()),
            ClientMsg::WaveReady { wave } => {
                if pilot.is_some() {
                    return Err("only the TV can do that".into());
                }
                if inner.state.phase == Phase::CombatTurn && wave == inner.state.wave {
                    self.release_hold(room, &mut inner);
                }
                return Ok(());
            }
            ClientMsg::TargetHover { bucket_id } => {
                let pilot_id = need()?;
                if inner.state.phase == Phase::CombatTurn || bucket_id.is_none() {
                    let _ = room.side.send(json!({ "type": "hover", "pilot_id": pilot_id, "bucket_id": bucket_id }).to_string().into());
                }
                return Ok(());
            }
            ClientMsg::PauseTimer => {
                if inner.hold.is_none() && inner.snap.is_none() && inner.paused.is_none() && inner.deadline.is_some() {
                    inner.paused = Self::remaining(&inner);
                    inner.jit = None;
                    inner.deadline = None;
                    self.publish(room, &mut inner, Vec::new());
                }
                return Ok(());
            }
            ClientMsg::ResumeTimer => {
                if let Some(left) = inner.paused.take() {
                    inner.deadline = Some(Instant::now() + left);
                    let lesson = self.next_lesson(&mut inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner())).into_iter().collect();
                    self.publish(room, &mut inner, lesson);
                }
                return Ok(());
            }
            ClientMsg::Leave => return self.remove_pilot(room, &mut inner, need()? as usize),
            ClientMsg::Kick { pilot_id } => return self.remove_pilot(room, &mut inner, pilot_id as usize),
            ClientMsg::ClimaxComplete { turn } => {
                if pilot.is_some() {
                    return Err("only the TV can do that".into());
                }
                // A late ack for a climax that already ended (fallback fired) is dropped.
                if inner.state.phase != Phase::TurnClimax || turn != inner.state.total_turns {
                    return Ok(());
                }
                Command::AdvanceTurn
            }
            ClientMsg::CannonHold { holding } => {
                let id = need()? as usize;
                if inner.sessions[id].holding != holding {
                    inner.sessions[id].holding = holding;
                    let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
                    self.check_cannon(&mut inner, &c);
                    self.publish(room, &mut inner, Vec::new());
                }
                return Ok(());
            }
            ClientMsg::SkipBriefing => {
                host_only()?;
                Command::EndBriefing
            }
            ClientMsg::SetBriefing { enabled } => Command::SetBriefing { enabled },
            ClientMsg::Rematch => Command::Rematch,
            ClientMsg::ForceAdvance => match inner.state.phase {
                Phase::Briefing => {
                    host_only()?;
                    Command::EndBriefing
                }
                Phase::CombatTurn => Command::ResolveTurn,
                Phase::TurnClimax | Phase::WaveOutro => Command::AdvanceTurn,
                Phase::ChestCannon => Command::FireChestCannon,
                _ => Command::ForceAdvance,
            },
            ClientMsg::LoadPreset { id } => {
                let preset = read_preset(&self.0.cfg.presets_dir, &id).ok_or("unknown preset")?;
                let a = preset.appearance;
                let patch = AppearancePatch {
                    name: Some(a.name),
                    chassis_id: Some(a.chassis_id),
                    head_crest: Some(a.head_crest),
                    dorsal_mount: Some(a.dorsal_mount),
                    primary_tint: Some(a.color_palette.primary_tint),
                    secondary_tint: Some(a.color_palette.secondary_tint),
                    glow: Some(a.color_palette.glow),
                    finish: Some(a.color_palette.finish),
                    station_weapon: None,
                };
                Command::UpdateAppearance { pilot_id: need()?, patch }
            }
            ClientMsg::StartRun => Command::StartRun,
            ClientMsg::ClaimStation { station } => Command::ClaimStation { pilot_id: need()?, station },
            ClientMsg::UpdateAppearance { patch } => Command::UpdateAppearance { pilot_id: need()?, patch },
            ClientMsg::PlayCard { card_instance_id, target_bucket_id } => Command::PlayCard { pilot_id: need()?, card_instance_id, target_bucket_id },
            ClientMsg::UseSpecial => Command::UseSpecial { pilot_id: need()? },
            ClientMsg::EmergencyReload => Command::EmergencyReload { pilot_id: need()? },
            ClientMsg::DraftPick { choice } => Command::DraftPick { pilot_id: need()?, choice },
            ClientMsg::RelicVote { choice } => Command::RelicVote { pilot_id: need()?, choice },
        };
        self.apply(room, &mut inner, cmd)
    }
}

async fn client(app: AppState, q: WsQuery, socket: WebSocket) {
    let (mut out, mut inc) = socket.split();
    let Some(room) = app.room(&q.room) else {
        let _ = out.send(err_frame("no such room")).await;
        return;
    };
    // Subscribe before joining so nothing published after our snapshot is missed.
    let mut rx = room.tx.subscribe();
    let mut side = room.side.subscribe();
    let who = if q.role.as_deref() == Some("tv") {
        lock(&room.inner).tvs += 1;
        Who::Tv
    } else {
        match app.join(&room, &q) {
            Ok(token) => Who::Pilot(token),
            Err(e) => {
                let _ = out.send(err_frame(e)).await;
                return;
            }
        }
    };
    let welcome = match &who {
        Who::Tv => json!({ "type": "welcome", "role": "tv", "room": room.code }),
        Who::Pilot(token) => json!({ "type": "welcome", "role": "pilot", "room": room.code, "token": token }),
    };
    let mut alive = out.send(Message::Text(welcome.to_string().into())).await.is_ok();
    if alive {
        if let Some(f) = app.frame(&room, &who, None, &[]) {
            alive = out.send(Message::Text(f.into())).await.is_ok();
        }
    }
    while alive {
        tokio::select! {
            got = rx.recv() => {
                // After a lag the client just gets a fresh snapshot (events it missed are dropped).
                let (seq, events) = match &got {
                    Ok(p) => (Some(p.0), p.1.as_slice()),
                    Err(broadcast::error::RecvError::Lagged(_)) => (None, &[][..]),
                    Err(broadcast::error::RecvError::Closed) => break,
                };
                match app.frame(&room, &who, seq, events) {
                    Some(f) => alive = out.send(Message::Text(f.into())).await.is_ok(),
                    None => {
                        let _ = out.send(Message::Text(json!({ "type": "kicked" }).to_string().into())).await;
                        break;
                    }
                }
            }
            got = side.recv() => {
                // Everyone drains the relay; only TVs are sent it. Lagging just drops pings.
                if let (Ok(text), Who::Tv) = (&got, &who) {
                    alive = out.send(Message::Text(text.to_string().into())).await.is_ok();
                }
            }
            msg = inc.next() => {
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        let res = serde_json::from_str::<ClientMsg>(text.as_str()).map_err(|e| format!("bad message: {e}")).and_then(|m| app.handle(&room, &who, m));
                        if let Err(e) = res {
                            alive = out.send(err_frame(e)).await.is_ok();
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }
    if let Who::Tv = &who {
        let mut inner = lock(&room.inner);
        inner.tvs = inner.tvs.saturating_sub(1);
    }
    if let Who::Pilot(token) = &who {
        let mut inner = lock(&room.inner);
        if let Some(s) = inner.sessions.iter_mut().find(|s| &s.token == token) {
            s.connections = s.connections.saturating_sub(1);
            s.holding &= s.connections > 0;
            // One phone fewer may be all the Chest Cannon was waiting for, or the end of its hold.
            let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
            app.check_cannon(&mut inner, &c);
            app.publish(&room, &mut inner, Vec::new());
        }
    }
}

// ------------------------------------------------------------------ http api

fn lan_ip() -> Option<String> {
    // Routing-table lookup only: connecting a UDP socket sends no packets.
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("10.255.255.255:1").ok()?;
    Some(s.local_addr().ok()?.ip().to_string())
}

fn public_base(headers: &HeaderMap) -> String {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("localhost:8080");
    let (name, port) = match host.rsplit_once(':') {
        Some((n, p)) if p.chars().all(|c| c.is_ascii_digit()) => (n, Some(p)),
        _ => (host, None),
    };
    let name = if matches!(name, "localhost" | "127.0.0.1" | "[::1]") { lan_ip().unwrap_or_else(|| name.to_string()) } else { name.to_string() };
    match port {
        Some(p) => format!("http://{name}:{p}"),
        None => format!("http://{name}"),
    }
}

async fn create_room(State(app): State<AppState>, headers: HeaderMap) -> Json<Value> {
    let room = app.create_room();
    let base = public_base(&headers);
    tracing::info!(room = %room.code, "room created");
    Json(json!({ "code": room.code, "tv_url": format!("{base}/tv?room={}", room.code), "join_url": format!("{base}/play?room={}", room.code) }))
}

async fn get_room(State(app): State<AppState>, UrlPath(code): UrlPath<String>, headers: HeaderMap) -> Response {
    let Some(room) = app.room(&code) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "no such room" }))).into_response();
    };
    let inner = lock(&room.inner);
    let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
    let v = tv_view(&inner.state, &c);
    let base = public_base(&headers);
    Json(json!({ "code": room.code, "tv_url": format!("{base}/tv?room={}", room.code), "join_url": format!("{base}/play?room={}", room.code), "phase": v.phase, "player_count": v.player_count, "pilots": v.pilots, "stations": v.stations, "appearance": v.appearance, "timer": AppState::timer_json(&inner) })).into_response()
}

async fn get_content(State(app): State<AppState>) -> Json<Value> {
    let catalog = app.0.catalog.read().unwrap_or_else(|e| e.into_inner()).clone();
    Json((*catalog).clone())
}

#[derive(Debug, Serialize, Deserialize)]
struct Preset {
    #[serde(default)]
    id: String,
    name: String,
    appearance: TitanAppearance,
}

fn slug(name: &str) -> String {
    let s: String = name.trim().to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).take(32).collect();
    s.trim_matches('-').to_string()
}

fn read_preset(dir: &Path, id: &str) -> Option<Preset> {
    let id = slug(id);
    if id.is_empty() {
        return None;
    }
    let mut p: Preset = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{id}.json"))).ok()?).ok()?;
    p.id = id;
    Some(p)
}

async fn list_presets(State(app): State<AppState>) -> Json<Value> {
    let dir = &app.0.cfg.presets_dir;
    let mut ids: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).map(str::to_string)).collect())
        .unwrap_or_default();
    ids.sort();
    let presets: Vec<Preset> = ids.iter().filter_map(|id| read_preset(dir, id)).collect();
    Json(json!({ "presets": presets }))
}

async fn save_preset(State(app): State<AppState>, Json(mut preset): Json<Preset>) -> Response {
    let bad = |m: String| (StatusCode::BAD_REQUEST, Json(json!({ "error": m }))).into_response();
    let id = slug(&preset.name);
    if id.is_empty() {
        return bad("preset needs a name".into());
    }
    // Validate every cosmetic id against the live content before anything touches disk.
    {
        let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
        let a = &preset.appearance;
        let patch = AppearancePatch {
            name: Some(a.name.clone()),
            chassis_id: Some(a.chassis_id.clone()),
            head_crest: Some(a.head_crest.clone()),
            dorsal_mount: Some(a.dorsal_mount.clone()),
            primary_tint: Some(a.color_palette.primary_tint.clone()),
            secondary_tint: Some(a.color_palette.secondary_tint.clone()),
            glow: Some(a.color_palette.glow.clone()),
            finish: Some(a.color_palette.finish.clone()),
            station_weapon: None,
        };
        if let Err(e) = TitanAppearance::default_for(&c).apply_patch(&c, &patch, None) {
            return bad(e.to_string());
        }
        for (station, weapon) in &a.station_weapons {
            if !c.cosmetics.station_weapons.iter().any(|w| &w.id == weapon && &w.station == station) {
                return bad(format!("invalid weapon `{weapon}` for station `{station}`"));
            }
        }
    }
    // Presets store the look only, never run progress.
    preset.appearance.visual_attachments.clear();
    preset.appearance.unlocked_trophies.clear();
    preset.appearance.evolution_tiers.clear();
    preset.id = id.clone();
    let dir = &app.0.cfg.presets_dir;
    let body = serde_json::to_vec_pretty(&preset).unwrap_or_default();
    match std::fs::create_dir_all(dir).and_then(|_| std::fs::write(dir.join(format!("{id}.json")), body)) {
        Ok(()) => Json(json!({ "ok": true, "id": id })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

async fn reload_content(State(app): State<AppState>) -> Response {
    match load_content(&app.0.cfg) {
        Ok((registry, catalog, script)) => {
            let summary = json!({ "ok": true, "cards": registry.cards.len(), "stations": registry.stations.len(), "relics": registry.relics.len(), "waves": registry.waves.len() });
            *app.0.content.write().unwrap_or_else(|e| e.into_inner()) = registry;
            *app.0.script.write().unwrap_or_else(|e| e.into_inner()) = script;
            *app.0.catalog.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(catalog);
            // Push fresh views (card numbers, timers) to every connected client.
            for room in lock(&app.0.rooms).values() {
                let mut inner = lock(&room.inner);
                app.publish(room, &mut inner, Vec::new());
            }
            tracing::info!("content reloaded");
            Json(summary).into_response()
        }
        Err(e) => {
            tracing::warn!("content reload rejected: {e}");
            (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response()
        }
    }
}

pub fn router(app: AppState) -> Router {
    let web = app.0.cfg.web_dir.clone();
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/api/rooms", post(create_room))
        .route("/api/rooms/{code}", get(get_room))
        .route("/api/content", get(get_content))
        .route("/api/presets", get(list_presets).post(save_preset))
        .route("/dev/reload-content", post(reload_content))
        .route("/ws", get(ws_handler))
        .route_service("/tv", ServeFile::new(web.join("tv.html")))
        .route_service("/play", ServeFile::new(web.join("play.html")))
        .fallback_service(ServeDir::new(&web).append_index_html_on_directories(true))
        .layer(CorsLayer::permissive())
        .with_state(app)
}

pub async fn serve(listener: tokio::net::TcpListener, app: AppState) -> std::io::Result<()> {
    axum::serve(listener, router(app)).await
}
