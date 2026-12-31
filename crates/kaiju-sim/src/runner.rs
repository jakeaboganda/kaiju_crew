//! Plays whole runs against a simulated clock.

use kaiju_engine::*;

use crate::bots::{between, choose, Policy};

#[derive(Debug, Clone, Copy, Default)]
pub struct WaveLog {
    pub cleared: bool,
    pub turns: u32,
    pub plates_lost: u32,
    pub reloads: u32,
    pub downs: u32,
    pub reboots: u32,
    /// Turns under a rampage.
    pub rampage: u32,
    /// Combat clock actually used.
    pub clock_ms: u64,
    pub early: u32,
    /// Cards played by the whole crew.
    pub cards: u32,
}

#[derive(Debug, Clone, Default)]
pub struct RunLog {
    pub waves: Vec<WaveLog>,
    pub victory: bool,
    /// Turns that opened with nobody able to do anything while cards were left somewhere.
    pub starved: u32,
    /// Moments when a crew with cards in hand had no legal play and the turn was not over.
    pub stuck: u32,
}

/// Play waves `0..=last`. `stations` are indices into the registry, one per pilot. `tempo` stretches
/// every human delay, in percent: 100 is the policy's own pace, 70 a quick crew.
pub fn run(c: &ContentRegistry, stations: &[usize], policy: Policy, seed: u64, last: usize, tempo: u64) -> RunLog {
    let mut s = GameState::new(seed, c);
    // The bots' own dice, independent of the engine's.
    let mut rng = state::Rng::new(seed ^ 0x9e37_79b9_7f4a_7c15);
    let go = |s: &mut GameState, cmd: Command| apply_command(s, c, cmd).unwrap_or_default();
    for (i, st) in stations.iter().enumerate() {
        go(&mut s, Command::AddPilot { name: format!("P{i}") });
        go(&mut s, Command::ClaimStation { pilot_id: i as u8, station: c.stations[*st].id.clone() });
    }
    go(&mut s, Command::SetBriefing { enabled: false });
    go(&mut s, Command::StartRun);
    let mut log = RunLog { waves: vec![WaveLog::default()], ..Default::default() };
    let pace = policy.pace();
    let crowd = (100 + pace.crowd_pct * (stations.len() as u64 - 2)) * tempo;
    let n = stations.len();
    loop {
        match s.phase {
            Phase::CombatTurn => {
                let limit = c.waves[s.wave].clock_ms(n, &c.balance.timers);
                let mut now = 0;
                // Targets are readable for `scan_ms` before the clock starts.
                let mut next: Vec<u64> = (0..n).map(|_| (between(&mut rng, pace.settle) * tempo / 100).saturating_sub(c.balance.timers.scan_ms)).collect();
                // A decision lands a moment after it was made; by then a crew mate may have taken the slot.
                let mut intent: Vec<Option<Command>> = vec![None; n];
                if !anyone_can_act(&s, c) && s.pilots.iter().any(|p| p.standing() && !p.out_of_cards()) {
                    log.starved += 1;
                }
                let w = log.waves.last_mut().expect("a wave is always open");
                w.turns += 1;
                w.rampage += u32::from(s.wave_turn >= s.row(c).turns);
                while s.phase == Phase::CombatTurn && !s.all_clear() && !s.orders_locked() {
                    let i = (0..n).filter(|i| s.pilots[*i].active()).min_by_key(|i| next[*i]).unwrap_or(0);
                    let t = next[i];
                    if t >= limit {
                        now = limit;
                        break;
                    }
                    now = t;
                    if !anyone_can_act(&s, c) {
                        if s.pilots.iter().any(|p| p.active() && !p.hand.is_empty()) {
                            log.stuck += 1;
                        }
                        // The server cuts the clock short here.
                        now = (now + c.balance.timers.stranded_ms).min(limit);
                        break;
                    }
                    let Some(cmd) = intent[i].take() else {
                        intent[i] = choose(&s, c, i, policy, &mut rng);
                        next[i] = now + between(&mut rng, pace.act) * crowd / 20_000;
                        continue;
                    };
                    next[i] = now + between(&mut rng, pace.act) * crowd / 20_000;
                    for e in go(&mut s, cmd) {
                        match e.kind {
                            EventKind::PlatesChanged { delta: -1, .. } => w.plates_lost += 1,
                            EventKind::MechRebooted { .. } => w.reboots += 1,
                            EventKind::EmergencyReload { .. } => w.reloads += 1,
                            EventKind::CardPlayed { .. } => w.cards += 1,
                            _ => {}
                        }
                    }
                }
                w.clock_ms += now;
                w.early += u32::from(now < limit);
                let end = if s.phase == Phase::ChestCannon { Command::FireChestCannon } else { Command::ResolveTurn };
                for e in go(&mut s, end) {
                    match e.kind {
                        EventKind::PlatesChanged { delta: -1, .. } => w.plates_lost += 1,
                        EventKind::MechDowned { .. } => w.downs += 1,
                        _ => {}
                    }
                }
            }
            Phase::BattleIntro | Phase::TurnClimax | Phase::WaveVictory | Phase::WaveOutro => {
                let wave = s.wave;
                go(&mut s, Command::AdvanceTurn);
                if s.phase == Phase::WaveVictory {
                    log.waves[wave].cleared = true;
                    if s.won || wave == last {
                        log.victory = s.won;
                        return log;
                    }
                    log.waves.push(WaveLog::default());
                }
            }
            Phase::CardDraft => {
                for i in 0..n {
                    let k = rng.below(s.draft.offers[i].len());
                    go(&mut s, Command::DraftPick { pilot_id: i as u8, choice: k });
                }
                go(&mut s, Command::ForceAdvance);
            }
            Phase::RelicVote => {
                let k = rng.below(s.relic_vote.offers.len());
                for i in 0..n {
                    go(&mut s, Command::RelicVote { pilot_id: i as u8, choice: k });
                }
                go(&mut s, Command::ForceAdvance);
            }
            Phase::ChestCannon | Phase::Lobby | Phase::Briefing | Phase::Defeat => return log,
        }
    }
}

/// Every way to seat `n` pilots at six stations, with or without somebody at `aegis`.
pub fn crews(n: usize, aegis: usize, with: bool) -> Vec<Vec<usize>> {
    (0u32..64).filter(|m| m.count_ones() as usize == n && (m >> aegis & 1 == 1) == with).map(|m| (0..6).filter(|i| m >> i & 1 == 1).collect()).collect()
}
