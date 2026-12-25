// NPC Autopilot — where a creature can go: walls, other creatures, difficult terrain, its size and its speed.
// Square grids only. A "cell" is the grid space under the creature's top-left corner.

import { MODULE_ID } from "./data.js";

const DIRECTIONS = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
const EPS = 1e-6;
const keyOf = (i, j) => `${i},${j}`;

/* -------------------------------------------- */
/*  Regions                                     */
/* -------------------------------------------- */

/**
 * Regions an NPC must not walk into by itself: teleports, level changes and scripts that only run when a token comes in
 * (falling off a deck). The flag "avoid" (true/false) on the region overrides the guess.
 */
export function isRiskyRegion(region) {
  const flag = region.flags?.[MODULE_ID]?.avoid;
  if (typeof flag === "boolean") return flag;
  if (flag === "harm") return false;
  if (region.flags?.["gambits-premades"]) return false;
  return region.behaviors.some(b => {
    if (b.disabled) return false;
    if (b.type === "teleportToken" || b.type === "changeLevel") return true;
    if (b.type !== "executeScript" && b.type !== "executeMacro") return false;
    const events = [...(b.system.events ?? [])];
    const enters = events.some(e => e === "tokenMoveIn" || e === "tokenEnter");
    return enters && !events.some(e => ["tokenMoveOut", "tokenExit", "tokenMoveWithin"].includes(e));
  });
}

const TERRAIN = new Set(["dnd5e.difficultTerrain", "modifyMovementCost"]);

/* -------------------------------------------- */
/*  Geometry                                    */
/* -------------------------------------------- */

export const sizeOf = td => ({ w: Math.max(1, Math.ceil(td.width - EPS)), h: Math.max(1, Math.ceil(td.height - EPS)) });

/** The cell of a token's saved position (not the animated one), or of another position it had. */
export function cellOf(td, s = td._source) {
  const g = canvas.grid.size, { w, h } = sizeOf(td);
  const x = s.x + ((td.width - w) * g) / 2, y = s.y + ((td.height - h) * g) / 2;
  const o = canvas.grid.getOffset({ x: x + g / 2, y: y + g / 2 });
  return { i: o.i, j: o.j };
}

/** Distance between the nearest squares of two creatures, by the scene's own diagonal rule. */
function boxDistance(a, sa, b, sb, elevationGap) {
  const gap = (p, ps, q, qs) => Math.max(0, q - (p + ps - 1), p - (q + qs - 1));
  const di = gap(a.i, sa.h, b.i, sb.h), dj = gap(a.j, sa.w, b.j, sb.w);
  const g = canvas.grid.size;
  const flat = canvas.grid.measurePath([{ x: 0, y: 0 }, { x: dj * g, y: di * g }]).distance;
  return Math.max(flat, elevationGap);
}

/** Vertical distance, as Midi counts it: a creature is as tall as it is wide, and overlapping heights are at 0. */
function heightGap(a, sa, b, sb) {
  const step = canvas.grid.distance;
  const [low, size, high] = a <= b ? [a, sa, b] : [b, sb, a];
  if (high - low < EPS) return 0;
  const top = low + Math.max(size.w, size.h) * step;
  return high < top ? 0 : high - top + step;
}

/* -------------------------------------------- */

export class GridMap {
  /**
   * @param {TokenDocument} td
   * @param {object} options
   * @param {string} options.action       "walk" or "fly"
   * @param {TokenDocument[]} options.enemies
   * @param {(enemy: TokenDocument) => number} options.reachOf   melee reach of an enemy
   * @param {(enemy: TokenDocument) => boolean} [options.avoid]   enemies whose reach it must not walk out of
   * @param {number} [options.elevation]  fly at this height instead of the current one
   * @param {{i: number, j: number}} [options.start]   plan from another cell, already at that height
   * @param {object[]} [options.harm]   regions it won't walk into; one that is already inside may walk out
   */
  constructor(td, { action, avoid = null, enemies = [], reachOf = () => canvas.grid.distance, elevation = td._source.elevation, start = null, harm = [] }) {
    this.td = td;
    this.action = action;
    this.elevation = elevation;
    this.size = sizeOf(td);
    this.start = start ? { i: start.i, j: start.j } : cellOf(td);
    this.level = td.parent.levels?.get(td._source.level);
    this.enemies = enemies.map(e => ({ token: e, cell: cellOf(e), size: sizeOf(e), reach: reachOf(e), avoid: !!avoid?.(e) }));
    this.edges = new Map();
    this.harm = harm;
    this.hurting = new Map();
    this.nodes = new Map();
    this.#readTokens();
    this.#readRegions();
    const d = canvas.dimensions;
    const min = canvas.grid.getOffset({ x: d.sceneX + 1, y: d.sceneY + 1 });
    const max = canvas.grid.getOffset({ x: d.sceneX + d.sceneWidth - 1, y: d.sceneY + d.sceneHeight - 1 });
    this.bounds = { min, max };
    const climb = this.climb = start ? 0 : Math.abs(elevation - td._source.elevation);
    this.open = [];
    this.#push({ ...this.start, cost: climb, rank: climb, from: null });
    this.nodes.set(keyOf(this.start.i, this.start.j), this.open[0]);
  }

  #readTokens() {
    this.occupied = new Map();
    const never = CONFIG.DND5E.neverBlockStatuses ?? new Set();
    for (const t of this.td.parent.tokens) {
      if (t === this.td || !t.actor || t._source.level !== this.td._source.level) continue;
      const down = t.actor.type === "npc" && (t.actor.system.attributes?.hp?.value ?? 1) <= 0;
      if (down || t.actor.statuses.intersects(never) || !t.actor.system.isCreature) continue;
      const c = cellOf(t), { w, h } = sizeOf(t);
      for (let i = c.i; i < c.i + h; i++) for (let j = c.j; j < c.j + w; j++) this.occupied.set(keyOf(i, j), t);
    }
  }

  #readRegions() {
    this.terrain = [];
    this.risky = [];
    for (const r of this.td.parent.regions) {
      if (r.active === false || !r.includedInLevel(this.td._source.level)) continue;
      if (r.behaviors.some(b => !b.disabled && TERRAIN.has(b.type))) this.terrain.push(r);
      if (isRiskyRegion(r) && !this.td.regions?.has(r)) this.risky.push(r);
    }
  }

  footprint(c) {
    const out = [];
    for (let i = c.i; i < c.i + this.size.h; i++) for (let j = c.j; j < c.j + this.size.w; j++) out.push({ i, j });
    return out;
  }

  #center(i, j) { return { ...canvas.grid.getCenterPoint({ i, j }), elevation: this.elevation }; }

  /** Can one square of the creature go to the next square? Diagonals can't cut a wall's corner. */
  #edgeFree(i, j, di, dj) {
    const k = `${i},${j},${di},${dj}`;
    let free = this.edges.get(k);
    if (free === undefined) {
      free = !CONFIG.Canvas.polygonBackends.move.testCollision(this.#center(i, j), this.#center(i + di, j + dj),
        { type: "move", mode: "any", level: this.level });
      if (free && di && dj) {
        free = this.#edgeFree(i, j, di, 0) && this.#edgeFree(i, j, 0, dj)
          && this.#edgeFree(i + di, j, 0, dj) && this.#edgeFree(i, j + dj, di, 0);
      }
      this.edges.set(k, free);
    }
    return free;
  }

  #inside(c) {
    const { min, max } = this.bounds;
    return c.i >= min.i && c.j >= min.j && c.i + this.size.h - 1 <= max.i && c.j + this.size.w - 1 <= max.j;
  }

  #dangerous(cell) {
    return !!this.risky.length && this.footprint(cell).some(c => this.risky.some(r => r.testPoint(this.#center(c.i, c.j))));
  }

  /** Would it stand on harmful ground here? */
  harmful(cell) {
    if (!this.harm.length) return false;
    const k = keyOf(cell.i, cell.j);
    if (!this.hurting.has(k)) this.hurting.set(k, this.footprint(cell).some(c => this.harm.some(r => r.testPoint(this.#center(c.i, c.j)))));
    return this.hurting.get(k);
  }

  /** Cost of a step, or null when it is not possible. */
  #step(a, di, dj) {
    const b = { i: a.i + di, j: a.j + dj };
    if (!this.#inside(b)) return null;
    const cells = this.footprint(b);
    if (!this.footprint(a).every(c => this.#edgeFree(c.i, c.j, di, dj))) return null;
    // A wall inside the space the creature would fill.
    for (const c of cells) {
      if (c.j + 1 < b.j + this.size.w && !this.#edgeFree(c.i, c.j, 0, 1)) return null;
      if (c.i + 1 < b.i + this.size.h && !this.#edgeFree(c.i, c.j, 1, 0)) return null;
    }
    // A diagonal brushes the corners it passes, and that is enough to fall.
    if (this.#dangerous(b) || (di && dj && (this.#dangerous({ i: b.i, j: a.j }) || this.#dangerous({ i: a.i, j: b.j })))) return null;
    if (this.harm.length && !this.harmful(a) && (this.harmful(b) || (di && dj && (this.harmful({ i: b.i, j: a.j }) || this.harmful({ i: a.i, j: b.j }))))) return null;
    const k = Math.floor(this.elevation / canvas.grid.distance + EPS);
    const token = this.td.object, layer = canvas.tokens;
    let difficult = false;
    for (const c of cells) {
      if (!this.occupied.has(keyOf(c.i, c.j))) continue;
      if (layer.isOccupiedGridSpaceBlocking({ ...c, k }, token)) return null;
      difficult ||= layer.isOccupiedGridSpaceDifficult({ ...c, k }, token);
    }
    const g = canvas.grid.size;
    const base = canvas.grid.measurePath([{ x: 0, y: 0 }, { x: dj * g, y: di * g }]).distance;
    if (this.terrain.length && cells.some(c => this.terrain.some(r => r.testPoint(this.#center(c.i, c.j))))) {
      const cost = this.measure([a, b]);
      if (!Number.isFinite(cost)) return null;
      return Math.max(cost, base);
    }
    return difficult ? base * 2 : base;
  }

  position(cell, extra = {}) {
    const g = canvas.grid.size, p = canvas.grid.getTopLeftPoint({ i: cell.i, j: cell.j });
    return {
      x: Math.round(p.x + ((this.size.w - this.td.width) * g) / 2), y: Math.round(p.y + ((this.size.h - this.td.height) * g) / 2),
      elevation: this.elevation, action: this.action, ...extra
    };
  }

  /** The system's own cost of a path: difficult terrain, crossing creatures and speeds the creature lacks. */
  measure(cells) {
    const token = this.td.object, s = this.td._source;
    const points = cells.map(c => ({ ...this.position(c), width: s.width, height: s.height, depth: s.depth, shape: s.shape, level: s.level }));
    return token.measureMovementPath(token.createTerrainMovementPath(points)).cost;
  }

  /* -------------------------------------------- */
  /*  Search                                      */
  /* -------------------------------------------- */

  #push(node) {
    const a = this.open;
    a.push(node);
    for (let i = a.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (a[p].rank <= a[i].rank) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }

  #pop() {
    const a = this.open, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].rank < a[m].rank) m = l;
        if (r < a.length && a[r].rank < a[m].rank) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }

  #inReach(c, e) { return this.distance(c, e) <= e.reach + EPS; }

  /**
   * Explore every cell up to this cost; more calls continue from there.
   * Ties prefer straight lines and not leaving an enemy's reach: `rank` orders the search, `cost` is the real price.
   */
  expand(limit, { until = null, maxNodes = 8000 } = {}) {
    while (this.open.length && this.nodes.size < maxNodes) {
      if (this.open[0].cost > limit + EPS) return null;
      const node = this.#pop();
      if (node.done) continue;
      node.done = true;
      if (until?.(node)) { return node; }
      for (const [di, dj] of DIRECTIONS) {
        const k = keyOf(node.i + di, node.j + dj);
        const known = this.nodes.get(k);
        if (known?.done) continue;
        const price = this.#step(node, di, dj);
        if (price === null) continue;
        const next = { i: node.i + di, j: node.j + dj, from: node, cost: node.cost + price };
        next.rank = node.rank + price + (di && dj ? 0.001 : 0);
        const left = this.enemies.filter(e => this.#inReach(node, e) && !this.#inReach(next, e));
        if (left.some(e => e.avoid)) continue;
        next.rank += left.length * 0.05;
        if (known && known.rank <= next.rank) continue;
        this.nodes.set(k, next);
        this.#push(next);
      }
    }
    return null;
  }

  /** The creature may cross an ally, but not stop on top of anybody, nor on harmful ground. */
  canStop(c) { return !this.harmful(c) && this.isFree(c); }

  isFree(c) { return !this.footprint(c).some(f => this.occupied.has(keyOf(f.i, f.j))); }

  isStart(c) { return c.i === this.start.i && c.j === this.start.j; }

  entry(target) {
    return this.enemies.find(e => e.token === target) ?? { token: target, cell: cellOf(target), size: sizeOf(target), reach: 0 };
  }

  /** Distance from the creature standing on this cell to a target. */
  distance(cell, e) {
    return boxDistance(cell, this.size, e.cell, e.size, heightGap(this.elevation, this.size, e.token._source.elevation, e.size));
  }

  /** Feet in a straight line from the creature's edge on this cell to the middle of the target's nearest square. */
  straight(cell, e) {
    const gap = (p, ps, q, qs) => Math.max(0, q - (p + ps - 1), p - (q + qs - 1));
    const di = gap(cell.i, this.size.h, e.cell.i, e.size.h), dj = gap(cell.j, this.size.w, e.cell.j, e.size.w);
    return Math.hypot(di && di - 0.5, dj && dj - 0.5) * canvas.grid.distance;
  }

  /** Distance between two entries (see `entry`), wherever the creature is. */
  between(a, b) {
    return boxDistance(a.cell, a.size, b.cell, b.size, heightGap(a.token._source.elevation, a.size, b.token._source.elevation, b.size));
  }

  /** No wall between the creature on this cell and the target. Midi's range check uses movement walls, centre to centre. */
  sees(cell, e) {
    const mid = (c, s) => {
      const a = canvas.grid.getCenterPoint({ i: c.i, j: c.j }), b = canvas.grid.getCenterPoint({ i: c.i + s.h - 1, j: c.j + s.w - 1 });
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    return !CONFIG.Canvas.polygonBackends.move.testCollision({ ...mid(cell, this.size), elevation: this.elevation },
      { ...mid(e.cell, e.size), elevation: e.token._source.elevation }, { type: "move", mode: "any", level: this.level });
  }

  /** "normal", "dis" (long range) or "fail" for an attack made from this cell. */
  rangeFrom(cell, e, { range, longRange }) {
    const d = this.distance(cell, e);
    if (d > Math.max(range, longRange || 0) + EPS || !this.sees(cell, e)) return "fail";
    return d <= range + EPS ? "normal" : "dis";
  }

  /** The price of walking to a node. With terrain on the scene, the system's measure of the whole route decides. */
  costOf(node) {
    if (!this.terrain.length || !node.from) return node.cost;
    return node.real ??= Math.max(node.cost, this.measure([this.start, ...this.pathTo(node)]) + this.climb);
  }

  /** Cells the creature can end on for at most this cost, cheapest first. */
  reachable(limit) {
    this.expand(limit);
    return [...this.nodes.values()].filter(n => n.done && n.cost <= limit + EPS && (this.isStart(n) || this.canStop(n)))
      .filter(n => this.costOf(n) <= limit + EPS)
      .sort((a, b) => this.costOf(a) - this.costOf(b) || a.rank - b.rank);
  }

  /** The cells to walk, without the first one. */
  pathTo(node) {
    const path = [];
    for (let n = node; n?.from; n = n.from) path.unshift(n);
    return path;
  }

  /** Would the creature flank the target from here? (Flanking Bonus module.) Only used to break ties. */
  flanks(cell, target) {
    const api = game.modules.get("flanking-bonus")?.active ? game.modules.get("flanking-bonus").api : null;
    if (!api?.flankingAlly) return false;
    const { td } = this;
    const { x, y } = this.position(cell);
    const ghost = { parent: td.parent, actor: td.actor, disposition: td.disposition, hidden: td.hidden, width: td.width, height: td.height,
      shape: td.shape, elevation: this.elevation, level: td.level, detectionModes: td.detectionModes, x, y };
    try {
      const ally = api.flankingAlly(ghost, target);
      return !!ally && ally !== td;
    } catch { return false; }
  }
}
