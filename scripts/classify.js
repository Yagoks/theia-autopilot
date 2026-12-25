// NPC Autopilot — reads an activity and says what it is for. It looks at what the activity does, not at its name:
//   attack   it deals damage
//   control  it hinders an enemy without dealing damage
//   utility  it heals, protects or helps the caster's side
//   null     it does nothing the autopilot could use, like a "use" that only posts to chat

const HARMFUL = new Set(["blinded", "charmed", "cursed", "deafened", "exhaustion", "frightened", "grappled", "incapacitated", "marked", "paralyzed",
  "petrified", "poisoned", "prone", "restrained", "silenced", "sleeping", "stunned", "surprised", "unconscious"]);
const HELPFUL = new Set(["invisible", "ethereal", "flying", "hovering", "dodging", "hiding", "coverHalf", "coverThreeQuarters", "coverTotal"]);

/** Useful, but not in the middle of a fight. */
const PEACEFUL = /\b(detect|identify|comprehend|speak with|animal messenger|disguise|mending|tongues|locate|scrying|dispel|restoration|raise dead|revivify|resurrection|teleport|dimension door|darkvision|water (breathing|walk)|nondetection|magic aura|pass without trace|telepathic bond|sequester|thaumaturgy|druidcraft|prestidigitation|wish|berries|alter self|demiplane|seeming|modify memory|zone of truth|enthrall|shape-?shift|escape|regurgitate|vanish|cunning action|misty step)\b/i;

/** Whole names, because "light" alone would also match a Light Crossbow. */
const IDLE = /^(light|daylight|dancing lights|torch|calm emotions)$/i;

const NUMBERS = /(\.ac\.|\.ac$|bonuses?\.|bonus$|\.movement|abilities\.|\.save|\.attack|\.rolls?\.|initiative|\.dc\b)/i;

/** Good (+) or bad (−) for whoever carries this change; 0 when it can't be told. */
function changeSign({ key = "", value = "", type, mode }) {
  const text = String(value).trim(), off = /^(0|false)?$/i.test(text);
  if (/tempHP|hp\.temp|hp\.tempmax|hp\.bonuses/i.test(key)) return 1;
  if (/traits\.(dr|di|ci)\b/i.test(key)) return 1;
  if (/traits\.dv\b/i.test(key)) return -1;
  if (/midi-qol/i.test(key)) {
    if (off) return 0;
    const granted = /grants\./i.test(key);
    if (/disadvantage|\.fail\b|noAdvantage/i.test(key)) return granted ? 1 : -1;
    if (/advantage|\.success\b/i.test(key)) return granted ? -1 : 1;
    if (/grants\.(noCritical|attack\.fail)|DR\b|absorption|superSaver/i.test(key)) return 1;
    if (/OverTime/i.test(key)) return /healing|temphp/i.test(text) ? 1 : -1;
  }
  if (/\.mode$/i.test(key)) return Math.sign(Number(text)) || 0;
  if (NUMBERS.test(key)) {
    const kind = String(type ?? mode ?? "").toLowerCase();
    if (/movement/i.test(key) && (off || text === "0")) return -1;
    if (kind === "multiply" || kind === "1") return Number(text) < 1 ? -1 : 1;
    if (/^[-−]/.test(text)) return -1;
    if (/\d/.test(text) && !(kind === "override" || kind === "5")) return 1;
    if (/\d/.test(text) && /\.ac/i.test(key)) return 1;
  }
  return 0;
}

/** Adds up everything an effect does. */
function effectSign(effect) {
  if (!effect) return 0;
  let sign = 0;
  for (const s of effect.statuses ?? []) sign += HARMFUL.has(s) ? -2 : HELPFUL.has(s) ? 2 : 0;
  for (const c of effect.system?.changes ?? effect.changes ?? []) sign += changeSign(c);
  return sign;
}

const wordsOf = item => (item?.system?.description?.value ?? "")
  .replace(/<[^>]+>|@\w+\[[^\]]*\]|&(?:amp;)?Reference\[(?:\w+=)?([^\]\s=]+)[^\]]*\]/g, " $1 ").replace(/\s+/g, " ").toLowerCase();

const TYPES = "aberration|beast|celestial|construct|dragon|elemental|fey|fiend|giant|humanoid|monstrosity|ooze|plant|undead";
const ONLY_TYPE = new RegExp(`\\b(?:choose|target|against|on|each|one|two|three|a|an)\\s+(?:a |an |one )?(${TYPES})s?\\b(?=[^.]{0,30}(?:you|it|the \\w+|he|she|they) can see|[^.]{0,20}within)`);

/** "Choose a Humanoid that you can see": the only kind of creature it works on, or null. */
export const onlyType = item => wordsOf(item).slice(0, 400).match(ONLY_TYPE)?.[1] ?? null;

/** "One creature it can see within 30 feet", for sheets that say it only in the text. */
export const rangeInText = item => Number(wordsOf(item).match(/\bwithin (\d+) (?:feet|ft)/)?.[1]) || 0;

/** "One creature grappled by the chuul": useless on anybody else. */
export const needsGrappled = item => /\b(creature|target)s? (that is |it has )?grappled (by|creature)?/.test(wordsOf(item));

/** Last resort: the words of the description. */
function textSign(item) {
  const text = wordsOf(item);
  const count = words => (text.match(words) ?? []).length;
  const bad = count(/\b(has|have|with) disadvantage|can['’]t (take|cast|move|speak|regain|make)|speed is (halved|reduced|0)|\b(silenc|deafen|blind|restrain|frighten|charm|stun|paraly[sz]|incapacitat|poisoned|prone|banish|difficult terrain|subtracts?)\w*/g);
  const good = count(/\b(has|have|gains?) advantage|bonus to (its|their|your|the) ?(target['’]s )?(ac|attack|saving|speed)|temporary hit points|\bresistance to|regains?\b|allies|willing creature|friendly/g);
  return good - bad;
}

/** The effects an activity gives. One linked from elsewhere may only be known by name. */
export const effectsOf = activity => (activity.effects ?? [])
  .map(e => (e.uuid ? fromUuidSync(e.uuid, { strict: false }) : activity.item?.effects?.get(e._id))).filter(Boolean);

/** What comes after something else: the poison of a bite that hit, the damage of a spell when the turn ends. */
function isFollowUp(activity) {
  const { type, item } = activity;
  if (type === "attack") return false;
  if (!["action", "bonus"].includes(activity.activation?.type)) return true;
  const others = [...(item?.system.activities ?? [])].filter(a => a !== activity && a.id !== activity.id);
  if (type === "damage") return others.some(a => ["attack", "save"].includes(a.type));
  return type === "save" && others.some(a => a.type === "attack");
}

const seen = new WeakMap();

/**
 * @param {object} activity   the one that really happens (the spell's, for a "cast" activity)
 * @returns {"attack"|"control"|"utility"|null}
 */
export function classify(activity) {
  if (!activity) return null;
  if (!seen.has(activity)) seen.set(activity, read(activity));
  return seen.get(activity);
}

function read(activity) {
  const { item, type } = activity;
  if (PEACEFUL.test(item?.name ?? "") || IDLE.test(item?.name ?? "")) return null;
  if (isFollowUp(activity)) return null;
  // A smite and the like: only after something else happened.
  if (activity.activation?.type === "bonus" && activity.activation.condition) return null;
  if (type === "heal") return "utility";
  const hurts = activity.damage?.parts?.length > 0 || (type === "attack" && activity.damage?.includeBase !== false && !!item?.system.damage?.base?.formula);
  const effects = effectsOf(activity);
  if (hurts) return "attack";
  if (type === "attack") return effects.length ? "control" : "attack";
  if (!["save", "utility", "enchant", "damage"].includes(type)) return null;

  const affects = activity.target?.affects?.type, area = activity.target?.template?.type;
  // Nothing happens but a message in the chat.
  if (type !== "save" && !effects.length && !area) return null;
  if (type === "save") return "control";
  const sign = effects.reduce((sum, e) => sum + effectSign(e), 0);
  if (sign) return sign < 0 ? "control" : "utility";
  if (affects === "enemy") return "control";
  if (["ally", "self", "willing"].includes(affects) && effects.length) return "utility";
  if (activity.range?.units === "self" && !area && effects.length) return "utility";
  const words = textSign(item);
  if (words) return words < 0 ? "control" : "utility";
  // An effect that nobody resists is something the target wants.
  return effects.length ? "utility" : null;
}
