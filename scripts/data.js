// NPC Autopilot — what is stored on the sheet, and who may be automated or attacked.

import { commandOn } from "./conditions.js";
import { innerOf, plainRange, taggedAs } from "./actions.js";

export const MODULE_ID = "theia-autopilot";

/** The world actor behind a token: the configuration lives there, so every token of the creature shares it. */
export const baseActor = actor => game.actors.get(actor?.id) ?? actor;

const DEFAULTS = { enabled: false, never: false, attitude: "simple", preset: "", roles: {}, strategies: [] };

/**
 * With a preset, `roles` links its roles to attacks of this sheet; `strategies` are the creature's own.
 * @returns {{enabled: boolean, never: boolean, attitude: string, preset: string, roles: object, strategies: {name: string, steps: object[]}[]}}
 */
export function getConfig(actor) {
  const { steps, ...saved } = foundry.utils.deepClone(baseActor(actor)?.getFlag(MODULE_ID, "config") ?? {});
  const config = { ...DEFAULTS, roles: {}, strategies: [], ...saved };
  // Before 0.3 a creature had a single, unnamed sequence.
  if (steps?.length && !config.strategies.length) config.strategies = [{ name: "", steps }];
  return config;
}

/** What this token does differently from its sheet: its own attitude and its target list. */
export function getTargeting(td) {
  return { attitude: "", list: [], ...foundry.utils.deepClone(td?.getFlag(MODULE_ID, "targeting") ?? {}) };
}

/** Names on a list are actors; an unlinked token stands for itself. */
export const targetUuid = td => td.actorLink ? (baseActor(td.actor)?.uuid ?? td.uuid) : td.uuid;

export const saveConfig = (actor, config) => baseActor(actor).update({ [`flags.${MODULE_ID}.config`]: foundry.data.operators.ForcedReplacement.create(config) });

/** Why this actor can't be automated, or null when it can. Player-owned creatures and player summons never are. */
export function blockedReason(actor) {
  if (!actor || actor.type !== "npc") return "Only NPCs can use the autopilot.";
  if (baseActor(actor).hasPlayerOwner || actor.hasPlayerOwner) return "This creature belongs to a player.";
  const origin = actor.getFlag("dnd5e", "summon")?.origin;
  if (origin && fromUuidSync(origin, { strict: false })?.actor?.hasPlayerOwner) return "This creature was summoned by a player.";
  return null;
}

/** Every action tagged Attack, in sheet order. */
export const attacksOf = actor => taggedAs(actor, "attack");

/** Actions of the same item are told apart by their own name; a spell inside a feature by the spell's. */
export function attackLabel({ item, activity }) {
  if (activity.type === "cast") return activity.cachedSpell?.name ?? activity.name ?? item.name;
  const several = item.system.activities.size > 1;
  const plain = !activity.name || /^((midi )?(attack|save|heal|use|damage|cast)|expend use)$/i.test(activity.name);
  return several && !plain ? `${item.name} (${activity.name})` : item.name;
}

export function findAttack(actor, step) {
  const item = actor?.items.get(step.item);
  const activity = item?.system.activities?.get(step.activity);
  return activity ? { item, activity } : null;
}

/** The Multiattack text as it reads on the sheet, or null. */
export async function multiattackOf(actor) {
  const item = actor?.items.find(i => /^multiattack/i.test(i.name));
  if (!item) return null;
  const html = await foundry.applications.ux.TextEditor.implementation.enrichHTML(item.system.description?.value ?? "",
    { relativeTo: item, rollData: item.getRollData() });
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = doc.body.textContent.replace(/\s+/g, " ").trim();
  return text;
}

/* -------------------------------------------- */
/*  Targets                                     */
/* -------------------------------------------- */

const hp = actor => actor?.system.attributes?.hp?.value ?? 0;

const sensesRange = (actor, key) => Number(actor.system.attributes?.senses?.ranges?.[key] ?? actor.system.attributes?.senses?.[key]) || 0;

/** Hidden or invisible for this creature: it has to spend its action looking for it. */
export function isConcealed(td, target) {
  const statuses = target.actor?.statuses;
  if (!statuses) return false;
  const hiding = statuses.has("hiding"), invisible = statuses.has("invisible");
  if (!hiding && !invisible) return false;
  if (isFound(td, target)) return false;
  if (hiding) return true;
  const distance = globalThis.MidiQOL.getDistance(td.object, target.object, { wallsBlock: false, includeCover: false });
  if (["blindsight", "truesight"].some(k => sensesRange(td.actor, k) >= distance)) return false;
  return !td.sight.enabled || !globalThis.MidiQOL.canSee(td.object, target.object);
}

const combatantOf = td => game.combat?.combatants.find(c => c.tokenId === td.id) ?? null;

/** Found by a search: in plain sight for this creature until the end of its next turn. */
function isFound(td, target) {
  const until = combatantOf(td)?.getFlag(MODULE_ID, "found")?.[target.id];
  return until !== undefined && game.combat.round <= until;
}

export const markFound = (td, target) => combatantOf(td)?.setFlag(MODULE_ID, "found", { [target.id]: game.combat.round + 1 });

/**
 * On the other side, on the same floor and not hidden by the GM.
 * @param {{downed?: boolean, anyone?: boolean}} options   downed: a character at 0 HP too; anyone: allies and neutrals too
 */
export function isEnemy(td, target, { downed = false, anyone = false } = {}) {
  if (!target?.actor || !target.object || target === td || target.hidden) return false;
  if (hp(target.actor) <= 0 && !(downed && target.actor.type === "character" && !target.actor.statuses.has("dead"))) return false;
  return (anyone || td.disposition * target.disposition === -1) && (td.level ?? null) === (target.level ?? null);
}

export function isValidTarget(td, target, options) {
  if (!isEnemy(td, target, options) || isConcealed(td, target)) return false;
  // A token with no vision set up would see through walls: ask for a free line instead.
  if (!td.sight.enabled || isFound(td, target)) return freeLine(td, target);
  return globalThis.MidiQOL.canSee(td.object, target.object);
}

export function enemiesInCombat(td, options) {
  const inCombat = new Set(game.combat?.combatants.map(c => c.tokenId));
  return td.parent.tokens.filter(t => inCombat.has(t.id) && isEnemy(td, t, options));
}

/** No wall between a token and another one, or a point on the map. */
export function freeLine(a, b) {
  const point = t => (t._source ? { ...t.getCenterPoint(t._source), elevation: t._source.elevation } : { ...t, elevation: a._source.elevation });
  return !CONFIG.Canvas.polygonBackends.sight.testCollision(point(a), point(b),
    { type: "sight", mode: "any", level: a.parent.levels?.get(a._source.level) });
}

const isSummon = actor => !!actor.getFlag("dnd5e", "summon");

/**
 * Enemies in the combat, best first: real enemies before summons, then nearest, then lowest AC.
 * @param {(target: TokenDocument) => number} [walk]  walking cost to a target; without it, "nearest" is a straight line
 */
export function targetsFor(td, walk = null, options = {}) {
  return enemiesInCombat(td, options).filter(t => isValidTarget(td, t, options))
    .map(t => ({
      token: t,
      distance: globalThis.MidiQOL.getDistance(td.object, t.object, { wallsBlock: false, includeCover: false }),
      walk: walk?.(t) ?? 0,
      summon: isSummon(t.actor) ? 1 : 0,
      ac: t.actor.system.attributes?.ac?.value ?? 10
    }))
    .sort((a, b) => a.summon - b.summon || a.walk - b.walk || a.distance - b.distance || a.ac - b.ac);
}

const isRoll = activity => innerOf(activity).type === "attack";

/** "normal", "dis" (long range) or "fail". Midi measures attack rolls; the rest goes by its own range. */
export function rangeOf(activity, td, target) {
  if (isRoll(activity)) return globalThis.MidiQOL.checkActivityRange(innerOf(activity), td.object, new Set([target.object]), false).result;
  return gapBetween(td, target) <= plainRange(activity) + 0.01 && freeLine(td, target) ? "normal" : "fail";
}

/** Normal and long range, with the bonuses Midi knows about. */
export function rangesOf(activity, td, target) {
  if (!isRoll(activity)) return { range: plainRange(activity), longRange: 0 };
  const { range, longRange } = globalThis.MidiQOL.checkActivityRange(innerOf(activity), td.object, new Set([target.object]), false);
  return { range: range ?? 0, longRange: longRange ?? 0 };
}

export const isRanged = activity => ["rwak", "rsak"].includes(innerOf(activity).actionType);
export const isMelee = activity => ["mwak", "msak"].includes(innerOf(activity).actionType);
export const isIncapacitated = td => globalThis.MidiQOL.checkIncapacitated(td.object);

/** Melee attacks a creature can use right now (NPC natural weapons count as equipped). */
export const meleeAttacksOf = actor => attacksOf(actor).filter(({ item, activity }) =>
  isMelee(activity) && (actor.type === "npc" || item.type !== "weapon" || item.system.equipped));

/** How far an enemy's opportunity attack goes. */
export function reachOf(enemy) {
  const step = canvas.grid.distance;
  const reaches = meleeAttacksOf(enemy.actor).map(({ activity }) => Number(activity.range?.reach) || step);
  return Math.max(step, ...reaches);
}

/** Can it Disengage as a bonus action? (Nimble Escape, Cunning Action) */
export const hasBonusDisengage = actor => actor.items.some(i =>
  /^(nimble escape|cunning action)/i.test(i.name) || (/disengage/i.test(i.name) && [...(i.system.activities ?? [])].some(a => a.activation?.type === "bonus")));

/** "Being within 5 feet of an enemy doesn't impose Disadvantage on its ranged attacks." */
export const shootsClose = actor => actor.items.some(i => i.type === "feat" && (/^(crossbow expert|gunner)$/i.test(i.name)
  || /within 5 feet of an? (enemy|hostile creature|creature)[^.]{0,30}(doesn['’]t|does not|don['’]t) (impose|give|have)[^.]{0,20}disadvantage/i.test((i.system.description?.value ?? "").replace(/<[^>]+>|&(?:amp;)?Reference\[|\]/g, "").replace(/\s+/g, " "))));

/** Could this enemy make an opportunity attack right now? */
export const canReact = enemy => !isIncapacitated(enemy) && !globalThis.MidiQOL.hasUsedReaction?.(enemy.actor);

/** Remembers who last hit a creature, for attitudes that strike back. */
export const markAttacker = (td, attacker) => combatantOf(td)?.setFlag(MODULE_ID, "attacker", attacker.id);
export const lastAttacker = td => td.parent.tokens.get(combatantOf(td)?.getFlag(MODULE_ID, "attacker") ?? "") ?? null;

/* -------------------------------------------- */
/*  What a fight leaves behind                  */
/* -------------------------------------------- */

/** Actions with no visible effect remember who already got them in this combat. */
export const helpGiven = (td, key) => combatantOf(td)?.getFlag(MODULE_ID, "given")?.[key] ?? [];
export const noteHelp = (td, key, ids) => combatantOf(td)?.setFlag(MODULE_ID, "given", { [key]: [...new Set([...helpGiven(td, key), ...ids])] });

/** The round in which it last spent its action on Control, for the attitudes that alternate. */
export const controlledAt = td => combatantOf(td)?.getFlag(MODULE_ID, "controlled") ?? null;
export const noteControl = td => combatantOf(td)?.setFlag(MODULE_ID, "controlled", combatantOf(td).combat.round);

/** The target a creature that never changes its mind is after. */
export const preyOf = td => td.parent.tokens.get(combatantOf(td)?.getFlag(MODULE_ID, "prey") ?? "") ?? null;
export const setPrey = (td, prey) => combatantOf(td)?.setFlag(MODULE_ID, "prey", prey.id);

/** Where the creature stood when the combat began. */
export const postOf = td => combatantOf(td)?.getFlag(MODULE_ID, "post") ?? null;
export const setPost = combatant => {
  const { x, y, elevation } = combatant.token._source;
  return combatant.setFlag(MODULE_ID, "post", { x, y, elevation });
};

export const lastCaster = () => game.combat?.getFlag(MODULE_ID, "caster") ?? null;

/** Allies in the combat that are still standing; `downed` adds the ones at 0 HP. */
export function alliesOf(td, { downed = false } = {}) {
  const inCombat = new Set(game.combat?.combatants.map(c => c.tokenId));
  return td.parent.tokens.filter(t => t !== td && inCombat.has(t.id) && t.actor && t.object && !t.hidden && t.disposition === td.disposition
    && (t.level ?? null) === (td.level ?? null) && (downed || hp(t.actor) > 0));
}

/** Straight distance between two tokens, as Midi measures it. */
export const gapBetween = (a, b) => globalThis.MidiQOL.getDistance(a.object, b.object, { wallsBlock: false, includeCover: false });

/** Why the creature can't play by itself right now, or null. */
export function cannotAct(td) {
  const actor = td.actor;
  if (!td.object) return "you are viewing another scene or floor";
  if (hp(actor) <= 0) return "it has 0 HP";
  if (td.hidden) return "its token is hidden";
  if (globalThis.MidiQOL.checkIncapacitated(td.object)) return "it is incapacitated";
  for (const s of ["frightened", "charmed"]) if (actor.statuses.has(s)) return `it is ${s}`;
  const order = commandOn(actor);
  if (order) return `it is under ${order}`;
  return null;
}
