// NPC Autopilot — the library window: presets, attitudes, applying to many creatures, export and import.

import { GROUND } from "./ground.js";
import { attackLabel, attacksOf, baseActor, blockedReason, findAttack, getConfig } from "./data.js";
import {
  ANCHORS, ANY, EXAMPLES, HELPS, ORDERS, RETREAT_AT, ROLES, SPECIAL, applyPreset, applySuggestion, attitudeHint, attitudes, clashes, deletePreset, describeRoles, exportLibrary, importLibrary,
  parseLibrary, presetOf, presets, resetAttitude, rolesIn, saveAttitude, savePreset, stepLabel, suggest, suggestRoles, usersOf
} from "./library.js";
import { bindStrategies, newStrategy, strategiesHTML } from "./strategy-editor.js";

const { ApplicationV2, DialogV2 } = foundry.applications.api;
const esc = s => foundry.utils.escapeHTML(String(s));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

class Base extends ApplicationV2 {
  _replaceHTML(result, content) { content.replaceChildren(result); }

  async _renderHTML() {
    const div = document.createElement("div");
    div.innerHTML = await this.html();
    return div;
  }
}

/* -------------------------------------------- */

export class Library extends Base {
  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-library",
    classes: ["theia-autopilot", "theia-autopilot-config"],
    window: { title: "Autopilot library", icon: "fa-solid fa-book", resizable: true },
    position: { width: 520, height: "auto" },
    actions: {
      create() { new PresetEditor().render({ force: true }); },
      edit(_ev, el) { new PresetEditor(presetOf(el.closest("[data-id]").dataset.id)).render({ force: true }); },
      apply(_ev, el) { new ApplyPreset(el.closest("[data-id]").dataset.id).render({ force: true }); },
      suggestMany() { new ApplyPreset(null).render({ force: true }); },
      async copy(_ev, el) {
        const { name, strategies } = presetOf(el.closest("[data-id]").dataset.id);
        await savePreset({ name: `${name} (copy)`, strategies });
      },
      async remove(_ev, el) {
        const preset = presetOf(el.closest("[data-id]").dataset.id), used = usersOf(preset.id);
        const yes = await DialogV2.confirm({
          window: { title: "Delete preset" }, rejectClose: false,
          content: `<p>Delete <b>${esc(preset.name)}</b>?</p>${used.length ? `<p>${plural(used.length, "creature")} using it will keep the same turn as strategies of their own.</p>` : ""}`
        });
        if (yes) await deletePreset(preset.id);
      },
      async examples() { for (const e of EXAMPLES) await savePreset(e); },
      editAttitude(_ev, el) { new AttitudeEditor(el.closest("[data-id]").dataset.id).render({ force: true }); },
      createAttitude() { new AttitudeEditor().render({ force: true }); },
      async resetAttitude(_ev, el) {
        const { id } = el.closest("[data-id]").dataset, a = attitudes()[id];
        const yes = await DialogV2.confirm({
          window: { title: a.builtIn ? "Restore attitude" : "Delete attitude" }, rejectClose: false,
          content: a.builtIn ? `<p>Put this attitude back as it came with the module?</p>` : `<p>Delete <b>${esc(a.name)}</b>? Creatures using it will act as Simple.</p>`
        });
        if (yes) await resetAttitude(id);
      },
      export() { exportLibrary(); },
      import() { this.element.querySelector("[name=file]").click(); }
    }
  };

  /** Redraw every open library window after any change, from any of them. */
  static refresh() {
    for (const app of foundry.applications.instances.values()) if (app instanceof Library || app instanceof ApplyPreset) app.render();
  }

  html() {
    const list = presets().map(p => {
      const used = usersOf(p.id).length;
      const steps = p.strategies.map(s => s.steps.map(x => stepLabel(x)).join(" › ")).join("<br>");
      return `<li data-id="${p.id}"><span class="name">${esc(p.name)} <em>${used ? plural(used, "creature") : "not used"}</em><small>${steps}</small></span>
        <button type="button" data-action="apply">Apply…</button>
        <button type="button" class="icon fa-solid fa-pen" data-action="edit" data-tooltip="Edit" aria-label="Edit"></button>
        <button type="button" class="icon fa-solid fa-copy" data-action="copy" data-tooltip="Duplicate" aria-label="Duplicate"></button>
        <button type="button" class="icon fa-solid fa-trash" data-action="remove" data-tooltip="Delete" aria-label="Delete"></button></li>`;
    }).join("");
    const moods = Object.entries(attitudes()).map(([id, a]) => `<li data-id="${id}"><span class="name">${esc(a.name)}<small>${esc(attitudeHint(a))}</small></span>
      <button type="button" class="icon fa-solid fa-pen" data-action="editAttitude" data-tooltip="Edit" aria-label="Edit"></button>
      ${a.edited ? `<button type="button" class="icon fa-solid ${a.builtIn ? "fa-rotate-left" : "fa-trash"}" data-action="resetAttitude" data-tooltip="${a.builtIn ? "Restore" : "Delete"}" aria-label="${a.builtIn ? "Restore" : "Delete"}"></button>` : ""}</li>`).join("");
    return `<h4>Presets</h4>
      <ul class="steps entries">${list || `<li class="empty">No presets yet. Create one, save one from a creature's window, or start from the examples.</li>`}</ul>
      <div class="buttons"><button type="button" data-action="create"><i class="fa-solid fa-plus"></i> New preset</button>
        ${list ? "" : `<button type="button" data-action="examples"><i class="fa-solid fa-wand-magic-sparkles"></i> Add examples</button>`}
        <button type="button" data-action="suggestMany" data-tooltip="Reads the Multiattack of many creatures at once"><i class="fa-solid fa-list-check"></i> Set up from Multiattack…</button></div>
      <h4>Attitudes</h4>
      <ul class="steps entries">${moods}</ul>
      <div class="buttons"><button type="button" data-action="createAttitude"><i class="fa-solid fa-plus"></i> New attitude</button></div>
      <footer class="buttons"><button type="button" data-action="export"><i class="fa-solid fa-file-export"></i> Export</button>
        <button type="button" data-action="import"><i class="fa-solid fa-file-import"></i> Import</button>
        <input type="file" name="file" accept=".json,application/json" hidden></footer>`;
  }

  _onRender() {
    this.element.querySelector("[name=file]").addEventListener("change", async ev => {
      const file = ev.target.files[0];
      if (file) await Library.load(await file.text());
      ev.target.value = "";
    });
  }

  static async load(json) {
    let library;
    try {
      library = parseLibrary(json);
    } catch (err) {
      return ui.notifications.error(err instanceof SyntaxError ? "The file could not be read." : err.message);
    }
    const replaced = clashes(library);
    if (replaced.length) {
      const yes = await DialogV2.confirm({
        window: { title: "Import library" }, rejectClose: false,
        content: `<p>These are already here and will be replaced:</p><ul>${replaced.map(n => `<li>${esc(n)}</li>`).join("")}</ul>`
      });
      if (!yes) return;
    }
    await importLibrary(library);
    ui.notifications.info(`Imported ${plural(Object.keys(library.presets).length, "preset")} and ${plural(Object.keys(library.attitudes).length, "attitude")}.`);
  }
}

/* -------------------------------------------- */

export class PresetEditor extends Base {
  constructor(preset = null, { onSave } = {}) {
    super({ id: `theia-autopilot-preset-${preset?.id ?? "new"}`, window: { title: preset ? `Preset: ${preset.name}` : "New preset" } });
    this.preset = preset ?? { name: "", strategies: [newStrategy()] };
    this.onSave = onSave;
  }

  static DEFAULT_OPTIONS = {
    classes: ["theia-autopilot", "theia-autopilot-config"],
    window: { icon: "fa-solid fa-book", resizable: true },
    position: { width: 460, height: "auto" },
    actions: {
      async save() {
        if (!this.preset.strategies.some(s => s.steps.some(x => x.type === "attack"))) return ui.notifications.warn("Add at least one attack.");
        const { id } = this.preset;
        await savePreset(this.preset);
        await this.onSave?.();
        await this.close();
        if (id) await PresetEditor.relink(id);
      }
    }
  };

  /** A role added to the preset needs an attack on every creature that already uses it. */
  static async relink(id) {
    const { strategies } = presetOf(id);
    for (const actor of usersOf(id)) {
      const { roles } = getConfig(actor), wanted = suggestRoles(actor, strategies);
      const missing = Object.keys(wanted).filter(r => !roles[r]);
      if (missing.length) await actor.update(Object.fromEntries(missing.map(r => [`flags.theia-autopilot.config.roles.${r}`, wanted[r]])));
    }
  }

  attacks = Object.entries({ ...ROLES, any: ANY, special: SPECIAL }).map(([role, label]) => ({ value: role, label, step: { role } }));

  html() {
    const used = this.preset.id ? usersOf(this.preset.id).length : 0;
    return `<label class="row">Name <input type="text" name="name" value="${esc(this.preset.name)}"></label>
      ${used ? `<p class="warn">Changes ${plural(used, "creature")} that use it.</p>` : ""}
      <p class="note">Roles stand for the attacks of whoever uses the preset: Melee 1 can be a Claw on one sheet and a Slam on another.</p>
      ${strategiesHTML(this.preset.strategies, this.attacks, step => step.role)}
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
  }

  _onRender() {
    this.element.querySelector("[name=name]").addEventListener("change", ev => { this.preset.name = ev.target.value; });
    bindStrategies(this.element, this.preset.strategies, this.attacks, () => this.render());
  }
}

/* -------------------------------------------- */

export class AttitudeEditor extends Base {
  constructor(id = null) {
    super({ window: { title: id ? "Attitude" : "New attitude" } });
    this.attitude = id ?? foundry.utils.randomID();
    this.data = id ? attitudes()[id] : { name: "", order: "nearest", leash: 30 };
  }

  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-attitude",
    classes: ["theia-autopilot"],
    window: { icon: "fa-solid fa-masks-theater" },
    position: { width: 440, height: "auto" },
    actions: {
      async save() {
        const get = n => this.element.querySelector(`[name=${n}]`);
        await saveAttitude(this.attitude, { name: get("name").value.trim() || "Unnamed", order: get("order").value, finish: get("finish").checked,
          avoid: get("avoid").checked, stepBack: get("stepBack").checked, watch: get("watch").checked, help: get("help").value, alternate: get("alternate").checked, ground: get("ground").value, healAt: Number(get("healAt").value), raise: get("raise").checked, anchor: get("anchor").value,
          leash: Number(get("leash").value), retreat: Number(get("retreat").value), rage: Number(get("rage").value) });
        this.close();
      }
    }
  };

  html() {
    const { name, order, finish, avoid, stepBack, retreat, rage, anchor, leash, watch, help, healAt, raise, alternate, ground } = this.data;
    return `<label class="row">Name <input type="text" name="name" value="${esc(name)}"></label>
      <label class="row">Attacks <select name="order">${Object.entries(ORDERS).map(([k, label]) => `<option value="${k}" ${k === order ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="row"><input type="checkbox" name="finish" ${finish ? "checked" : ""}> Also attacks listed characters at 0 HP</label>
      <label class="row"><input type="checkbox" name="avoid" ${avoid ? "checked" : ""}> Never provokes opportunity attacks</label>
      <label class="row"><input type="checkbox" name="stepBack" ${stepBack ? "checked" : ""}> Steps back after attacking</label>
      <h4>Before attacking</h4>
      <label class="row">Uses <select name="help">${Object.entries(HELPS).map(([k, label]) => `<option value="${k}" ${k === (help ?? "") ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="row"><input type="checkbox" name="alternate" ${alternate ? "checked" : ""}> Alternates: attacks in the round after using Control</label>
      <label class="row">Heals whoever is at <input type="number" name="healAt" value="${healAt ?? 50}" min="1" max="99" step="1"> % HP or less</label>
      <label class="row"><input type="checkbox" name="raise" ${raise ? "checked" : ""}> Also lifts allies at 0 HP</label>
      <h4>Where it stays</h4>
      <label class="row">Area <select name="anchor">${Object.entries(ANCHORS).map(([k, label]) => `<option value="${k}" ${k === (anchor ?? "") ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <label class="row">Up to <input type="number" name="leash" value="${leash}" min="0" step="5"> ft from it</label>
      <label class="row"><input type="checkbox" name="watch" ${watch ? "checked" : ""}> Ignores enemies outside that area</label>
      <label class="row">Harmful ground <select name="ground">${Object.entries(GROUND).map(([k, label]) => `<option value="${k}" ${k === ground ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      <p class="note">Areas of spells that hurt or hold, like Spike Growth, Wall of Fire or Web. A creature immune to the damage walks through.</p>
      <h4>When it is hurt</h4>
      <label class="row">Attacks whoever is nearest, friend or foe, at <input type="number" name="rage" value="${rage || ""}" min="0" max="99" step="1" placeholder="never"> % of its HP or less</label>
      <label class="row">Disengages and runs away at <input type="number" name="retreat" value="${retreat || ""}" min="0" max="99" step="1" placeholder="never"> % of its HP or less</label>
      <p class="note">Leave a percentage empty and it never happens. The Coward that comes with the module uses ${RETREAT_AT}%.</p>
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
  }
}

/* -------------------------------------------- */

export class ApplyPreset extends Base {
  /** @param {string|null} id   a preset, or null to give each creature what its own Multiattack says */
  constructor(id) {
    super({ window: { title: id ? `Apply: ${presetOf(id).name}` : "Set up from Multiattack" } });
    this.presetId = id;
    this.enable = true;
    this.search = "";
    const selected = canvas.tokens.controlled.map(t => baseActor(t.actor)?.id);
    this.chosen = new Set(selected.filter(x => this.candidates.some(a => a.id === x)));
  }

  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-apply",
    classes: ["theia-autopilot", "theia-autopilot-config"],
    window: { icon: "fa-solid fa-users-gear", resizable: true },
    position: { width: 520, height: "auto" },
    actions: {
      async apply() {
        const actors = this.candidates.filter(a => this.chosen.has(a.id));
        for (const actor of actors) {
          if (this.presetId) await applyPreset(actor, this.presetId, { enable: this.enable });
          else await applySuggestion(actor, (await suggest(actor)).strategies, { enable: this.enable });
        }
        ui.notifications.info(`${this.presetId ? "Preset applied" : "Strategies given"} to ${plural(actors.length, "creature")}.`);
        await this.close();
        Library.refresh();
      }
    }
  };

  get candidates() {
    return game.actors.filter(a => !blockedReason(a) && !getConfig(a).never && attacksOf(a).length).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** What this creature would get, in one line, and whether it needs a look. */
  async #outcome(actor, preset) {
    if (preset) return { text: describeRoles(actor, suggestRoles(actor, preset.strategies), rolesIn(preset.strategies)) };
    const { strategies, read, notes } = await suggest(actor);
    const label = x => (x.type === "attack" ? (x.any ? stepLabel(x) : attackLabel(findAttack(actor, x))) : stepLabel(x));
    return {
      text: strategies.map(s => s.steps.map(label).join(" › ")).join(" | "),
      check: !read ? "one attack per turn" : notes.length ? `left out: ${notes.join(" / ")}` : null
    };
  }

  async html() {
    const preset = presetOf(this.presetId);
    if (this.presetId && !preset) return `<p class="note">This preset no longer exists.</p>`;
    const rows = (await Promise.all(this.candidates.map(async a => {
      const on = this.chosen.has(a.id), own = getConfig(a), used = presetOf(own.preset);
      const now = used ? (used.id === this.presetId ? "already uses it" : `uses ${used.name}`) : own.strategies.length ? "has its own strategies" : "";
      const { text, check } = await this.#outcome(a, preset);
      return `<li data-id="${a.id}" data-name="${esc(a.name.toLowerCase())}"><label><input type="checkbox" ${on ? "checked" : ""}>
        <span class="name">${esc(a.name)} <em>${esc(now)}</em><small>${esc(text)}</small>${check ? `<small class="warn">${esc(check)}</small>` : ""}</span></label></li>`;
    }))).join("");
    const intro = preset ? "Each role is linked to an attack of the sheet, shown under the name. Change it later in the creature's own Autopilot window. Its own strategies are kept underneath."
      : "What each creature would do, read from its own sheet. It replaces the strategies it has now.";
    return `<p class="note">${intro}</p>
      <label class="row">Search <input type="search" name="search" value="${esc(this.search)}"></label>
      <ul class="steps entries pick">${rows || `<li class="empty">No creature here can use it.</li>`}</ul>
      <label class="row"><input type="checkbox" name="enable" ${this.enable ? "checked" : ""}> Also turn on "Ask to autoplay on its turn"</label>
      <footer><button type="button" data-action="apply" ${this.chosen.size ? "" : "disabled"}><i class="fa-solid fa-check"></i> Apply to <span class="count">${this.chosen.size}</span></button></footer>`;
  }

  _onRender() {
    const root = this.element;
    const filter = () => {
      for (const li of root.querySelectorAll(".pick [data-id]")) li.hidden = !li.dataset.name.includes(this.search.toLowerCase());
    };
    root.querySelector("[name=search]")?.addEventListener("input", ev => { this.search = ev.target.value; filter(); });
    root.querySelector("[name=enable]")?.addEventListener("change", ev => { this.enable = ev.target.checked; });
    for (const li of root.querySelectorAll(".pick [data-id]")) {
      li.querySelector("input").addEventListener("change", ev => {
        this.chosen[ev.target.checked ? "add" : "delete"](li.dataset.id);
        root.querySelector(".count").textContent = this.chosen.size;
        root.querySelector("[data-action=apply]").disabled = !this.chosen.size;
      });
    }
    filter();
  }
}
