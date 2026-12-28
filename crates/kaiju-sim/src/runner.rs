//! Plays whole runs against a simulated clock.

use kaiju_engine::*;

use crate::bots::{between, choose, Policy};

#[derive(Debug, Clone, Copy, Default)]
pub struct WaveLog {
    pub cleared: bool,
    pub turns: u32,
    pub plates_lost: u32,
    pub reloads: u32,
    pub syncs: u32,
    /// Combat clock actually used.
    pub clock_ms: u64,
    pub early: u32,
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

/// Play waves `0..=last`. `stations` are indices into the registry, one per pilot.
pub fn run(c: &ContentRegistry, stations: &[usize], policy: Policy, seed: u64, last: usize) -> RunLog {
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
    let crowd = 100 + pace.crowd_pct * (stations.len() as u64 - 2);
    let n = stations.len();
    loop {
        match s.phase {
            Phase::CombatTurn => {
                let plates = s.hull_plates;
                let mut limit = c.waves[s.wave].turn_ms;
                let mut now = 0;
                let mut next: Vec<u64> = (0..n).map(|_| between(&mut rng, pace.settle)).collect();
                let mut sync_at: Option<u64> = None;
                // A decision lands a moment after it was made; by then a crew mate may have taken the slot.
                let mut intent: Vec<Option<Command>> = vec![None; n];
                if !anyone_can_act(&s, c) && s.pilots.iter().any(|p| !p.out_of_cards()) {
                    log.starved += 1;
                }
                let w = log.waves.last_mut().expect("a wave is always open");
                w.turns += 1;
                while !s.all_clear() && !s.core_cleared() {
                    if s.sync_pips >= c.balance.sync_max && sync_at.is_none() {
                        sync_at = Some(now + between(&mut rng, pace.sync));
                    }
                    let i = (0..n).min_by_key(|i| next[*i]).unwrap_or(0);
                    let t = next[i].min(sync_at.unwrap_or(u64::MAX));
                    if t >= limit {
                        now = limit;
                        break;
                    }
                    now = t;
                    if sync_at == Some(t) {
                        // Worth saving when the crew is nearly done anyway.
                        let left: usize = s.active_buckets().map(Bucket::left).sum();
                        if left > n || policy == Policy::Casual || limit - now < 5000 {
                            go(&mut s, Command::FireSyncBeam);
                            w.syncs += 1;
                            sync_at = None;
                        } else {
                            sync_at = Some(now + 1500);
                        }
                        continue;
                    }
                    if !anyone_can_act(&s, c) {
                        if s.pilots.iter().any(|p| !p.hand.is_empty()) {
                            log.stuck += 1;
                        }
                        // The server cuts the clock short here.
                        now = (now + c.balance.timers.stranded_ms).min(limit);
                        break;
                    }
                    let Some(cmd) = intent[i].take() else {
                        intent[i] = choose(&s, c, i, policy, limit - now, &mut rng);
                        next[i] = now + between(&mut rng, pace.act) * crowd / 200;
                        continue;
                    };
                    next[i] = now + between(&mut rng, pace.act) * crowd / 200;
                    for e in go(&mut s, cmd) {
                        match e.kind {
                            EventKind::ClockExtended { ms } => limit += u64::from(ms),
                            EventKind::EmergencyReload { .. } => w.reloads += 1,
                            _ => {}
                        }
                    }
                }
                w.clock_ms += now;
                w.early += u32::from(now < limit);
                go(&mut s, Command::ResolveTurn);
                w.plates_lost += u32::from(plates.saturating_sub(s.hull_plates));
            }
            Phase::TurnClimax => {
                let wave = s.wave;
                go(&mut s, Command::AdvanceTurn);
                if s.phase != Phase::CombatTurn && s.phase != Phase::Defeat {
                    log.waves[wave].cleared = true;
                    if s.phase == Phase::Victory || wave == last {
                        log.victory = s.phase == Phase::Victory;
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
            }
            Phase::RelicVote => {
                let k = rng.below(s.relic_vote.offers.len());
                for i in 0..n {
                    go(&mut s, Command::RelicVote { pilot_id: i as u8, choice: k });
                }
            }
            _ => return log,
        }
    }
}

/// Every way to seat `n` pilots at six stations.
pub fn crews(n: usize) -> Vec<Vec<usize>> {
    (0u32..64).filter(|m| m.count_ones() as usize == n).map(|m| (0..6).filter(|i| m >> i & 1 == 1).collect()).collect()
}
