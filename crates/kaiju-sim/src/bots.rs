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
    /// Getting everybody's thumb on the Sync Beam button.
    pub sync: (u64, u64),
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
            Policy::Coordinated => Pace { settle: (1200, 2200), act: (2800, 4600), sync: (1600, 2800), crowd_pct: 24, sloppy_pct: 6, special_pct: 85 },
            Policy::Casual => Pace { settle: (2000, 4000), act: (3600, 6400), sync: (2500, 6000), crowd_pct: 9, sloppy_pct: 25, special_pct: 45 },
        }
    }
}

pub fn between(rng: &mut state::Rng, (a, b): (u64, u64)) -> u64 {
    a + rng.below((b - a) as usize + 1) as u64
}

/// Icons of `card` that would land in `bucket`, and how many would be wasted altogether.
fn landing(s: &GameState, c: &ContentRegistry, card: CardIdx, bucket: &Bucket) -> (i32, i32) {
    let mut open: Vec<(u32, Symbol)> = s.active_buckets().flat_map(|b| b.open_symbols().map(|x| (b.id, x))).collect();
    let mut here = 0;
    let mut lost = 0;
    let mut syms = c.card(card).symbols.clone();
    syms.sort_by_key(|x| *x == Symbol::Wild);
    for sym in syms {
        let fits = |x: &(u32, Symbol)| sym == Symbol::Wild || x.1 == sym;
        if let Some(i) = open.iter().position(|x| x.0 == bucket.id && fits(x)) {
            open.remove(i);
            here += 1;
        } else if let Some(i) = open.iter().position(fits) {
            open.remove(i);
        } else {
            lost += 1;
        }
    }
    (here, lost)
}

pub fn choose(s: &GameState, c: &ContentRegistry, i: usize, policy: Policy, left_ms: u64, rng: &mut state::Rng) -> Option<Command> {
    let pace = policy.pace();
    let id = i as u8;
    let danger_left: usize = s.active_buckets().filter(|b| b.kind == BucketKind::Danger).map(Bucket::left).sum();
    if can_reload(s, i) {
        // A plate is a fair price while there is a danger to stop or enough hull to spare.
        let worth = left_ms > 4000 && (s.hull_plates >= 3 || danger_left > 0);
        return worth.then_some(Command::EmergencyReload { pilot_id: id });
    }
    if special_usable(s, c, i) && rng.below(100) < pace.special_pct {
        let kind = s.pilots[i].station.map(|st| c.stations[st as usize].special);
        let good = policy == Policy::Casual
            || match kind {
                Some(SpecialKind::Fortress) => danger_left >= 3 || left_ms < 6000,
                Some(SpecialKind::Cleave) => s.active_buckets().flat_map(|b| b.open_symbols().collect::<Vec<_>>()).filter(|x| *x == Symbol::Strike).count() >= 2,
                Some(SpecialKind::Reload) => s.pilots.iter().filter(|p| p.discard.len() >= 4).count() * 2 >= s.pilots.len(),
                Some(SpecialKind::Overdrive) => left_ms < 9000,
                _ => true,
            };
        if good {
            return Some(Command::UseSpecial { pilot_id: id });
        }
    }
    let mut options: Vec<(i32, Command)> = Vec::new();
    for h in &s.pilots[i].hand {
        for b in s.active_buckets() {
            let (here, lost) = landing(s, c, h.card, b);
            if here == 0 {
                continue;
            }
            let wilds = c.card(h.card).symbols.iter().filter(|x| **x == Symbol::Wild).count() as i32;
            let urgent = if b.kind == BucketKind::Danger { 30 } else { 12 + (b.filled() * 8 / b.total()) as i32 };
            let score = here * urgent - lost * 14 - wilds * 6 + rng.below(6) as i32;
            options.push((score, Command::PlayCard { pilot_id: id, card_instance_id: h.id, target_bucket_id: b.id }));
        }
    }
    if options.is_empty() {
        return None;
    }
    if rng.below(100) < pace.sloppy_pct {
        let k = rng.below(options.len());
        return Some(options.swap_remove(k).1);
    }
    options.into_iter().max_by_key(|o| o.0).map(|o| o.1)
}
