//! Aggregation, terminal tables, anomaly flags and JSON export.

use comfy_table::{presets::UTF8_FULL_CONDENSED, Cell, Color, Table};
use kaiju_engine::content::CardCategory;
use kaiju_engine::ContentRegistry;
use serde::Serialize;

use crate::bots::Persona;
use crate::runner::{CardStat, RunStats};

#[derive(Debug, Clone, Default)]
pub struct Agg {
    pub runs: u64,
    pub wins: u64,
    pub wave_cleared: [u64; 3],
    pub wave_turns: [u64; 3],
    pub win_turns: u64,
    pub all_turns: u64,
    pub close_calls: u64,
    pub win_hull_pct: u64,
    pub part_breaks: u64,
    pub interrupts: u64,
    pub attack_turns: u64,
    pub interrupt_turns: u64,
    pub dance_turns: u64,
    pub blowback_turns: u64,
    pub perfect_blocks: u64,
    pub card_plays: u64,
    pub synergy_plays: u64,
    pub finishers: u64,
    pub flicks: u64,
    pub relics: u64,
    pub station_runs: [u64; 6],
    pub station_wins: [u64; 6],
    pub cards: Vec<CardAgg>,
}

#[derive(Debug, Clone, Default)]
pub struct CardAgg {
    pub plays: u64,
    pub dead: u64,
    pub offered: u64,
    pub picked: u64,
    pub runs_with: u64,
    pub wins_with: u64,
}

impl Agg {
    pub fn new(cards: usize) -> Self {
        Self { cards: vec![CardAgg::default(); cards], ..Default::default() }
    }
    pub fn add(mut self, r: &RunStats) -> Self {
        self.runs += 1;
        self.all_turns += r.total_turns as u64;
        if r.victory {
            self.wins += 1;
            self.win_turns += r.total_turns as u64;
            self.win_hull_pct += r.hull_pct as u64;
            if (10..=35).contains(&r.hull_pct) {
                self.close_calls += 1;
            }
        }
        for w in 0..3 {
            if r.waves_cleared as usize > w {
                self.wave_cleared[w] += 1;
                self.wave_turns[w] += r.wave_turns[w] as u64;
            }
        }
        self.part_breaks += r.part_breaks as u64;
        self.interrupts += r.interrupts as u64;
        self.attack_turns += r.attack_turns as u64;
        self.interrupt_turns += r.interrupt_turns as u64;
        self.dance_turns += r.redline_dance_turns as u64;
        self.blowback_turns += r.blowback_turns as u64;
        self.perfect_blocks += r.perfect_blocks as u64;
        self.card_plays += r.card_plays as u64;
        self.synergy_plays += r.synergy_plays as u64;
        self.finishers += r.sync_finishers as u64;
        self.flicks += r.flicks as u64;
        self.relics += r.relics as u64;
        for &s in &r.stations {
            self.station_runs[s as usize] += 1;
            self.station_wins[s as usize] += r.victory as u64;
        }
        for (a, c) in self.cards.iter_mut().zip(&r.cards) {
            let c: &CardStat = c;
            a.plays += c.plays as u64;
            a.dead += c.dead as u64;
            a.offered += c.offered as u64;
            a.picked += c.picked as u64;
            a.runs_with += c.runs_with as u64;
            a.wins_with += c.wins_with as u64;
        }
        self
    }
    pub fn merge(mut self, o: Agg) -> Self {
        if self.cards.is_empty() {
            return o;
        }
        self.runs += o.runs;
        self.wins += o.wins;
        self.win_turns += o.win_turns;
        self.all_turns += o.all_turns;
        self.close_calls += o.close_calls;
        self.win_hull_pct += o.win_hull_pct;
        for w in 0..3 {
            self.wave_cleared[w] += o.wave_cleared[w];
            self.wave_turns[w] += o.wave_turns[w];
        }
        self.part_breaks += o.part_breaks;
        self.interrupts += o.interrupts;
        self.attack_turns += o.attack_turns;
        self.interrupt_turns += o.interrupt_turns;
        self.dance_turns += o.dance_turns;
        self.blowback_turns += o.blowback_turns;
        self.perfect_blocks += o.perfect_blocks;
        self.card_plays += o.card_plays;
        self.synergy_plays += o.synergy_plays;
        self.finishers += o.finishers;
        self.flicks += o.flicks;
        self.relics += o.relics;
        for i in 0..6 {
            self.station_runs[i] += o.station_runs[i];
            self.station_wins[i] += o.station_wins[i];
        }
        for (a, c) in self.cards.iter_mut().zip(&o.cards) {
            a.plays += c.plays;
            a.dead += c.dead;
            a.offered += c.offered;
            a.picked += c.picked;
            a.runs_with += c.runs_with;
            a.wins_with += c.wins_with;
        }
        self
    }
}

fn pct(a: u64, b: u64) -> f64 {
    if b == 0 { 0.0 } else { 100.0 * a as f64 / b as f64 }
}
fn avg(a: u64, b: u64) -> f64 {
    if b == 0 { 0.0 } else { a as f64 / b as f64 }
}

#[derive(Debug, Clone, Serialize)]
pub struct BucketReport {
    pub players: usize,
    pub bot: &'static str,
    pub runs: u64,
    pub win_rate: f64,
    pub wave_survival: [f64; 3],
    pub avg_wave_turns: [f64; 3],
    pub avg_total_turns_on_win: f64,
    pub close_call_win_rate: f64,
    pub avg_hull_pct_on_win: f64,
    pub part_breaks_per_run: f64,
    pub part_break_interruption_rate: f64,
    pub interrupt_turn_rate: f64,
    pub redline_dance_rate: f64,
    pub overheat_blowback_rate: f64,
    pub perfect_block_rate: f64,
    pub cross_player_synergy_rate: f64,
    pub sync_finishers_per_run: f64,
    pub flicks_per_run: f64,
    pub relics_per_run: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CardReport {
    pub id: String,
    pub name: String,
    pub station: Option<String>,
    pub category: CardCategory,
    pub plays_per_run_owned: f64,
    pub pick_rate: Option<f64>,
    pub win_rate_delta: Option<f64>,
    pub dead_in_hand_rate: f64,
    pub runs_owned: u64,
    pub flag: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StationReport {
    pub station: String,
    pub runs: u64,
    pub win_rate: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Anomaly {
    pub severity: &'static str,
    pub message: String,
    pub suggestion: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Report {
    pub master_seed: u64,
    pub runs_per_bucket: u64,
    pub total_runs: u64,
    pub wall_clock_secs: f64,
    pub runs_per_sec: f64,
    pub threads: usize,
    pub buckets: Vec<BucketReport>,
    pub card_health_bot: &'static str,
    pub cards: Vec<CardReport>,
    pub stations: Vec<StationReport>,
    pub anomalies: Vec<Anomaly>,
}

pub fn bucket_report(players: usize, bot: Persona, a: &Agg) -> BucketReport {
    BucketReport {
        players,
        bot: bot.name(),
        runs: a.runs,
        win_rate: pct(a.wins, a.runs),
        wave_survival: [pct(a.wave_cleared[0], a.runs), pct(a.wave_cleared[1], a.runs), pct(a.wave_cleared[2], a.runs)],
        avg_wave_turns: [avg(a.wave_turns[0], a.wave_cleared[0]), avg(a.wave_turns[1], a.wave_cleared[1]), avg(a.wave_turns[2], a.wave_cleared[2])],
        avg_total_turns_on_win: avg(a.win_turns, a.wins),
        close_call_win_rate: pct(a.close_calls, a.wins),
        avg_hull_pct_on_win: avg(a.win_hull_pct, a.wins),
        part_breaks_per_run: avg(a.part_breaks, a.runs),
        part_break_interruption_rate: pct(a.interrupts, a.part_breaks),
        interrupt_turn_rate: pct(a.interrupt_turns, a.attack_turns),
        redline_dance_rate: pct(a.dance_turns, a.all_turns),
        overheat_blowback_rate: pct(a.blowback_turns, a.all_turns),
        perfect_block_rate: pct(a.perfect_blocks, a.attack_turns),
        cross_player_synergy_rate: pct(a.synergy_plays, a.card_plays),
        sync_finishers_per_run: avg(a.finishers, a.runs),
        flicks_per_run: avg(a.flicks, a.runs),
        relics_per_run: avg(a.relics, a.runs),
    }
}

pub fn card_reports(c: &ContentRegistry, a: &Agg) -> Vec<CardReport> {
    let mut out: Vec<CardReport> = c
        .cards
        .iter()
        .enumerate()
        .map(|(i, def)| {
            let s = &a.cards[i];
            let station = def.station.as_ref().and_then(|id| c.station_idx(id));
            let (owned_runs, base_wr) = match station {
                Some(st) if def.category == CardCategory::Starter => (a.station_runs[st as usize], None),
                Some(st) => (s.runs_with, Some(pct(a.station_wins[st as usize], a.station_runs[st as usize]))),
                None => (a.runs, None),
            };
            let draft = def.category == CardCategory::Draft;
            CardReport {
                id: def.id.clone(),
                name: def.name.clone(),
                station: def.station.clone(),
                category: def.category,
                plays_per_run_owned: avg(s.plays, owned_runs),
                pick_rate: draft.then(|| pct(s.picked, s.offered)),
                win_rate_delta: base_wr.filter(|_| draft && s.runs_with >= 30).map(|b| pct(s.wins_with, s.runs_with) - b),
                dead_in_hand_rate: pct(s.dead, s.dead + s.plays),
                runs_owned: owned_runs,
                flag: None,
            }
        })
        .collect();
    // Auto-flag top 5 OP / bottom 5 weak draft cards by win-rate delta.
    let mut ranked: Vec<(usize, f64)> = out.iter().enumerate().filter_map(|(i, r)| r.win_rate_delta.map(|d| (i, d))).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    for (i, _) in ranked.iter().take(5) {
        out[*i].flag = Some("OP");
    }
    for (i, _) in ranked.iter().rev().take(5) {
        out[*i].flag = Some("WEAK");
    }
    out
}

pub fn anomalies(buckets: &[BucketReport], cards: &[CardReport], c: &ContentRegistry) -> Vec<Anomaly> {
    let mut out = Vec::new();
    for b in buckets {
        let scale = c.balance.row(b.players).map_or(100, |r| r.kaiju_scale_pct);
        match b.bot {
            "balanced_crew" => {
                if b.win_rate < 55.0 || b.win_rate > 70.0 {
                    // Rule of thumb from sweeps: ~1 scale point moves the win rate ~1.2 points.
                    let delta = ((b.win_rate - 62.5) / 1.2).round() as i32;
                    out.push(Anomaly {
                        severity: "balance",
                        message: format!("{}P balanced_crew win rate {:.1}% is outside the 55-70% target", b.players, b.win_rate),
                        suggestion: format!("balance.json scaling[\"{}\"].kaiju_scale_pct: {} -> {}", b.players, scale, (scale + delta).max(50)),
                    });
                }
                if b.avg_total_turns_on_win > 0.0 && !(12.0..=16.0).contains(&b.avg_total_turns_on_win) {
                    let long = b.avg_total_turns_on_win > 16.0;
                    out.push(Anomaly {
                        severity: "pacing",
                        message: format!("{}P balanced_crew wins take {:.1} turns (target 12-16)", b.players, b.avg_total_turns_on_win),
                        suggestion: format!(
                            "balance.json tuning.kaiju_hp_pct: {} -> {} (and move kaiju_damage_pct the other way to hold the win rate)",
                            c.balance.tuning.kaiju_hp_pct,
                            (c.balance.tuning.kaiju_hp_pct as f64 * 14.0 / b.avg_total_turns_on_win).round() as i32
                        ),
                    });
                    let _ = long;
                }
                if b.perfect_block_rate < 8.0 {
                    out.push(Anomaly { severity: "fun", message: format!("{}P Perfect Block rate {:.1}% is low: the parry payoff rarely lands", b.players, b.perfect_block_rate), suggestion: "lower tuning.kaiju_damage_pct or raise starter Shield values".into() });
                }
                if b.cross_player_synergy_rate < 5.0 {
                    out.push(Anomaly { severity: "fun", message: format!("{}P cross-player synergy on only {:.1}% of plays", b.players, b.cross_player_synergy_rate), suggestion: "raise sync_gain_synergy or add Lock-On/Flick sources to starters".into() });
                }
                if b.overheat_blowback_rate > 25.0 {
                    out.push(Anomaly { severity: "fun", message: format!("{}P Overheat blowback on {:.1}% of turns", b.players, b.overheat_blowback_rate), suggestion: format!("raise scaling[\"{}\"].redline_threshold by 1", b.players) });
                }
            }
            "greedy_dps" if b.win_rate >= 25.0 => out.push(Anomaly {
                severity: "balance",
                message: format!("{}P greedy_dps wins {:.1}% (target < 25%): ignoring defense is not punished enough", b.players, b.win_rate),
                suggestion: format!("balance.json tuning.kaiju_damage_pct: {} -> {}", c.balance.tuning.kaiju_damage_pct, c.balance.tuning.kaiju_damage_pct + ((b.win_rate - 20.0) / 2.0).ceil() as i32),
            }),
            _ => {}
        }
    }
    for r in cards {
        if r.category == CardCategory::Draft && r.dead_in_hand_rate > 60.0 && r.runs_owned >= 30 {
            out.push(Anomaly { severity: "card", message: format!("{} sits dead in hand {:.0}% of the time", r.name, r.dead_in_hand_rate), suggestion: format!("cards.json `{}`: lower cost or loosen its condition", r.id) });
        }
        if let Some(d) = r.win_rate_delta
            && d.abs() > 12.0
        {
            out.push(Anomaly { severity: "card", message: format!("{} shifts win rate by {:+.1} pts when drafted", r.name, d), suggestion: format!("cards.json `{}`: {} its numbers", r.id, if d > 0.0 { "trim" } else { "buff" }) });
        }
    }
    out
}

fn table(headers: &[&str]) -> Table {
    let mut t = Table::new();
    t.load_preset(UTF8_FULL_CONDENSED);
    t.set_header(headers.iter().map(|h| Cell::new(h).fg(Color::Cyan)));
    t
}

fn band(v: f64, lo: f64, hi: f64) -> Color {
    if v < lo {
        Color::Red
    } else if v > hi {
        Color::Yellow
    } else {
        Color::Green
    }
}

pub fn print(report: &Report, brief: bool) {
    println!("\n== CHALLENGE ==  (targets: balanced_crew 55-70% wins, greedy_dps <25%, 12-16 total turns)");
    let mut t = table(&["P", "Bot", "Runs", "Win %", "W1 surv", "W2 surv", "W3 surv", "Turns W1", "W2", "W3", "Run turns", "Close-call wins", "Hull% on win"]);
    for b in &report.buckets {
        let win_color = match b.bot {
            "balanced_crew" => band(b.win_rate, 55.0, 70.0),
            "greedy_dps" => if b.win_rate < 25.0 { Color::Green } else { Color::Red },
            _ => Color::White,
        };
        t.add_row(vec![
            Cell::new(b.players),
            Cell::new(b.bot),
            Cell::new(b.runs),
            Cell::new(format!("{:.1}", b.win_rate)).fg(win_color),
            Cell::new(format!("{:.1}", b.wave_survival[0])),
            Cell::new(format!("{:.1}", b.wave_survival[1])),
            Cell::new(format!("{:.1}", b.wave_survival[2])),
            Cell::new(format!("{:.1}", b.avg_wave_turns[0])),
            Cell::new(format!("{:.1}", b.avg_wave_turns[1])),
            Cell::new(format!("{:.1}", b.avg_wave_turns[2])),
            Cell::new(format!("{:.1}", b.avg_total_turns_on_win)).fg(if b.bot == "balanced_crew" { band(b.avg_total_turns_on_win, 12.0, 16.0) } else { Color::White }),
            Cell::new(format!("{:.1}%", b.close_call_win_rate)),
            Cell::new(format!("{:.0}", b.avg_hull_pct_on_win)),
        ]);
    }
    println!("{t}");
    if brief {
        return;
    }

    println!("\n== FUN & CO-OP ENGAGEMENT ==");
    let mut t = table(&["P", "Bot", "Breaks/run", "Break interrupts atk", "Turns w/ interrupt", "Redline dance", "Overheat blowback", "Perfect Block", "Cross-player synergy", "Sync finishers/run", "Flicks/run", "Relics/run"]);
    for b in &report.buckets {
        t.add_row(vec![
            Cell::new(b.players),
            Cell::new(b.bot),
            Cell::new(format!("{:.2}", b.part_breaks_per_run)),
            Cell::new(format!("{:.1}%", b.part_break_interruption_rate)),
            Cell::new(format!("{:.1}%", b.interrupt_turn_rate)),
            Cell::new(format!("{:.1}%", b.redline_dance_rate)),
            Cell::new(format!("{:.1}%", b.overheat_blowback_rate)),
            Cell::new(format!("{:.1}%", b.perfect_block_rate)),
            Cell::new(format!("{:.1}%", b.cross_player_synergy_rate)),
            Cell::new(format!("{:.2}", b.sync_finishers_per_run)),
            Cell::new(format!("{:.2}", b.flicks_per_run)),
            Cell::new(format!("{:.2}", b.relics_per_run)),
        ]);
    }
    println!("{t}");

    println!("\n== STATION WIN RATES ({}, all player counts) ==", report.card_health_bot);
    let mut t = table(&["Station", "Runs", "Win % when aboard"]);
    for s in &report.stations {
        t.add_row(vec![Cell::new(&s.station), Cell::new(s.runs), Cell::new(format!("{:.1}", s.win_rate))]);
    }
    println!("{t}");

    println!("\n== CARD HEALTH ({}, all player counts) ==", report.card_health_bot);
    let mut t = table(&["Card", "Station", "Kind", "Plays/run owned", "Pick rate", "Win-rate delta", "Dead in hand", "Flag"]);
    for r in report.cards.iter().filter(|r| !matches!(r.category, CardCategory::Junk)) {
        t.add_row(vec![
            Cell::new(&r.name),
            Cell::new(r.station.as_deref().unwrap_or("-")),
            Cell::new(format!("{:?}", r.category).to_lowercase()),
            Cell::new(format!("{:.2}", r.plays_per_run_owned)),
            Cell::new(r.pick_rate.map_or("-".into(), |p| format!("{p:.0}%"))),
            Cell::new(r.win_rate_delta.map_or("-".into(), |d| format!("{d:+.1}"))),
            Cell::new(format!("{:.0}%", r.dead_in_hand_rate)).fg(if r.dead_in_hand_rate > 60.0 { Color::Red } else { Color::White }),
            match r.flag {
                Some("OP") => Cell::new("TOP-5 OP").fg(Color::Yellow),
                Some(f) => Cell::new(format!("BOTTOM-5 {f}")).fg(Color::Red),
                None => Cell::new(""),
            },
        ]);
    }
    println!("{t}");

    println!("\n== BALANCE ANOMALIES & TUNING SUGGESTIONS ==");
    if report.anomalies.is_empty() {
        println!("none: every tracked metric is inside its target band");
    }
    for a in &report.anomalies {
        println!("[{}] {}\n      -> {}", a.severity, a.message, a.suggestion);
    }
    println!(
        "\n{} runs in {:.2}s wall-clock ({:.0} runs/s on {} threads), master seed {}",
        report.total_runs, report.wall_clock_secs, report.runs_per_sec, report.threads, report.master_seed
    );
}
