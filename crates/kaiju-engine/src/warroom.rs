//! What happens between the drops: the aftermath, the upgrades, the vote and the launch. Also the small
//! print of sectors and strains that the turn engine calls into.

use crate::campaign::*;
use crate::content::{CardIdx, ContentRegistry, PassiveKind, Symbol};
use crate::engine::{passive, special_max, Eng, Res};
use crate::error::EngineError;
use crate::event::EventKind;
use crate::state::*;

/// This pilot is through with the upgrades and may vote.
pub fn prep_done(state: &GameState, pilot: usize) -> bool {
    let Some(w) = &state.war else { return false };
    let drafted = || state.draft.picks.get(pilot).is_some_and(Option::is_some);
    match w.prep {
        Prep::None => true,
        Prep::Draft => drafted(),
        Prep::Relic => state.relic_vote.votes.get(pilot).is_some_and(Option::is_some),
        Prep::DraftPrototype => drafted() && w.prototype_votes.get(pilot).is_some_and(Option::is_some),
    }
}

/// Would this pilot's map action change anything? It is only ever spent on something.
pub fn map_action_ready(state: &GameState, content: &ContentRegistry, pilot: usize) -> bool {
    let Some(w) = &state.war else { return false };
    if state.phase != Phase::WarRoom || w.deployment.is_some() || !prep_done(state, pilot) || w.action_used.get(pilot).copied().unwrap_or(true) {
        return false;
    }
    match passive(state, content, pilot) {
        Some(PassiveKind::Tactician) => w.is_static(),
        Some(PassiveKind::Guardian) => w.drop <= DROPS && at_risk(w).next().is_some(),
        Some(PassiveKind::Support) => w.drop <= DROPS,
        // Something on the map has to be padlocked. Under static nobody knows, so it may be tried.
        Some(PassiveKind::Siege) => w.is_static() || w.sectors.iter().filter_map(|s| s.breach).any(|b| has_locks(content, b.kaiju, b.strain)),
        Some(_) => true,
        None => false,
    }
}

fn at_risk(w: &WarRoomState) -> impl Iterator<Item = (SectorId, Breach)> + '_ {
    w.sectors.iter().filter_map(|s| s.breach.map(|b| (s.id, b))).filter(|x| x.1.blackout_risk)
}

fn has_locks(c: &ContentRegistry, kaiju: u8, strain: Option<BreachStrain>) -> bool {
    let w = &c.waves[usize::from(kaiju)];
    strain == Some(BreachStrain::Armored) || w.danger_locks || w.parts.iter().any(|p| p.active && p.locked)
}

/// The card an upgrade takes the place of: a single icon the station is not about, as long as the
/// deck keeps all four icons.
pub(crate) fn weakest(state: &GameState, content: &ContentRegistry, i: usize, card: CardIdx) -> Option<usize> {
    let p = &state.pilots[i];
    let own = p.station.map(|s| content.stations[usize::from(s)].signature);
    let covered = |out: usize| Symbol::BASE.iter().all(|s| content.card(card).symbols.contains(s) || p.deck.iter().enumerate().any(|(k, x)| k != out && content.card(*x).symbols.contains(s)));
    let worth = |k: usize| {
        let d = content.card(p.deck[k]);
        let icons: usize = d.symbols.iter().map(|s| if *s == Symbol::Wild { 4 } else if Some(*s) == own { 3 } else { 2 }).sum();
        icons + usize::from(d.reload + d.charge)
    };
    (0..p.deck.len()).filter(|k| covered(*k)).min_by_key(|k| (worth(*k), *k))
}

impl Eng<'_> {
    fn war(&mut self) -> Result<&mut WarRoomState, EngineError> {
        let phase = self.s.phase;
        self.s.war.as_mut().ok_or(EngineError::WrongPhase(phase))
    }

    /// The War Room is open for choices, and asks for this kind of upgrade.
    pub(crate) fn war_prep(&self, wanted: impl Fn(Prep) -> bool) -> bool {
        self.s.phase == Phase::WarRoom && self.s.war.as_ref().is_some_and(|w| w.deployment.is_none() && wanted(w.prep))
    }

    // ------------------------------------------------------------------ aftermath

    pub(crate) fn open_first_war_room(&mut self) {
        self.s.war = Some(WarRoomState::new(self.s.pilots.len()));
        self.surface();
        self.show_map();
    }

    /// The doors open on the map: repairs, what the last battle won and lost, and what comes next.
    pub(crate) fn open_war_room(&mut self) {
        let c = self.c;
        let doom = c.campaign.doom;
        let Some(mut w) = self.s.war.take() else { return };
        let Some(d) = w.deployment.take() else {
            self.s.war = Some(w);
            return;
        };
        w.report.clear();
        w.bonus_loaded = 0;
        w.scanned = false;
        // Read before anything changes: this is what the apex inherits.
        let ignored: Vec<(SectorId, Breach)> = w.sectors.iter().filter(|s| Some(s.id) != d.sector || d.kind != DropKind::Sector).filter_map(|s| s.breach.map(|b| (s.id, b))).collect();
        let mut heirs: Vec<Breach> = ignored.iter().map(|x| x.1).filter(|b| b.strain.is_some()).collect();
        let mut extra = 0;
        let sink = |w: &mut WarRoomState, by: u8| {
            let to = w.doom.saturating_sub(by);
            if to != w.doom {
                w.report.push(WarBeat::Doom { from: w.doom, to });
                w.doom = to;
            }
        };
        match (d.kind, d.sector) {
            (DropKind::Sector, Some(id)) => {
                let s = w.sector_mut(id);
                s.breach = None;
                s.status = SectorStatus::Online;
                w.report.push(WarBeat::Saved { sector: id, boosted: d.overclocked });
                let r = c.campaign.rules;
                match id {
                    SectorId::NavalDrydock => extra = 1 + u8::from(d.overclocked),
                    SectorId::PowerGrid => w.precharged_drops = 1 + u8::from(d.overclocked),
                    SectorId::MunitionsDepot => w.bonus_ammo = if d.overclocked { r.bonus_ammo_boosted } else { r.bonus_ammo },
                    SectorId::CommsArray => w.extra_choices = 1 + usize::from(d.overclocked),
                    SectorId::RiftBarrier => sink(&mut w, if d.overclocked { doom.rift_saved_boosted } else { doom.rift_saved }),
                }
                let mut rise = if ignored.is_empty() { 0 } else { doom.ignored };
                for (id, b) in ignored {
                    if d.shielded == Some(id) {
                        w.report.push(WarBeat::Held { sector: id });
                    } else if b.blackout_risk {
                        let s = w.sector_mut(id);
                        s.breach = None;
                        s.status = SectorStatus::Blackout;
                        rise += if id == SectorId::RiftBarrier { doom.rift_blackout } else { doom.blackout };
                        w.report.push(WarBeat::Blackout { sector: id });
                    } else {
                        let strain = b.strain.unwrap_or_else(|| self.new_strain(&w));
                        w.sector_mut(id).breach = Some(Breach { strain: Some(strain), blackout_risk: true, ..b });
                        w.report.push(WarBeat::Mutated { sector: id, strain: Some(strain) });
                    }
                }
                let to = (w.doom + rise).min(doom.max);
                if to != w.doom {
                    w.report.push(WarBeat::Doom { from: w.doom, to });
                    w.doom = to;
                }
                w.drop += 1;
                w.heir = strongest(&heirs);
            }
            _ => {
                w.report.push(WarBeat::Defended);
                sink(&mut w, doom.defended);
            }
        }
        if w.doom >= doom.surge && !w.surge {
            w.surge = true;
            w.report.push(WarBeat::Surge);
        }
        w.votes.fill(None);
        w.prototype_votes.fill(None);
        w.tied.clear();
        w.vote_summary = None;
        w.armed = Armed::default();
        let base = if w.dark(SectorId::NavalDrydock) { 0 } else { c.balance.hangar_repair };
        let (drop, level) = (w.drop, w.doom);
        let cleared = if d.kind == DropKind::Sector { usize::from(drop) - 1 } else { 0 };
        let attacked = level >= doom.defense && !w.base_defended;
        let heir = w.heir;
        self.s.war = Some(w);
        self.hangar_repair(base + extra, 1 + extra);
        self.dress_up(cleared);
        if level >= doom.max && drop <= DROPS {
            // Whatever has just mutated counts too: nothing was finished.
            heirs.extend(self.s.war.iter().flat_map(|w| &w.sectors).filter_map(|s| s.breach).filter(|b| b.strain.is_some()));
            self.raise_apex(strongest(&heirs));
            self.beat(WarBeat::EmergencyApex);
            self.lock_in(SectorId::RiftBarrier, true);
        } else if attacked {
            self.attack_base();
        } else {
            if drop > DROPS {
                self.raise_apex(heir);
            } else {
                self.surface();
            }
            let prep = self.c.campaign.prep[usize::from(drop) - 2];
            if let Some(w) = &mut self.s.war {
                w.prep = prep;
            }
            if prep == Prep::Relic {
                self.offer_relics();
            } else if prep.drafts() {
                self.offer_draft();
            }
        }
        self.show_map();
    }

    fn show_map(&mut self) {
        let drop = self.s.war.as_ref().map_or(0, |w| w.drop);
        self.enter(Phase::WarRoom);
        self.emit(EventKind::WarRoomOpened { drop });
    }

    fn beat(&mut self, b: WarBeat) {
        if let Some(w) = &mut self.s.war {
            w.report.push(b);
        }
    }

    /// One nobody on the map has yet, while there is one.
    fn new_strain(&mut self, w: &WarRoomState) -> BreachStrain {
        let taken: Vec<BreachStrain> = w.sectors.iter().filter_map(|s| s.breach.and_then(|b| b.strain)).collect();
        let free: Vec<BreachStrain> = BreachStrain::ALL.into_iter().filter(|s| !taken.contains(s)).collect();
        let pool = if free.is_empty() { BreachStrain::ALL.to_vec() } else { free };
        pool[self.s.rng.below(pool.len())]
    }

    /// New breaches for the drop that is being planned.
    fn surface(&mut self) {
        let c = self.c;
        let Some(mut w) = self.s.war.take() else { return };
        let def = &c.campaign.drops[usize::from(w.drop) - 1];
        let count = |w: &WarRoomState| w.sectors.iter().filter(|s| s.breach.is_some()).count();
        // At least one new threat every time.
        let goal = def.min_breaches.max((count(&w) + 1).min(MAX_BREACHES));
        let mut free: Vec<SectorId> = w.sectors.iter().filter(|s| s.status == SectorStatus::Online).map(|s| s.id).collect();
        self.s.rng.shuffle(&mut free);
        if let Some(first) = def.first_sector {
            free.sort_by_key(|id| *id != first);
        }
        let mut coming: Vec<u8> = def.spawn.iter().filter_map(|id| c.wave_idx(id)).take(MAX_BREACHES - count(&w).min(MAX_BREACHES)).collect();
        while count(&w) + coming.len() < goal {
            let mut pool: Vec<u8> = def.fresh.iter().filter_map(|id| c.wave_idx(id)).collect();
            let new: Vec<u8> = pool.iter().copied().filter(|k| !coming.contains(k) && !w.sectors.iter().any(|s| s.breach.is_some_and(|b| b.kaiju == *k))).collect();
            if !new.is_empty() {
                pool = new;
            }
            coming.push(pool[self.s.rng.below(pool.len())]);
        }
        if w.drop == 1 {
            // The bigger Kaiju goes for the richer sector.
            free.truncate(coming.len());
            free.sort_by_key(|id| c.campaign.sector(*id).value);
        }
        for (kaiju, id) in coming.into_iter().zip(free) {
            let strain = if w.surge { Some(self.new_strain(&w)) } else { None };
            let s = w.sector_mut(id);
            s.status = SectorStatus::Breach;
            s.breach = Some(Breach { kaiju, strain, blackout_risk: false });
            w.report.push(WarBeat::Spawned { sector: id });
        }
        self.s.war = Some(w);
    }

    /// The one target of the finale. It stands at the Rift Barrier, or in the harbor if that is dark.
    fn raise_apex(&mut self, strain: Option<BreachStrain>) {
        let kaiju = self.c.wave_idx(&self.c.campaign.apex).unwrap_or(0);
        if let Some(w) = &mut self.s.war {
            w.drop = FINALE;
            for s in &mut w.sectors {
                if s.breach.take().is_some() && s.status == SectorStatus::Breach {
                    s.status = SectorStatus::Online;
                }
            }
            let rift = w.sector_mut(SectorId::RiftBarrier);
            if rift.status != SectorStatus::Blackout {
                rift.status = SectorStatus::Breach;
            }
            rift.breach = Some(Breach { kaiju, strain, blackout_risk: false });
            w.report.push(WarBeat::Spawned { sector: SectorId::RiftBarrier });
        }
    }

    fn attack_base(&mut self) {
        let c = self.c;
        let Some(mut w) = self.s.war.take() else { return };
        let pool: Vec<u8> = c.campaign.drops[usize::from(w.drop.min(DROPS)) - 1].defense.iter().filter_map(|id| c.wave_idx(id)).collect();
        let away = pool.iter().copied().find(|k| !w.sectors.iter().any(|s| s.breach.is_some_and(|b| b.kaiju == *k)));
        let strain = Some(self.new_strain(&w));
        w.base_defended = true;
        w.report.push(WarBeat::BaseDefense);
        w.deployment = Some(Deployment { kind: DropKind::BaseDefense, sector: None, kaiju: away.unwrap_or(pool[0]), strain, emergency: false, overclocked: false, intercept: false, vanguard: None, salvo: None, shielded: None });
        w.prep = Prep::None;
        self.s.war = Some(w);
        self.emit(EventKind::DeploymentLocked { kind: DropKind::BaseDefense, sector: None, tied: Vec::new() });
    }

    // ------------------------------------------------------------------ choices

    fn choosing(&mut self, pilot_id: u8) -> Result<usize, EngineError> {
        self.need(Phase::WarRoom)?;
        let i = self.pilot(pilot_id)?;
        if self.war()?.deployment.is_some() {
            return Err(EngineError::WrongPhase(Phase::WarRoom));
        }
        Ok(i)
    }

    pub(crate) fn prototype_vote(&mut self, pilot_id: u8, to: u8) -> Res {
        let i = self.choosing(pilot_id)?;
        self.pilot(to)?;
        let w = self.war()?;
        if w.prep != Prep::DraftPrototype {
            return Err(EngineError::InvalidChoice);
        }
        if w.prototype_votes[i].is_some() {
            return Err(EngineError::AlreadyChosen);
        }
        w.prototype_votes[i] = Some(to);
        let all = w.prototype_votes.iter().all(Option::is_some);
        self.emit(EventKind::PrototypeVoteCast { pilot: pilot_id, to });
        if all {
            self.award_prototype();
        }
        Ok(())
    }

    fn award_prototype(&mut self) {
        let Some(w) = &self.s.war else { return };
        if w.prep != Prep::DraftPrototype || w.prototype_to.is_some() {
            return;
        }
        let n = self.s.pilots.len() as u8;
        let votes = |p: u8| w.prototype_votes.iter().filter(|v| **v == Some(p)).count();
        let best = (0..n).map(votes).max().unwrap_or(0);
        let top: Vec<u8> = (0..n).filter(|p| votes(*p) == best).collect();
        let to = top[self.s.rng.below(top.len())];
        let Some(card) = self.c.card_idx(&self.c.campaign.prototype_card) else { return };
        self.s.pilots[usize::from(to)].deck.push(card);
        if let Some(w) = &mut self.s.war {
            w.prototype_to = Some(to);
        }
        self.emit(EventKind::PrototypeAwarded { pilot: to, card });
    }

    pub(crate) fn sector_vote(&mut self, pilot_id: u8, sector: SectorId) -> Res {
        let i = self.choosing(pilot_id)?;
        if !prep_done(self.s, i) {
            return Err(EngineError::UpgradeFirst);
        }
        let w = self.war()?;
        if w.sector(sector).breach.is_none() {
            return Err(EngineError::InvalidChoice);
        }
        if w.votes[i] != Some(sector) {
            w.votes[i] = Some(sector);
            self.emit(EventKind::SectorVoted { pilot: pilot_id, sector });
        }
        Ok(())
    }

    pub(crate) fn map_action(&mut self, pilot_id: u8, sector: Option<SectorId>) -> Res {
        let i = self.choosing(pilot_id)?;
        let kind = passive(self.s, self.c, i);
        // A pylon that already stands may still be moved.
        let moving = kind == Some(PassiveKind::Guardian) && self.war()?.armed.pylon == Some(pilot_id);
        if !moving && !map_action_ready(self.s, self.c, i) {
            return Err(EngineError::MapActionUnavailable);
        }
        let w = self.war()?;
        let who = Some(pilot_id);
        match kind {
            Some(PassiveKind::Tactician) => w.scanned = true,
            Some(PassiveKind::Guardian) => {
                if sector.is_some_and(|id| !at_risk(w).any(|x| x.0 == id)) {
                    return Err(EngineError::InvalidChoice);
                }
                w.armed.pylon = who;
                w.armed.pylon_at = sector;
            }
            Some(PassiveKind::Support) => w.armed.overclock = who,
            Some(PassiveKind::Evader) => w.armed.intercept = who,
            Some(PassiveKind::Breaker) => w.armed.vanguard = who,
            Some(PassiveKind::Siege) => w.armed.salvo = who,
            None => return Err(EngineError::MapActionUnavailable),
        }
        w.action_used[i] = true;
        self.emit(EventKind::MapActionUsed { pilot: pilot_id, sector });
        Ok(())
    }

    /// The vote closes.
    pub(crate) fn deploy(&mut self) -> Res {
        self.need(Phase::WarRoom)?;
        if self.war()?.deployment.is_some() {
            return Err(EngineError::WrongPhase(Phase::WarRoom));
        }
        let prep = self.war()?.prep;
        if prep.drafts() {
            for i in 0..self.s.pilots.len() {
                if self.s.draft.picks[i].is_none() {
                    let choice = self.s.rng.below(self.s.draft.offers[i].len());
                    self.draft_pick(i as u8, choice)?;
                }
            }
        } else if prep == Prep::Relic {
            self.count_relics();
        }
        self.award_prototype();
        let w = self.war()?;
        let targets = w.targets();
        let votes = |id: &SectorId| w.votes.iter().filter(|v| **v == Some(*id)).count();
        let best = targets.iter().map(votes).max().unwrap_or(0);
        let mut top: Vec<SectorId> = targets.iter().copied().filter(|id| votes(id) == best).collect();
        if best == 0 {
            // Nobody voted: go where there is most to lose.
            let risky: Vec<SectorId> = at_risk(w).map(|x| x.0).collect();
            if !risky.is_empty() {
                top = risky;
            }
        }
        let to = top[self.s.rng.below(top.len())];
        let w = self.war()?;
        let (cast, asked) = (w.votes.iter().flatten().count(), w.votes.len());
        w.vote_summary = Some(if best == 0 {
            "COMMAND DECISION".into()
        } else if top.len() > 1 {
            "TIE-BREAK LOCK".into()
        } else if best == asked {
            "UNANIMOUS".into()
        } else {
            format!("{best}\u{2013}{} MAJORITY", cast - best)
        });
        w.tied = if top.len() > 1 { top } else { Vec::new() };
        self.lock_in(to, false);
        Ok(())
    }

    fn lock_in(&mut self, to: SectorId, emergency: bool) {
        let c = self.c;
        let Some(w) = &mut self.s.war else { return };
        let Some(b) = w.sector(to).breach else { return };
        let apex = w.drop == FINALE;
        let harbor = apex && w.dark(to);
        // The pylon goes up over an ignored sector that would go dark: the chosen one, else the worst off.
        let ignored: Vec<(SectorId, Breach)> = at_risk(w).filter(|x| x.0 != to).collect();
        let shielded = w.armed.pylon.and_then(|_| {
            let chosen = w.armed.pylon_at.filter(|id| ignored.iter().any(|x| x.0 == *id));
            chosen.or_else(|| ignored.iter().max_by_key(|x| (x.0 == SectorId::RiftBarrier, x.1.kaiju, c.campaign.sector(x.0).value)).map(|x| x.0))
        });
        // What had nothing to do is handed back.
        if shielded.is_none() && let Some(p) = w.armed.pylon.take() {
            w.action_used[usize::from(p)] = false;
        }
        if !has_locks(c, b.kaiju, b.strain) && let Some(p) = w.armed.salvo.take() {
            w.action_used[usize::from(p)] = false;
        }
        let a = w.armed;
        let sector = (!harbor).then_some(to);
        let kind = if apex { DropKind::Apex } else { DropKind::Sector };
        w.deployment = Some(Deployment { kind, sector, kaiju: b.kaiju, strain: b.strain, emergency, overclocked: a.overclock.is_some(), intercept: a.intercept.is_some(), vanguard: a.vanguard, salvo: a.salvo, shielded });
        if emergency {
            w.prep = Prep::None;
        }
        let tied = w.tied.clone();
        self.emit(EventKind::DeploymentLocked { kind, sector, tied });
    }

    /// Off to the battle.
    pub(crate) fn launch(&mut self) -> Res {
        self.need(Phase::WarRoom)?;
        let w = self.war()?;
        let Some(d) = w.deployment else { return Err(EngineError::WrongPhase(Phase::WarRoom)) };
        w.bonus_loaded = std::mem::take(&mut w.bonus_ammo);
        self.start_wave(usize::from(d.kaiju));
        Ok(())
    }

    // ------------------------------------------------------------------ sectors and strains in a battle

    pub(crate) fn strain(&self) -> Option<BreachStrain> {
        self.s.war.as_ref().and_then(WarRoomState::strain)
    }

    /// The battle starts: what the sector lends the squad, and what the last one paid out.
    pub(crate) fn arm_sector(&mut self) {
        let pier = self.s.modifier() == Some(SectorId::NavalDrydock);
        for p in &mut self.s.pilots {
            p.free_reload = pier;
        }
        let Some(w) = &mut self.s.war else { return };
        if w.precharged_drops > 0 {
            w.precharged_drops -= 1;
            let max = special_max(self.s, self.c);
            for i in 0..self.s.pilots.len() {
                self.charge(i, max);
            }
        }
    }

    /// The squad comes down: Blade Arm's opening cut.
    pub(crate) fn landing(&mut self) {
        let Some(by) = self.s.war.as_mut().and_then(|w| w.deployment.as_mut()).and_then(|d| d.vanguard.take()) else { return };
        if let Some(id) = self.best_body_bucket(None) {
            self.sector_fill(id, Some(by));
        }
    }

    /// Artillery's salvo takes the first padlock it finds: on the body, on an attack, else on the core later.
    pub(crate) fn salvo_padlock(&mut self) {
        let Some(by) = self.s.war.as_ref().and_then(|w| w.deployment).and_then(|d| d.salvo) else { return };
        let rank = |b: &Bucket| match b.kind {
            BucketKind::Part => 2,
            BucketKind::Core => 1,
            _ => 0,
        };
        let Some(id) = self.s.active_buckets().filter(|b| b.is_locked()).max_by_key(|b| (rank(b), b.stages.len(), std::cmp::Reverse(b.id))).map(|b| b.id) else { return };
        if let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == id)
            && let Some(open) = b.open_stage()
        {
            let behind = b.stages.remove(open + 1);
            b.stages[open].slots.extend(behind.slots);
            self.emit(EventKind::LocksShattered { bucket: id, by });
        }
        if let Some(d) = self.s.war.as_mut().and_then(|w| w.deployment.as_mut()) {
            d.salvo = None;
        }
    }

    pub(crate) fn core_locks(&self) -> usize {
        let late = self.s.war.as_ref().is_some_and(|w| w.drop >= self.c.campaign.rules.core_lock_from_drop);
        usize::from(late && self.strain() == Some(BreachStrain::Armored))
    }

    /// One slot, filled by the sector or by a map action.
    pub(crate) fn sector_fill(&mut self, id: u32, by: Option<u8>) {
        let fill = Fill { pilot: by, spilled: false, via: FillVia::Sector };
        if let Some(f) = self.fill_any(id, fill) {
            self.emit(EventKind::SlotsFilled { pilot: by, via: FillVia::Sector, fills: vec![f] });
            self.after_fill(id, f.stage, fill);
        }
    }

    /// Orbital Lock: one slot on everything that is still open. True if that cleared the core.
    pub(crate) fn support_salvo(&mut self) -> bool {
        if self.s.modifier() != Some(SectorId::CommsArray) || self.s.wave_turn != self.c.campaign.rules.salvo_turn {
            return false;
        }
        let open: Vec<u32> = self.s.active_buckets().map(|b| b.id).collect();
        if open.is_empty() {
            return false;
        }
        self.emit(EventKind::SectorFired { sector: SectorId::CommsArray });
        for id in open {
            self.sector_fill(id, None);
            // The shells land now, on a beat of their own, not with the squad's blows.
            if let Some(b) = self.s.buckets.iter_mut().find(|b| b.id == id) {
                b.start_filled += 1;
            }
        }
        self.s.buckets.iter().any(|b| b.kind == BucketKind::Core && b.is_clear())
    }

    /// Cryo: one card in every hand. Never a Wild, which is what breaks the ice, and never the only card.
    pub(crate) fn freeze(&mut self) {
        for p in &mut self.s.pilots {
            p.iced = None;
        }
        if self.strain() != Some(BreachStrain::Cryo) {
            return;
        }
        for i in 0..self.s.pilots.len() {
            let p = &self.s.pilots[i];
            if !p.standing() || p.hand.len() < 2 {
                continue;
            }
            let c = self.c;
            let cold: Vec<u32> = p.hand.iter().filter(|h| !c.card(h.card).symbols.contains(&Symbol::Wild)).map(|h| h.id).collect();
            if !cold.is_empty() {
                let instance = cold[self.s.rng.below(cold.len())];
                self.s.pilots[i].iced = Some(instance);
                self.emit(EventKind::CardFrozen { pilot: i as u8, instance });
            }
        }
    }

    pub(crate) fn thaw(&mut self, i: usize) {
        if let Some(instance) = self.s.pilots[i].iced.take() {
            self.emit(EventKind::IceShattered { pilot: i as u8, instance });
        }
    }

    /// A pilot whose only card left is the frozen one gets it back.
    pub(crate) fn thaw_last_cards(&mut self) {
        for i in 0..self.s.pilots.len() {
            let p = &self.s.pilots[i];
            if p.iced.is_some() && p.hand.iter().all(|h| p.iced == Some(h.id)) {
                self.thaw(i);
            }
        }
    }

    /// Magma: an attack that got through burns ammo too. The cards come back with a reload.
    pub(crate) fn scorch(&mut self, i: usize) {
        if self.strain() != Some(BreachStrain::Magma) {
            return;
        }
        let p = &mut self.s.pilots[i];
        let mut count = 0;
        for _ in 0..self.c.campaign.rules.magma_ammo {
            let Some(card) = p.draw_pile.pop().or_else(|| p.hand.pop()) else { break };
            p.discard.push(card);
            count += 1;
        }
        if count > 0 {
            self.emit(EventKind::AmmoScorched { pilot: i as u8, count });
        }
    }
}

/// What the apex takes over: the strain of the biggest Kaiju that was left alone.
fn strongest(left: &[Breach]) -> Option<BreachStrain> {
    left.iter().max_by_key(|b| b.kaiju).and_then(|b| b.strain)
}
