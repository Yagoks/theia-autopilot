// NPC Autopilot — decides and plays one turn. Each step waits for the previous one to be completely over, reactions included.

import { answering, attackModeFor, bothers, choosing,
  aim, alreadyHas, areaOf, costOf, damageOf, foesOf, friendsOf, innerOf, isFree, isReady, marksOf, plainRange, taggedAs, usageFor, whoFor, withArea
} from "./actions.js";
import { harmFor } from "./ground.js";
import { needsGrappled } from "./classify.js";
import { confusionOn, isLifted, isSlowed, rollConfusion } from "./conditions.js";
import {
  MODULE_ID, alliesOf, attackLabel, attacksOf, canReact, cannotAct, controlledAt, enemiesInCombat, findAttack, gapBetween, getTargeting, hasBonusDisengage, helpGiven,
  freeLine, isConcealed, isEnemy, isIncapacitated, isRanged, isValidTarget, lastAttacker, lastCaster, markFound, noteControl, noteHelp, postOf, preyOf, setPrey, shootsClose, isMelee, meleeAttacksOf, rangeOf, rangesOf, reachOf, targetUuid, targetsFor
} from "./data.js";
import { GridMap, cellOf, sizeOf } from "./grid-map.js";
import { attitudeFor, strategiesOf } from "./library.js";
import { isAsking } from "./waits.js";

const wait = ms => new Promise(r => setTimeout(r, ms));
const PAUSE = 500;
const AFTER_REACTION = 1000;
/** Gambit's asks about an attack this long after it is over. */
const ASKED_AFTER = 700;
/** Gambit's gives 15 s to answer; the reaction's own rolls come after that. */
const LONGEST_ANSWER = 60000;
const WAITING = "Waiting for a reaction…";
const EPS = 1e-6;
/** How far behind, in feet, a helper lets its side get. */
const FOLLOW = 30;
const HELPLESS = ["prone", "grappled", "restrained", "stunned", "paralyzed", "petrified", "unconscious", "incapacitated"];

const keyOf = ({ item, activity }) => `${item.id}.${activity.id}`;
const stepOf = ({ item, activity }) => ({ type: "attack", item: item.id, activity: activity.id });
/** "Dagger (Melee)" and "Dagger (Ranged)" are the same dagger. */
const weaponOf = action => action.item.name.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase();
const isPlain = action => innerOf(action.activity).type === "attack";

/** The same number all through a creature's turn, another one next round. */
function lot(text) {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

export class TurnRun {
  /**
   * @param {object} options
   * @param {TokenDocument|null} options.target   a target the GM picked by hand
   * @param {(status: string|null) => void} options.onStatus
   * @param {(who: string) => Promise<void>} options.onReaction   called when the GM wants control after a reaction
   */
  constructor(td, { target = null, onStatus = () => {}, onReaction = null } = {}) {
    this.td = td;
    this.picked = target;
    this.target = target;
    this.onStatus = onStatus;
    this.onReaction = onReaction;
    this.cancelled = false;
    this.fast = false;
    this.log = [];
    this.dashed = false;
    this.halted = false;
    this.escaped = false;
    this.disengaged = false;
    this.used = { action: false, bonus: false };
    this.slotSpent = false;
    this.blocked = new Set();
    this.reactor = null;
    this.reaches = new Map();
    this.strategies = strategiesOf(td.actor).filter(s => s.steps.some(x => x.type === "attack"));
    this.steps = this.strategies[0]?.steps ?? [];
    this.attitude = attitudeFor(td);
    if (this.attitude.stepBack) {
      this.strategies = this.strategies.map(s => (s.steps.some(x => x.type === "retreat") ? s : { ...s, steps: [...s.steps, { type: "retreat" }] }));
    }
    // Slow leaves a single attack.
    if (isSlowed(td.actor)) {
      this.strategies = this.strategies.map(s => {
        const first = s.steps.findIndex(x => x.type === "attack");
        return { ...s, steps: s.steps.filter((x, i) => x.type !== "attack" || i === first) };
      });
    }
    this.targeting = getTargeting(td);
    this.list = this.targeting.list;
    this.spent = this.#walkedByHand();
  }

  cancel() {
    this.cancelled = true;
    if (this.moving) this.td.stopMovement();
  }

  /**
   * Between two steps: wait until nobody is still answering a question. Reactions to an attack that is already over
   * (Sentinel) are asked a moment after it, and their effects (Shield's AC, a speed of 0) can arrive a moment after the
   * answer, so it looks again before moving on.
   */
  async settle(tookMs = 0) {
    await wait(this.fast ? ASKED_AFTER : Math.max(PAUSE, ASKED_AFTER));
    const status = this.status;
    let asked = tookMs > 2500;
    for (const end = Date.now() + LONGEST_ANSWER; isAsking() && Date.now() < end && !this.cancelled;) {
      if (!asked || this.status !== WAITING) this.onStatus(this.status = WAITING);
      asked = true;
      while (isAsking() && Date.now() < end && !this.cancelled) await wait(100);
      await wait(400);
    }
    // A minute and still no answer: better to hand over than to act on top of it.
    this.overdue = isAsking();
    if (this.status === WAITING) this.onStatus(this.status = status ?? null);
    if (asked) await wait(AFTER_REACTION);
  }

  /* -------------------------------------------- */
  /*  Attitude                                    */
  /* -------------------------------------------- */

  /** What is left of its hit points, from 0 to 1. */
  get health() {
    const { value, max } = this.td.actor.system.attributes.hp ?? {};
    return max ? value / max : 1;
  }

  /** Too hurt to tell friend from foe. */
  get raging() { return this.attitude.rage > 0 && this.health <= this.attitude.rage / 100; }

  /** Who counts as a target. */
  get scope() { return { anyone: this.raging }; }

  /** The place or the ally it stays close to. The GM's own pick lets it loose. */
  get anchor() {
    if (this.picked || this.raging || !this.attitude.anchor || !canvas.grid.isSquare) return null;
    const { td } = this;
    if (this.attitude.anchor === "post") {
      const post = postOf(td) ?? td._source;
      return { kind: "post", cell: cellOf(td, post), size: sizeOf(td), token: { _source: { elevation: post.elevation } }, reach: 0 };
    }
    const ward = this.ward;
    return ward ? { kind: "ward", name: ward.name, cell: cellOf(ward), size: sizeOf(ward), token: ward, reach: 0 } : null;
  }

  /** The ally it protects: the one chosen on its token, else the nearest. */
  get ward() {
    const allies = alliesOf(this.td), { ward } = this.targeting;
    return allies.find(t => t.uuid === ward?.uuid) ?? allies.sort((a, b) => gapBetween(this.td, a) - gapBetween(this.td, b))[0] ?? null;
  }

  /** Is this cell back where it belongs: on its very post, or close enough to its ally? */
  #home(map, anchor, cell) {
    if (anchor.kind === "post") return cell.i === anchor.cell.i && cell.j === anchor.cell.j;
    return map.distance(cell, anchor) <= this.attitude.leash + EPS;
  }

  /** Distance from the anchor to a target, as if the creature stood on it. */
  #fromAnchor(map, anchor, target) { return map.between(anchor, map.entry(target)); }

  /** Cells its leash lets it stop on. */
  #leashed(map, cells) {
    const { anchor } = this;
    return anchor ? cells.filter(c => map.distance(c, anchor) <= this.attitude.leash + EPS) : cells;
  }

  /** How much it wants each target, lowest first; ties keep the walking order. Null: the walking order is enough. */
  #wish(order) {
    const { td } = this, step = canvas.grid.distance;
    const attributes = t => t.actor.system.attributes ?? {};
    switch (order) {
      case "weakest": return t => attributes(t).hp?.value ?? Infinity;
      case "toughest": return t => -((attributes(t).ac?.value ?? 0) * 1e5 + (attributes(t).hp?.value ?? 0));
      case "helpless": return t => (HELPLESS.some(s => t.actor.statuses.has(s)) ? 0 : 1);
      case "caster": {
        const last = lastCaster();
        return t => (t.actor.statuses.has("concentrating") ? 0 : t.id === last ? 1 : 2);
      }
      case "pack": {
        const pack = alliesOf(td).filter(a => !isIncapacitated(a));
        return t => -pack.filter(a => gapBetween(a, t) <= step + EPS).length;
      }
      case "guard": {
        const ward = this.ward;
        return ward ? t => gapBetween(ward, t) : null;
      }
      case "random": return t => lot(`${game.combat?.id}.${game.combat?.round}.${td.id}.${t.id}`);
      default: return null;
    }
  }

  /* -------------------------------------------- */
  /*  Actions                                     */
  /* -------------------------------------------- */

  /** The action behind a step, if it is still on the sheet, has uses left and hasn't proved impossible this turn. */
  #act(step) {
    const action = step?.item ? findAttack(this.td.actor, step) : null;
    return action && !this.blocked.has(keyOf(action)) && isReady(action, this) ? action : null;
  }

  /** "Any attack" becomes each attack it could be, strongest first. One that is not a plain attack takes the whole action. */
  #expanded() {
    let attacks = null;
    return this.strategies.flatMap(strategy => {
      if (!strategy.steps.some(x => x.any)) return [strategy];
      const special = strategy.steps.some(x => x.any === "special");
      // One made as a bonus action comes on top of the turn, not in its place (see #extra).
      attacks ??= taggedAs(this.td.actor, "attack").filter(a => costOf(a) === "action" && this.#act(stepOf(a))).map(a => ({ a, power: damageOf(a) })).sort((x, y) => y.power - x.power).map(x => x.a);
      return attacks.filter(a => !special || !isFree(a)).map(a => {
        const whole = !isFree(a);
        let placed = false;
        const steps = strategy.steps.flatMap(x => {
          if (x.type !== "attack") return [x];
          if (whole && placed) return [];
          placed = true;
          return [x.any || whole ? stepOf(a) : x];
        });
        return { ...strategy, steps };
      });
    });
  }

  /* -------------------------------------------- */
  /*  Movement left                               */
  /* -------------------------------------------- */

  /** Flies only when that is its best speed. */
  get action() {
    const m = this.td.actor.system.attributes.movement ?? {};
    return (m.fly || 0) > (m.walk || 0) ? "fly" : "walk";
  }

  get speed() {
    if (["grappled", "restrained"].some(s => this.td.actor.statuses.has(s)) || isLifted(this.td.actor)) return 0;
    return Number(this.td.actor.system.attributes.movement?.[this.action]) || 0;
  }

  get closeShooter() { return shootsClose(this.td.actor); }

  /** Slow and Confusion take it away. */
  get bonusDisengage() { return !this.used.bonus && !isSlowed(this.td.actor) && hasBonusDisengage(this.td.actor); }

  /** Under Slow, an action or a bonus action. */
  #spend(cost) {
    this.used[cost] = true;
    if (isSlowed(this.td.actor)) this.used.action = this.used.bonus = true;
  }

  /** What the token has moved this turn, by the GM's hand or not. */
  #walkedByHand() {
    return (this.td.movementHistory ?? []).reduce((sum, w) => sum + (Number.isFinite(w.cost) ? w.cost : 0), 0);
  }

  /** What is left of the turn's movement. */
  get budget() {
    return this.halted ? 0 : Math.max(0, this.speed * (this.dashed ? 2 : 1) - this.spent);
  }

  /** This scene and creature allow moving. */
  get mobile() { return canvas.grid.isSquare && this.speed > 0; }

  /** Moving towards enemies is part of its strategies. */
  get canMove() { return this.mobile && this.strategies.some(s => s.steps.some(x => x.type === "move")); }

  get standCost() { return this.canMove && this.td.actor.statuses.has("prone") ? this.speed / 2 : 0; }

  /* -------------------------------------------- */
  /*  Targets                                     */
  /* -------------------------------------------- */

  /**
   * Harmful ground this creature keeps out of. One that goes around it gives in when nothing can be attacked any other way,
   * unless crossing could kill it.
   */
  #ground() {
    if (this.attitude.ground === "cross" || this.raging || !canvas.grid.isSquare) return [];
    const harm = harmFor(this.td, { flying: this.action === "fly" });
    if (!harm.length) return [];
    if (this.attitude.ground === "detour") {
      this.crossing ??= this.#mustCross(harm);
      if (this.crossing) return [];
    }
    return harm.map(h => h.region);
  }

  #mustCross(harm) {
    if (!this.canMove) return false;
    const ways = this.#expanded().flatMap(s => s.steps).filter(x => x.type === "attack").map(x => this.#act(x)).filter(Boolean);
    if (!ways.length) return false;
    const search = regions => {
      const map = this.map({ harm: regions, avoid: null });
      const enemies = this.picked ? [map.entry(this.picked)] : map.enemies;
      const ranges = new Map(enemies.map(e => [e, ways.map(a => ({ range: rangesOf(a.activity, this.td, e.token).range, longRange: 0 }))]));
      const node = map.expand(Infinity, { maxNodes: 3000, until: n => map.canStop(n) && enemies.some(e => ranges.get(e).some(r => map.rangeFrom(n, e, r) === "normal")) });
      return node && { map, node, cost: map.costOf(node) };
    };
    const regions = harm.map(h => h.region), around = search(regions), across = search([]);
    // A way around that takes more than two turns of Dash is no way.
    if (!across || (around && around.cost <= across.cost + this.speed * 4)) return false;
    const hurt = harm.reduce((sum, h) => {
      const steps = across.map.pathTo(across.node).filter(c => across.map.footprint(c).some(f => h.region.testPoint({ ...canvas.grid.getCenterPoint(f), elevation: across.map.elevation }))).length;
      return sum + (steps ? h.damage * (h.everyStep ? steps : 1) : 0);
    }, 0);
    const { value = 0, temp = 0 } = this.td.actor.system.attributes.hp ?? {};
    return hurt < value + (temp || 0);
  }

  /** On harmful ground that it keeps out of: the nearest way out, or as far as it gets. */
  #exit() {
    if (!this.mobile || this.budget <= 0) return null;
    const map = this.map({ avoid: null });
    if (!map.harmful(map.start)) return null;
    const out = map.expand(Infinity, { maxNodes: 3000, until: n => map.canStop(n) });
    if (!out) return null;
    const budget = this.budget - this.standCost;
    const node = map.pathTo(out).filter(n => map.costOf(n) <= budget + EPS && map.isFree(n)).at(-1);
    const ground = harmFor(this.td, { flying: this.action === "fly" }).find(h => map.footprint(map.start).some(f => h.region.testPoint({ ...canvas.grid.getCenterPoint(f), elevation: map.elevation })));
    return node ? { map, node, name: ground?.name ?? "the harmful ground" } : null;
  }

  map(options = {}) {
    const enemies = targetsFor(this.td, null, this.scope).map(t => t.token);
    for (const t of this.extraTargets ?? []) if (!enemies.includes(t)) enemies.push(t);
    return new GridMap(this.td, {
      action: this.action, enemies, harm: options.harm ?? this.#ground(),
      avoid: this.attitude.avoid && !this.disengaged ? canReact : null, ...options,
      reachOf: e => { if (!this.reaches.has(e.id)) this.reaches.set(e.id, reachOf(e)); return this.reaches.get(e.id); }
    });
  }

  /** Visible enemies by walking distance (summons last). */
  #visible() {
    if (!this.canMove) return targetsFor(this.td, null, this.scope).map(t => t.token);
    const map = this.map(), near = new Map(), left = new Set(map.enemies), step = canvas.grid.distance;
    map.expand(Infinity, {
      maxNodes: 3000,
      until: node => {
        if (!map.canStop(node) && !map.isStart(node)) return false;
        for (const e of left) if (map.distance(node, e) <= step + EPS) { near.set(e.token.id, node.cost); left.delete(e); }
        return !left.size;
      }
    });
    this.near = near;
    return targetsFor(this.td, t => near.get(t.id) ?? 1e6, this.scope).map(t => t.token);
  }

  /**
   * Who it goes for, in order, following its attitude. The GM's own pick always comes first.
   * @returns {{targets: TokenDocument[], search: TokenDocument|null, note: string|null}}  search: hidden enemy to look for
   */
  order() {
    const td = this.td;
    this.extraTargets = [];
    const picked = this.picked && isValidTarget(td, this.picked, { downed: true, anyone: true }) ? this.picked : null;
    if (picked) this.extraTargets.push(picked);
    let listed = this.list.flatMap(entry => enemiesInCombat(td, { downed: this.attitude.finish }).filter(t => targetUuid(t) === entry.uuid));
    let order = this.attitude.order, note = null;
    if (this.raging) {
      order = "nearest";
      note = "In a rage: friend or foe";
    }
    if (order === "guard") note = this.ward ? `Protects ${this.ward.name}` : "No ally to protect: goes for the nearest";
    // Never changes its mind: the same prey until it falls, even when it can't get there.
    if (order === "stick" && !picked) {
      const prey = preyOf(td);
      if (prey && isEnemy(td, prey) && enemiesInCombat(td).includes(prey)) {
        if (isValidTarget(td, prey)) return { targets: [prey], search: null, note: `Only wants ${prey.name}` };
        return { targets: [], search: isConcealed(td, prey) ? prey : null, note: `${prey.name} is out of sight` };
      }
      return { targets: this.#visible().slice(0, 1), search: null, note: null };
    }
    if (order === "avenger") {
      const attacker = lastAttacker(td);
      listed = attacker && enemiesInCombat(td).includes(attacker) ? [attacker] : [];
      order = listed.length ? "list" : "nearest";
    }
    if (["list", "first"].includes(order) && !listed.length) {
      note = this.list.length ? "Nobody on its target list is here: goes for the nearest" : "No target list: goes for the nearest";
      order = "nearest";
    }

    if (order === "first" && !picked) {
      const prey = listed[0];
      if (isValidTarget(td, prey, { downed: this.attitude.finish })) {
        this.extraTargets.push(prey);
        this.#visible();
        const step = canvas.grid.distance;
        const beside = globalThis.MidiQOL.getDistance(td.object, prey.object, { wallsBlock: false, includeCover: false }) <= step + EPS;
        const shoots = this.strategies.some(s => s.steps.some(x => {
          const a = this.#act(x);
          return a && rangeOf(a.activity, td, prey) !== "fail";
        }));
        if (beside || shoots || !this.canMove || this.near.has(prey.id)) return { targets: [prey], search: null, note };
        note = `No way to ${prey.name}: acts as Focused`;
      }
      else if (isConcealed(td, prey)) return { targets: [], search: prey, note };
      else note = `${prey.name} is out of sight: acts as Focused`;
      this.extraTargets = [];
      order = "list";
    }

    if (order === "list" && this.attitude.finish) {
      for (const t of listed) if (!this.extraTargets.includes(t) && isValidTarget(td, t, { downed: true })) this.extraTargets.push(t);
    }
    const visible = this.#visible();
    let targets = visible;
    const wish = this.#wish(order);
    if (wish) targets = visible.map((t, i) => ({ t, i, w: wish(t) })).sort((a, b) => a.w - b.w || a.i - b.i).map(x => x.t);
    if (order === "list") {
      const first = listed.filter(t => visible.includes(t) || this.extraTargets.includes(t));
      targets = [...first, ...visible.filter(t => !first.includes(t))];
    }
    if (picked) targets = [picked, ...targets.filter(t => t !== picked)];
    const { anchor } = this;
    if (anchor && this.attitude.watch) {
      const map = this.map();
      targets = targets.filter(t => this.#fromAnchor(map, anchor, t) <= this.attitude.leash + EPS);
    }
    let search = null;
    if (!visible.length && !targets.length && !anchor) {
      const hidden = enemiesInCombat(td).filter(t => isConcealed(td, t));
      search = listed.find(t => hidden.includes(t)) ?? hidden.sort((a, b) => this.#straight(a) - this.#straight(b))[0] ?? null;
    }
    return { targets, search, note };
  }

  #straight(t) { return globalThis.MidiQOL.getDistance(this.td.object, t.object, { wallsBlock: false, includeCover: false }); }

  /** Enemies next to it that would spoil a ranged attack. */
  adjacentEnemies() {
    const step = canvas.grid.distance;
    return targetsFor(this.td, null, this.scope).filter(t => t.distance <= step + EPS && !isIncapacitated(t.token)).map(t => t.token);
  }

  /** The current target when this attack reaches it, else the first other one in reach. Normal range comes first. */
  pickTarget(activity, targets) {
    const ranked = targets.map(t => ({ token: t, range: rangeOf(activity, this.td, t) }));
    const current = ranked.find(o => o.token === this.target && o.range !== "fail");
    return (current ?? ranked.find(o => o.range === "normal") ?? ranked.find(o => o.range === "dis"))?.token ?? null;
  }

  /* -------------------------------------------- */
  /*  Where to stand                              */
  /* -------------------------------------------- */

  /**
   * The cheapest cell to make this attack on this target: normal range, or as close as possible in long range.
   * @returns {{map: GridMap, node: object, target: TokenDocument, range: string}|null}
   */
  spotOn(map, cells, activity, target) {
    const step = canvas.grid.distance, ranged = isRanged(activity) || (innerOf(activity).type !== "attack" && plainRange(activity) > step * 2);
    const entry = map.entry(target), ranges = rangesOf(activity, this.td, target);
    // A spear or a dagger is thrown only when its owner can't get next to the target.
    const reach = this.#throwReach(activity, ranges);
    if (reach) {
      const near = cells.filter(c => map.rangeFrom(c, entry, { range: reach, longRange: 0 }) === "normal");
      if (near.length) cells = near;
    }
    // Cones and lines are measured in a straight line, not in squares.
    const area = areaOf(activity);
    if (area?.fromSelf) cells = cells.filter(c => map.straight(c, entry) < area.size - 0.5);
    const normal = cells.filter(c => map.rangeFrom(c, entry, ranges) === "normal");
    if (normal.length) {
      // A shooter doesn't stop next to an enemy when it has another place to shoot from.
      const clear = ranged ? normal.filter(c => map.enemies.every(e => map.distance(c, e) > step + EPS)) : normal;
      const options = clear.length ? clear : normal;
      const price = map.costOf(options[0]);
      const cheapest = options.filter(c => map.costOf(c) <= price + EPS);
      const node = (price > 0 && !ranged ? cheapest.find(c => map.flanks(c, target)) : null) ?? cheapest[0];
      return { map, node, target, range: "normal" };
    }
    const long = ranges.longRange > ranges.range ? cells.filter(c => map.rangeFrom(c, entry, ranges) === "dis") : [];
    if (!long.length) return null;
    const node = long.reduce((a, b) => (map.distance(b, entry) < map.distance(a, entry) - EPS ? b : a));
    return { map, node, target, range: "dis" };
  }

  /** Reach of a melee weapon that can also be thrown, else null. */
  #throwReach(activity, ranges) {
    const reach = Number(innerOf(activity).range?.reach) || canvas.grid.distance;
    return innerOf(activity).type === "attack" && !isRanged(activity) && ranges.range > reach ? reach : null;
  }

  /** Heights worth trying: the current one and, for a flyer, the target's. */
  #heights(target) {
    const own = this.td._source.elevation, other = target._source.elevation;
    return this.action === "fly" && other !== own ? [own, other] : [own];
  }

  /** Where to go for this attack: the first target with a cell in normal range, else the first in long range. */
  spotFor(activity, targets, budget = this.budget, maps = new Map()) {
    let long = null;
    for (const target of targets) {
      for (const elevation of this.#heights(target)) {
        const { map, cells } = this.#cells(maps, elevation, budget);
        const spot = this.spotOn(map, cells, activity, target);
        if (spot?.range === "normal") return spot;
        long ??= spot;
      }
    }
    return long;
  }

  #cells(maps, elevation, budget) {
    if (!maps.has(elevation)) {
      const map = this.map({ elevation });
      maps.set(elevation, { map, cells: this.#leashed(map, map.reachable(budget)) });
    }
    return maps.get(elevation);
  }

  /** Out of every enemy's reach and still in normal range of a target, or null. */
  escapeSpot(activity, targets) {
    const map = this.map();
    for (const node of map.reachable(this.budget)) {
      if (map.enemies.some(e => map.distance(node, e) <= e.reach + EPS)) continue;
      const target = targets.find(t => map.rangeFrom(node, map.entry(t), rangesOf(activity, this.td, t)) === "normal");
      if (target) return { map, node, target };
    }
    return null;
  }

  /** The melee attack a cornered shooter switches to: one of its strategies if possible, else any on the sheet. */
  meleeAnswer(enemies) {
    const melee = meleeAttacksOf(this.td.actor);
    const listed = melee.filter(m => this.strategies.some(s => s.steps.some(x => x.item === m.item.id && x.activity === m.activity.id)));
    const ordered = this.target && enemies.includes(this.target) ? [this.target, ...enemies] : enemies;
    for (const attack of [...listed, ...melee]) {
      const target = ordered.find(e => rangeOf(attack.activity, this.td, e) === "normal");
      if (target) return { attack, target };
    }
    return null;
  }

  /* -------------------------------------------- */
  /*  Deciding the turn                           */
  /* -------------------------------------------- */

  /** Go through a strategy against one target without acting. @returns {{all: boolean, any: boolean, cost: number, dis: boolean}} */
  #simulate(steps, target, budget, maps, elevation) {
    if (!canvas.grid.isSquare) return this.#simulateStill(steps, target);
    const first = this.#cells(maps, elevation, budget);
    let map = first.map, cells = first.cells, left = budget, spent = 0, walked = false;
    let node = map.nodes.get(`${map.start.i},${map.start.j}`);
    // Flying to the target's height is itself a move.
    // Nor does it fight from outside its leash.
    let here = map.climb || !this.#leashed(map, [node]).length ? null : node;
    let hits = 0, misses = 0, dis = false;
    for (const [i, step] of steps.entries()) {
      if (step.type === "retreat") continue;
      if (step.type === "move") {
        if (!this.canMove) continue;
        const attack = this.#act(steps.slice(i + 1).find(s => s.type === "attack") ?? {});
        if (!attack) continue;
        const ranges = rangesOf(attack.activity, this.td, target), reach = this.#throwReach(attack.activity, ranges);
        const cone = areaOf(attack.activity)?.fromSelf;
        if (here && !cone && map.rangeFrom(here, map.entry(target), reach ? { range: reach, longRange: 0 } : ranges) === "normal") continue;
        if (walked) {
          map = this.map({ elevation, start: node });
          cells = this.#leashed(map, map.reachable(left));
        }
        const spot = this.spotOn(map, cells, attack.activity, target);
        if (!spot) continue;
        node = here = spot.node;
        const price = map.costOf(node);
        left -= price;
        spent += price;
        walked = true;
        continue;
      }
      const attack = this.#act(step);
      let range = attack && here ? map.rangeFrom(here, map.entry(target), rangesOf(attack.activity, this.td, target)) : "fail";
      if (range !== "fail" && !spent && !this.#clean(attack, target)) range = "fail";
      if (range === "fail") misses++;
      else hits++;
      dis ||= range === "dis";
    }
    return { all: hits > 0 && !misses, any: hits > 0, cost: spent, dis };
  }

  /** From where it stands, can its area catch this target and nobody it shouldn't? */
  #clean(action, target) {
    const area = areaOf(action.activity);
    if (!area || rangeOf(action.activity, this.td, target) === "fail") return true;
    return !!aim(this.td, action.activity, target, foesOf(this.td, this.scope));
  }

  /** On hex and gridless scenes it doesn't move: Midi's own range check from where it stands decides. */
  #simulateStill(steps, target) {
    const ranges = steps.map(s => this.#act(s)).filter(Boolean).map(a => rangeOf(a.activity, this.td, target));
    const hits = ranges.filter(r => r !== "fail").length;
    return { all: hits > 0 && hits === ranges.length, any: hits > 0, cost: 0, dis: ranges.includes("dis") };
  }

  /**
   * The whole turn, before acting. Target first, then strategy: every strategy is tried on the first target before the
   * second one is looked at. A strategy that can make all its attacks wins over one that can make only some.
   * @returns {{kind: string, target?: TokenDocument, steps: object[], text: string, note: string|null}}
   */
  decide() {
    if (!this.confused && confusionOn(this.td.actor)) return { steps: [], note: null, kind: "confused", text: "It is confused: rolls 1d10 for what it does" };
    const flight = this.flight();
    if (flight) return { steps: [], note: null, kind: "flee", flight, target: this.adjacentEnemies()[0] ?? null, text: flight.text };
    const exit = this.#exit();
    if (exit) return { steps: [], note: null, kind: "leave", text: `Leaves ${exit.name} first, then plans the rest` };
    const help = this.nextHelp();
    if (!help) return this.#fight();
    if (help.cost === "action" || isSlowed(this.td.actor)) return { steps: [], note: null, kind: "help", help, text: help.text };
    // What comes after a bonus action may be another one of these.
    this.used[help.cost] = true;
    const next = this.nextHelp();
    this.used[help.cost] = false;
    if (next) return { steps: [], note: null, kind: "help", help, text: `${help.text}; then ${next.text.replace(/^Moves/, "moves")}` };
    const fight = this.#fight(), able = !["none", "hold"].includes(fight.kind);
    return { ...fight, kind: able ? fight.kind : "help", help, text: able ? `${help.text}; then ${fight.text[0].toLowerCase()}${fight.text.slice(1)}` : help.text };
  }

  /** The turn against its enemies. */
  #fight() {
    if (!this.strategies.length) return { steps: [], note: null, kind: "none", text: "It has no attacks set up" };
    const { targets, search, note } = this.order();
    const base = { steps: [], note };
    if (search) return { ...base, kind: "search", target: search, text: `Looks for ${search.name}` };
    if (!targets.length && this.anchor) return this.#stay(base);
    if (!targets.length) {
      const side = this.#side();
      if (side) return { ...base, ...side };
      const heard = this.#heard();
      if (heard) return { ...base, note: null, kind: "advance", target: heard, text: `Sees nobody: heads for the fight, towards ${heard.name}` };
    }
    if (!targets.length && this.attitude.order === "stick" && note) return { ...base, kind: "hold", text: "Waits" };
    if (!targets.length) return { ...base, kind: "none", text: "It sees no enemy in the combat" };
    this.targets = targets;
    const budget = Math.max(0, this.budget - this.standCost), maps = new Map();
    const unit = canvas.scene.grid.units;

    const strategies = this.#expanded();
    let partial = null;
    for (const target of targets) {
      for (const strategy of strategies) {
        for (const elevation of this.#heights(target)) {
          const sim = this.#simulate(strategy.steps, target, budget, maps, elevation);
          if (!sim.any || (!sim.all && partial)) continue;
          const names = strategy.steps.map(s => this.#act(s)).filter(Boolean).map(attackLabel).join(", ");
          const text = `${strategy.name ? `${strategy.name}: ` : ""}${sim.cost ? `moves ${Math.round(sim.cost)} ${unit}, ` : ""}${names} → ${target.name}${strategy.steps.some(x => x.type === "retreat") ? ", steps back" : ""}${sim.dis ? " (long range)" : ""}`;
          const plan = { ...base, kind: "strategy", target, steps: strategy.steps, strategy, text: text[0].toUpperCase() + text.slice(1) };
          if (sim.all) return plan;
          partial = plan;
        }
      }
    }
    if (partial) return partial;
    if (!this.canMove) return this.anchor ? this.#stay(base) : { ...base, kind: "none", text: "No target in reach" };

    for (const target of targets) {
      for (const attack of attacksOf(this.td.actor).filter(a => isFree(a) && this.#act(stepOf(a)))) {
        const spot = this.spotFor(attack.activity, [target], budget, maps);
        if (!spot) continue;
        const steps = [{ type: "move" }, stepOf(attack)];
        return { ...base, kind: "other", target, steps, text: `Nothing planned reaches: ${attackLabel(attack)} → ${target.name}` };
      }
    }
    const { anchor } = this;
    if (anchor) {
      // Runs at an enemy inside its area; gives up on the others.
      const map = this.map(), near = targets.find(t => this.#fromAnchor(map, anchor, t) <= this.attitude.leash + EPS);
      if (!near || anchor.kind === "ward") return this.#stay(base);
      return { ...base, kind: "dash", target: near, text: `Nobody in reach: Dash towards ${near.name}` };
    }
    const side = this.#side();
    if (side) return { ...base, ...side };
    return { ...base, kind: "dash", target: targets[0], text: `Nobody in reach: Dash towards ${targets[0].name}` };
  }

  /** A healer doesn't run at the enemy: it keeps up with its own side, if it has one. */
  #side() {
    if (!this.attitude.help || this.attitude.help.includes("control")) return null;
    const friend = alliesOf(this.td).sort((a, b) => gapBetween(this.td, a) - gapBetween(this.td, b))[0];
    if (!friend) return null;
    const far = gapBetween(this.td, friend) > FOLLOW;
    return { kind: far ? "follow" : "hold", target: far ? friend : null, text: far ? `Follows ${friend.name}` : "Stays with its side" };
  }

  /** The enemy it can hear but not see: its prey, somebody on its list, or the nearest. Whoever hides is not heard. */
  #heard() {
    if (this.advanced || !this.mobile || this.budget <= 0) return null;
    const unseen = enemiesInCombat(this.td).filter(t => !isConcealed(this.td, t));
    if (!unseen.length) return null;
    const prey = this.attitude.order === "stick" ? preyOf(this.td) : null;
    if (prey && unseen.includes(prey)) return prey;
    if (["list", "first"].includes(this.attitude.order)) {
      const listed = this.list.map(e => unseen.find(t => targetUuid(t) === e.uuid)).find(Boolean);
      if (listed) return listed;
    }
    const map = this.map(), step = canvas.grid.distance, near = n => unseen.find(t => map.distance(n, map.entry(t)) <= step + EPS);
    const node = map.expand(Infinity, { maxNodes: 6000, until: n => map.canStop(n) && !!near(n) });
    return node ? near(node) : unseen.sort((a, b) => gapBetween(this.td, a) - gapBetween(this.td, b))[0];
  }

  /** Walks, looks again, and attacks if somebody comes into sight; otherwise the action goes on a Dash. */
  async advance(target) {
    this.advanced = true;
    this.log.push({ name: `Heads for the fight, towards ${target.name}` });
    await this.runTowards(target);
    let halt = await this.#gate();
    if (halt) return { ok: false, reason: halt };
    if (!this.halted && !this.order().targets.length) {
      this.dashed = true;
      this.#spend("action");
      this.log.push({ name: "Dashes" });
      await this.runTowards(target);
      halt = await this.#gate();
      return halt ? { ok: false, reason: halt } : { ok: true };
    }
    const result = await this.#battle();
    return result.ok || this.stopped ? result : { ok: true };
  }

  /** Nobody to fight: back to where it belongs, or stay there. */
  #stay(base) {
    const { anchor } = this, map = this.map();
    if (this.#home(map, anchor, map.start) || !this.mobile) return { ...base, kind: "hold", text: anchor.kind === "post" ? "Holds its post" : `Stays with ${anchor.name}` };
    return { ...base, kind: "return", text: anchor.kind === "post" ? "Goes back to its post" : `Goes back to ${anchor.name}` };
  }

  /* -------------------------------------------- */
  /*  Playing it                                  */
  /* -------------------------------------------- */

  /** Why the run must stop here, or null. */
  get stopped() {
    if (this.cancelled) return "you took over";
    if (this.overdue) return "somebody is still answering a question";
    if (this.halted && game.paused) return "the game was paused while it moved";
    if (game.combat?.started && game.combat.combatant?.tokenId !== this.td.id) return "it is not its turn";
    return cannotAct(this.td);
  }

  /** @returns {Promise<{ok: boolean, reason?: string}>} ok: false hands the turn back to the GM */
  async play() {
    if (!this.strategies.length && !this.attitude.help) return { ok: false, reason: "it has no attacks set up" };
    if (this.stopped) return { ok: false, reason: this.stopped };
    const hook = Hooks.on("createActiveEffect", effect => this.#onEffect(effect));
    try {
      this.onStatus("Thinking…");
      await wait(50);
      return await this.#play();
    } finally {
      Hooks.off("createActiveEffect", hook);
    }
  }

  /** Midi marks whoever uses a reaction with an effect; a declined one leaves nothing. */
  #onEffect(effect) {
    if (!effect.statuses?.has("reaction") || effect.target === this.td.actor || effect.parent === this.td.actor) return;
    this.reactor = effect.parent?.name ?? "Somebody";
    if (this.handOver && this.moving) this.td.stopMovement();
  }

  get handOver() { return !!this.onReaction && game.settings.get(MODULE_ID, "handOver"); }

  /** With "Hand over after a reaction" on, wait here until the GM resumes. What the GM walks meanwhile is counted. */
  async #gate() {
    if (this.reactor && this.handOver && !this.stopped) {
      const before = this.#walkedByHand();
      await this.onReaction(this.reactor);
      this.spent += Math.max(0, this.#walkedByHand() - before);
    }
    this.reactor = null;
    return this.stopped;
  }

  /** Confusion decides the turn. @returns {Promise<object|null>} null: it acts as it wants, without a bonus action */
  async #confusion(effect) {
    this.onStatus("Confused: waiting for its roll");
    const result = await rollConfusion(this.td, effect);
    if (this.stopped) return { ok: false, reason: this.stopped };
    if (!result) return { ok: false, reason: "it is confused and its roll never came" };
    const { roll, text = "", moved, stuck } = result;
    this.confused = true;
    if (roll >= 9) {
      this.log.push({ name: `Confused, rolled ${roll}: acts normally` });
      this.used.bonus = true;
      return null;
    }
    if (roll === 1) {
      this.log.push({ name: "Confused, rolled 1: walks at random" });
      if (stuck) return { ok: false, reason: "it is confused and could not be moved: move it by hand" };
      if (moved) await this.td.object?.movementAnimationPromise;
      else await this.#wander();
    } else if (roll <= 6) this.log.push({ name: `Confused, rolled ${roll}: does nothing` });
    else {
      this.log.push({ name: `Confused, rolled ${roll}: attacks whoever is in reach` });
      const attack = meleeAttacksOf(this.td.actor).filter(isFree).find(a => isReady(a));
      const near = attack ? this.td.parent.tokens.filter(t => t !== this.td && isEnemy(this.td, t, { anyone: true }) && rangeOf(attack.activity, this.td, t) === "normal") : [];
      // Gambit's has already drawn a name.
      const drawn = near.filter(t => text.includes(t.actor.name)), pool = drawn.length ? drawn : near;
      const target = pool[Math.floor(Math.random() * pool.length)];
      if (!target) this.log.push({ name: "Nobody in reach" });
      else {
        const workflow = await this.use(attack, [target]);
        if (!workflow || workflow.aborted) return { ok: false, reason: `${attackLabel(attack)} did not finish` };
        this.log.push({ name: attackLabel(attack), target: target.name, result: workflow.hitTargets?.size ? "hit" : "miss" });
        await this.settle();
      }
    }
    return this.stopped ? { ok: false, reason: this.stopped } : { ok: true };
  }

  /** All its movement in one of the four directions, or as far as it can go. */
  async #wander() {
    if (!this.mobile || this.budget <= 0) return;
    const map = this.map({ harm: [] }), { start } = map;
    const [i, j] = [[-1, 0], [1, 0], [0, 1], [0, -1]][Math.floor(Math.random() * 4)];
    let end = null;
    for (const node of map.reachable(this.budget)) {
      const steps = i ? (node.i - start.i) * i : (node.j - start.j) * j;
      if (steps > 0 && (i ? node.j === start.j : node.i === start.i) && (!end || steps > end.steps)
        && map.pathTo(node).every(c => (i ? c.j === start.j : c.i === start.i))) end = { node, steps };
    }
    if (end) await this.walk(map, end.node);
  }

  async #play() {
    const confusion = confusionOn(this.td.actor);
    if (confusion) {
      const over = await this.#confusion(confusion);
      if (over) return over;
    }
    if (this.standCost) {
      this.spent += this.standCost;
      await this.td.actor.toggleStatusEffect("prone", { active: false });
      this.log.push({ name: "Stands up" });
    }
    const flight = this.flight();
    if (flight) return this.flee(flight);
    const exit = this.#exit();
    if (exit) {
      this.log.push({ name: `Leaves ${exit.name}` });
      await this.walk(exit.map, exit.node);
      const halt = await this.#gate();
      if (halt) return { ok: false, reason: halt };
      this.crossing = undefined;
    }
    const helped = await this.help();
    if (helped.halt) return { ok: false, reason: helped.halt };
    if (this.used.action) {
      if (this.attitude.stepBack) await this.stepBack([]);
      return this.stopped ? { ok: false, reason: this.stopped } : { ok: true };
    }
    let result = await this.#battle();
    // Its attack would have caught an ally, or missed its chance: another plan, without it.
    for (let tries = 0; tries < 3 && result.retry; tries++) result = await this.#battle();
    if (!result.ok && (helped.given || exit) && !this.stopped && !this.cancelled) result = { ok: true };
    if (result.ok) await this.#extra();
    if (result.ok) {
      const more = await this.help();
      if (more.halt) return { ok: false, reason: more.halt };
    }
    return result;
  }

  /** An attack that costs a bonus action, on whoever is in reach once the action is done. */
  async #extra() {
    if (this.stopped || this.used.bonus || !this.strategies.some(s => s.steps.some(x => x.any))) return;
    const own = this.strategies;
    for (const action of taggedAs(this.td.actor, "attack").filter(a => costOf(a) === "bonus" && this.#act(stepOf(a)))) {
      this.targets ??= this.order().targets;
      if (!this.pickTarget(action.activity, this.#standing())) continue;
      this.strategies = [{ name: "", steps: [stepOf(action)] }];
      try {
        await this.#battle();
      } finally {
        this.strategies = own;
      }
      if (this.used.bonus || this.stopped) return;
    }
  }

  async #battle() {
    const plan = this.#fight();
    if (plan.note) this.log.push({ name: plan.note });
    if (plan.kind === "none") return { ok: false, reason: plan.text.toLowerCase() };
    if (plan.kind === "hold") {
      this.log.push({ name: plan.text });
      return { ok: true };
    }
    if (plan.kind === "follow") {
      this.log.push({ name: plan.text });
      await this.runTowards(plan.target);
      return this.stopped ? { ok: false, reason: this.stopped } : { ok: true };
    }
    if (plan.kind === "return") return this.goBack(plan.text);
    if (plan.kind === "search") return this.search(plan.target);
    if (plan.kind === "advance") return this.advance(plan.target);
    this.target = plan.target;
    if (this.attitude.order === "stick" && preyOf(this.td) !== plan.target) await setPrey(this.td, plan.target);
    if (plan.kind === "dash") return this.dash(plan.target);

    this.steps = plan.steps;
    const attacks = plan.steps.filter(s => s.type === "attack").length;
    // "One Bite and three Soul Cannons": the bite is already counted, so a shot can't become another one.
    const mixed = plan.steps.some(s => s.type === "attack" && this.#act(s) && isMelee(this.#act(s).activity));
    const blockedBefore = this.blocked.size;
    let made = 0, tried = 0, moved = false;
    for (const [index, step] of plan.steps.entries()) {
      const halt = await this.#gate();
      if (halt) return { ok: false, reason: halt };
      if (step.type === "move") {
        const next = plan.steps.slice(index + 1).find(s => s.type === "attack");
        const attack = next && this.#act(next);
        moved = true;
        // An area that already reaches it needs no walk.
        const ready = attack && areaOf(attack.activity) && this.target && rangeOf(attack.activity, this.td, this.target) !== "fail" && this.#clean(attack, this.target);
        if (attack && this.canMove && !ready) await this.approach(attack.activity);
        continue;
      }
      if (step.type === "retreat") {
        await this.stepBack(plan.steps);
        continue;
      }
      tried++;
      let attack = this.#act(step);
      if (!attack) {
        this.log.push({ name: "An attack of its strategy can't be used now" });
        continue;
      }

      // A shooter with an enemy next to it: melee if it has one, else Disengage or walk out, else shoot anyway.
      let target = null;
      if (isRanged(attack.activity) && !this.closeShooter) {
        const enemies = mixed ? [] : this.adjacentEnemies();
        const answer = enemies.length ? this.meleeAnswer(enemies) : null;
        if (answer) ({ attack, target } = answer);
        else if (enemies.length) {
          await this.escape(attack.activity);
          const after = await this.#gate();
          if (after) return { ok: false, reason: after };
        }
      }
      target ??= this.pickTarget(attack.activity, this.#standing());
      // The target fell or moved: use what is left of the movement, once the strategy has allowed moving.
      if (!target && moved && this.budget > 0 && await this.approach(attack.activity)) {
        const after = await this.#gate();
        if (after) return { ok: false, reason: after };
        target = this.pickTarget(attack.activity, this.#standing());
      }
      // Nobody left for this one: the same weapon, thrown or shot, may still have somebody.
      if (!target && isPlain(attack)) {
        const twin = attacksOf(this.td.actor).find(a => a.activity !== attack.activity && isFree(a) && weaponOf(a) === weaponOf(attack) && isReady(a, this)
          && this.pickTarget(a.activity, this.#standing()));
        if (twin) {
          attack = twin;
          target = this.pickTarget(twin.activity, this.#standing());
        }
      }
      const name = attackLabel(attack);
      if (!target) {
        this.log.push({ name, result: "no target in reach" });
        continue;
      }
      this.target = target;
      const aimed = isPlain(attack) ? { targets: [target], shape: null } : aim(this.td, attack.activity, target, foesOf(this.td, this.scope));
      if (!aimed) {
        this.blocked.add(keyOf(attack));
        this.log.push({ name: `${name}: no clean shot` });
        continue;
      }
      this.onStatus(`Attack ${tried} of ${attacks}: ${name} → ${target.name}`);
      const started = Date.now();
      const workflow = await this.use(attack, aimed.targets, aimed.shape);
      const caught = aimed.shape && workflow?.targets?.size ? [...workflow.targets].map(t => t.document ?? t) : aimed.targets;
      if (!workflow || workflow.aborted) return { ok: false, reason: `${name} did not finish` };
      made++;
      const failed = workflow.failedSaves?.size ?? 0;
      this.log.push({
        name, target: caught.map(t => t.name).join(", "),
        result: isPlain(attack) ? (workflow.hitTargets?.size ? "hit" : "miss") : workflow.saves ? `${failed} of ${caught.length} failed the save` : "used"
      });
      this.onStatus(null);
      await this.settle(Date.now() - started);
    }
    const halt = await this.#gate();
    if (halt) return { ok: false, reason: halt };
    return made ? { ok: true } : { ok: false, reason: "no target in reach", retry: this.blocked.size > blockedBefore };
  }

  /** Targets still worth attacking. When all are gone, the attitude chooses again. */
  #standing() {
    const alive = (this.targets ?? []).filter(t => isValidTarget(this.td, t, { downed: this.attitude.finish || t === this.picked, anyone: this.raging || t === this.picked }));
    if (alive.length) return alive;
    return this.targets = this.order().targets;
  }

  /** Walk just enough for this attack. @returns {Promise<boolean>} did it move? */
  async approach(activity) {
    if (this.budget <= 0) return false;
    // A cornered shooter is handled when the attack comes.
    if (isRanged(activity) && !this.closeShooter && this.adjacentEnemies().length) return false;
    const targets = this.#standing();
    const first = targets.includes(this.target) ? [this.target, ...targets.filter(t => t !== this.target)] : targets;
    const spot = this.spotFor(activity, first);
    if (!spot) return false;
    this.target = spot.target;
    return this.walk(spot.map, spot.node);
  }

  async escape(activity) {
    if (this.escaped || !this.canMove || this.budget <= 0) return;
    this.escaped = true;
    const spot = this.escapeSpot(activity, this.#standing());
    if (!spot || spot.map.isStart(spot.node)) return;
    if (this.bonusDisengage) await this.disengage("bonus action");
    this.target = spot.target;
    await this.walk(spot.map, spot.node);
  }

  async disengage(cost) {
    if (this.disengaged) return;
    this.disengaged = true;
    this.#spend(cost.startsWith("bonus") ? "bonus" : "action");
    // Gambit's looks for an effect with this name before asking for opportunity attacks.
    await this.td.actor.createEmbeddedDocuments("ActiveEffect", [{
      name: "Disengage", img: "icons/svg/wingfoot.svg", origin: this.td.actor.uuid,
      duration: { value: null, units: "seconds", expiry: "turnEnd" }, flags: { [MODULE_ID]: { disengage: true } }
    }]);
    this.log.push({ name: `Disengages (${cost})` });
  }

  /* -------------------------------------------- */
  /*  Getting away                                */
  /* -------------------------------------------- */

  /** Enemies that would get an opportunity attack if it walked away now. */
  #threats() {
    if (this.disengaged) return [];
    const map = this.map();
    return map.enemies.filter(e => canReact(e.token) && map.distance(map.start, e) <= e.reach + EPS).map(e => e.token);
  }

  /**
   * The cell farthest from every enemy, never walking out of a reach.
   * @param {(node: object, map: GridMap) => boolean} [allowed]
   */
  #farthest(budget, free, allowed = () => true) {
    const map = this.map({ avoid: free ? null : canReact });
    if (!map.enemies.length) return null;
    const room = n => Math.min(...map.enemies.map(e => map.distance(n, e)));
    const here = room(map.start);
    let best = null, most = here;
    for (const node of map.reachable(budget)) {
      const space = room(node);
      if (space > most + EPS && allowed(node, map)) [best, most] = [node, space];
    }
    return best ? { map, node: best } : null;
  }

  /** Uses what is left of the movement to open distance, still able to shoot if it is a shooter. */
  async stepBack(steps) {
    if (!this.mobile || this.budget <= 0 || this.stopped) return;
    if (this.#threats().length) {
      if (!this.bonusDisengage || this.escaped) return void this.log.push({ name: "Stays: stepping back would provoke" });
      this.escaped = true;
      await this.disengage("bonus action");
    }
    const shots = steps.map(s => this.#act(s)).filter(a => a && isRanged(a.activity));
    const targets = this.#standing();
    const inRange = (node, map) => !shots.length || targets.some(t => shots.every(a => map.rangeFrom(node, map.entry(t), rangesOf(a.activity, this.td, t)) === "normal"));
    const spot = this.#farthest(this.budget, this.disengaged, inRange);
    if (spot) await this.walk(spot.map, spot.node);
  }

  /**
   * A creature that gives up Disengages and walks away; when it can Disengage as a bonus action, its action is a Dash.
   * Null when it is still fighting, or cornered with nowhere better to go.
   */
  flight() {
    if (!(this.attitude.retreat > 0) || this.health > this.attitude.retreat / 100 || !this.mobile || this.picked) return null;
    const dash = this.bonusDisengage;
    const budget = Math.max(0, this.budget - this.standCost + (dash ? this.speed : 0));
    if (!this.#farthest(budget, true)) return null;
    return { dash, text: `Low on HP: Disengages and ${dash ? "Dashes" : "runs"} away` };
  }

  async flee({ dash }) {
    await this.disengage(dash ? "bonus action" : "action");
    if (dash) this.dashed = true;
    this.log.push({ name: dash ? "Dashes away" : "Runs away" });
    const spot = this.#farthest(this.budget, this.disengaged);
    if (spot) await this.walk(spot.map, spot.node);
    const halt = await this.#gate();
    return halt ? { ok: false, reason: halt } : { ok: true };
  }

  /** Nobody in reach and no other attack: run towards the target, as far as it goes, or towards the next one. */
  async dash(goal) {
    this.dashed = true;
    this.#spend("action");
    for (const target of this.anchor || this.attitude.order === "stick" ? [goal] : [goal, ...this.targets.filter(t => t !== goal)]) {
      const line = { name: `Dashes towards ${target.name}` };
      this.log.push(line);
      if (await this.runTowards(target)) {
        const halt = await this.#gate();
        return halt ? { ok: false, reason: halt } : { ok: true };
      }
      this.log.splice(this.log.indexOf(line), 1);
      if (this.stopped) return { ok: false, reason: this.stopped };
    }
    if (this.#ground().length) {
      this.log.push({ name: "Waits: harmful ground in the way" });
      return { ok: true };
    }
    // No room beside a crowded target: it waits for its turn. One that never gives up on its prey or its area waits too.
    if (this.anchor || this.attitude.order === "stick" || this.#crowded(goal)) {
      this.log.push({ name: `Waits: no room next to ${goal.name}` });
      return { ok: true };
    }
    return { ok: false, reason: `there is no way to ${goal.name}` };
  }

  /** Others already stand around this target, and this creature is as close as it gets. */
  #crowded(target) {
    return this.td.parent.tokens.some(t => t !== this.td && t !== target && t.object && t.actor && !t.hidden
      && (t.level ?? null) === (target.level ?? null) && gapBetween(t, target) <= canvas.grid.distance + EPS);
  }

  /** Its action goes on a Dash only when walking is not enough to get back. */
  async goBack(text) {
    const { anchor } = this;
    this.log.push({ name: text });
    const map = this.map(), there = map.expand(Infinity, { maxNodes: 3000, until: n => map.canStop(n) && this.#home(map, anchor, n) });
    if (there && map.costOf(there) > this.budget + EPS) this.dashed = true;
    await this.runTowards(null, { entry: anchor, home: true });
    const halt = await this.#gate();
    return halt ? { ok: false, reason: halt } : { ok: true };
  }

  /**
   * As far as the movement goes towards a target, or towards any other place.
   * @param {object} [options]
   * @param {object} [options.entry]   the place, when there is no target
   * @param {boolean} [options.home]   on its way back to its anchor: the leash doesn't hold it
   */
  async runTowards(goal, { entry: place = null, home = false } = {}) {
    const map = this.map(), entry = place ?? map.entry(goal), budget = this.budget;
    const reached = n => (home ? this.#home(map, place, n) : map.distance(n, entry) <= canvas.grid.distance + EPS);
    const inside = nodes => (home ? nodes : this.#leashed(map, nodes));
    const beside = map.expand(Infinity, { maxNodes: 3000, until: n => map.canStop(n) && reached(n) });
    let node;
    if (beside) node = inside(map.pathTo(beside).filter(n => map.costOf(n) <= budget + EPS && map.canStop(n))).at(-1);
    else {
      // Without a way, get as close as walls allow.
      const here = map.distance(map.start, entry);
      node = inside(map.reachable(budget)).filter(n => map.distance(n, entry) < here - EPS)
        .reduce((a, b) => (!a || map.distance(b, entry) < map.distance(a, entry) - EPS ? b : a), null);
    }
    return node ? this.walk(map, node) : false;
  }

  /** Spends the action: its Perception against the target's Stealth, which rolls with advantage. Only the GM sees the rolls. */
  async search(target) {
    this.onStatus(`Looking for ${target.name}`);
    const roll = async (actor, skill, extra = {}) =>
      (await actor.rollSkill({ skill, ...extra }, { configure: false }, { create: false }))?.[0]?.total ?? 0;
    const seen = await roll(this.td.actor, "prc");
    const hidden = await roll(target.actor, "ste", { advantage: true });
    const found = seen >= hidden;
    this.log.push({ name: `Searches for ${target.name}: Perception ${seen} vs Stealth ${hidden}`, result: found ? "found" : "not found" });
    if (found) {
      await markFound(this.td, target);
      if (this.canMove && this.budget > 0) await this.runTowards(target);
    }
    await this.settle();
    return this.stopped ? { ok: false, reason: this.stopped } : { ok: true };
  }

  /** @returns {Promise<boolean>} did it move? */
  async walk(map, node) {
    const td = this.td;
    const cells = map.pathTo(node);
    const climbs = map.climb > EPS;
    if (!cells.length && !climbs) return false;
    const price = map.costOf(node);
    const before = { x: td._source.x, y: td._source.y, elevation: td._source.elevation };
    const walked = this.#walkedByHand();
    const direct = game.settings.get(MODULE_ID, "movementMode") === "direct";
    const waypoints = [];
    if (climbs) waypoints.push(map.position(map.start, { checkpoint: true }));
    cells.forEach((c, i) => {
      const p = cells[i - 1] ?? map.start, n = cells[i + 1];
      const turns = !n || n.i - c.i !== c.i - p.i || n.j - c.j !== c.j - p.j;
      if (!direct || turns) waypoints.push(map.position(c, { checkpoint: !direct || !n, snapped: true }));
    });
    this.onStatus("Moving");
    if (game.settings.get(MODULE_ID, "followCamera")) {
      const end = map.position(node);
      canvas.animatePan({ x: end.x + (td.width * canvas.grid.size) / 2, y: end.y + (td.height * canvas.grid.size) / 2, duration: 600 });
    }
    const started = Date.now();
    this.moving = true;
    // Resolves only when every opportunity attack on the way has been answered; false when something stopped it.
    // Falling to one of them ends the walk right there.
    // So does losing speed on the way, once it has walked what it still had.
    const speed = this.speed;
    const watch = setInterval(() => {
      if (!this.moving) return;
      const now = this.speed;
      if (cannotAct(td) || (now < speed && this.spent + this.#walkedByHand() - walked >= now * (this.dashed ? 2 : 1))) td.stopMovement();
    }, 100);
    let arrived = false;
    try {
      arrived = await td.move(waypoints);
    } finally {
      clearInterval(watch);
      this.moving = false;
    }
    await td.object?.movementAnimationPromise;
    const moved = td._source.x !== before.x || td._source.y !== before.y || td._source.elevation !== before.elevation;
    if (arrived) this.spent += price;
    else {
      // Stopped to hand over after a reaction: only what was walked is gone. Stopped by anything else: no more movement.
      if (this.reactor && this.handOver) this.spent += Math.max(0, this.#walkedByHand() - walked);
      else this.halted = true;
      // Stopped at the edge of a reach, between two squares: settle on the nearest one.
      const { x, y } = map.position(cellOf(td));
      if (x !== td._source.x || y !== td._source.y) await td.move({ x, y, action: "displace" }, { animate: false });
    }
    if (moved || !arrived) this.log.push({ name: arrived ? `Moves ${Math.round(price)} ${canvas.scene.grid.units}` : "Movement stopped" });
    await this.settle(Date.now() - started - cells.length * 300);
    return moved;
  }

  /** The options apply to this action only: world settings and the GM's own rolls are untouched. */
  async use(action, targets, shape = null) {
    const { needsSlot, ...usage } = usageFor(action), attackMode = targets[0] && attackModeFor(action.activity, this.td, targets[0]);
    const workflow = await withArea(shape, () => choosing(action.activity, () => answering(action.activity, () => globalThis.MidiQOL.completeActivityUse(action.activity, {
      ...usage,
      midiOptions: {
        // With an area on the map, Midi looks for who is inside by itself.
        ...(shape ? {} : { targetUuids: targets.map(t => t.uuid) }),
        ignoreUserTargets: !shape,
        workflowOptions: { autoRollAttack: true, autoFastAttack: true, autoRollDamage: "onHit", fastForwardDamage: true, ...(attackMode ? { attackMode } : {}) }
      }
    }, { configure: false }, {}))));
    if (workflow && !workflow.aborted) {
      this.#spend(costOf(action));
      this.slotSpent ||= needsSlot;
    }
    return workflow;
  }

  /* -------------------------------------------- */
  /*  Helping                                     */
  /* -------------------------------------------- */

  /**
   * The best help it can give now, following the order of its attitude: heal whoever is badly hurt, protect, or give what
   * somebody still lacks. Null when there is nothing worth doing.
   * @returns {{action: object, targets: TokenDocument[], spot: object|null, cost: string, text: string}|null}
   */
  nextHelp() {
    const ways = (this.attitude.help || "").split(" ").filter(Boolean);
    if (!ways.length || this.raging) return null;
    const maps = new Map(), foes = targetsFor(this.td).map(t => t.token);
    const ready = tag => taggedAs(this.td.actor, tag).filter(a => !this.used[costOf(a)] && !this.blocked.has(keyOf(a)) && isReady(a, this))
      // A bonus action first: it leaves the action free to attack.
      .sort((a, b) => (costOf(a) === "bonus" ? 0 : 1) - (costOf(b) === "bonus" ? 0 : 1));
    const heals = a => innerOf(a.activity).type === "heal";
    for (const way of ways) {
      const found = way === "heal" ? this.#heal(ready("utility").filter(heals), maps)
        : !foes.length ? null
          : way === "buff" ? this.#support(ready("utility").filter(a => !heals(a)), foes, maps)
            : this.#support(ready("control").filter(a => costOf(a) !== "action" || !this.#attacksNow()), foes, maps);
      if (found) return found;
    }
    return null;
  }

  /** An attitude that alternates attacks in the round after spending its action on Control, if it reaches anybody. */
  #attacksNow() {
    if (!this.attitude.alternate || controlledAt(this.td) !== game.combat?.round - 1) return false;
    return ["strategy", "other"].includes(this.#fight().kind);
  }

  static #share(t) {
    const { value, max } = t.actor.system.attributes.hp ?? {};
    return max ? value / max : 1;
  }

  #heal(actions, maps) {
    if (!actions.length) return null;
    const hurt = friendsOf(this.td, { downed: this.attitude.raise }).filter(t => TurnRun.#share(t) <= this.attitude.healAt / 100)
      .sort((a, b) => TurnRun.#share(a) - TurnRun.#share(b));
    for (const patient of hurt) {
      for (const action of actions) {
        if (whoFor(action) === "self" && patient !== this.td) continue;
        const help = this.#offerTo(action, [patient], maps);
        if (help) return help;
      }
    }
    return null;
  }

  #support(actions, foes, maps) {
    for (const action of actions) {
      const who = whoFor(action), known = marksOf(action).length > 0, given = known ? [] : helpGiven(this.td, keyOf(action));
      const pool = who === "self" ? [this.td] : who === "enemies" ? foes : friendsOf(this.td);
      const held = who === "enemies" && needsGrappled(innerOf(action.activity).item);
      const lacking = pool.filter(t => (!held || t.actor.statuses.has("grappled")) && (who !== "enemies" || bothers(action, t)) && !given.includes(t.id) && !alreadyHas(action, t));
      const help = lacking.length ? this.#offerTo(action, lacking, maps) : null;
      if (help) return help;
    }
    return null;
  }

  /** Who of these gets it, and where to stand. The first one decides; an action for several takes others in range too. */
  #offerTo(action, wanted, maps) {
    const { td } = this, inner = innerOf(action.activity), range = plainRange(action.activity), label = attackLabel(action);
    const area = !!inner.target?.template?.type, count = Number(inner.target?.affects?.count) || 1;
    for (const first of wanted) {
      let spot = null;
      if (first !== td && !(gapBetween(td, first) <= range + 0.01 && freeLine(td, first))) {
        if (!this.mobile) continue;
        const { map, cells } = this.#cells(maps, td._source.elevation, Math.max(0, this.budget - this.standCost));
        const node = cells.find(c => map.rangeFrom(c, map.entry(first), { range, longRange: 0 }) === "normal");
        if (!node) continue;
        spot = { map, node };
      }
      const near = t => t === td || t === first || (spot ? spot.map.distance(spot.node, spot.map.entry(t)) : gapBetween(td, t)) <= range + 0.01;
      // An area is aimed again once it has walked there.
      const aimed = area && !spot ? aim(td, action.activity, first, wanted, whoFor(action) === "enemies") : { targets: [first, ...wanted.filter(t => t !== first && near(t))].slice(0, count), shape: null };
      if (!aimed) continue;
      const { targets, shape } = aimed;
      const walk = spot && spot.map.costOf(spot.node) ? `Moves ${Math.round(spot.map.costOf(spot.node))} ${canvas.scene.grid.units}, ` : "";
      return { action, targets, shape, spot, cost: costOf(action), text: `${walk}${label} → ${targets.map(t => (t === td ? "itself" : t.name)).join(", ")}` };
    }
    return null;
  }

  /** Gives all the help this moment allows. @returns {Promise<{given: number, halt: string|null}>} */
  async help() {
    let given = 0;
    for (let i = 0; i < 3; i++) {
      const halt = await this.#gate();
      if (halt) return { given, halt };
      const help = this.nextHelp();
      if (!help) break;
      const { action, spot } = help, name = attackLabel(action);
      let { targets, shape } = help;
      if (spot) await this.walk(spot.map, spot.node);
      if (this.stopped) return { given, halt: this.stopped };
      if (spot && innerOf(action.activity).target?.template?.type) {
        const foes = whoFor(action) === "enemies", aimed = aim(this.td, action.activity, targets[0], foes ? foesOf(this.td) : friendsOf(this.td), foes);
        if (!aimed) {
          this.blocked.add(keyOf(action));
          this.log.push({ name: `${name}: no clean shot` });
          continue;
        }
        ({ targets, shape } = aimed);
      }
      this.onStatus(help.text);
      const before = targets.map(t => t.actor.system.attributes.hp?.value ?? 0), started = Date.now();
      const workflow = await this.use(action, targets, shape);
      if (!workflow || workflow.aborted) return { given, halt: `${name} did not finish` };
      given++;
      await this.settle(Date.now() - started);
      const healed = targets.reduce((sum, t, n) => sum + Math.max(0, (t.actor.system.attributes.hp?.value ?? 0) - before[n]), 0);
      this.log.push({ name, target: targets.map(t => (t === this.td ? "itself" : t.name)).join(", "), result: healed ? `healed ${healed}` : workflow.saves && whoFor(action) === "enemies" ? `${workflow.failedSaves?.size ?? 0} of ${targets.length} failed the save` : "used" });
      if (action.tag === "control" && costOf(action) === "action") await noteControl(this.td);
      if (!marksOf(action).length && innerOf(action.activity).type !== "heal") await noteHelp(this.td, keyOf(action), targets.map(t => t.id));
    }
    return { given, halt: null };
  }
}
