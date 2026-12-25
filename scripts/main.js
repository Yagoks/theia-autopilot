// NPC Autopilot — settings and hooks. Only the active GM ever sees or runs anything.

import { AutopilotConfig } from "./config-app.js";
import { MODULE_ID, attacksOf, blockedReason, getConfig, getTargeting, markAttacker, postOf, setPost, saveConfig, targetsFor } from "./data.js";
import { TurnRun } from "./engine.js";
import { GridMap, isRiskyRegion } from "./grid-map.js";
import * as library from "./library.js";
import { Library } from "./library-app.js";
import { RegionList } from "./region-list.js";
import { TagEditor, markSheet } from "./tag-editor.js";
import { TargetList } from "./target-list.js";
import { TurnCard } from "./turn-card.js";
import { watchTurns } from "./conditions.js";
import { watchGambit } from "./waits.js";

Hooks.once("init", () => {
  library.registerLibrary(() => {
    Library.refresh();
    refresh();
  });
  CONFIG.queries[`${MODULE_ID}.hit`] = recordHit;
  CONFIG.queries[`${MODULE_ID}.cast`] = recordCast;
  game.settings.registerMenu(MODULE_ID, "library", {
    name: "Library", label: "Presets and attitudes", icon: "fa-solid fa-book",
    hint: "Turns you can give to many creatures at once, and how they choose who to attack. Export them to use in another world.",
    type: Library, restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "regions", {
    name: "Regions NPCs avoid", label: "Review this scene", icon: "fa-solid fa-triangle-exclamation",
    hint: "Falls, teleports and floor changes the autopilot must not walk into. Shows the scene you are viewing.",
    type: RegionList, restricted: true
  });
  game.settings.register(MODULE_ID, "movementMode", {
    name: "Movement", hint: "Both stop for opportunity attacks. Direct uses one waypoint per turn of the route and is lighter.",
    scope: "world", config: true, type: String, default: "step", choices: { step: "Step by step", direct: "Direct" }
  });
  game.settings.register(MODULE_ID, "handOver", {
    name: "Hand over after a reaction",
    hint: "When somebody uses a reaction against the creature, the autopilot waits and you decide how the turn goes on. A declined reaction doesn't count.",
    scope: "world", config: true, type: Boolean, default: false
  });
  game.settings.register(MODULE_ID, "followCamera", {
    name: "Follow with the camera", hint: "Centers your own screen on the creature when it moves. Players' screens never move.",
    scope: "client", config: true, type: Boolean, default: true
  });
  game.modules.get(MODULE_ID).api = {
    AutopilotConfig, GridMap, Library, RegionList, TagEditor, TargetList, TurnCard, TurnRun, attacksOf, getConfig, getTargeting, isRiskyRegion, library, saveConfig, targetsFor
  };
});

Hooks.once("ready", watchGambit);
Hooks.once("ready", watchTurns);

Hooks.on("getHeaderControlsActorSheetV2", (app, controls) => {
  if (!game.user.isGM || app.document?.type !== "npc") return;
  controls.push({
    icon: "fa-solid fa-robot", label: "Autopilot", action: "theiaAutopilot",
    onClick: () => new AutopilotConfig(app.document).render({ force: true })
  });
});

Hooks.on("getHeaderControlsDocumentSheetV2", (app, controls) => {
  const item = app.document;
  if (!game.user.isGM || item?.documentName !== "Item" || !item.system.activities) return;
  controls.push({
    icon: "fa-solid fa-tags", label: "Autopilot tags", action: "theiaAutopilotTags",
    onClick: () => new TagEditor(item).render({ force: true })
  });
});

Hooks.on("renderNPCActorSheet", (app, element) => {
  const actor = app.actor ?? app.document;
  if (game.user.isGM && !blockedReason(actor)) markSheet(actor, element instanceof HTMLElement ? element : element[0]);
});

Hooks.on("renderActorDirectory", (app, element) => {
  if (!game.user.isGM) return;
  const root = element instanceof HTMLElement ? element : element[0];
  const actions = root.querySelector(".directory-header .header-actions");
  if (!actions || actions.querySelector(".theia-autopilot-library")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "theia-autopilot-library";
  button.innerHTML = `<i class="fa-solid fa-robot" inert></i><span>Autopilot library</span>`;
  button.addEventListener("click", () => new Library().render({ force: true }));
  actions.append(button);
});

Hooks.on("renderTokenHUD", (hud, element) => {
  const td = hud.document ?? hud.object?.document;
  if (!game.user.isGM || !td?.actor || blockedReason(td.actor)) return;
  const root = element instanceof HTMLElement ? element : element[0];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "control-icon theia-autopilot-hud";
  button.dataset.tooltip = "Autopilot: attitude and targets";
  button.innerHTML = `<i class="fa-solid fa-robot" inert></i>`;
  button.addEventListener("click", () => {
    const selected = canvas.tokens.controlled.map(t => t.document);
    new TargetList(selected.includes(td) ? [td, ...selected.filter(t => t !== td)] : [td]).render({ force: true });
  });
  root.querySelector(".col.right")?.append(button);
});

/** GM side: only creatures whose attitude strikes back need to remember it. */
function recordHit({ sceneId, attackerId, targetIds }) {
  if (!game.user.isActiveGM || !game.combat?.started) return;
  const scene = game.scenes.get(sceneId), attacker = scene?.tokens.get(attackerId);
  for (const id of targetIds ?? []) {
    const td = scene?.tokens.get(id);
    if (!td?.actor || !attacker || blockedReason(td.actor) || library.attitudeFor(td).order !== "avenger") continue;
    if (td.disposition * attacker.disposition === -1) markAttacker(td, attacker);
  }
}

// Runs where the attack was rolled: a player's browser tells the GM's.
Hooks.on("midi-qol.RollComplete", workflow => {
  const attacker = workflow.token?.document ?? workflow.token;
  const hit = [...(workflow.hitTargets ?? [])].map(t => t.document ?? t).filter(t => t.actor?.type === "npc" && !t.actor.hasPlayerOwner);
  if (!attacker?.id || !hit.length || workflow.activity?.type !== "attack" || !game.combat?.started) return;
  const data = { sceneId: attacker.parent.id, attackerId: attacker.id, targetIds: hit.map(t => t.id) };
  if (game.user.isActiveGM) return recordHit(data);
  game.users.activeGM?.query(`${MODULE_ID}.hit`, data).catch(() => {});
});

/** Some creature in this combat goes after spellcasters. */
function recordCast({ sceneId, casterId }) {
  const { combat } = game;
  if (!game.user.isActiveGM || !combat?.started || !game.scenes.get(sceneId)?.tokens.has(casterId)) return;
  const wanted = combat.combatants.some(c => c.token && c.actor && !blockedReason(c.actor) && library.attitudeFor(c.token).order === "caster");
  if (wanted && combat.getFlag(MODULE_ID, "caster") !== casterId) combat.setFlag(MODULE_ID, "caster", casterId);
}

Hooks.on("dnd5e.postUseActivity", activity => {
  if (activity.item?.type !== "spell" || !game.combat?.started) return;
  const { actor } = activity, token = actor?.token ?? actor?.getActiveTokens(false, true)[0];
  if (!token) return;
  const data = { sceneId: token.parent.id, casterId: token.id };
  if (game.user.isActiveGM) return recordCast(data);
  game.users.activeGM?.query(`${MODULE_ID}.cast`, data).catch(() => {});
});

/** Creatures that keep a post remember where they stood. */
function markPost(combatant) {
  const td = combatant.token;
  if (!td?.actor || blockedReason(td.actor) || library.attitudeFor(td).anchor !== "post" || postOf(td)) return;
  return setPost(combatant);
}

Hooks.on("combatStart", combat => { if (game.user.isActiveGM) for (const c of combat.combatants) markPost(c); });

function offer(combat) {
  if (!game.user.isActiveGM) return;
  const combatant = combat?.started ? combat.combatant : null;
  const actor = combatant?.actor;
  const config = actor && !blockedReason(actor) ? getConfig(actor) : null;
  if (!config?.enabled || config.never || combatant.token?.parent !== canvas.scene) return TurnCard.shut();
  // In a busy world the news of a turn can arrive seconds late, with its card already open or even playing.
  if (TurnCard.current?.isFor(combatant)) return;
  markPost(combatant);
  return TurnCard.open(combatant);
}

Hooks.on("combatTurnChange", combat => offer(combat));
Hooks.on("deleteCombat", combat => { if (TurnCard.current?.combatant.combat === combat) TurnCard.shut(); });
Hooks.on("canvasReady", () => { if (game.combat?.started && !TurnCard.current?.run) offer(game.combat); });
Hooks.on("targetToken", (user, token, targeted) => { if (user.isSelf && targeted) TurnCard.current?.pick(token.id); });

// The tracker is drawn again whenever the turn moves, even when no hook says so.
Hooks.on("renderCombatTracker", foundry.utils.debounce(() => {
  const card = TurnCard.current;
  if (card?.late && !card.run) offer(game.combat);
}, 200));

const refresh = foundry.utils.debounce(() => TurnCard.current?.update(), 100);
for (const hook of ["updateToken", "updateActor", "createActiveEffect", "deleteActiveEffect"]) Hooks.on(hook, refresh);
Hooks.on("updateActor", (_actor, changes) => { if (changes.flags?.[MODULE_ID]) Library.refresh(); });
