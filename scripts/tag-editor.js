// NPC Autopilot — says what each action is for. Works on a creature, or on one item, spell or feature so that the tag
// travels with it to every sheet it is copied to.

import { TAGS, WHO, actionsOf, innerOf, isReady, saveTags, suggestTags } from "./actions.js";
import { MODULE_ID, attackLabel } from "./data.js";

const esc = s => foundry.utils.escapeHTML(String(s));

export class TagEditor extends foundry.applications.api.ApplicationV2 {
  /** @param {Actor|Item} document */
  constructor(document, { onSave } = {}) {
    super({ id: `theia-autopilot-tags-${document.id}`, window: { title: `Autopilot tags: ${document.name}` } });
    this.document = document;
    this.onSave = onSave;
    this.changes = {};
  }

  static DEFAULT_OPTIONS = {
    classes: ["theia-autopilot", "theia-autopilot-config"],
    window: { icon: "fa-solid fa-tags", resizable: true },
    position: { width: 560, height: "auto" },
    actions: {
      suggest() { Object.assign(this.changes, suggestTags(this.source)); this.render(); },
      async save() {
        if (this.document.documentName === "Item") {
          const update = {};
          for (const [key, value] of Object.entries(this.changes)) update[`flags.${MODULE_ID}.tags.${key.split(".")[1]}`] = value;
          await this.document.update(update);
        } else await saveTags(this.document, this.changes);
        await this.onSave?.();
        this.close();
      }
    }
  };

  /** Something with items: the creature, or the item standing alone. */
  get source() { return this.document.documentName === "Item" ? { items: [this.document] } : this.document; }

  async _renderHTML() {
    const div = document.createElement("div");
    const rows = actionsOf(this.source).map(a => {
      const key = `${a.item.id}.${a.activity.id}`, { tag, who } = this.changes[key] ?? a, inner = innerOf(a.activity);
      const kind = [CONFIG.DND5E.activityTypes[inner.type]?.documentClass?.metadata?.title, a.activity.activation?.type === "bonus" ? "bonus action" : null]
        .filter(Boolean).map(x => game.i18n.localize(x).replace(/^Midi /, "")).join(", ");
      const parent = attackLabel(a) !== a.item.name && a.activity.type === "cast" ? ` <em>${esc(a.item.name)}</em>` : "";
      const empty = a.item.actor && !isReady(a) ? " <em>nothing left to use it</em>" : "";
      const options = (all, value) => Object.entries(all).map(([k, v]) => `<option value="${k}" ${k === value ? "selected" : ""}>${v.label ?? v}</option>`).join("");
      return `<li data-key="${key}" class="${tag ? `tag-${tag}` : ""}"><img src="${esc(inner.item?.img ?? a.item.img)}" alt="">
        <span class="name">${esc(attackLabel(a))}${parent}${empty}<small>${esc(kind)}</small></span>
        <select name="tag" aria-label="Tag"><option value="">Not used</option>${options(TAGS, tag)}</select>
        <select name="who" aria-label="On whom" ${["defense", "utility"].includes(tag) ? "" : "disabled"}>${options(WHO, who ?? "")}</select></li>`;
    }).join("");
    div.innerHTML = `<p class="note"><b>Attack</b> harms enemies. <b>Defense</b> heals or protects. <b>Utility</b> helps allies or hinders enemies.
        Attitudes like Healer and Support use Defense and Utility by themselves; "Any attack" in a strategy picks among the ones tagged Attack.</p>
      <ul class="steps entries tags">${rows || `<li class="empty">Nothing here can be used on its own turn.</li>`}</ul>
      <div class="buttons"><button type="button" data-action="suggest"><i class="fa-solid fa-wand-magic-sparkles"></i> Suggest the missing ones</button></div>
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
    return div;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    for (const li of this.element.querySelectorAll("[data-key]")) {
      const [tag, who] = li.querySelectorAll("select");
      const change = () => {
        this.changes[li.dataset.key] = { tag: tag.value, who: who.value };
        this.render();
      };
      tag.addEventListener("change", change);
      who.addEventListener("change", change);
    }
  }
}
