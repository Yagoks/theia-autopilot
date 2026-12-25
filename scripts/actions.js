// NPC Autopilot — what a creature can do. Every action (weapon, feature or spell) carries a tag that says what it is for,
// so the autopilot never needs to know an ability by name.

import { classify, effectsOf, onlyType, rangeInText } from "./classify.js";
import { MODULE_ID, alliesOf, enemiesInCombat, freeLine, gapBetween, isValidTarget } from "./data.js";

export const TAGS = {
  attack: { label: "Attack", hint: "Deals damage", icon: "fa-solid fa-burst" },
  control: { label: "Control", hint: "Hinders enemies without damage", icon: "fa-solid fa-hand" },
  utility: { label: "Utility", hint: "Heals, protects or helps its side", icon: "fa-solid fa-hand-holding-heart" }
};
export const WHO = { "": "Automatic", allies: "Allies", self: "Itself", enemies: "Enemies" };

const IGNORED_TYPES = new Set(["check", "forward", "order", "transform"]);
const TURN_ACTIVATIONS = new Set(["action", "bonus", "special", "", null, undefined]);
/* -------------------------------------------- */
/*  Reading an action                           */
/* -------------------------------------------- */

/** The activity that really happens: a "cast" one stands for a spell the creature carries along. */
export function innerOf(activity) {
  if (activity?.type !== "cast") return activity;
  const spell = activity.cachedSpell;
  const list = [...(spell?.system.activities ?? [])];
  const able = list.filter(a => a.activation?.type && TURN_ACTIVATIONS.has(a.activation.type));
  return able.find(classify) ?? able[0] ?? list[0] ?? activity;
}

const isSpell = ({ item, activity }) => item.type === "spell" || activity.type === "cast";
const spellLevel = ({ item, activity }) => (activity.type === "cast" ? activity.cachedSpell?.system.level : item.system.level) ?? 0;
const effectNames = inner => effectsOf(inner).map(e => e.name).filter(Boolean);

/** The GM's own choice for an action, if any. Before 0.8 there was a Defense tag, and Utility also hindered enemies. */
function storedTag(action) {
  const stored = action.item.getFlag(MODULE_ID, "tags")?.[action.activity.id];
  if (!stored) return null;
  if (stored.tag === "defense") return { ...stored, tag: "utility" };
  return stored;
}

/** What the action is for, read from what it does. It follows the sheet: change the activity and the tag changes too. */
export const autoTag = action => classify(innerOf(action.activity)) ?? "";

/**
 * Everything a creature could do on its own turn, tagged or not.
 * @returns {{item: Item, activity: object, tag: string, who: string, own: boolean}[]}   own: the GM chose this tag; otherwise it was read from the activity
 */
export function actionsOf(actor) {
  const out = [];
  for (const item of actor?.items ?? []) {
    if (!item.system.activities || /^multiattack/i.test(item.name) || item.getFlag("dnd5e", "cachedFor")) continue;
    for (const activity of item.system.activities) {
      if (IGNORED_TYPES.has(activity.type) || !TURN_ACTIVATIONS.has(activity.activation?.type)) continue;
      const action = { item, activity }, stored = storedTag(action);
      out.push({ ...action, tag: stored?.tag ?? autoTag(action), who: stored?.who ?? "", own: !!stored });
    }
  }
  return out;
}

export const taggedAs = (actor, tag) => actionsOf(actor).filter(a => a.tag === tag);

/** A real spell, not a cantrip. */
export const isLevelled = action => isSpell(action) && spellLevel(action) > 0;

/** Weapons, natural attacks and cantrips: nothing runs out when they are used. */
export function isFree(action) {
  const { item, activity } = action;
  return innerOf(activity).type === "attack" && !(isSpell(action) && spellLevel(action) > 0) && !activity.uses?.max && !activity.consumption?.targets?.length;
}

/** @param {Record<string, {tag: string, who: string}|null>} tags   by "item.activity"; null goes back to automatic */
export async function saveTags(actor, tags) {
  const updates = {};
  for (const [key, value] of Object.entries(tags)) {
    const [item, activity] = key.split(".");
    updates[item] ??= { _id: item };
    updates[item][`flags.${MODULE_ID}.tags.${activity}`] = value ?? foundry.data.operators.ForcedDeletion.create();
  }
  if (Object.keys(updates).length) await actor.updateEmbeddedDocuments("Item", Object.values(updates));
}

/** Who an action that is not an attack is meant for. */
export function whoFor(action) {
  if (action.who) return action.who;
  if (action.tag === "control") return "enemies";
  const inner = innerOf(action.activity);
  if (inner.target?.affects?.type === "self" || (inner.range?.units === "self" && !inner.target?.template?.type)) return "self";
  return "allies";
}

/* -------------------------------------------- */
/*  Can it be used?                             */
/* -------------------------------------------- */

const spent = uses => !!Number(uses?.max) && !(Number(uses.value) > 0);

/** The cheapest slot that can cast a spell, or null when it needs none or has none. */
function slotFor({ item, activity }) {
  if (item.type !== "spell" || !activity.requiresSpellSlot || activity.consumption?.spellSlot === false) return { needed: false };
  const spells = item.actor.system.spells ?? {};
  const slots = Object.entries(spells).filter(([, s]) => (s.level ?? 0) >= item.system.level && s.value > 0).sort((a, b) => a[1].level - b[1].level);
  return { needed: true, key: slots[0]?.[0] ?? null };
}

/** A bonus action or the action itself. */
export const costOf = action => (action.activity.activation?.type === "bonus" || innerOf(action.activity).activation?.type === "bonus" ? "bonus" : "action");

/** Uses left, a slot to cast it, and no concentration to lose. */
export function isReady(action, { slotSpent = false } = {}) {
  const { item, activity } = action, inner = innerOf(activity);
  const targets = [...(activity.consumption?.targets ?? [])];
  if (spent(activity.uses)) return false;
  if (targets.some(t => t.type === "itemUses" && !t.target) && spent(item.system.uses)) return false;
  if (activity.type === "cast" && spent(item.system.uses)) return false;
  const { statuses } = item.actor;
  if (isSpell(action) && (statuses.has("antimagic") || (statuses.has("silenced") && inner.item?.system.properties?.has("vocal")))) return false;
  const slot = slotFor(action);
  if (slot.needed && (!slot.key || slotSpent)) return false;
  return !(inner.requiresConcentration && item.actor.statuses.has("concentrating"));
}

/** Options for the system, so that nothing asks the GM anything. */
export function usageFor(action) {
  const slot = slotFor(action);
  return { create: { measuredTemplate: !!areaOf(action.activity) }, ...(slot.key ? { spell: { slot: slot.key } } : {}), needsSlot: slot.needed };
}

/* -------------------------------------------- */
/*  Range and area                              */
/* -------------------------------------------- */

/** Its area in feet, or null. `fromSelf`: a cone, a line or anything centred on the creature. */
export function areaOf(activity) {
  const inner = innerOf(activity), t = inner.target?.template;
  const size = Number(t?.size);
  if (!t?.type || !size) return null;
  return { type: t.type, size, width: Number(t.width) || canvas.grid.distance, fromSelf: inner.range?.units === "self" || ["cone", "line"].includes(t.type) };
}

/** How far it reaches when it is not an attack roll (Midi only measures those). */
export function plainRange(activity) {
  const inner = innerOf(activity), step = canvas.grid.distance, area = areaOf(activity);
  if (area?.fromSelf) return area.size;
  const { units, value } = inner.range ?? {};
  if (units === "touch") return step;
  // A sheet with its range only in the text says "self" or nothing here.
  if ((units === "self" || !units) && !inner.target?.template?.type && inner.target?.affects?.type !== "self") {
    const said = rangeInText(inner.item);
    if (said) return said;
  }
  if (units === "self") return 0;
  if (["any", "spec"].includes(units) || !units) return units === "any" ? 1e5 : step;
  return Number(value) || step;
}

const center = t => t.getCenterPoint(t._source);

/** Token space in pixels. */
function boxOf(t) {
  const g = canvas.grid.size, s = t._source;
  return { x: s.x, y: s.y, w: s.width * g, h: s.height * g };
}

/** Does this shape (as the map would draw it) touch a token? */
function touches(shape, t) {
  const b = boxOf(t), c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  switch (shape.type) {
    case "circle": {
      const dx = Math.max(b.x - shape.x, 0, shape.x - (b.x + b.w)), dy = Math.max(b.y - shape.y, 0, shape.y - (b.y + b.h));
      return Math.hypot(dx, dy) < shape.radius - 1;
    }
    case "rectangle":
      return b.x < shape.x + shape.width - 1 && b.x + b.w > shape.x + 1 && b.y < shape.y + shape.height - 1 && b.y + b.h > shape.y + 1;
    case "emanation":
      return t.id === shape.token || gapBetween(canvas.scene.tokens.get(shape.token), t) <= shape.feet + 0.01;
    default: {
      // Cones and lines: how far along their axis, and how far from it.
      const angle = Math.toRadians(shape.rotation), dx = c.x - shape.x, dy = c.y - shape.y, half = Math.min(b.w, b.h) / 2;
      const along = dx * Math.cos(angle) + dy * Math.sin(angle), across = Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle));
      if (shape.type === "line") return along + half > 1 && along - half < shape.length - 1 && across - half < shape.width / 2 - 1;
      return along + half > 1 && Math.hypot(dx, dy) - half < shape.radius - 1 && across - half < Math.max(0, along + half) * Math.tan(Math.toRadians(shape.angle / 2)) - 1;
    }
  }
}

/** Every way to lay an area that starts at this creature or lands within range, given who it is meant for. */
function shapesFor(td, area, range, wanted) {
  const px = canvas.grid.size / canvas.grid.distance, size = area.size * px, me = boxOf(td), here = center(td);
  if (area.fromSelf) {
    if (["radius", "sphere", "cylinder", "circle", "emanation"].includes(area.type)) {
      return [{ type: "emanation", radius: size, feet: area.size, token: td.id, base: { x: 0, y: 0, rotation: 0, width: 1, height: 1, type: "token", shape: CONST.TOKEN_SHAPES.RECTANGLE_1 } }];
    }
    if (["cube", "square", "rect"].includes(area.type)) {
      const x = here.x - size / 2, y = here.y - size / 2;
      return [[me.x + me.w, y], [me.x - size, y], [x, me.y + me.h], [x, me.y - size]].map(([left, top]) => ({ type: "rectangle", x: left, y: top, width: size, height: size, rotation: 0 }));
    }
    return wanted.map(t => {
      const c = center(t), angle = Math.atan2(c.y - here.y, c.x - here.x), edge = Math.min(me.w, me.h) / 2;
      const from = { x: Math.round(here.x + Math.cos(angle) * edge), y: Math.round(here.y + Math.sin(angle) * edge), rotation: Math.toDegrees(angle) };
      return area.type === "line" ? { type: "line", ...from, length: size, width: area.width * px } : { type: "cone", ...from, angle: CONFIG.MeasuredTemplate.defaults.angle, radius: size };
    });
  }
  // On somebody, or halfway between two of them.
  const points = wanted.flatMap((a, i) => wanted.slice(i).map(b => {
    const p = center(a), q = center(b);
    return { x: Math.round((p.x + q.x) / 2), y: Math.round((p.y + q.y) / 2) };
  })).filter(p => Math.hypot(p.x - here.x, p.y - here.y) / px <= range + canvas.grid.distance && freeLine(td, p));
  return points.map(p => (["cube", "square", "rect"].includes(area.type)
    ? { type: "rectangle", x: p.x - size / 2, y: p.y - size / 2, width: size, height: size, rotation: 0 }
    : { type: "circle", ...p, rotation: 0, radius: size }));
}

/**
 * Everybody an action catches when it goes for one target, and where its area goes.
 * @param {TokenDocument[]} wanted   who it is good for it to catch
 * @param {boolean} [careful]        never catch anybody else
 * @returns {{targets: TokenDocument[], shape: object|null}|null}   null: no way to use it without catching somebody it shouldn't
 */
export function aim(td, activity, main, wanted, careful = true) {
  const inner = innerOf(activity), area = areaOf(activity), range = plainRange(activity);
  const good = [main, ...wanted.filter(t => t !== main)];
  if (!area) {
    const count = Number(inner.target?.affects?.count) || 1;
    if (inner.type === "attack" || count < 2) return { targets: [main], shape: null };
    const others = good.slice(1).filter(t => gapBetween(td, t) <= range + 0.01).sort((a, b) => gapBetween(td, a) - gapBetween(td, b));
    return { targets: [main, ...others].slice(0, count), shape: null };
  }
  const rest = !careful ? [] : td.parent.tokens.filter(t => t.actor && t.object && !good.includes(t) && !(t === td && area.fromSelf)
    && (t.level ?? null) === (td.level ?? null) && (t.actor.system.attributes?.hp?.value ?? 0) > 0);
  let best = null;
  for (const shape of shapesFor(td, area, range, good)) {
    if (!touches(shape, main) || rest.some(t => touches(shape, t))) continue;
    const targets = good.filter(t => touches(shape, t));
    if (!best || targets.length > best.targets.length) best = { targets, shape };
  }
  return best;
}

/** Enemies an attack may catch. */
export const foesOf = (td, scope = {}) => enemiesInCombat(td, scope).filter(t => isValidTarget(td, t, scope));

/**
 * Runs something while the system's question "where does the area go?" is answered with this shape, so it is really drawn
 * on the map and Midi finds its targets as usual.
 */
export async function withArea(shape, run) {
  const placement = dnd5e.canvas?.TemplatePlacement;
  if (!shape || !placement) return run();
  const own = Object.getOwnPropertyDescriptor(placement, "place");
  const { feet, ...data } = shape;
  placement.place = async () => [data];
  try {
    return await run();
  } finally {
    if (own) Object.defineProperty(placement, "place", own);
    else delete placement.place;
  }
}

/** A spell with several ways to use it opens a window to choose one: answers with the one the creature means. */
export async function choosing(activity, run) {
  const inner = innerOf(activity);
  if (inner === activity) return run();
  const hook = Hooks.on("midi-qol.itemUseActivitySelect", ({ activities, item }) => {
    if (item !== inner.item) return;
    const mine = activities.find(a => a.id === inner.id);
    if (mine) activities.splice(0, activities.length, mine);
  });
  try {
    return await run();
  } finally {
    Hooks.off("midi-qol.itemUseActivitySelect", hook);
  }
}

/** In hand or thrown: Midi asks about every weapon that can be both, unless it is told. */
export function attackModeFor(activity, td, target) {
  const inner = innerOf(activity), modes = (inner.item?.system.attackModes ?? []).map(m => m.value).filter(v => v && !v.endsWith("offhand"));
  if (inner.type !== "attack" || !modes.length) return undefined;
  const near = inner.actionType === "mwak" && gapBetween(td, target) <= (Number(inner.range?.reach) || canvas.grid.distance) + 0.01;
  const far = v => v === "ranged" || v.startsWith("thrown");
  return (near ? modes.find(v => !far(v)) : modes.find(far)) ?? modes[0];
}

/** Any other window about the rolls of this action (which ammunition, which kind of damage) gets its usual answer. */
export async function answering(activity, run) {
  const inner = innerOf(activity);
  const hook = Hooks.on("renderRollConfigurationDialog", app => {
    if (app.config?.subject?.item !== inner.item) return;
    setTimeout(() => {
      const root = app.element;
      if (app.rendered) (root.querySelector("footer button[autofocus], button.default") ?? root.querySelector("button[data-action=normal], footer button, button[type=submit]"))?.click();
    }, 50);
  });
  try {
    return await run();
  } finally {
    Hooks.off("renderRollConfigurationDialog", hook);
  }
}

/** Average damage, to choose among several attacks. An area counts for more. */
export function damageOf(action) {
  const inner = innerOf(action.activity);
  try {
    let total = 0;
    for (const { parts, data } of inner.getDamageConfig().rolls ?? []) {
      if (!parts?.length) continue;
      const formula = parts.join(" + ");
      total += (new Roll(formula, data).evaluateSync({ minimize: true }).total + new Roll(formula, data).evaluateSync({ maximize: true }).total) / 2;
    }
    return total * (areaOf(action.activity) ? 1.5 : 1);
  } catch { return 0; }
}

/* -------------------------------------------- */
/*  Effects                                     */
/* -------------------------------------------- */

/** Can this hinder that creature at all? Its kind, its immunities, and no more on one that can't act already. */
export function bothers(action, target) {
  const inner = innerOf(action.activity), { actor } = target, only = onlyType(inner.item);
  if (only && (actor.system.details?.type?.value ?? "humanoid") !== only) return false;
  if (["incapacitated", "paralyzed", "stunned", "unconscious", "petrified"].some(s => actor.statuses.has(s))) return false;
  const effects = effectsOf(inner), immune = actor.system.traits?.ci?.value ?? new Set();
  const useless = e => e.statuses?.size > 0 && !(e.system?.changes?.length) && [...e.statuses].every(s => immune.has(s));
  return !effects.length || !effects.every(useless);
}

/** Names of what the action leaves on its target; empty when it leaves nothing the sheet can show. */
export const marksOf = action => effectNames(innerOf(action.activity));

/** Does this token already have what the action would give it? */
export function alreadyHas(action, t) {
  const inner = innerOf(action.activity), names = new Set([...marksOf(action), inner.item?.name, action.item.name].filter(Boolean).map(n => n.toLowerCase()));
  return t.actor.effects.some(e => e.active && names.has(e.name.toLowerCase()));
}

/** The creature and its allies; `downed` adds the ones at 0 HP. */
export const friendsOf = (td, { downed = false } = {}) => [td, ...alliesOf(td, { downed })];
