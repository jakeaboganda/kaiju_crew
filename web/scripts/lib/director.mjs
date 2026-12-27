// Scripted crew for the demo video: a WebSocket pilot client, a deterministic card-play policy and
// the phase loop that drives a whole run. The same loop runs twice with the same server seed —
// once headless at full speed to pick a seed and plan pacing, once on camera — so both play the
// exact same game.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A pilot seat driven straight over the socket (no browser). */
export class WsPilot {
  constructor(base, room, name) {
    this.name = name;
    this.seq = -1;
    this.view = null;
    this.errors = 0;
    this.lastError = '';
    this.events = [];
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws?room=${room}&role=pilot&name=${encodeURIComponent(name)}`);
    this.opened = new Promise((res, rej) => {
      this.ws.addEventListener('error', () => rej(new Error(`ws failed for ${name}`)));
      this.ws.addEventListener('message', (m) => {
        const f = JSON.parse(m.data);
        if (f.type === 'update') {
          this.seq = f.seq;
          this.view = f.view;
          this.timer = f.timer;
          this.timerAt = Date.now();
          if (f.events?.length) this.events.push(...f.events);
          res();
        } else if (f.type === 'error') {
          this.errors++;
          this.lastError = f.message;
        }
      });
    });
  }
  send(msg) { this.ws.send(JSON.stringify(msg)); }
  async state() { return { seq: this.seq, view: this.view, errors: this.errors }; }
  close() { try { this.ws.close(); } catch {} }
}

/** Sends `msg` from pilot `i` and waits until every seat has seen the resulting state (false = rejected). */
export async function act(seats, i, msg, sendFn) {
  const before = await seats[i].state();
  if (sendFn) await sendFn();
  else seats[i].send(msg);
  const t0 = Date.now();
  let now;
  for (;;) {
    now = await seats[i].state();
    if (now.seq > before.seq) break;
    if (now.errors > before.errors) return false;
    if (Date.now() - t0 > 8000) return false;
    await sleep(4);
  }
  await settle(seats, now.seq);
  return true;
}
export async function settle(seats, seq) {
  const t0 = Date.now();
  for (;;) {
    const st = await Promise.all(seats.map((s) => s.state()));
    const top = Math.max(seq ?? 0, ...st.map((s) => s.seq));
    if (st.every((s) => s.seq >= top)) return st.map((s) => s.view);
    if (Date.now() - t0 > 8000) return st.map((s) => s.view);
    await sleep(4);
  }
}

// ---------------------------------------------------------------------------------- policy

const icons = (c, k) => c.icons.filter((i) => i.kind === k);
const sum = (c, k) => icons(c, k).reduce((a, i) => a + i.value * Math.max(1, i.times), 0);
const has = (c, k) => c.icons.some((i) => i.kind === k);

function bestPart(s, dmg) {
  const parts = (s.kaiju?.parts ?? []).filter((p) => !p.broken);
  if (!parts.length) return { id: s.core_target_id, eff: dmg, breaks: false };
  let best = null;
  for (const p of parts) {
    let eff = dmg + (dmg > 0 && p.lock_on > 0 ? 3 : 0) + (dmg > 0 && p.marked ? 2 : 0);
    if (p.toppled) eff = Math.floor((eff * 3) / 2);
    const breaks = eff >= p.hp && dmg > 0;
    const threat = p.intent?.damage ?? 0;
    const score = eff + (breaks ? 6 + threat * 0.8 + (p.salvage ? 3 : 0) : 0) + threat * 0.05 + (p.salvage ? 0.5 : 0) + (1 - p.hp / p.max_hp) * 1.5;
    if (!best || score > best.score) best = { id: p.index, eff, breaks, score, part: p };
  }
  return best;
}

/** Best play for one pilot right now, or null. `views` are all pilots' private views. */
function bestPlay(views, me, mem) {
  const v = views[me];
  const s = v.shared;
  const n = s.pilots.length;
  const parts = (s.kaiju?.parts ?? []).filter((p) => !p.broken);
  const deficit = s.incoming_total - s.shield;
  const others = views.filter((o) => o.pilot !== me);
  const alliesCanAttack = others.some((o) => o.hand.some((c) => c.playable && c.card_type === 'attack'));
  const ventAround = views.some((o) => o.hand.some((c) => c.playable && icons(c, 'heat').some((i) => i.value < 0)));
  const junkAround = views.reduce((a, o) => a + o.hand.filter((c) => c.junk).length, 0);
  const jamIncoming = new Set(parts.flatMap((p) => (p.intent && !p.intent.jam_cancelled ? p.intent.jam_targets : [])));
  // Gifts and flicks rotate around the crew, favouring the two phones that are on camera.
  const allyOrder = [0, 1, ...Array.from({ length: n }, (_, i) => i)].filter((i, k, a) => i !== me && a.indexOf(i) === k);
  const gift = allyOrder[mem.gifts % allyOrder.length];
  const needy = others
    .map((o) => ({ id: o.pilot, want: o.hand.filter((c) => !c.junk && !c.playable && c.cost > o.energy && c.cost <= o.energy + 1).length }))
    .sort((a, b) => b.want - a.want || allyOrder.indexOf(a.id) - allyOrder.indexOf(b.id))[0];

  let best = null;
  for (const c of v.hand) {
    if (!c.playable || mem.banned.has(c.instance)) continue;
    let val = 0;
    let part = null;
    let pilot = null;
    let extra = null;
    const dmg = sum(c, 'damage');
    const tp = bestPart(s, dmg);
    if (c.target === 'part' || c.target === 'part_and_ally') part = tp.id;

    if (c.junk) val += c.id === 'overheat' ? 1.2 : 0.6;
    if (dmg > 0) {
      val += tp.eff * 0.8 + (tp.breaks ? 4 : 0);
      if (c.retain && dmg < 8 && !tp.breaks) val -= 2.5;
    }
    if (has(c, 'damage_all')) val += sum(c, 'damage_all') * Math.max(1, parts.length) * 0.7;
    if (has(c, 'damage_core')) val += sum(c, 'damage_core') * 0.8;
    const sh = sum(c, 'shield');
    if (sh > 0) val += s.incoming_total <= 0 ? 0.05 * sh : deficit > 0 ? Math.min(sh, deficit) * 1.1 + (sh >= deficit ? 3 : 0) : 0.15 * sh;
    for (const h of icons(c, 'heat')) {
      if (h.value > 0) {
        if (!s.in_redline && s.heat + h.value >= s.redline_threshold) val += ventAround ? 0.8 : -1.5;
      } else val += s.in_redline ? (alliesCanAttack ? 0.6 : 5) : 0.2;
    }
    val += sum(c, 'draw') * 0.9;
    val += sum(c, 'energy') * 1.5;
    if (has(c, 'give_energy')) val += needy && needy.want > 0 ? 1.8 * sum(c, 'give_energy') : 0.5;
    if (has(c, 'lock_on')) val += alliesCanAttack ? 2.0 * sum(c, 'lock_on') : 0.4;
    if (has(c, 'stagger')) val += (tp.part?.intent?.damage > 0 && deficit > 0 ? 2.5 : 1.2) * sum(c, 'stagger');
    if (has(c, 'topple')) val += alliesCanAttack ? 3.5 : 1;
    if (has(c, 'mark')) val += alliesCanAttack ? 2.2 : 0.3;
    if (has(c, 'flick')) val += 2.6;
    val += sum(c, 'sync') / 7;
    if (has(c, 'heal')) val += Math.min(sum(c, 'heal'), s.max_hull - s.hull) * 1.3 - 2;
    if (has(c, 'cleanse')) val += junkAround > 0 ? 3 : -4;
    if (has(c, 'firewall')) val += jamIncoming.size ? 2.5 : 0.2;
    if (has(c, 'evade')) val += deficit > 0 ? Math.max(...parts.map((p) => p.intent?.damage ?? 0), 0) * 0.45 : 0;
    if (has(c, 'reduce')) val += deficit > 0 ? parts.filter((p) => (p.intent?.damage ?? 0) > 0).length * 1.6 : 0;
    if (has(c, 'power')) val += s.wave_turn <= 2 ? 3.2 : 1.2;
    if (has(c, 'carry')) val += 0.6;
    if (has(c, 'anti_pierce')) val += parts.some((p) => p.intent?.pierce) ? 1.8 : 0;
    if (has(c, 'copy')) val += 1.5;
    if (has(c, 'counter')) val += 0.6;

    // Pilot targets, the way the phone UI would send them.
    if (c.target === 'ally' || c.target === 'part_and_ally' || c.target === 'any_pilot') {
      if (has(c, 'firewall') && jamIncoming.size) pilot = [...jamIncoming].find((p) => p !== me) ?? gift;
      else if (has(c, 'cleanse')) pilot = (views.find((o) => o.hand.some((h) => h.junk) && (c.target === 'any_pilot' || o.pilot !== me)) ?? { pilot: gift }).pilot;
      else if (has(c, 'give_energy') && needy && needy.want > 0) pilot = needy.id;
      else pilot = gift;
    }
    if (mem.needsExtra(c)) {
      const rest = v.hand.filter((h) => h.instance !== c.instance);
      if (rest.length) {
        const pick = rest.filter((h) => !h.junk).sort((a, b) => b.cost - a.cost || a.instance - b.instance)[0];
        if (!pick) continue;
        extra = pick.instance;
        val += 1 + pick.cost;
      }
    }
    const rank = val - 0.3 * c.cost;
    if (val >= 0.4 && (!best || rank > best.rank)) {
      best = { rank, val, pilot: me, card: c, usesGift: pilot === gift && pilot != null, msg: { type: 'play_card', card_instance_id: c.instance, target_part_id: part, target_pilot_id: pilot, extra_card_instance_id: extra } };
    }
  }
  return best;
}

const MAX_PLAYS_PER_TURN = 20;

/** Next card play for the crew (pilots take turns in a fixed rotation), or null when the turn is done. */
export function nextPlay(views, mem) {
  if (mem.plays >= MAX_PLAYS_PER_TURN) return null;
  const n = views.length;
  for (let k = 1; k <= n; k++) {
    const i = (mem.lastPilot + k) % n;
    if (views[i].ready) continue;
    const p = bestPlay(views, i, mem);
    if (p) return p;
  }
  return null;
}

function offerScore(c) {
  const w = { damage: 1, damage_all: 2.5, damage_core: 1, shield: 0.8, draw: 1, energy: 1.5, give_energy: 1.5, lock_on: 1.5, stagger: 1.5, topple: 3, flick: 2.5, sync: 0.1, heal: 0.8, cleanse: 1, mark: 1.5, evade: 2, reduce: 3, power: 2.5, carry: 1, anti_pierce: 1, copy: 1.5, counter: 2 };
  return c.icons.reduce((a, i) => a + (w[i.kind] ?? 0) * Math.abs(i.value || 1) * Math.max(1, i.times), 0) - c.cost * 0.6;
}
export const draftChoice = (v) => v.draft_offers.map((c, i) => [offerScore(c), -i]).sort((a, b) => b[0] - a[0] || b[1] - a[1])[0]?.[1] * -1 || 0;

/** What each pilot does in the Field Hangar: the three choices are spread across the crew. */
export function hangarPlan(v) {
  const h = v.hangar;
  const kind = ['upgrade', 'bonus', 'repair', 'upgrade', 'bonus', 'repair'][v.pilot % 6];
  let choice = { type: 'repair_hull' };
  if (kind === 'upgrade') {
    const dmg = h.deck.filter((d) => d.can_upgrade_damage).sort((a, b) => b.cost - a.cost || a.deck_index - b.deck_index)[0];
    const shd = h.deck.filter((d) => d.can_upgrade_shield).sort((a, b) => b.cost - a.cost || a.deck_index - b.deck_index)[0];
    const pick = v.pilot === 0 ? dmg ?? shd : shd ?? dmg;
    if (pick) choice = { type: 'upgrade_card', deck_index: pick.deck_index, mode: pick === dmg ? 'damage' : 'shield' };
  } else if (kind === 'bonus' && h.offers.length) {
    choice = { type: 'draft_bonus_card', choice: h.offers.map((c, i) => [offerScore(c), -i]).sort((a, b) => b[0] - a[0] || b[1] - a[1])[0][1] * -1 || 0 };
  }
  return { choice, evolution: !h.evolved ? h.available_evolutions[v.pilot] ?? null : null, trophies: v.pilot === 1 ? h.attachable_trophies : [] };
}

// ------------------------------------------------------------------------------- the run loop

/**
 * Plays a launched run to its end. `stage` supplies the seats and optional presentation hooks:
 *   seats[i].state()/send(msg)             — WsPilot or a phone page wrapper
 *   perform(i, msg, info) -> bool|undefined — do the action through UI instead of the socket
 *   on(event, data)                         — 'turn', 'play', 'events', 'phase', 'sync', 'turn_end', ...
 */
export async function runGame(stage) {
  const { seats, catalog } = stage;
  const on = async (ev, data) => stage.on?.(ev, data);
  const cards = catalog.cards.cards;
  const hasOp = (fx, op) => Array.isArray(fx) && fx.some((e) => e && (e.type === op || Object.values(e).some((x) => hasOp(x, op))));
  const needsExtra = (c) => hasOp(cards[c.card]?.effects, 'flick_hand_card');
  const doAct = async (i, msg, info) => {
    const done = await act(seats, i, msg, stage.perform ? () => stage.perform(i, msg, info) : null);
    trace.push({ i, msg, ok: done });
    return done;
  };
  const trace = [];
  const turns = [];
  let mem = null;
  let key = '';
  let phase = '';
  let guard = 0;
  for (;;) {
    const views = await settle(seats);
    const s = views[0].shared;
    await on('tick', { views, s });
    if (s.phase !== phase) {
      phase = s.phase;
      await on('phase', { phase, s, views });
    }
    if (s.phase === 'victory' || s.phase === 'defeat') break;
    if (++guard > 5000) throw new Error('run loop did not terminate');

    if (s.phase === 'combat_turn') {
      const k = `${s.wave}/${s.wave_turn}`;
      if (k !== key) {
        key = k;
        mem = { plays: 0, lastPilot: (s.total_turns + n0(s)) % views.length - 1, banned: new Set(), gifts: s.total_turns, needsExtra };
        turns.push({ wave: s.wave, turn: s.wave_turn, plays: 0, hull: s.hull, core: s.kaiju?.core_hp });
        await on('turn', { s, views, index: turns.length - 1 });
      }
      if (s.sync_ready) {
        turns[turns.length - 1].syncs = (turns[turns.length - 1].syncs ?? 0) + 1;
        await on('sync', { s, views });
        for (let i = 0; i < views.length; i++) if (!views[i].sync_switch) await doAct(i, { type: 'trigger_sync' }, { kind: 'sync' });
        continue;
      }
      const p = nextPlay(views, mem);
      if (p) {
        const ok = await doAct(p.pilot, p.msg, { kind: 'play', card: p.card, views, s });
        mem.lastPilot = p.pilot;
        if (ok) {
          mem.plays++;
          turns[turns.length - 1].plays++;
          if (p.usesGift) mem.gifts++;
        } else mem.banned.add(p.card.instance);
        await on('played', { ok, play: p, s });
      } else {
        const handled = await on('turn_end', { s, views, index: turns.length - 1 });
        if (!handled) for (let i = 0; i < views.length; i++) if (!views[i].ready) await doAct(i, { type: 'end_turn_ready' }, { kind: 'ready' });
      }
    } else if (s.phase === 'card_draft') {
      for (let i = 0; i < views.length; i++) if (views[i].draft_picked == null) await doAct(i, { type: 'draft_pick', choice: draftChoice(views[i]) }, { kind: 'draft', views });
    } else if (s.phase === 'relic_vote') {
      for (let i = 0; i < views.length; i++) {
        if (views[i].relic_vote != null) continue;
        const choice = i === 1 && s.relic_offers.length > 1 ? 1 : 0;
        await doAct(i, { type: 'relic_vote', choice }, { kind: 'vote', views });
      }
    } else if (s.phase === 'hangar') {
      for (let i = 0; i < views.length; i++) {
        if (views[i].ready || !views[i].hangar) continue;
        const plan = hangarPlan(views[i]);
        await doAct(i, { type: 'hangar_choice', choice: plan.choice }, { kind: 'hangar', view: views[i] });
        if (plan.evolution) await doAct(i, { type: 'apply_evolution', tier_id: plan.evolution }, { kind: 'evolution', view: views[i] });
        for (const g of plan.trophies) await doAct(i, { type: 'attach_trophy', graft_id: g }, { kind: 'trophy', view: views[i] });
      }
      await on('hangar_done', { s });
      for (let i = 0; i < views.length; i++) await doAct(i, { type: 'end_turn_ready' }, { kind: 'ready' });
    } else {
      // turn_climax: the server advances on its own timer.
      await sleep(stage.idleMs ?? 5);
    }
  }
  const views = await settle(seats);
  return { final: views[0].shared, trace, turns };
}
const n0 = () => 0;
