// NPC Autopilot — the window on the creature's sheet: on/off, attitude, and a preset or strategies of its own.

import { attackLabel, attacksOf, baseActor, blockedReason, findAttack, getConfig, multiattackOf, saveConfig } from "./data.js";
import { ANY, ROLES, SPECIAL, attitudeHint, attitudeOf, attitudes, linkRoles, presetOf, presets, rolesIn, savePreset, stepLabel, suggest, suggestAttitude, suggestRoles, toPreset } from "./library.js";
import { TAGS, actionsOf, isFree } from "./actions.js";
import { TagEditor } from "./tag-editor.js";
import { bindStrategies, newStrategy, strategiesHTML } from "./strategy-editor.js";

const esc = s => foundry.utils.escapeHTML(String(s));
const valueOf = step => (step.any ? (step.any === "special" ? "special" : "any") : `${step.item}.${step.activity}`);

export class AutopilotConfig extends foundry.applications.api.ApplicationV2 {
  constructor(actor) {
    const base = baseActor(actor);
    super({ id: `theia-autopilot-${base.id}`, window: { title: `Autopilot: ${base.name}` } });
    this.actor = base;
    this.config = getConfig(base);
    if (!this.config.strategies.length) this.config.strategies.push(newStrategy());
    if (this.config.preset && !presetOf(this.config.preset)) this.config.preset = "";
  }

  static DEFAULT_OPTIONS = {
    classes: ["theia-autopilot", "theia-autopilot-config"],
    window: { icon: "fa-solid fa-robot", resizable: true },
    position: { width: 460, height: "auto" },
    actions: {
      async save() { await saveConfig(this.actor, this.config); this.close(); },
      tags() { new TagEditor(this.actor, { onSave: () => this.render() }).render({ force: true }); },
      async suggest() {
        const { strategies, read, notes } = await suggest(this.actor);
        this.config.strategies = strategies;
        const attitude = this.config.attitude === "simple" ? suggestAttitude(this.actor) : "simple";
        if (attitude !== "simple") this.config.attitude = attitude;
        this.notes = [...(attitude !== "simple" ? [`Attitude ${attitudeOf(attitude).name}, because of its Control or healing.`] : []),
          read ? "Read from the Multiattack: check it before saving." : "One attack per turn: there is no Multiattack it could read.",
          ...notes.map(n => `Left out: "${n}"`)];
        this.render();
      },
      /** A copy for this creature alone; saved with the rest. */
      customize() {
        this.config.strategies = linkRoles(presetOf(this.config.preset).strategies, this.config.roles);
        if (!this.config.strategies.length) this.config.strategies.push(newStrategy());
        this.config.preset = "";
        this.config.roles = {};
        this.render();
      },
      async editPreset() {
        const { PresetEditor } = await import("./library-app.js");
        new PresetEditor(presetOf(this.config.preset), { onSave: () => this.render() }).render({ force: true });
      },
      async saveAsPreset() {
        const made = toPreset(this.actor, this.config.strategies);
        if (!made) return ui.notifications.warn("A preset takes up to 3 melee and 2 ranged attacks, and none can be missing from the sheet.");
        const name = await foundry.applications.api.DialogV2.prompt({
          window: { title: "Save as preset" }, rejectClose: false,
          content: `<label>Name <input type="text" name="name" value="${esc(this.actor.name)}" autofocus></label>`,
          ok: { label: "Save", callback: (_ev, button) => button.form.elements.name.value }
        });
        if (name === null || name === undefined) return;
        this.config.preset = await savePreset({ name, strategies: made.strategies });
        this.config.roles = made.roles;
        this.render();
      }
    }
  };

  get attacks() {
    const all = attacksOf(this.actor);
    return this.linkable.concat(all.length > 1 ? { value: "any", label: ANY, step: { any: true } } : [],
      all.some(a => !isFree(a)) ? { value: "special", label: SPECIAL, step: { any: "special" } } : []);
  }

  get linkable() {
    return attacksOf(this.actor).map(a => ({ value: `${a.item.id}.${a.activity.id}`, label: attackLabel(a), step: { item: a.item.id, activity: a.activity.id } }));
  }

  async _renderHTML() {
    const { config, actor, attacks } = this;
    const blocked = blockedReason(actor);
    const multi = await multiattackOf(actor);
    const { read, strategies: proposed } = await suggest(actor);
    // The Multiattack allows as many attacks as its longest reading.
    const limit = read ? Math.max(...proposed.map(s => s.steps.filter(x => x.type === "attack").length)) : null;
    const div = document.createElement("div");
    const actions = actionsOf(actor);
    if (blocked || !actions.length) {
      div.innerHTML = `<p class="note">${blocked ?? "This creature has no actions on its sheet."}</p>`;
      return div;
    }
    const counts = Object.entries(TAGS).map(([k, t]) => `${actions.filter(a => a.tag === k).length} ${t.label}`).join(", ");
    const tags = `<h4>Actions</h4><p class="note">${counts}. Each action, feature and spell is tagged by what it does: damage is Attack, hindering an enemy is Control, helping its own side is Utility.</p>
      <button type="button" data-action="tags"><i class="fa-solid fa-tags"></i> See the tags…</button>`;
    const preset = presetOf(config.preset);
    div.innerHTML = `
      <label class="row"><input type="checkbox" name="enabled" ${config.enabled ? "checked" : ""} ${config.never ? "disabled" : ""}> Ask to autoplay on its turn</label>
      <label class="row"><input type="checkbox" name="never" ${config.never ? "checked" : ""}> Never automate this creature</label>
      <label class="row">Attitude <select name="attitude">${Object.entries(attitudes()).map(([k, a]) =>
        `<option value="${k}" ${k === config.attitude ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
      <p class="note">${esc(attitudeHint(attitudeOf(config.attitude)))}</p>
      ${tags}
      <h4>Strategies</h4>
      ${attacks.length ? "" : `<p class="warn">Nothing on this sheet deals damage: it can only use Control and Utility.</p>`}
      <label class="row">Use <select name="preset"><option value="">Its own strategies</option>${presets().map(p =>
        `<option value="${p.id}" ${p.id === config.preset ? "selected" : ""}>Preset: ${esc(p.name)}</option>`).join("")}</select></label>
      ${multi ? `<p class="note"><b>Multiattack:</b> ${esc(multi)}</p>` : ""}
      ${(this.notes ?? []).map(n => `<p class="warn">${esc(n)}</p>`).join("")}
      ${preset ? this.#presetHTML(preset) : !attacks.length ? "" : `${strategiesHTML(config.strategies, attacks, valueOf, limit)}
        <button type="button" data-action="suggest" data-tooltip="Replaces the strategies below; nothing is saved until you press Save"><i class="fa-solid fa-wand-magic-sparkles"></i> Suggest from ${multi ? "Multiattack" : "its attacks"}</button>
        <button type="button" data-action="saveAsPreset"><i class="fa-solid fa-book-medical"></i> Save as preset…</button>`}
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
    return div;
  }

  #presetHTML(preset) {
    const { roles } = this.config;
    const links = rolesIn(preset.strategies).map(r => {
      const value = roles[r] && findAttack(this.actor, roles[r]) ? valueOf(roles[r]) : "";
      return `<label class="row">${ROLES[r]} <select name="role" data-role="${r}"><option value="">None</option>${this.linkable.map(a =>
        `<option value="${a.value}" ${a.value === value ? "selected" : ""}>${esc(a.label)}</option>`).join("")}</select></label>`;
    }).join("");
    const lines = preset.strategies.map(s => {
      const missing = s.steps.some(x => x.role && !roles[x.role]);
      const steps = s.steps.map(x => stepLabel(x)).join(" › ");
      return `<li class="${missing ? "off" : ""}">${s.name ? `<b>${esc(s.name)}:</b> ` : ""}${steps}${missing ? " (skipped: it has no attack for a role)" : ""}</li>`;
    }).join("");
    return `<div class="preset"><h4>Its attacks</h4>${links}<ol class="summary">${lines}</ol>
      <div class="buttons"><button type="button" data-action="customize" data-tooltip="A copy for this creature alone"><i class="fa-solid fa-pen-ruler"></i> Customize</button>
      <button type="button" data-action="editPreset" data-tooltip="Changes every creature that uses it"><i class="fa-solid fa-book"></i> Edit preset</button></div></div>`;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    const root = this.element, { config } = this;
    const on = (selector, change) => root.querySelector(selector)?.addEventListener("change", ev => { change(ev.target); this.render(); });
    on("[name=enabled]", el => { config.enabled = el.checked; });
    on("[name=never]", el => { config.never = el.checked; if (el.checked) config.enabled = false; });
    on("[name=attitude]", el => { config.attitude = el.value; });
    on("[name=preset]", el => {
      config.preset = el.value;
      config.roles = el.value ? suggestRoles(this.actor, presetOf(el.value).strategies) : {};
    });
    for (const select of root.querySelectorAll("[name=role]")) {
      select.addEventListener("change", () => {
        const step = this.attacks.find(a => a.value === select.value)?.step;
        if (step) config.roles[select.dataset.role] = step;
        else delete config.roles[select.dataset.role];
        this.render();
      });
    }
    if (!config.preset && this.attacks.length) bindStrategies(root, config.strategies, this.attacks, () => this.render());
  }
}
