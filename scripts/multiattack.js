// NPC Autopilot — reads a Multiattack text and proposes strategies. Pure text work: nothing here touches Foundry.

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const NUMBER = /\b(one|two|three|four|five|six|seven|eight|[1-9](?= [A-Z]))\b/gi;

const simplify = s => s.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, " ").trim().split(" ").map(w => (w.length > 3 ? w.replace(/s$/, "") : w)).join(" ");
const baseName = name => name.replace(/\s*\([^)]*\)\s*$/, "");

/** Attacks with the same name are one weapon: "Spear (Melee)" and "Spear (Ranged)". */
function weaponsOf(attacks) {
  const weapons = new Map();
  for (const a of attacks) {
    if (/^multiattack/i.test(a.name)) continue;
    const base = baseName(a.name), key = simplify(base);
    const note = a.name.slice(base.length).toLowerCase();
    const kind = note.includes("ranged") ? "ranged" : note.includes("melee") ? "melee" : a.kind;
    const weapon = weapons.get(key) ?? { key, special: note.includes("only") };
    weapon[kind] ??= a.key;
    if (a.thrown) weapon.ranged ??= a.key;
    weapons.set(key, weapon);
  }
  return [...weapons.values()];
}

/** Weapons named in a piece of text, in the order they appear. Longer names win over shorter ones inside them. */
function namedIn(text, weapons) {
  let rest = ` ${simplify(text)} `;
  const found = [];
  for (const w of [...weapons].sort((a, b) => b.key.length - a.key.length)) {
    const at = rest.indexOf(` ${w.key} `);
    if (at < 0) continue;
    found.push({ at, w });
    rest = rest.replaceAll(` ${w.key} `, ` ${"#".repeat(w.key.length)} `);
  }
  return found.sort((a, b) => a.at - b.at).map(f => f.w);
}

/**
 * Splits one alternative of the text into groups of attacks.
 * @returns {{n: number, options: object[]}[]}   several options: "in any combination"
 */
function groupsIn(text, weapons) {
  const numbers = [...text.matchAll(NUMBER)], groups = [];
  numbers.forEach((m, i) => {
    const piece = text.slice(m.index + m[0].length, numbers[i + 1]?.index ?? text.length);
    const n = WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    // Only what belongs to an attack: "uses Call to Attack" and the like don't count.
    const clause = piece.split(/\buses?\b/i)[0];
    if (!/\battacks?\b/i.test(clause)) {
      // "three attacks: one with its bite and two with its claws"
      const named = namedIn(clause, weapons);
      // … or just "makes three Rend".
      const bare = named.length && simplify(clause).startsWith(named[0].key);
      if ((bare || /\bwith\b/i.test(clause)) && named.length) groups.push({ n, options: named.slice(0, 1) });
      return;
    }
    const named = namedIn(clause, weapons);
    if (named.length) groups.push({ n, options: named });
    else {
      const kind = clause.match(/^\s*(melee|ranged)\b/i)?.[1].toLowerCase();
      const options = kind ? weapons.filter(w => w[kind]).map(w => ({ [kind]: w[kind] })).slice(0, 1) : [];
      if (options.length) groups.push({ n, options });
    }
  });
  return groups;
}

/** Turns the groups of one alternative into strategies. */
function strategiesFrom(groups) {
  if (!groups.length) return [];
  // A sword before a javelin: for each kind, a weapon that does only that comes first.
  const pick = (g, kind) => {
    const able = g.options.filter(o => o[kind]), usual = able.filter(o => !o.special);
    return (usual.find(o => !(o.melee && o.ranged)) ?? usual[0] ?? able[0])?.[kind];
  };
  const attack = key => ({ type: "attack", key });
  const times = (n, key) => Array.from({ length: n }, () => attack(key));
  const MOVE = { type: "move" };
  const out = [];
  const melee = groups.map(g => pick(g, "melee")), ranged = groups.map(g => pick(g, "ranged"));

  if (melee.every(Boolean)) out.push({ name: "Melee", steps: [MOVE, ...groups.flatMap((g, i) => times(g.n, melee[i]))] });
  else if (melee.some(Boolean)) {
    // A fixed mix, like one Bite and three Soul Cannons: shoot first, then close in.
    const shots = groups.flatMap((g, i) => (melee[i] ? [] : times(g.n, ranged[i])));
    out.push({ name: "Shoot and advance", steps: [...shots, MOVE, ...groups.flatMap((g, i) => (melee[i] ? times(g.n, melee[i]) : []))] });
    out.push({ name: "Shoot", steps: [MOVE, ...shots] });
  }
  if (ranged.every(Boolean)) {
    const total = groups.reduce((sum, g) => sum + g.n, 0);
    if (melee.every(Boolean) && groups.length === 1 && total > 1) {
      out.push({ name: "Shoot and advance", steps: [attack(ranged[0]), MOVE, ...times(total - 1, melee[0])] });
    }
    out.push({ name: "Shoot", steps: [MOVE, ...groups.flatMap((g, i) => times(g.n, ranged[i]))] });
  }
  return out;
}

/**
 * @param {string|null} text   the Multiattack description, without markup
 * @param {{key: string, name: string, kind: "melee"|"ranged", thrown?: boolean}[]} attacks   attacks of the sheet, in order
 * @returns {{strategies: {name: string, steps: object[]}[], read: boolean, notes: string[]}}
 *   read: false when the text gave nothing and the proposal is one attack per turn
 */
export function readMultiattack(text, attacks) {
  const weapons = weaponsOf(attacks), notes = [];
  let strategies = [];
  if (text) {
    const sentences = text.split(/(?<=\.)(?:\s+|(?=[A-Z]))/);
    const extra = sentences.filter(s => /\breplace\b/i.test(s));
    if (extra.length) notes.push(...extra);
    const main = sentences.filter(s => !extra.includes(s)).join(" ");
    for (const m of main.matchAll(/\b(?:can )?uses? (?:its |his |her |their )?[A-Z][^.,]*?(?=,| and makes|\.|$)/g)) notes.push(m[0].trim());
    const body = main.slice(Math.max(0, main.search(/\bmakes?\b/i)));
    for (const choice of body.split(/,?\s+or\s+(?=(?:(?:it|he|she|they)\s+)?(?:makes?\s+)?(?:one|two|three|four|five|six)\b)/i)) {
      strategies.push(...strategiesFrom(groupsIn(choice, weapons)));
    }
  }
  const read = strategies.length > 0;
  // "As many Bite attacks as it has heads": the GM has to say how many.
  if (!read && /\b(as many|a number of)\b/i.test(text ?? "")) notes.push(text);
  if (!read) {
    const melee = weapons.find(w => w.melee && !w.special), ranged = weapons.find(w => w.ranged && !w.special);
    if (melee) strategies.push({ name: "Melee", steps: [{ type: "move" }, { type: "attack", key: melee.melee }] });
    if (ranged) strategies.push({ name: "Shoot", steps: [{ type: "move" }, { type: "attack", key: ranged.ranged }] });
  }
  const seen = new Set();
  strategies = strategies.filter(s => {
    const id = JSON.stringify(s.steps);
    return !seen.has(id) && seen.add(id);
  });
  if (strategies.length === 1) strategies[0].name = "";
  return { strategies, read, notes };
}
