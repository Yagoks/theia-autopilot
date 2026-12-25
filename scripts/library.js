// NPC Autopilot — the world's library: presets made of roles, and attitudes.

import { MODULE_ID, attackLabel, attacksOf, baseActor, findAttack, getConfig, getTargeting, isMelee, isRanged, multiattackOf, saveConfig } from "./data.js";
import { actionsOf, innerOf, isFree, isLevelled, whoFor } from "./actions.js";
import { GROUND } from "./ground.js";
import { readMultiattack } from "./multiattack.js";

export const ROLES = {
  melee1: "Melee 1", melee2: "Melee 2", melee3: "Melee 3",
  ranged1: "Ranged 1", ranged2: "Ranged 2"
};

/** Steps that are not attacks. */
export const MOVES = { move: "Move", retreat: "Step back" };
export const ANY = "Any attack";
export const SPECIAL = "Special attack";
export const stepLabel = x => MOVES[x.type] ?? (x.any === "special" || x.role === "special" ? SPECIAL : x.any || x.role === "any" ? ANY : ROLES[x.role]);

/** What an attitude can choose from. */
export const ORDERS = {
  nearest: "The nearest enemy it can reach",
  list: "The first name on the target list it can reach, then anybody else",
  first: "Only the first name on the target list, past everybody else",
  weakest: "The enemy with the fewest hit points it can reach",
  avenger: "Whoever hit it last, or the nearest enemy when nobody has",
  guard: "Whoever is next to the ally it protects, then the enemies closest to that ally",
  caster: "Whoever is concentrating, then whoever cast a spell last",
  pack: "An enemy that already has one of its allies beside it",
  helpless: "An enemy that is prone, grappled, restrained or worse",
  toughest: "The enemy with the highest AC, then the most hit points",
  stick: "The first enemy it meets, and no other until that one falls",
  random: "A different enemy every round, at random"
};

/** What an attitude may stay close to. */
export const ANCHORS = {
  "": "Goes anywhere",
  post: "Stays near its post, where it stood when the combat began",
  ward: "Stays near the ally it protects"
};
const DEFAULT_LEASH = 30;

/** Which tagged actions it uses before attacking, in order. */
export const HELPS = {
  "": "Nothing: only attacks",
  "heal buff": "Heals, then other Utility",
  "buff heal": "Other Utility, then heals",
  heal: "Only heals",
  control: "Control",
  "heal control": "Heals, then Control",
  "control heal buff": "Control, then heals, then other Utility",
  "heal control buff": "Heals, then Control, then other Utility"
};
/** How these were written before 0.8. */
const OLD_HELPS = { defense: "heal buff", utility: "buff heal", "defense utility": "heal buff", "utility defense": "buff heal" };

/** Share of its hit points, in %, at which a Coward gives up the fight. */
export const RETREAT_AT = 50;

const BUILT_IN = {
  simple: { name: "Simple", order: "nearest", finish: false },
  focused: { name: "Focused", order: "list", finish: false },
  hunter: { name: "Hunter", order: "first", finish: true, ground: "cross" },
  opportunist: { name: "Opportunist", order: "weakest", avoid: true, ground: "never" },
  coward: { name: "Coward", order: "nearest", retreat: RETREAT_AT, ground: "never" },
  vengeful: { name: "Vengeful", order: "avenger", ground: "cross" },
  executioner: { name: "Executioner", order: "list", finish: true, ground: "cross" },
  skirmisher: { name: "Skirmisher", order: "weakest", avoid: true, stepBack: true, ground: "never" },
  survivor: { name: "Survivor", order: "avenger", retreat: RETREAT_AT, ground: "never" },
  bodyguard: { name: "Bodyguard", order: "guard", anchor: "ward", leash: 10, ground: "cross" },
  magehunter: { name: "Mage hunter", order: "caster" },
  packhunter: { name: "Pack hunter", order: "pack" },
  bully: { name: "Bully", order: "helpless" },
  tankbuster: { name: "Tank buster", order: "toughest" },
  berserker: { name: "Berserker", order: "list", rage: 50, ground: "cross" },
  sentry: { name: "Sentry", order: "nearest", anchor: "post", leash: 30, watch: true, ground: "never" },
  territorial: { name: "Territorial", order: "nearest", anchor: "post", leash: 60 },
  zombie: { name: "Zombie", order: "stick", ground: "cross" },
  random: { name: "Random", order: "random", ground: "cross" },
  healer: { name: "Healer", order: "nearest", help: "heal buff", avoid: true, stepBack: true, ground: "never" },
  support: { name: "Support", order: "nearest", help: "buff heal", ground: "never" },
  controller: { name: "Controller", order: "nearest", help: "control", avoid: true, ground: "never" },
  versatile: { name: "Versatile", order: "nearest", help: "heal control", alternate: true }
};
const PLAIN = { finish: false, avoid: false, stepBack: false, retreat: 0, rage: 0, anchor: "", leash: DEFAULT_LEASH, watch: false, help: "", healAt: 50, raise: false, alternate: false, ground: "detour" };

const text = v => (typeof v === "string" ? v.slice(0, 80) : "");
const clone = foundry.utils.deepClone;
const read = key => clone(game.settings.get(MODULE_ID, key));

export function registerLibrary(onChange) {
  for (const key of ["presets", "attitudes"]) {
    game.settings.register(MODULE_ID, key, { scope: "world", config: false, type: Object, default: {}, onChange });
  }
}

/* -------------------------------------------- */
/*  Attitudes                                   */
/* -------------------------------------------- */

/** @returns {Record<string, object>} by id; see cleanAttitude for the fields, plus `builtIn` and `edited` */
export function attitudes() {
  const saved = read("attitudes"), out = {};
  for (const [id, a] of Object.entries(BUILT_IN)) out[id] = { ...PLAIN, ...a, ...saved[id], builtIn: true, edited: id in saved };
  for (const [id, a] of Object.entries(saved)) out[id] ??= { ...PLAIN, ...a, builtIn: false, edited: true };
  for (const a of Object.values(out)) {
    if (!ORDERS[a.order]) a.order = "nearest";
    a.help = OLD_HELPS[a.help] ?? a.help;
    if (!GROUND[a.ground]) a.ground = "detour";
  }
  return out;
}

export const attitudeOf = id => attitudes()[id] ?? attitudes().simple;

export const attitudeHint = a => [
  `${ORDERS[a.order]}.`,
  a.finish && "Also attacks listed characters at 0 HP.",
  a.avoid && "Never provokes opportunity attacks.",
  a.help && `Before attacking: ${HELPS[a.help][0].toLowerCase()}${HELPS[a.help].slice(1)}.`,
  a.help?.includes("control") && a.alternate && "Attacks in the round after spending its action on Control.",
  a.help?.includes("heal") && `Heals at ${a.healAt}% HP or less${a.raise ? ", even at 0" : ""}.`,
  `Harmful ground: ${GROUND[a.ground][0].toLowerCase()}${GROUND[a.ground].slice(1)}.`,
  a.stepBack && "Steps back after attacking.",
  a.anchor && `${ANCHORS[a.anchor]}: up to ${a.leash} ft.`,
  a.anchor && a.watch && "Ignores enemies outside that area.",
  a.rage > 0 && `At ${a.rage}% of its HP or less it attacks whoever is nearest, friend or foe.`,
  a.retreat > 0 && `Disengages and runs away at ${a.retreat}% of its HP or less.`
].filter(Boolean).join(" ");

const percent = v => Math.clamp(Math.floor(Number(v)) || 0, 0, 99);

const cleanAttitude = a => ({
  name: text(a.name) || "Unnamed", order: a.order, finish: !!a.finish, avoid: !!a.avoid, stepBack: !!a.stepBack,
  retreat: percent(a.retreat), rage: percent(a.rage),
  anchor: Object.hasOwn(ANCHORS, a.anchor ?? "") ? a.anchor ?? "" : "", leash: Math.max(0, Math.floor(Number(a.leash)) || DEFAULT_LEASH), watch: !!a.watch,
  help: Object.hasOwn(HELPS, a.help ?? "") ? a.help ?? "" : "", healAt: percent(a.healAt) || 50, raise: !!a.raise, alternate: !!a.alternate,
  ground: Object.hasOwn(GROUND, a.ground ?? "") ? a.ground : "detour"
});

export async function saveAttitude(id, attitude) {
  const all = read("attitudes");
  all[id] = cleanAttitude(attitude);
  await game.settings.set(MODULE_ID, "attitudes", all);
}

/** Removes a custom attitude, or puts a built-in one back as it was. */
export async function resetAttitude(id) {
  const all = read("attitudes");
  delete all[id];
  await game.settings.set(MODULE_ID, "attitudes", all);
}

/* -------------------------------------------- */
/*  Presets                                     */
/* -------------------------------------------- */

/** @returns {{id: string, name: string, strategies: {name: string, steps: object[]}[]}[]} */
export const presets = () => Object.entries(read("presets")).map(([id, p]) => ({ id, ...p })).sort((a, b) => a.name.localeCompare(b.name));

export const presetOf = id => (id ? presets().find(p => p.id === id) ?? null : null);

export async function savePreset({ id = foundry.utils.randomID(), name, strategies }) {
  const all = read("presets");
  all[id] = { name: name?.trim() || "Unnamed preset", strategies };
  await game.settings.set(MODULE_ID, "presets", all);
  return id;
}

export const usersOf = id => game.actors.filter(a => a.type === "npc" && a.getFlag(MODULE_ID, "config")?.preset === id);

/** Creatures using it keep the same turn, as strategies of their own. */
export async function deletePreset(id) {
  for (const actor of usersOf(id)) await customize(actor);
  const all = read("presets");
  delete all[id];
  await game.settings.set(MODULE_ID, "presets", all);
}

export const rolesIn = strategies =>
  Object.keys(ROLES).filter(r => strategies.some(s => s.steps.some(x => x.role === r)));

export const EXAMPLES = [
  { name: "Brute", strategies: [{ name: "", steps: [{ type: "move" }, { type: "attack", role: "melee1" }, { type: "attack", role: "melee1" }] }] },
  { name: "Shoot and advance", strategies: [
    { name: "Melee", steps: [{ type: "move" }, { type: "attack", role: "melee1" }, { type: "attack", role: "melee1" }] },
    { name: "Shoot and advance", steps: [{ type: "attack", role: "ranged1" }, { type: "move" }, { type: "attack", role: "melee1" }] },
    { name: "Shoot", steps: [{ type: "move" }, { type: "attack", role: "ranged1" }, { type: "attack", role: "ranged1" }] }
  ] },
  { name: "Archer", strategies: [{ name: "", steps: [{ type: "move" }, { type: "attack", role: "ranged1" }, { type: "attack", role: "ranged1" }, { type: "retreat" }] }] }
];

/* -------------------------------------------- */
/*  Roles on a sheet                            */
/* -------------------------------------------- */

const reference = ({ item, activity }) => ({ item: item.id, activity: activity.id });

/** One attack per item, in sheet order. An attack that can be thrown counts as ranged when nothing else is. */
function byKind(actor) {
  const seen = new Set();
  const attacks = attacksOf(actor).filter(a => isRanged(a.activity) || isMelee(a.activity)).filter(a => !seen.has(a.item.id) && seen.add(a.item.id));
  const melee = attacks.filter(a => isMelee(a.activity));
  let ranged = attacks.filter(a => isRanged(a.activity));
  if (!ranged.length) ranged = melee.filter(a => Number(a.item.system.range?.value) > canvas.grid.distance * 2);
  return { melee, ranged };
}

/** Links every role to an attack; "Melee 2" repeats the last melee attack when there is only one. */
export function suggestRoles(actor, strategies) {
  const kinds = byKind(baseActor(actor)), roles = {};
  for (const role of rolesIn(strategies)) {
    const [, kind, n] = role.match(/^([a-z]+)(\d)$/);
    const attack = kinds[kind][n - 1] ?? kinds[kind].at(-1);
    if (attack) roles[role] = reference(attack);
  }
  return roles;
}

export function describeRoles(actor, roles, wanted) {
  return wanted.map(r => {
    const attack = roles[r] && findAttack(baseActor(actor), roles[r]);
    return `${ROLES[r]}: ${attack ? attackLabel(attack) : "—"}`;
  }).join(", ");
}

/** A preset's strategies with real attacks in place of roles. One that needs a role with no attack is left out. */
export const linkRoles = (strategies, roles) => strategies.map(s => ({
  name: s.name,
  steps: s.steps.map(x => (x.type !== "attack" ? { type: x.type } : ["any", "special"].includes(x.role) ? { type: "attack", any: x.role === "any" || x.role } : roles[x.role] ? { type: "attack", ...roles[x.role] } : null))
})).filter(s => !s.steps.includes(null));

/** The strategies a creature really plays. */
export function strategiesOf(actor) {
  const config = getConfig(actor), preset = presetOf(config.preset);
  return preset ? linkRoles(preset.strategies, config.roles) : config.strategies;
}

/** Its own strategies stay saved underneath, and come back if the preset is taken away. */
export async function applyPreset(actor, id, { enable = false } = {}) {
  const preset = presetOf(id), config = getConfig(actor);
  config.preset = id;
  config.roles = suggestRoles(actor, preset.strategies);
  if (enable && !config.never) config.enabled = true;
  await saveConfig(actor, config);
}

/** Strategies read from the Multiattack text. @returns {Promise<{strategies: object[], read: boolean, notes: string[]}>} */
export async function suggest(actor) {
  const base = baseActor(actor), all = attacksOf(base), attacks = all.filter(a => a.activity.type === "attack" && isFree(a)), seen = new Set();
  const thrown = a => !isRanged(a.activity) && Number(a.item.system.range?.value) > (Number(a.activity.range?.reach) || 5);
  const list = attacks.map(a => ({ key: `${a.item.id}.${a.activity.id}`, name: a.item.name, kind: isRanged(a.activity) ? "ranged" : "melee", thrown: thrown(a), id: a.item.id }))
    .filter(a => !seen.has(a.id + a.kind) && seen.add(a.id + a.kind));
  const { strategies, ...rest } = readMultiattack(await multiattackOf(base), list);
  // A spellcaster whose attack works near and far keeps its distance.
  const attackAt = x => attacks.find(a => `${a.item.id}.${a.activity.id}` === x.key), plainName = a => a?.item.name.replace(/\s*\([^)]*\)\s*$/, "");
  const names = new Set(strategies.flatMap(s => s.steps).filter(x => x.type === "attack").map(x => plainName(attackAt(x))));
  const shoot = strategies.findIndex(s => s.name === "Shoot" && s.steps.every(x => x.type !== "attack" || Number(attackAt(x)?.activity.range?.value ?? 0) >= 60));
  if (shoot > 0 && names.size === 1 && all.some(isLevelled)) strategies.unshift(...strategies.splice(shoot, 1));
  // Nothing but spells or features: whichever fits best each turn.
  if (!strategies.length && all.length) return { ...rest, strategies: [{ name: "", steps: [{ type: "move" }, { type: "attack", any: true }] }] };
  // Breaths, spells and the like come first, while they last.
  const special = strategies.length && all.some(a => !isFree(a)) ? [{ name: "Special", steps: [{ type: "move" }, { type: "attack", any: "special" }] }] : [];
  return {
    ...rest,
    strategies: special.concat(strategies.map(s => ({
      name: s.name, steps: s.steps.map(x => (x.type === "attack" ? { type: "attack", item: x.key.split(".")[0], activity: x.key.split(".")[1] } : x))
    })))
  };
}

/** The attitude that makes use of what the creature has. Most have only attacks and stay Simple. */
export function suggestAttitude(actor) {
  const actions = actionsOf(baseActor(actor)), has = tag => actions.some(a => a.tag === tag);
  if (has("control")) return has("attack") ? "versatile" : "controller";
  return actions.some(a => a.tag === "utility" && innerOf(a.activity).type === "heal" && whoFor(a) !== "self") ? "healer" : "simple";
}

export async function applySuggestion(actor, strategies, { enable = false } = {}) {
  const config = getConfig(actor);
  // An attitude the GM chose is kept.
  if (config.attitude === "simple") config.attitude = suggestAttitude(actor);
  Object.assign(config, { strategies, preset: "", roles: {} });
  if (enable && !config.never) config.enabled = true;
  await saveConfig(actor, config);
}

/** Turns the preset into strategies of this creature alone. */
export async function customize(actor) {
  const config = getConfig(actor);
  const linked = strategiesOf(actor);
  if (linked.length) config.strategies = linked;
  config.preset = "";
  config.roles = {};
  await saveConfig(actor, config);
}

/** A creature's own strategies as a preset: each different attack becomes a role. Null when there are more than the roles. */
export function toPreset(actor, strategies) {
  const names = new Map(), roles = {}, count = { melee: 0, ranged: 0 };
  for (const step of strategies.flatMap(s => s.steps)) {
    const key = `${step.item}.${step.activity}`;
    if (step.type !== "attack" || step.any || names.has(key)) continue;
    const attack = findAttack(baseActor(actor), step);
    if (!attack) return null;
    const kind = isRanged(attack.activity) ? "ranged" : "melee";
    const role = `${kind}${++count[kind]}`;
    if (!ROLES[role]) return null;
    names.set(key, role);
    roles[role] = { item: step.item, activity: step.activity };
  }
  return {
    roles,
    strategies: strategies.map(s => ({
      name: s.name, steps: s.steps.map(x => (x.type !== "attack" ? { type: x.type } : { type: "attack", role: x.any ? (x.any === "special" ? "special" : "any") : names.get(`${x.item}.${x.activity}`) }))
    }))
  };
}

/* -------------------------------------------- */
/*  Export and import                           */
/* -------------------------------------------- */

export function exportLibrary() {
  const data = { type: MODULE_ID, version: 1, presets: read("presets"), attitudes: read("attitudes") };
  foundry.utils.saveDataToFile(JSON.stringify(data, null, 2), "application/json", "npc-autopilot-library.json");
  return data;
}

/** Reads a library file, keeping only what the module understands. Throws when it is something else. */
export function parseLibrary(json) {
  const data = JSON.parse(json);
  if (data?.type !== MODULE_ID) throw new Error("This is not an NPC Autopilot library.");
  const out = { presets: {}, attitudes: {} };
  const validId = id => /^[A-Za-z0-9]{1,32}$/.test(id);
  for (const [id, p] of Object.entries(data.presets ?? {})) {
    if (!validId(id) || !Array.isArray(p?.strategies)) continue;
    const strategies = p.strategies.map(s => ({
      name: text(s?.name),
      steps: (Array.isArray(s?.steps) ? s.steps : []).flatMap(x =>
        (MOVES[x?.type] ? [{ type: x.type }] : x?.type === "attack" && (["any", "special"].includes(x.role) || Object.hasOwn(ROLES, x.role)) ? [{ type: "attack", role: x.role }] : []))
    }));
    out.presets[id] = { name: text(p.name) || "Unnamed preset", strategies };
  }
  for (const [id, a] of Object.entries(data.attitudes ?? {})) {
    if (validId(id) && Object.hasOwn(ORDERS, a?.order)) out.attitudes[id] = cleanAttitude(a);
  }
  return out;
}

/** What an import would replace here, by name. */
export function clashes(library) {
  const names = [];
  for (const key of ["presets", "attitudes"]) {
    const own = read(key);
    for (const [id, x] of Object.entries(library[key])) {
      if (own[id] && !foundry.utils.objectsEqual(own[id], x)) names.push(own[id].name);
    }
  }
  return names;
}

export async function importLibrary(library) {
  for (const key of ["presets", "attitudes"]) {
    if (!foundry.utils.isEmpty(library[key])) await game.settings.set(MODULE_ID, key, { ...read(key), ...library[key] });
  }
}

/** Which attitude a token uses: its own, or the sheet's. */
export function attitudeFor(td) {
  return attitudeOf(getTargeting(td).attitude || getConfig(td.actor).attitude);
}
