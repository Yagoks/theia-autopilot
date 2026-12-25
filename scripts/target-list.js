// NPC Autopilot — attitude and target list of one or more tokens.

import { MODULE_ID, blockedReason, getConfig, getTargeting, targetUuid } from "./data.js";
import { attitudeHint, attitudeOf, attitudes } from "./library.js";
import { dragSort } from "./strategy-editor.js";

const esc = s => foundry.utils.escapeHTML(String(s));

export class TargetList extends foundry.applications.api.ApplicationV2 {
  /** @param {TokenDocument[]} tokens   the same choice is saved on all of them */
  constructor(tokens) {
    const allowed = tokens.filter(t => !blockedReason(t.actor));
    super({ window: { title: allowed.length > 1 ? `Targets of ${allowed.length} tokens` : `Targets: ${allowed[0]?.name ?? ""}` } });
    this.tokens = allowed;
    this.targeting = getTargeting(allowed[0]);
  }

  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-targets",
    classes: ["theia-autopilot"],
    window: { icon: "fa-solid fa-list-ol" },
    position: { width: 380, height: "auto" },
    actions: {
      remove(_ev, el) { this.targeting.list.splice(Number(el.closest("[data-index]").dataset.index), 1); this.render(); },
      async save() {
        await this.tokens[0].parent.updateEmbeddedDocuments("Token",
          this.tokens.map(t => ({ _id: t.id, [`flags.${MODULE_ID}.targeting`]: this.targeting })));
        this.close();
      }
    }
  };

  /** Everybody on the other side: tokens of this scene first, then the players' characters. */
  #candidates() {
    const own = this.tokens[0], out = new Map();
    for (const t of own.parent.tokens) if (t.actor && t.disposition * own.disposition === -1 && !t.hidden) out.set(targetUuid(t), t.name);
    if (own.disposition === CONST.TOKEN_DISPOSITIONS.HOSTILE) {
      for (const u of game.users) if (u.character) out.set(u.character.uuid, out.get(u.character.uuid) ?? u.character.name);
    }
    for (const e of this.targeting.list) out.delete(e.uuid);
    return [...out];
  }

  #allies() {
    const own = this.tokens[0];
    return own.parent.tokens.filter(t => t.actor && !this.tokens.includes(t) && t.disposition === own.disposition).map(t => [t.uuid, t.name]);
  }

  async _renderHTML() {
    const div = document.createElement("div");
    if (!this.tokens.length) {
      div.innerHTML = `<p class="note">None of these tokens can use the autopilot.</p>`;
      return div;
    }
    const { attitude, list } = this.targeting;
    const sheet = attitudeOf(getConfig(this.tokens[0].actor).attitude);
    const used = attitude ? attitudeOf(attitude) : sheet;
    div.innerHTML = `
      <label class="row">Attitude <select name="attitude"><option value="">As on the sheet (${esc(sheet.name)})</option>${Object.entries(attitudes()).map(([k, a]) =>
        `<option value="${k}" ${k === attitude ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
      <p class="note">${esc(attitudeHint(used))}</p>
      <h4>Target list</h4>
      <ol class="steps">${list.map((e, i) => `<li data-index="${i}"><i class="fa-solid fa-grip-vertical"></i><span class="n">${i + 1}</span>
        <span class="name">${esc(e.name)}</span><button type="button" class="icon fa-solid fa-trash" data-action="remove" aria-label="Remove"></button></li>`).join("")
        || `<li class="empty">Nobody listed.</li>`}</ol>
      <label class="row">Add <select name="add"><option value=""></option>${this.#candidates().map(([uuid, name]) =>
        `<option value="${uuid}">${esc(name)}</option>`).join("")}</select></label>
      ${used.anchor === "ward" ? `<label class="row">Protects <select name="ward"><option value="">The nearest ally</option>${this.#allies().map(([uuid, name]) =>
        `<option value="${uuid}" ${uuid === this.targeting.ward?.uuid ? "selected" : ""}>${esc(name)}</option>`).join("")}</select></label>` : ""}
      ${!["list", "first"].includes(used.order) ? `<p class="note">This attitude doesn't use the list.</p>`
        : list.length ? "" : `<p class="warn">Without a list it goes for the nearest enemy.</p>`}
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save${this.tokens.length > 1 ? ` on ${this.tokens.length} tokens` : ""}</button></footer>`;
    return div;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    const root = this.element;
    root.querySelector("[name=attitude]")?.addEventListener("change", ev => { this.targeting.attitude = ev.target.value; this.render(); });
    root.querySelector("[name=ward]")?.addEventListener("change", ev => {
      this.targeting.ward = ev.target.value ? { uuid: ev.target.value, name: ev.target.selectedOptions[0].textContent } : null;
    });
    root.querySelector("[name=add]")?.addEventListener("change", ev => {
      const name = ev.target.selectedOptions[0]?.textContent;
      if (ev.target.value) this.targeting.list.push({ uuid: ev.target.value, name });
      this.render();
    });
    dragSort(root.querySelector(".steps"), this.targeting.list, () => this.render());
  }
}
