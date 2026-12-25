// NPC Autopilot — ground that hurts or holds whoever walks on it: Spike Growth, Wall of Fire, Web. The system writes on each
// area which spell made it and who cast it, so it is read from there. What each attitude does about it is in the engine.

import { classify } from "./classify.js";
import { MODULE_ID } from "./data.js";

/** What an attitude can do about it. */
export const GROUND = {
  cross: "Walks through it by the shortest way",
  detour: "Goes around it; crosses only when there is no other way",
  never: "Never walks into it"
};

/** Areas that only show where a spell can strike later, or that bother nobody who walks in. */
const NOT_GROUND = /^(call lightning|sunbeam|storm of vengeance|silence|vitriolic sphere|synaptic static|tidal wave|ice storm|investiture of .*|.*caustic brew|rime['’]s binding ice|cacophonic shield)$/i;
/** Its damage is only for burning it. */
const HOLDS = /^web$/i;
/** The automated copies of some spells come without a word of description: what the book says of them. */
const SPARES = /^(spirit guardians|conjure celestial)$/i;
const BY_THE_BOOK = { "cloud of daggers": { types: ["slashing"], damage: 10 } };
/** On the floor: nothing to a creature that flies. */
const ON_FLOOR = /^(spike growth|grease|entangle|plant growth|black tentacles)$/i;

const plain = item => (item.system.description?.value ?? "").replace(/\[\[\/\w+ ([^\]]*)\]\](\{[^}]*\})?/g, " $1 damage ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function average(formula, data) {
  try {
    return (new Roll(formula, data).evaluateSync({ minimize: true }).total + new Roll(formula, data).evaluateSync({ maximize: true }).total) / 2;
  } catch { return 0; }
}

/** What one passage does. @returns {{types: string[], damage: number}|null} */
function damageOn(item) {
  let best = null;
  for (const activity of item.system.activities ?? []) {
    if (activity.type === "heal") continue;
    for (const part of activity.damage?.parts ?? []) {
      const damage = average(part.formula, item.getRollData());
      if (!best || damage > best.damage) best = { types: [...(part.types ?? [])], damage };
    }
  }
  best ??= BY_THE_BOOK[item.name.toLowerCase()] ?? null;
  if (best) return best;
  // An automated copy may keep its damage in its own code: the text still tells.
  const said = plain(item).match(/(\d+d\d+)\s+(?:type=)?(\w+)[^.]{0,20}\bdamage/i);
  return said ? { types: CONFIG.DND5E.damageTypes[said[2].toLowerCase()] ? [said[2].toLowerCase()] : [], damage: average(said[1]) } : null;
}

/** The GM's own tag on the spell: Utility or Not used means that it bothers nobody. */
const forgiven = item => {
  const tags = Object.values(item.flags[MODULE_ID]?.tags ?? {}).filter(Boolean);
  return tags.length > 0 && !tags.some(t => ["attack", "control"].includes(t.tag));
};

const known = new WeakMap();

/** @returns {{name: string, types: string[]|null, damage: number, everyStep: boolean, floor: boolean, spares: boolean}|null} */
function read(region) {
  const flag = region.flags[MODULE_ID]?.avoid;
  if (flag === "harm") return { name: region.name, types: null, damage: 10, everyStep: false, floor: false, spares: false };
  if (typeof flag === "boolean") return null;
  const uuid = region.flags.dnd5e?.item, item = uuid ? fromUuidSync(uuid, { strict: false }) : null;
  if (!item?.system?.activities || item.system.duration?.units === "inst" || !item.system.duration?.units) return null;
  if (NOT_GROUND.test(item.name) || forgiven(item)) return null;
  const text = plain(item), hurts = HOLDS.test(item.name) ? null : damageOn(item);
  if (!hurts) {
    // Hinders without damage. An area with nothing on it only marked who was there when it was cast.
    const holds = HOLDS.test(item.name) || [...item.system.activities].some(a => classify(a) === "control");
    if (!holds || !region.behaviors.some(b => !b.disabled)) return null;
  }
  return {
    name: item.name, types: hurts ? hurts.types : null, damage: hurts?.damage ?? 0,
    everyStep: /every 5 feet/i.test(text), floor: ON_FLOOR.test(item.name),
    spares: SPARES.test(item.name) || /designate[^.]{0,80}unaffected|creatures? of your choice/i.test(text)
  };
}

function groundOf(region) {
  if (!known.has(region)) known.set(region, new Map());
  const key = `${region.flags[MODULE_ID]?.avoid}|${region.behaviors.map(b => b.disabled).join()}`, cache = known.get(region);
  // The spell can be edited or deleted meanwhile, so this only holds for a moment.
  const last = cache.get(key);
  if (last && Date.now() - last.at < 3000) return last.value;
  const value = read(region);
  cache.set(key, { at: Date.now(), value });
  return value;
}

const lets = (item, words) => item.type === "feat" && words.test(item.name);

/** Harmful areas on this creature's floor that do bother it. @returns {{region: object, name: string, damage: number, everyStep: boolean}[]} */
export function harmFor(td, { flying = false } = {}) {
  const { actor } = td, out = [], immune = actor.system.traits?.di?.value ?? new Set();
  for (const region of td.parent.regions) {
    if (region.active === false || !region.includedInLevel(td._source.level)) continue;
    const ground = groundOf(region);
    if (!ground || (ground.floor && flying)) continue;
    const caster = region.flags.dnd5e?.origin ? fromUuidSync(region.flags.dnd5e.origin, { strict: false }) : null;
    if (ground.spares && caster && (caster === td || caster.disposition === td.disposition)) continue;
    if (ground.types?.length && ground.types.every(t => immune.has(t))) continue;
    if (!ground.damage && actor.system.traits?.ci?.value?.has("restrained") && /^(web|entangle)$/i.test(ground.name)) continue;
    if (/^web$/i.test(ground.name) && actor.items.some(i => lets(i, /^(web walker|spider climb)/i))) continue;
    out.push({ region, ...ground });
  }
  return out;
}
