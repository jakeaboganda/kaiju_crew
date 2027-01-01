//! KAIJU CREW authoritative LAN server.
//!
//! One process serves the built web client (`/tv`, `/play`, `/assets/models/*`), the JSON API
//! (`/api/*`, `/dev/reload-content`) and the game WebSocket (`/ws`). All rules live in
//! `kaiju-engine`; this crate only owns rooms, sessions, wall-clock pacing and persistence.

mod studio;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use kaiju_engine::campaign::DropKind;
use kaiju_engine::view::{map_actions_in_play, pilot_view, tv_view};
use kaiju_engine::engine::special_ready;
use kaiju_engine::state::MIN_PILOTS;
use kaiju_engine::{anyone_can_act, apply_command, can_reload, prep_done, turn_clock_ms, AppearancePatch, BucketKind, Command, ContentRegistry, ContentSources, EventKind, GameState, Kit, Livery, Mode, Module, Phase, SectorId, TitanAppearance, VoiceGender};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{broadcast, Notify};
use tokio::time::Instant;
use tower_http::cors::CorsLayer;
use tower_http::compression::{predicate::{NotForContentType, Predicate, SizeAbove}, CompressionLayer, CompressionLevel};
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
    /// Clips authored in `/studio`. The TV plays whatever is in there.
    pub animations_dir: PathBuf,
    /// Let `/studio` write to `animations_dir` and use the motion co-pilot. Off unless asked for: anybody
    /// who can reach the port could use it.
    pub studio: bool,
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
            animations_dir: root.join("content").join("animations"),
            studio: false,
        }
    }
}

// ------------------------------------------------------------------ state

struct Session {
    token: String,
    connections: usize,
    /// Thumb on FIRE CHEST CANNON.
    holding: bool,
    /// Has agreed to whatever the crew is being asked right now: READY, GOT IT, CONTINUE.
    ready: bool,
    /// Last PING FOR REBOOT, so nobody can lean on the button.
    pinged: Option<Instant>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Mission {
    Live,
    Sim,
    /// The five waves without a War Room, for tests and checks. No phone offers it.
    Gauntlet,
}

/// The crew has agreed; it happens at `at` unless somebody changes their mind first.
struct Agreed {
    at: Instant,
    /// The host held FORCE: nobody else can call it off by not being ready.
    forced: bool,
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
    /// The turn is over: "ALL CLEAR" or "TIME UP" is up and the clock is frozen at this value.
    snap: Option<Duration>,
    /// New targets are up for a look, nobody can play yet and the clock waits at this value.
    scan: Option<Duration>,
    /// This turn's clock still has to go through a scan before it runs.
    scan_due: bool,
    /// This turn's clock may still stop at `grace_ms` (the first turn after a briefing).
    grace_due: bool,
    /// ... and has stopped there until every target is clear.
    grace: Option<Duration>,
    /// Practice steps without a clock.
    untimed: bool,
    /// Which briefing slide is up.
    slide: usize,
    /// Until then nobody can agree to anything: the Commander is talking, the Kaiju is falling.
    gate_at: Option<Instant>,
    agreed: Option<Agreed>,
    /// Lobby: what the crew is about to launch.
    mission: Option<Mission>,
    /// Teaching callout on screen; the clock waits at the given value until `deadline`.
    jit: Option<(usize, Duration)>,
    /// Callouts waiting for a moment when they can be shown: (index, pilot it is about).
    jit_queue: VecDeque<(usize, Option<u8>)>,
    /// Callouts this room has already had (a rematch does not repeat them).
    jit_seen: HashSet<String>,
    /// When the held Chest Cannon goes off.
    cannon_at: Option<Instant>,
    /// War Room: the vote clock runs. Before that the crew is still picking upgrades.
    voting: bool,
    /// How long each briefing slide stays up, while the briefing runs.
    slides: Vec<u64>,
}

/// The coalesced beats the TV stages at the Turn Climax: one strike per part hit, each part break,
/// each of the Kaiju's attacks, the Chest Cannon and the kill.
#[derive(Default)]
struct TurnBeats {
    hit: HashSet<u32>,
    breaks: u32,
    cannon: bool,
    /// The last weak point went: the plates over the core come off.
    reveal: bool,
    /// Attacks that landed or were stopped.
    counters: u32,
    kill: bool,
}

impl TurnBeats {
    fn note(&mut self, e: &EventKind) {
        match e {
            EventKind::TurnStarted { .. } => *self = Self::default(),
            EventKind::CardPlayed { fills, .. } | EventKind::SlotsFilled { fills, .. } => self.hit.extend(fills.iter().filter(|f| matches!(f.kind, BucketKind::Part | BucketKind::Core)).map(|f| f.bucket)),
            EventKind::PartBroken { .. } => self.breaks += 1,
            // The cannon shot replaces the strikes of that turn.
            EventKind::CoreShattered { .. } => self.hit.clear(),
            EventKind::ChestCannonFired => self.cannon = true,
            EventKind::EnemyAttack { .. } | EventKind::SimulatedHit { .. } | EventKind::DangerBlocked { .. } => self.counters += 1,
            // The salvo of the comms array is a shot of its own.
            EventKind::SectorFired { sector: SectorId::CommsArray } => self.counters += 1,
            EventKind::CoreDestroyed { .. } => self.kill = true,
            _ => {}
        }
    }
    fn count(&self) -> u32 {
        self.hit.len() as u32 + self.breaks + u32::from(self.reveal) + u32::from(self.cannon) + self.counters + 2 * u32::from(self.kill)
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
    briefs: Briefs,
}

/// What command says over the helicopter pictures (`content/mission-briefs.json`).
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Briefs {
    schema_version: u32,
    sectors: HashMap<String, Place>,
    /// Sector id -> Kaiju id -> the dispatch.
    dispatches: HashMap<String, HashMap<String, String>>,
    /// One more line when the Kaiju carries a strain.
    strain_addenda: HashMap<String, String>,
    base_defense: BaseDefense,
    apex_finale: ApexFinale,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Place {
    code: String,
    display_name: String,
    modifier_tag: String,
}

#[derive(Debug, Clone, Deserialize)]
struct BaseDefense {
    code: String,
    modifier_tag: String,
    /// Said of a Kaiju that has no words of its own here.
    default: String,
    #[serde(flatten)]
    by_kaiju: HashMap<String, String>,
}

/// By where the apex comes up.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct ApexFinale {
    rift_barrier: Finale,
    shatterdome_harbor: Finale,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Finale {
    code: String,
    modifier_tag: String,
    dispatch: String,
}

/// The heading, the rule and the dispatch for one drop.
struct Orders<'a> {
    code: Option<&'a str>,
    place: &'a str,
    modifier: Option<&'a str>,
    text: Option<&'a str>,
}

impl Briefs {
    /// Every place a Kaiju can turn up in, and every strain, needs its words.
    fn check(&self, c: &ContentRegistry) -> Result<(), String> {
        let missing = |what: String| Err(format!("mission-briefs.json: nothing for {what}"));
        if self.schema_version != 1 {
            return Err(format!("mission-briefs.json: schema_version {} is not supported", self.schema_version));
        }
        for s in &c.campaign.sectors {
            let id = wire(&s.id);
            if !self.sectors.contains_key(&id) {
                return missing(format!("sectors/{id}"));
            }
            for k in c.waves.iter().map(|w| &w.id).filter(|k| **k != c.campaign.apex) {
                if !self.dispatches.get(&id).is_some_and(|m| m.contains_key(k)) {
                    return missing(format!("dispatches/{id}/{k}"));
                }
            }
        }
        match c.campaign.strains.iter().map(|s| wire(&s.id)).find(|s| !self.strain_addenda.contains_key(s)) {
            Some(s) => missing(format!("strain_addenda/{s}")),
            None => Ok(()),
        }
    }

    /// `sector` is `None` at the Shatterdome's own door. Without a deployment (a gauntlet) there are no orders.
    fn orders<'a>(&'a self, c: &'a ContentRegistry, drop: Option<(DropKind, Option<String>)>, kaiju: &str) -> Orders<'a> {
        match drop {
            None => Orders { code: None, place: "COASTAL DEFENSE LINE", modifier: None, text: None },
            Some((DropKind::Apex, sector)) => {
                let (f, place) = match sector.and_then(|id| self.sectors.get(&id)) {
                    Some(p) => (&self.apex_finale.rift_barrier, p.display_name.as_str()),
                    None => (&self.apex_finale.shatterdome_harbor, c.campaign.harbor_name.as_str()),
                };
                Orders { code: Some(&f.code), place, modifier: Some(&f.modifier_tag), text: Some(&f.dispatch) }
            }
            Some((DropKind::BaseDefense, _)) => {
                let b = &self.base_defense;
                Orders { code: Some(&b.code), place: &c.campaign.hq_name, modifier: Some(&b.modifier_tag), text: Some(b.by_kaiju.get(kaiju).unwrap_or(&b.default)) }
            }
            Some((DropKind::Sector, sector)) => {
                let id = sector.unwrap_or_default();
                let p = self.sectors.get(&id);
                Orders { code: p.map(|p| p.code.as_str()), place: p.map_or("", |p| &p.display_name), modifier: p.map(|p| p.modifier_tag.as_str()), text: self.dispatches.get(&id).and_then(|m| m.get(kaiju)).map(String::as_str) }
            }
        }
    }
}

/// Who speaks for a station until its pilot chooses. Built in, because not every install ships `assets/voice`.
fn default_voices(registry: &mut ContentRegistry) -> Result<(), String> {
    #[derive(Deserialize)]
    struct Role {
        default_gender: VoiceGender,
    }
    #[derive(Deserialize)]
    struct File {
        roles: HashMap<String, Role>,
    }
    let file: File = serde_json::from_str(include_str!("../../../assets/voice/pilot-lines.json")).map_err(|e| format!("pilot-lines.json: {e}"))?;
    for s in &mut registry.stations {
        s.default_voice = file.roles.get(&s.id).ok_or_else(|| format!("pilot-lines.json: nobody speaks for `{}`", s.id))?.default_gender;
    }
    Ok(())
}

/// An id the way it goes over the wire.
fn wire(v: &impl Serialize) -> String {
    serde_json::to_value(v).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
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

const CALLOUT_IDS: [&str; 8] = ["first_special_ready", "first_deck_empty", "wave3_ordered_locks", "wave4_dual_dangers", "wave5_apex_combined", "sim_step_1", "sim_step_2", "sim_step_3"];
/// The longest a TV may hold a lesson back to let the Commander finish a sentence.
const MAX_HANDOVER_MS: u64 = 900;
/// One reboot flare per pilot in this time.
const PING_GAP: Duration = Duration::from_millis(2500);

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
        campaign: read(d.join("campaign.json"))?,
        cosmetics: read(d.join("cosmetics.json"))?,
        manifest: read(cfg.manifest_path.clone())?,
    };
    let mut registry = ContentRegistry::from_sources(&src).map_err(|e| e.to_string())?;
    default_voices(&mut registry)?;
    let v = |s: &str| serde_json::from_str::<Value>(s).map_err(|e| e.to_string());
    let catalog = json!({
        "balance": v(&src.balance)?, "cards": v(&src.cards)?, "stations": v(&src.stations)?,
        "relics": v(&src.relics)?, "waves": v(&src.waves)?["waves"], "campaign": v(&src.campaign)?, "cosmetics": v(&src.cosmetics)?,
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
    let briefs: Briefs = serde_json::from_str(&read(d.join("mission-briefs.json"))?).map_err(|e| format!("mission-briefs.json: {e}"))?;
    briefs.check(&registry)?;
    // Lengths of the recorded lines; without recordings the minimum times apply.
    let voice = std::fs::read_to_string(cfg.web_dir.join("assets/voice/commander/voice-manifest.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| Some(v["clips"].as_object()?.iter().filter_map(|(id, c)| Some((id.clone(), (c["durationSec"].as_f64()? * 1000.0) as u64))).collect()))
        .unwrap_or_default();
    Ok((registry, catalog, Script { callouts, voice, briefs }))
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
            inner: Mutex::new(RoomInner { state, sessions: Vec::new(), log: Vec::new(), deadline: None, total_ms: 0, paused: None, seq: 0, replay_saved: false, tvs: 0, beats: TurnBeats::default(), climax: None, hold: None, snap: None, scan: None, scan_due: false, grace_due: false, grace: None, untimed: false, slide: 0, gate_at: None, agreed: None, mission: None, jit: None, jit_queue: VecDeque::new(), jit_seen: HashSet::new(), cannon_at: None, voting: false, slides: Vec::new() }),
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
        inner.scan = None;
        inner.scan_due = false;
        inner.grace_due = false;
        inner.grace = None;
        inner.untimed = false;
        inner.slide = 0;
        inner.gate_at = None;
        inner.agreed = None;
        inner.voting = false;
        inner.mission = None;
        for s in &mut inner.sessions {
            s.ready = false;
        }
        let gate = |ms: u64| Some(Instant::now() + Duration::from_millis(ms));
        let mut wait = None;
        let ms = match inner.state.phase {
            Phase::Briefing => {
                let script = self.0.script.read().unwrap_or_else(|e| e.into_inner());
                inner.slides = BRIEFING_LINES.iter().map(|l| cfg.briefing_ms.map_or_else(|| script.beat(l, t.briefing_slide_ms, t.briefing_read_ms), |ms| ms / 3)).collect();
                inner.gate_at = gate(inner.slides[0]);
                Some(inner.slides[0] + t.briefing_idle_ms)
            }
            // Nobody flies until every phone has said go and the TV has the wave loaded. There is no clock,
            // except that a pinned one has no time for this.
            Phase::ReconHold => match cfg.turn_ms {
                Some(_) => Some(50),
                None => {
                    if inner.tvs > 0 {
                        inner.hold = Some(0);
                        wait = Some(t.wave_ready_fallback_ms);
                    }
                    None
                }
            },
            // Without a TV there is little to watch.
            Phase::BattleIntro => Some(if cfg.turn_ms.is_some() { 50 } else if inner.tvs == 0 { t.battle_intro_ms / 4 } else { t.battle_intro_ms }),
            Phase::CombatTurn => {
                let sim = inner.state.mode == Mode::TrainingSim;
                inner.untimed = sim && inner.state.sim_step < 3;
                let ms = cfg.turn_ms.unwrap_or(if sim { t.sim_turn_ms } else { turn_clock_ms(&inner.state, c) });
                inner.scan_due = cfg.turn_ms.is_none();
                inner.grace_due = cfg.turn_ms.is_none() && !sim && inner.state.briefing_enabled && inner.state.total_turns == 1;
                // The drill has no drop: its first turn waits for the TV itself.
                // A `turn_ms` override pins the clock, like `climax_ms` does for the climax.
                if cfg.turn_ms.is_none() && inner.tvs > 0 && sim && inner.state.wave_turn <= 1 {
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
            // No timer: the crew looks at its squad for as long as it likes.
            Phase::WaveVictory => {
                inner.gate_at = gate(t.victory_lock_ms);
                None
            }
            // The TV tells what happened while the phones wait. A base under attack launches by itself.
            Phase::WarRoom => {
                let w = &c.campaign.timers;
                let aftermath = cfg.pick_ms.map_or(w.aftermath_ms, |_| 50);
                if inner.state.war.as_ref().is_some_and(|w| w.deployment.is_some()) {
                    Some(aftermath + cfg.pick_ms.map_or(w.alert_ms, |_| 50))
                } else {
                    inner.gate_at = gate(aftermath);
                    Some(aftermath + w.prep_idle_ms)
                }
            }
            Phase::Lobby | Phase::Defeat => None,
        };
        inner.paused = None;
        inner.total_ms = ms.unwrap_or(0);
        inner.deadline = wait.or(ms).map(|m| Instant::now() + Duration::from_millis(m));
        if inner.untimed && !inner.scan_due {
            inner.deadline = None;
        }
    }

    /// Apply one command and broadcast the resulting events.
    fn apply(&self, room: &Room, inner: &mut RoomInner, cmd: Command) -> Result<(), String> {
        let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
        let events = apply_command(&mut inner.state, &c, cmd.clone()).map_err(|e| e.to_string())?;
        if inner.state.phase == Phase::Lobby && matches!(cmd, Command::Rematch | Command::AdvanceTurn) {
            // A replay is one run: the log starts over from the crew as it stands.
            inner.log.clear();
            inner.replay_saved = false;
        }
        inner.log.push(cmd);
        for e in &events {
            inner.beats.note(&e.kind);
            inner.beats.reveal |= matches!(e.kind, EventKind::PartBroken { .. }) && inner.state.weak_points() == 0;
        }
        if events.iter().any(|e| matches!(e.kind, EventKind::PhaseChanged { .. })) {
            self.arm_timer(inner, &c);
        } else if events.iter().any(|e| matches!(e.kind, EventKind::DeploymentLocked { .. })) {
            // The verdict stands, then off to the drop; a tied vote is drawn first.
            let w = &c.campaign.timers;
            let tied = inner.state.war.as_ref().is_some_and(|w| !w.tied.is_empty());
            let ms = self.0.cfg.pick_ms.map_or(w.verdict_ms + w.launch_ms + if tied { w.tie_ms } else { 0 }, |_| 50);
            inner.voting = false;
            inner.agreed = None;
            inner.paused = None;
            inner.total_ms = ms;
            inner.deadline = Some(Instant::now() + Duration::from_millis(ms));
        }
        self.check_votes(inner, &c);
        for e in &events {
            match e.kind {
                EventKind::SimStep { step } => self.lesson(inner, ["sim_step_1", "sim_step_2", "sim_step_3"][usize::from(step.clamp(1, 3)) - 1], None),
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
            if inner.snap.is_none() && (inner.state.all_clear() || Self::orders_locked(inner)) {
                // Nothing left to do: heads up, then go, whatever the clock says.
                self.end_turn(inner, &c);
            } else if Self::running(inner) && !anyone_can_act(&inner.state, &c) {
                let soon = now + Duration::from_millis(c.balance.timers.stranded_ms);
                inner.deadline = Some(inner.deadline.map_or(soon, |d| d.min(soon)));
                inner.grace_due = false;
                inner.grace = None;
            } else if Self::running(inner) && inner.scan_due {
                let ms = inner.total_ms;
                self.start_scan(inner, &c, Duration::from_millis(ms));
            }
        }
        if inner.state.is_over() && !inner.replay_saved {
            inner.replay_saved = true;
            self.save_replay(room, inner);
        }
        self.check_cannon(inner, &c);
        self.check_agreement(inner, &c);
        let mut out: Vec<Value> = events.iter().filter_map(|e| serde_json::to_value(e).ok()).collect();
        out.extend(self.next_lesson(inner, &c));
        self.publish(room, inner, out);
        Ok(())
    }

    // ---- turn pacing

    /// Nothing is holding the turn: cards can be played (`grace` and practice stop only the clock).
    fn running(inner: &RoomInner) -> bool {
        inner.hold.is_none() && inner.snap.is_none() && inner.scan.is_none() && inner.jit.is_none() && inner.paused.is_none()
    }

    /// Every mech that is up has spent its actions or ended its turn. A phone that dropped out does not
    /// keep the others waiting.
    fn orders_locked(inner: &RoomInner) -> bool {
        inner.state.phase == Phase::CombatTurn && inner.state.pilots.iter().zip(&inner.sessions).all(|(p, s)| !p.active() || s.connections == 0) && inner.sessions.iter().any(|s| s.connections > 0)
    }

    /// Targets up, clock still: eyes travel from the TV to the phone and people call their shots.
    fn start_scan(&self, inner: &mut RoomInner, c: &ContentRegistry, left: Duration) {
        inner.scan_due = false;
        inner.scan = Some(left);
        inner.deadline = Some(Instant::now() + Duration::from_millis(Self::scan_ms(inner, c)));
    }

    /// A look at the targets, after the squad has run to its new marks if it has any.
    fn scan_ms(inner: &RoomInner, c: &ContentRegistry) -> u64 {
        let t = &c.balance.timers;
        let moves = inner.state.wave_turn > 1;
        if moves { t.scramble_ms + t.rescan_ms } else { t.scan_ms }
    }

    /// The clock starts, or carries on after a stop, with `left` on it.
    fn run_clock(inner: &mut RoomInner, left: Duration) {
        inner.deadline = (!inner.untimed && inner.grace.is_none()).then(|| Instant::now() + left);
    }

    /// "ALL CLEAR", "ORDERS LOCKED" or "TIME UP": phones lock and everybody looks up before the climax starts.
    fn end_turn(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        // Zero means the clock ran out, so a turn cleared on the last tick, or without a clock, still says one.
        inner.snap = Some(Self::remaining(inner).unwrap_or_default().max(Duration::from_millis(1)));
        inner.hold = None;
        inner.scan = None;
        inner.jit = None;
        inner.grace = None;
        inner.grace_due = false;
        inner.paused = None;
        inner.deadline = Some(Instant::now() + Duration::from_millis(c.balance.timers.all_clear_ms));
    }

    /// When the first turn's clock stops to wait for the crew.
    fn grace_at(inner: &RoomInner, grace_ms: u64) -> Option<Instant> {
        if !inner.grace_due || inner.scan_due || !Self::running(inner) {
            return None;
        }
        inner.deadline.and_then(|d| d.checked_sub(Duration::from_millis(grace_ms)))
    }

    // ---- moving on together

    /// Every connected pilot has said yes to what the current screen asks.
    fn crew_agrees(inner: &RoomInner) -> bool {
        let mut crew = inner.sessions.iter().enumerate().filter(|(_, s)| s.connections > 0).peekable();
        crew.peek().is_some()
            && match inner.state.phase {
                Phase::Lobby => inner.state.pilots.len() >= MIN_PILOTS && inner.state.pilots.iter().all(|p| p.station.is_some()) && crew.all(|(_, s)| s.ready),
                Phase::Briefing | Phase::WaveVictory | Phase::Defeat => crew.all(|(_, s)| s.ready),
                Phase::ReconHold => inner.hold.is_none() && crew.all(|(_, s)| s.ready),
                Phase::CardDraft => crew.all(|(i, _)| inner.state.draft.picks[i].is_some()),
                Phase::RelicVote => crew.all(|(i, _)| inner.state.relic_vote.votes[i].is_some()),
                Phase::WarRoom => Self::war_open(inner) && Self::unanimous(inner),
                _ => false,
            }
    }

    /// Is the War Room waiting for choices? Not while the TV tells the aftermath, nor once the squad is off.
    fn war_open(inner: &RoomInner) -> bool {
        inner.state.phase == Phase::WarRoom && inner.gate_at.is_none() && inner.state.war.as_ref().is_some_and(|w| w.deployment.is_none())
    }

    /// The vote clock starts once half the crew is through with its upgrades.
    fn check_votes(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        if inner.voting || inner.paused.is_some() || !Self::war_open(inner) {
            return;
        }
        let crew: Vec<usize> = (0..inner.sessions.len()).filter(|i| inner.sessions[*i].connections > 0).collect();
        if !crew.is_empty() && crew.iter().filter(|i| prep_done(&inner.state, **i)).count() * 2 >= crew.len() {
            self.start_vote(inner, c);
        }
    }

    fn start_vote(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        let ms = self.0.cfg.pick_ms.unwrap_or(c.campaign.timers.vote_ms);
        inner.voting = true;
        inner.total_ms = ms;
        inner.deadline = Some(Instant::now() + Duration::from_millis(ms));
    }

    /// Every connected pilot wants to go to the same place.
    fn unanimous(inner: &RoomInner) -> bool {
        let Some(w) = &inner.state.war else { return false };
        let mut votes = inner.sessions.iter().zip(&w.votes).filter(|(s, _)| s.connections > 0).map(|(_, v)| *v);
        let first = votes.next().flatten();
        first.is_some() && votes.all(|v| v == first)
    }

    /// Start or call off the short count between "everybody agrees" and it happening.
    fn check_agreement(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        let t = &c.balance.timers;
        let yes = Self::crew_agrees(inner) && inner.gate_at.is_none();
        if yes && inner.agreed.is_none() {
            let ms = match inner.state.phase {
                Phase::Lobby if inner.mission.is_none() => return,
                Phase::Lobby => t.launch_ms,
                Phase::CardDraft | Phase::RelicVote => t.crew_ready_ms,
                Phase::WarRoom => c.campaign.timers.lock_ms,
                _ => t.agree_ms,
            };
            inner.agreed = Some(Agreed { at: Instant::now() + Duration::from_millis(ms), forced: false });
        } else if !yes && inner.agreed.as_ref().is_some_and(|a| !a.forced) {
            inner.agreed = None;
            inner.mission = None;
        }
    }

    /// The next briefing slide, or the first wave after the last one.
    fn next_slide(&self, room: &Room, inner: &mut RoomInner) -> Result<(), String> {
        if inner.slide + 1 >= inner.slides.len() {
            return self.apply(room, inner, Command::EndBriefing);
        }
        inner.slide += 1;
        inner.agreed = None;
        for s in &mut inner.sessions {
            s.ready = false;
        }
        let ms = inner.slides[inner.slide];
        let idle = self.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.briefing_idle_ms;
        let now = Instant::now();
        inner.gate_at = Some(now + Duration::from_millis(ms));
        inner.total_ms = ms + idle;
        inner.deadline = Some(now + Duration::from_millis(ms + idle));
        self.publish(room, inner, vec![json!({ "type": "briefing_slide", "slide": inner.slide })]);
        Ok(())
    }

    /// Do what the crew agreed on (or the host forced, or an idle timer ran out).
    fn move_on(&self, room: &Room, inner: &mut RoomInner) -> Result<(), String> {
        let mission = inner.mission.take();
        inner.agreed = None;
        match inner.state.phase {
            Phase::Lobby => self.apply(room, inner, match mission {
                Some(Mission::Sim) => Command::StartSim,
                Some(Mission::Gauntlet) => Command::StartGauntlet,
                _ => Command::StartRun,
            }),
            Phase::Briefing => self.next_slide(room, inner),
            Phase::WaveVictory if inner.state.won => self.apply(room, inner, Command::Rematch),
            Phase::Defeat => self.apply(room, inner, Command::Rematch),
            Phase::ReconHold | Phase::BattleIntro | Phase::WaveVictory | Phase::WaveOutro | Phase::TurnClimax => self.apply(room, inner, Command::AdvanceTurn),
            Phase::CombatTurn => self.apply(room, inner, Command::ResolveTurn),
            // Nobody loses a wave they already won.
            Phase::ChestCannon => self.apply(room, inner, Command::FireChestCannon),
            Phase::CardDraft | Phase::RelicVote => self.apply(room, inner, Command::ForceAdvance),
            Phase::WarRoom if inner.state.war.as_ref().is_some_and(|w| w.deployment.is_some()) => self.apply(room, inner, Command::AdvanceTurn),
            Phase::WarRoom => self.apply(room, inner, Command::Deploy),
        }
    }

    /// The host launches without waiting: seats nobody took are filled, or given up if their phone left.
    fn force_launch(&self, room: &Room, inner: &mut RoomInner, mission: Mission) -> Result<(), String> {
        for i in (0..inner.state.pilots.len()).rev() {
            if inner.state.pilots[i].station.is_some() {
                continue;
            }
            if inner.sessions[i].connections == 0 {
                self.remove_pilot(room, inner, i)?;
                continue;
            }
            let free = {
                let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
                (0..c.stations.len()).find(|s| !inner.state.pilots.iter().any(|p| p.station == Some(*s as u8))).map(|s| c.stations[s].id.clone())
            };
            if let Some(station) = free {
                self.apply(room, inner, Command::ClaimStation { pilot_id: i as u8, station })?;
            }
        }
        if inner.state.pilots.len() < MIN_PILOTS {
            return Err(format!("it takes at least {MIN_PILOTS} pilots"));
        }
        let ms = self.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.launch_ms;
        inner.mission = Some(mission);
        inner.agreed = Some(Agreed { at: Instant::now() + Duration::from_millis(ms), forced: true });
        self.publish(room, inner, Vec::new());
        Ok(())
    }

    // ---- just-in-time teaching

    /// Queue a lesson unless this room has had it. The TV is the only teacher: no TV, no lesson.
    fn lesson(&self, inner: &mut RoomInner, id: &str, pilot: Option<u8>) {
        let drill = id.starts_with("sim_");
        // The drill has its own lessons, every time it is run, and keeps the others for the real thing.
        if inner.tvs == 0 || (!drill && (inner.jit_seen.contains(id) || inner.state.mode == Mode::TrainingSim)) || (id == "first_deck_empty" && !pilot.is_some_and(|p| can_reload(&inner.state, p.into()))) {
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
            // A lesson goes before the look at the targets.
            inner.scan_due |= inner.scan.take().is_some();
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

    /// Arm the shot while every connected pilot who is still standing holds the button, disarm it when
    /// one lets go.
    fn check_cannon(&self, inner: &mut RoomInner, c: &ContentRegistry) {
        let mut crew = inner.sessions.iter().zip(&inner.state.pilots).filter(|(s, p)| s.connections > 0 && p.standing()).peekable();
        let all = crew.peek().is_some() && crew.all(|(s, _)| s.holding);
        if inner.state.phase != Phase::ChestCannon || !all {
            inner.cannon_at = None;
        } else if inner.cannon_at.is_none() {
            inner.cannon_at = Some(Instant::now() + Duration::from_millis(c.balance.timers.cannon_hold_ms));
        }
    }

    /// The TV has the wave (or never said so): the crew may go, or the drill's first clock starts.
    fn release_hold(&self, room: &Room, inner: &mut RoomInner) {
        if let Some(ms) = inner.hold.take() {
            inner.paused = None;
            let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
            if inner.state.phase == Phase::ReconHold {
                inner.deadline = None;
                self.check_agreement(inner, &c);
            } else {
                self.start_scan(inner, &c, Duration::from_millis(ms));
            }
            let lesson = self.next_lesson(inner, &c).into_iter().collect();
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
            "victory": inner.state.won, "total_turns": inner.state.total_turns,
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
            .or(inner.scan)
            .or(inner.grace)
            .or(inner.snap)
            .or(inner.jit.map(|j| j.1))
            .or(inner.paused)
            .or_else(|| inner.deadline.map(|d| d.saturating_duration_since(Instant::now())))
    }

    fn timer_json(inner: &RoomInner, c: &ContentRegistry) -> Value {
        let until = |d: Instant| d.saturating_duration_since(Instant::now()).as_millis() as u64;
        let climax = inner.climax.map(|(beats, budget_ms)| json!({ "beats": beats, "budget_ms": budget_ms }));
        json!({
            "remaining_ms": Self::remaining(inner).filter(|_| inner.voting || inner.state.phase != Phase::WarRoom || inner.state.war.as_ref().is_some_and(|w| w.deployment.is_some())).map(|d| d.as_millis() as u64), "total_ms": inner.total_ms,
            "paused": inner.paused.is_some(), "holding": inner.hold.is_some(), "snap": inner.snap.is_some(),
            // The turn ended early with something still open.
            "locked": inner.snap.is_some_and(|d| d > Duration::ZERO) && !inner.state.all_clear(), "teaching": inner.jit.is_some(),
            "climax": climax, "voting": inner.voting, "slides": inner.slides, "slide": inner.slide,
            // Milliseconds until the clock starts, while the crew reads the targets.
            "scan_ms": inner.scan.and(inner.deadline).map(until), "scan_total_ms": inner.scan.map(|_| Self::scan_ms(inner, c)), "grace": inner.grace.is_some(), "untimed": inner.untimed,
        })
    }

    /// Who has agreed, who is the host, and what is about to happen.
    fn crew_json(inner: &RoomInner) -> Value {
        let now = Instant::now();
        let until = |d: Instant| d.saturating_duration_since(now).as_millis() as u64;
        json!({
            "ready": inner.sessions.iter().map(|s| s.ready && s.connections > 0).collect::<Vec<_>>(),
            "host": inner.sessions.iter().position(|s| s.connections > 0),
            "agreed": Self::crew_agrees(inner),
            "locked_ms": inner.gate_at.map_or(0, until),
            "go_ms": inner.agreed.as_ref().map(|a| until(a.at)),
            "mission": inner.mission,
        })
    }

    /// Before the drop: who is go, and what they are flying into.
    fn recon_json(&self, inner: &RoomInner, c: &ContentRegistry) -> Option<Value> {
        let s = &inner.state;
        if !matches!(s.phase, Phase::ReconHold | Phase::BattleIntro) {
            return None;
        }
        let script = self.0.script.read().unwrap_or_else(|e| e.into_inner());
        let b = &script.briefs;
        let k = &c.waves[s.wave];
        let d = s.war.as_ref().and_then(|w| w.deployment);
        let strain = d.and_then(|d| d.strain).map(|x| wire(&x));
        let o = b.orders(c, d.map(|d| (d.kind, d.sector.map(|id| wire(&id)))), &k.id);
        Some(json!({
            "drop_ready": inner.sessions.iter().map(|x| x.connections > 0 && (x.ready || s.phase == Phase::BattleIntro)).collect::<Vec<_>>(),
            "brief": {
                "drop": s.war.as_ref().map_or(s.wave as u8 + 1, |w| w.drop), "kind": d.map(|d| d.kind),
                "code": o.code, "sector_name": o.place, "kaiju_name": k.name, "breach_strain": strain,
                "sector_modifier": o.modifier,
                "active_map_actions": map_actions_in_play(s, c),
                "flavor_text": o.text, "strain_text": strain.as_ref().and_then(|x| b.strain_addenda.get(x)),
            },
        }))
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
        Some(json!({ "type": "update", "room": room.code, "seq": seq.unwrap_or(inner.seq), "events": events, "view": view, "timer": Self::timer_json(&inner, &c), "connected": connected, "crew": Self::crew_json(&inner), "cannon": { "pilots": holding, "firing": inner.cannon_at.is_some() }, "recon": self.recon_json(&inner, &c) }).to_string())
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
    if inner.gate_at.take_if(|t| *t <= now).is_some() {
        let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
        app.check_votes(inner, &c);
        app.check_agreement(inner, &c);
        app.publish(room, inner, Vec::new());
        return;
    }
    if inner.agreed.as_ref().is_some_and(|a| a.at <= now) {
        if let Err(e) = app.move_on(room, inner) {
            tracing::warn!(room = %room.code, "could not move on: {e}");
            app.publish(room, inner, Vec::new());
        }
        return;
    }
    let grace_ms = app.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.grace_ms;
    if AppState::grace_at(inner, grace_ms).is_some_and(|g| g <= now) {
        inner.grace_due = false;
        inner.grace = Some(Duration::from_millis(grace_ms));
        inner.deadline = None;
        app.publish(room, inner, Vec::new());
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
        // Lesson over: the next one, a look at the targets, or the clock carries on where it stopped.
        AppState::run_clock(inner, left);
        let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
        let next: Vec<Value> = app.next_lesson(inner, &c).into_iter().collect();
        if next.is_empty() && inner.scan_due {
            app.start_scan(inner, &c, left);
        }
        app.publish(room, inner, next);
        return;
    }
    if let Some(left) = inner.scan.take() {
        AppState::run_clock(inner, left);
        app.publish(room, inner, Vec::new());
        return;
    }
    if inner.state.phase == Phase::CombatTurn && inner.snap.is_none() {
        app.end_turn(inner, &app.0.content.read().unwrap_or_else(|e| e.into_inner()));
        inner.snap = Some(Duration::ZERO);
        app.publish(room, inner, Vec::new());
        return;
    }
    if AppState::war_open(inner) && !inner.voting {
        // Nobody is getting anywhere with the upgrades: the vote opens all the same.
        app.start_vote(inner, &app.0.content.read().unwrap_or_else(|e| e.into_inner()));
        app.publish(room, inner, Vec::new());
        return;
    }
    inner.deadline = None;
    if let Err(e) = app.move_on(room, inner) {
        tracing::warn!(room = %room.code, "timer command failed: {e}");
    }
}

async fn timer_task(app: AppState, room: Arc<Room>) {
    loop {
        let next = {
            let inner = lock(&room.inner);
            let grace_ms = app.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.grace_ms;
            [inner.deadline, inner.cannon_at, inner.gate_at, inner.agreed.as_ref().map(|a| a.at), AppState::grace_at(&inner, grace_ms)].into_iter().flatten().min()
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
    /// Lobby: which two packs go on top of the core cards. Not after READY.
    SelectLoadoutPacks { pack_1: Kit, pack_2: Module },
    /// Lobby: the pilot's paint. Allowed after READY too, since it changes nothing but looks.
    SelectLivery { livery_id: Livery },
    /// Lobby: who speaks for this pilot's mech.
    SelectVoiceGender { gender: VoiceGender },
    UpdateAppearance { patch: AppearancePatch },
    LoadPreset { id: String },
    /// Lobby toggle.
    SetBriefing { enabled: bool },
    /// READY in the lobby, GOT IT on a slide, CONTINUE after a battle. Nothing happens until every
    /// connected pilot has said so.
    Ready { ready: bool },
    /// PRESS TO INITIATE DROP, over the helicopter pictures. There is no way back from it.
    ConfirmDropReady,
    /// Lobby, once everybody is ready: start the 3-2-1 for this mission.
    Launch { mission: Mission },
    PlayCard { card_instance_id: u32, target_bucket_id: u32 },
    UseSpecial {
        #[serde(default)]
        target: Option<u32>,
    },
    /// Done for this turn, whatever actions are left.
    EndTurn,
    EmergencyReload,
    /// Down and asking for help: lights the beacon on the TV and on every phone.
    PingReboot,
    /// Thumb on or off the Chest Cannon button.
    CannonHold { holding: bool },
    DraftPick { choice: usize },
    RelicVote { choice: usize },
    /// Who gets the prototype card.
    PrototypeVote { to: u8 },
    /// Where to drop; may be changed until the vote closes.
    SectorVote { sector: SectorId },
    /// The station's once-per-run move on the map.
    MapAction {
        #[serde(default)]
        sector: Option<SectorId>,
    },
    Leave,
    Kick { pilot_id: u8 },
    PauseTimer,
    ResumeTimer,
    /// Host (the first connected pilot) or TV: move on without waiting for the others.
    ForceAdvance {
        #[serde(default)]
        mission: Option<Mission>,
    },
    /// TV only: the Commander is finishing a sentence, so the lesson starts this much later.
    LessonDelay { ms: u64 },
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
                // Somebody is back: the crew no longer agrees without them.
                self.check_agreement(&mut inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner()));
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
        inner.sessions.push(Session { token: token.clone(), connections: 1, holding: false, ready: false, pinged: None });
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
        // Cards, triggers and reloads only while the phones say EYES DOWN. A tap that was already on its
        // way when the screen locked is dropped quietly; the fresh frame puts the card back.
        if matches!(msg, ClientMsg::PlayCard { .. } | ClientMsg::UseSpecial { .. } | ClientMsg::EndTurn | ClientMsg::EmergencyReload) && inner.state.phase == Phase::CombatTurn && !Self::running(&inner) && inner.paused.is_none() {
            self.publish(room, &mut inner, Vec::new());
            return Ok(());
        }
        // The same goes for the War Room while the TV has the floor.
        if matches!(msg, ClientMsg::DraftPick { .. } | ClientMsg::RelicVote { .. } | ClientMsg::PrototypeVote { .. } | ClientMsg::SectorVote { .. } | ClientMsg::MapAction { .. }) && inner.state.phase == Phase::WarRoom && !Self::war_open(&inner) {
            self.publish(room, &mut inner, Vec::new());
            return Ok(());
        }
        let cmd = match msg {
            ClientMsg::Ping => return Ok(()),
            ClientMsg::WaveReady { wave } => {
                if pilot.is_some() {
                    return Err("only the TV can do that".into());
                }
                if matches!(inner.state.phase, Phase::ReconHold | Phase::CombatTurn) && wave == inner.state.wave {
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
            ClientMsg::PingReboot => {
                let id = need()? as usize;
                let now = Instant::now();
                let quiet = inner.sessions[id].pinged.is_none_or(|t| now.duration_since(t) >= PING_GAP);
                if quiet && inner.state.phase == Phase::CombatTurn && !inner.state.pilots[id].standing() {
                    inner.sessions[id].pinged = Some(now);
                    self.publish(room, &mut inner, vec![json!({ "type": "reboot_ping", "pilot": id })]);
                }
                return Ok(());
            }
            ClientMsg::PauseTimer => {
                if inner.hold.is_none() && inner.snap.is_none() && inner.paused.is_none() && inner.deadline.is_some() && inner.state.phase != Phase::Briefing {
                    inner.scan_due |= inner.scan.is_some();
                    inner.paused = Self::remaining(&inner);
                    inner.jit = None;
                    inner.scan = None;
                    inner.deadline = None;
                    self.publish(room, &mut inner, Vec::new());
                }
                return Ok(());
            }
            ClientMsg::ResumeTimer => {
                if let Some(left) = inner.paused.take() {
                    inner.deadline = Some(Instant::now() + left);
                    let c = self.0.content.read().unwrap_or_else(|e| e.into_inner());
                    if inner.state.phase == Phase::CombatTurn {
                        Self::run_clock(&mut inner, left);
                        if inner.scan_due {
                            self.start_scan(&mut inner, &c, left);
                        }
                    }
                    let lesson = self.next_lesson(&mut inner, &c).into_iter().collect();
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
            ClientMsg::Ready { ready } => {
                let id = need()? as usize;
                let asks = matches!(inner.state.phase, Phase::Lobby | Phase::Briefing | Phase::WaveVictory | Phase::Defeat);
                if !asks || (ready && inner.gate_at.is_some()) {
                    return Ok(());
                }
                if ready && inner.state.phase == Phase::Lobby && inner.state.pilots[id].station.is_none() {
                    return Err("pick a station first".into());
                }
                inner.sessions[id].ready = ready;
                if !ready {
                    // Anybody can call off a launch, a forced one too.
                    inner.agreed = None;
                    inner.mission = None;
                }
                self.check_agreement(&mut inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner()));
                self.publish(room, &mut inner, Vec::new());
                return Ok(());
            }
            ClientMsg::ConfirmDropReady => {
                let id = need()? as usize;
                if inner.state.phase != Phase::ReconHold || std::mem::replace(&mut inner.sessions[id].ready, true) {
                    return Ok(());
                }
                self.check_agreement(&mut inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner()));
                self.publish(room, &mut inner, vec![json!({ "type": "drop_ready", "pilot": id })]);
                return Ok(());
            }
            ClientMsg::Launch { mission } => {
                need()?;
                if inner.state.phase != Phase::Lobby || !Self::crew_agrees(&inner) {
                    return Err("the whole crew has to be ready first".into());
                }
                if inner.agreed.is_none() {
                    inner.mission = Some(mission);
                    self.check_agreement(&mut inner, &self.0.content.read().unwrap_or_else(|e| e.into_inner()));
                    self.publish(room, &mut inner, Vec::new());
                }
                return Ok(());
            }
            ClientMsg::ForceAdvance { mission } => {
                if pilot.is_some() && pilot.map(usize::from) != host {
                    return Err("only the host can do that".into());
                }
                if inner.state.phase == Phase::Lobby {
                    return self.force_launch(room, &mut inner, mission.unwrap_or(Mission::Live));
                }
                // The TV is still loading what the squad would drop on.
                if inner.state.phase == Phase::ReconHold && inner.hold.is_some() {
                    return Ok(());
                }
                // The aftermath and the launch run their course.
                if inner.state.phase == Phase::WarRoom && !Self::war_open(&inner) {
                    return Ok(());
                }
                return self.move_on(room, &mut inner);
            }
            ClientMsg::LessonDelay { ms } => {
                if pilot.is_some() {
                    return Err("only the TV can do that".into());
                }
                if inner.jit.is_some() {
                    inner.deadline = inner.deadline.map(|d| d + Duration::from_millis(ms.min(MAX_HANDOVER_MS)));
                    self.publish(room, &mut inner, Vec::new());
                }
                return Ok(());
            }
            ClientMsg::SetBriefing { enabled } => Command::SetBriefing { enabled },
            ClientMsg::LoadPreset { id } => {
                let preset = read_preset(&self.0.cfg.presets_dir, &id).ok_or("unknown preset")?;
                let a = preset.appearance;
                let patch = AppearancePatch {
                    name: Some(a.name),
                    // Everyone fights in the signature mechs: an old look cannot bring back another body.
                    chassis_id: None,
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
            ClientMsg::ClaimStation { station } => {
                // Moving to another seat takes back a READY.
                let id = need()?;
                if inner.state.phase == Phase::Lobby {
                    inner.sessions[id as usize].ready = false;
                }
                Command::ClaimStation { pilot_id: id, station }
            }
            ClientMsg::SelectLoadoutPacks { pack_1, pack_2 } => {
                let id = need()?;
                if inner.state.phase != Phase::Lobby || inner.sessions[id as usize].ready {
                    return Err("loadout is locked — tap UNREADY first".into());
                }
                Command::SelectLoadoutPacks { pilot_id: id, pack_1, pack_2 }
            }
            ClientMsg::SelectLivery { livery_id } => Command::SelectLivery { pilot_id: need()?, livery_id },
            ClientMsg::SelectVoiceGender { gender } => Command::SelectVoiceGender { pilot_id: need()?, gender },
            ClientMsg::UpdateAppearance { patch } => Command::UpdateAppearance { pilot_id: need()?, patch },
            ClientMsg::PlayCard { card_instance_id, target_bucket_id } => Command::PlayCard { pilot_id: need()?, card_instance_id, target_bucket_id },
            ClientMsg::UseSpecial { target } => Command::UseSpecial { pilot_id: need()?, target },
            ClientMsg::EndTurn => Command::EndTurn { pilot_id: need()? },
            ClientMsg::EmergencyReload => Command::EmergencyReload { pilot_id: need()? },
            ClientMsg::DraftPick { choice } => Command::DraftPick { pilot_id: need()?, choice },
            ClientMsg::RelicVote { choice } => Command::RelicVote { pilot_id: need()?, choice },
            ClientMsg::PrototypeVote { to } => Command::PrototypeVote { pilot_id: need()?, to },
            ClientMsg::SectorVote { sector } => Command::SectorVote { pilot_id: need()?, sector },
            ClientMsg::MapAction { sector } => Command::MapAction { pilot_id: need()?, sector },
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
        let mut inner = lock(&room.inner);
        inner.tvs += 1;
        // Back in the middle of a load, or over the drop zone, which it has to load again: it gets the full time.
        if inner.tvs == 1 && inner.state.phase == Phase::ReconHold && app.0.cfg.turn_ms.is_none() {
            inner.hold = Some(0);
            inner.agreed = None;
        }
        if inner.tvs == 1 && inner.hold.is_some() && inner.paused.is_none() {
            let ms = app.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.wave_ready_fallback_ms;
            inner.deadline = Some(Instant::now() + Duration::from_millis(ms));
            room.wake.notify_one();
        }
        drop(inner);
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
        // A page that reloads is back in a moment. A display that is gone must not keep the crew waiting.
        if inner.tvs == 0 && inner.hold.is_some() {
            let ms = app.0.content.read().unwrap_or_else(|e| e.into_inner()).balance.timers.tv_back_ms;
            let soon = Instant::now() + Duration::from_millis(ms);
            inner.deadline = inner.deadline.map(|d| d.min(soon));
            room.wake.notify_one();
        }
    }
    if let Who::Pilot(token) = &who {
        let mut inner = lock(&room.inner);
        if let Some(s) = inner.sessions.iter_mut().find(|s| &s.token == token) {
            s.connections = s.connections.saturating_sub(1);
            s.holding &= s.connections > 0;
            // One phone fewer may be all the crew was waiting for, or the end of a hold.
            let c = app.0.content.read().unwrap_or_else(|e| e.into_inner());
            app.check_cannon(&mut inner, &c);
            app.check_votes(&mut inner, &c);
            app.check_agreement(&mut inner, &c);
            app.publish(&room, &mut inner, Vec::new());
        }
    }
}

// ------------------------------------------------------------------ http api

static LAN_HOST: RwLock<Option<String>> = RwLock::new(None);

/// Address for join links when the display runs on this very device. The host app sets it, because on
/// an iPhone or iPad the default route may be the mobile network or a VPN that players cannot reach.
pub fn set_lan_host(host: Option<String>) {
    *LAN_HOST.write().unwrap_or_else(|e| e.into_inner()) = host;
}

fn lan_ip() -> Option<String> {
    if let Some(host) = LAN_HOST.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(host);
    }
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
    // Behind an HTTPS proxy (`tailscale serve`) the QR code must say https too: that port speaks nothing else.
    let proto = if headers.get("x-forwarded-proto").is_some_and(|v| v == "https") { "https" } else { "http" };
    match port {
        Some(p) => format!("{proto}://{name}:{p}"),
        None => format!("{proto}://{name}"),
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
    Json(json!({ "code": room.code, "tv_url": format!("{base}/tv?room={}", room.code), "join_url": format!("{base}/play?room={}", room.code), "phase": v.phase, "player_count": v.player_count, "pilots": v.pilots, "stations": v.stations, "appearance": v.appearance, "timer": AppState::timer_json(&inner, &c) })).into_response()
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
    let packs_well = SizeAbove::new(1024)
        .and(NotForContentType::IMAGES)
        .and(NotForContentType::const_new("model/"))
        .and(NotForContentType::const_new("audio/"))
        .and(NotForContentType::const_new("video/"))
        .and(NotForContentType::const_new("font/"))
        .and(NotForContentType::const_new("application/octet-stream"));
    Router::new()
        .route("/api/health", get(|| async { Json(json!({ "ok": true })) }))
        .route("/api/rooms", post(create_room))
        .route("/api/rooms/{code}", get(get_room))
        .route("/api/content", get(get_content))
        .route("/api/presets", get(list_presets).post(save_preset))
        .route("/dev/reload-content", post(reload_content))
        .merge(studio::routes())
        .route("/ws", get(ws_handler))
        .route_service("/tv", ServeFile::new(web.join("tv.html")))
        .route_service("/studio", ServeFile::new(web.join("studio.html")))
        .route_service("/play", ServeFile::new(web.join("play.html")))
        .fallback_service(ServeDir::new(&web).append_index_html_on_directories(true))
        // Pages, scripts and wasm shrink to a third. Models, pictures and sound are packed already.
        .layer(CompressionLayer::new().quality(CompressionLevel::Fastest).compress_when(packs_well))
        .layer(axum::middleware::map_response(fresh))
        .layer(CorsLayer::permissive())
        .with_state(app)
}

/// Browsers keep their copy but ask whether it is still good: pages and models keep their names when they change.
async fn fresh(mut r: Response) -> Response {
    r.headers_mut().entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-cache"));
    r
}

pub async fn serve(listener: tokio::net::TcpListener, app: AppState) -> std::io::Result<()> {
    axum::serve(listener, router(app)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_links_follow_the_scheme_of_the_proxy() {
        let mut h = HeaderMap::new();
        h.insert(header::HOST, "tv.example.ts.net:8444".parse().unwrap());
        assert_eq!(public_base(&h), "http://tv.example.ts.net:8444");
        h.insert("x-forwarded-proto", "https".parse().unwrap());
        assert_eq!(public_base(&h), "https://tv.example.ts.net:8444");
    }
}
