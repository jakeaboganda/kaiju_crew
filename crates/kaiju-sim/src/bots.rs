//! Crew models. A bot sees what a player sees — its hand and the buckets — and picks one action.

use kaiju_engine::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
#[value(rename_all = "snake_case")]
pub enum Policy {
    /// A crew that talks: covers dangers first, avoids waste, uses specials when they count.
    Coordinated,
    /// A party: slower hands, off-target plays, specials noticed late.
    Casual,
}

/// Human pacing, in milliseconds.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// Reading the new buckets at the start of a turn.
    pub settle: (u64, u64),
    /// From one action to the next: look up, decide, tap, tap.
    pub act: (u64, u64),
    /// Extra time per crew mate beyond two: more talking over each other, more fumbled doubles.
    pub crowd_pct: u64,
    /// Chance that a play is just any legal play.
    pub sloppy_pct: usize,
    /// Chance per action that a charged special is noticed.
    pub special_pct: usize,
}

impl Policy {
    pub fn pace(self) -> Pace {
        match self {
            Policy::Coordinated => Pace { settle: (1200, 2200), act: (2800, 4600), crowd_pct: 18, sloppy_pct: 6, special_pct: 85 },
            Policy::Casual => Pace { settle: (2000, 4000), act: (3600, 6400), crowd_pct: 18, sloppy_pct: 25, special_pct: 45 },
        }
    }
}

pub fn between(rng: &mut state::Rng, (a, b): (u64, u64)) -> u64 {
    a + rng.below((b - a) as usize + 1) as u64
}

/// Most open slots showing `symbol` on one bucket.
fn most(s: &GameState, of: impl Fn(&Bucket) -> bool, symbol: Symbol) -> usize {
    s.active_buckets().filter(|b| of(b)).map(|b| b.open_symbols().filter(|x| *x == symbol).count()).max().unwrap_or(0)
}

/// Slots `card` would fill in `bucket` (passives included), slots it would fill elsewhere, and icons wasted.
fn landing(s: &GameState, c: &ContentRegistry, i: usize, card: CardIdx, bucket: &Bucket) -> (i32, i32, i32) {
    let mut open: Vec<(u32, BucketKind, Symbol)> = s.active_buckets().flat_map(|b| b.open_symbols().map(|x| (b.id, b.kind, x))).collect();
    let passive = s.pilots[i].station.map(|st| c.stations[st as usize].passive);
    let (mut here, mut away, mut lost) = (0, 0, 0);
    let mut shells = 1;
    let mut syms = c.card(card).symbols.clone();
    syms.sort_by_key(|x| *x == Symbol::Wild);
    for sym in syms {
        let natural = |x: &(u32, BucketKind, Symbol)| state::fits(x.2, sym);
        let any = |x: &(u32, BucketKind, Symbol)| natural(x) || wild_on(s, c, i, x.1, sym);
        let own = |x: &(u32, BucketKind, Symbol)| x.0 == bucket.id;
        let at = open.iter().position(|x| own(x) && natural(x)).or_else(|| open.iter().position(|x| own(x) && any(x))).or_else(|| open.iter().position(any));
        let Some(at) = at else {
            lost += 1;
            continue;
        };
        let (id, kind, _) = open.remove(at);
        let mut count = |id: u32| if id == bucket.id { here += 1 } else { away += 1 };
        count(id);
        let extra = match passive {
            Some(PassiveKind::Guardian) if sym == Symbol::Shield && kind == BucketKind::Danger => open.iter().position(|x| x.0 == id && natural(x)),
            Some(PassiveKind::Breaker) if sym == Symbol::Strike && kind == BucketKind::Part => open.iter().position(|x| x.0 == id && natural(x)),
            Some(PassiveKind::Siege) if sym == Symbol::Charge && shells > 0 => open.iter().position(|x| x.0 != id).inspect(|_| shells -= 1),
            _ => None,
        };
        if let Some(e) = extra {
            count(open.remove(e).0);
        }
    }
    (here, away, lost)
}

/// Two actions a turn: a bot spends them where they decide something, and only ever ends its turn when
/// nothing it holds fits.
pub fn choose(s: &GameState, c: &ContentRegistry, i: usize, policy: Policy, rng: &mut state::Rng) -> Option<Command> {
    let pace = policy.pace();
    let id = i as u8;
    let danger_left: usize = s.active_buckets().filter(|b| b.kind == BucketKind::Danger).map(Bucket::left).sum();
    let end = Command::EndTurn { pilot_id: id };
    let down = s.pilots.iter().any(|p| !p.standing());
    if can_reload(s, i) {
        return Some(Command::EmergencyReload { pilot_id: id });
    }
    if special_usable(s, c, i) && rng.below(100) < pace.special_pct {
        let kind = s.pilots[i].station.map(|st| c.stations[st as usize].special);
        let good = policy == Policy::Casual
            || match kind {
                // Worth it once it does at least what a card would.
                Some(SpecialKind::Intercept) => danger_left >= 2,
                Some(SpecialKind::Cleave) => most(s, |b| matches!(b.kind, BucketKind::Part | BucketKind::Core), Symbol::Strike) >= 2,
                Some(SpecialKind::Breach) => most(s, |b| b.kind != BucketKind::Reboot, Symbol::Thrust) >= 2 || s.active_buckets().any(Bucket::is_locked),
                Some(SpecialKind::Overcharge) => down || s.pilots.iter().any(|p| p.standing() && p.hand.len() + p.draw_pile.len() <= 2),
                Some(SpecialKind::Barrage) => s.active_buckets().filter(|b| matches!(b.kind, BucketKind::Part | BucketKind::Core)).count() >= 2 || rng.below(100) < 40,
                _ => true,
            };
        if good {
            return Some(Command::UseSpecial { pilot_id: id, target: None });
        }
    }
    // Icons the squad can still bring to one target this turn, roughly.
    let reach: usize = s.pilots.iter().filter(|p| p.active()).map(|p| 2 * p.actions as usize).sum();
    let mut options: Vec<(i32, Command)> = Vec::new();
    let iced = s.pilots[i].iced;
    for h in s.pilots[i].hand.iter().filter(|h| iced != Some(h.id)) {
        for b in s.active_buckets() {
            let (here, away, lost) = landing(s, c, i, h.card, b);
            if here == 0 {
                continue;
            }
            let wilds = c.card(h.card).symbols.iter().filter(|x| **x == Symbol::Wild).count() as i32;
            let urgent = match b.kind {
                // Hopeless blocks are left alone: better a part off than half a shield.
                BucketKind::Danger if b.left() <= reach => 30,
                BucketKind::Danger => 8,
                BucketKind::Reboot => 26,
                _ => 12 + (b.filled() * 8 / b.total()) as i32,
            };
            // A Wild also breaks the ice.
            let ice = i32::from(iced.is_some() && wilds > 0) * 12;
            let score = ice + here * urgent + away * 9 - lost * 14 - wilds * 6 + rng.below(6) as i32;
            options.push((score, Command::PlayCard { pilot_id: id, card_instance_id: h.id, target_bucket_id: b.id }));
        }
    }
    if options.is_empty() {
        return Some(end);
    }
    if rng.below(100) < pace.sloppy_pct {
        let k = rng.below(options.len());
        return Some(options.swap_remove(k).1);
    }
    options.into_iter().max_by_key(|o| o.0).map(|o| o.1)
}
