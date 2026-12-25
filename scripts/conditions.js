// NPC Autopilot — effects that change what a creature can do on its turn and that no status tells: they are known by name,
// the one the system, Chris's Premades and Gambit's Premades give them.

const SLOWED = /^slow(ed)?$/i;
const LIFTED = /^levitat(e|ed|ing|ion)$/i;
const CONFUSED = /^confus(ion|ed)$/i;
/** Somebody else decides what it does. */
const COMMANDED = /^(command\b|compulsion$|compelled\b|crown of madness$|enemies abound$|dominated?\b|turned$)/i;

const named = (actor, words) => actor?.appliedEffects.find(e => words.test(e.name.trim())) ?? null;

/** Slow: an action or a bonus action, and a single attack. */
export const isSlowed = actor => !!named(actor, SLOWED);

/** Up in the air with nothing to push against. */
export const isLifted = actor => !!named(actor, LIFTED);

export const commandOn = actor => named(actor, COMMANDED)?.name ?? null;

export const confusionOn = actor => named(actor, CONFUSED);

/* -------------------------------------------- */

let turnAt = 0;
export function watchTurns() {
  Hooks.on("updateCombat", (combat, change) => { if ("turn" in change || "round" in change) turnAt = Date.now(); });
}

/** How long this turn has lasted, in ms. */
export const turnAge = () => Date.now() - turnAt;

const TEXTS = "GAMBITSPREMADES.ChatMessages.Automations.Spells.Confusion.";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const plain = html => String(html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/** Gambit's rolls the d10 when the turn starts and only tells the chat. */
function gambitRoll(td) {
  const i18n = game.i18n, name = td.actor.name;
  for (const message of game.messages.contents.slice(-30).reverse()) {
    if (message.speaker?.token !== td.id || message.timestamp < turnAt - 200) continue;
    const text = plain(message.content);
    for (let n = 2; n <= 10; n++) {
      if (text.startsWith(plain(i18n.format(`${TEXTS}RollForIs`, { actorName: name, result: n })))) return { roll: n, text };
    }
    for (const way of ["North", "South", "East", "West", "Northwest", "Northeast", "Southwest", "Southeast"]) {
      for (let n = 1; n <= 8; n++) {
        const said = plain(i18n.format(`${TEXTS}MovementRoll`, { rollResult: n, direction: i18n.localize(`GAMBITSPREMADES.Directions.${way}`) }));
        if (text.startsWith(said)) return { roll: 1, text, moved: true, stuck: text.includes(plain(i18n.localize(`${TEXTS}ResolveMovement`))) };
      }
    }
  }
  return null;
}

/**
 * What a confused creature does this turn. 1: walks at random. 2 to 6: nothing. 7 and 8: attacks whoever is in reach.
 * 9 and 10: acts as it wants.
 * @returns {Promise<{roll: number, text?: string, moved?: boolean, stuck?: boolean}|null>}   null: Gambit's never said
 */
export async function rollConfusion(td, effect) {
  const automatic = (effect.system?.changes ?? effect.changes ?? []).some(c => /gps\.confusion/.test(c.value));
  if (!automatic) return { roll: (await new Roll("1d10").evaluate()).total };
  if (!turnAt) return null;
  for (const end = Date.now() + 15000; Date.now() < end;) {
    const found = gambitRoll(td);
    if (found) return found;
    await wait(250);
  }
  return null;
}
