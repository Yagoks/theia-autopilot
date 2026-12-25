// NPC Autopilot — shows what each action is for, and lets the GM say otherwise. Works on a creature, or on one item, spell
// or feature, so that the choice travels with it to every sheet it is copied to.

import { TAGS, WHO, actionsOf, autoTag, innerOf, isReady, saveTags } from "./actions.js";
import { MODULE_ID, attackLabel } from "./data.js";

const esc = s => foundry.utils.escapeHTML(String(s));
const nameOf = tag => TAGS[tag]?.label ?? "not used";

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
    position: { width: 580, height: "auto" },
    actions: {
      async save() {
        if (this.document.documentName === "Item") {
          const update = {};
          for (const [key, value] of Object.entries(this.changes)) {
            update[`flags.${MODULE_ID}.tags.${key.split(".")[1]}`] = value ?? foundry.data.operators.ForcedDeletion.create();
          }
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
      const key = `${a.item.id}.${a.activity.id}`, auto = autoTag(a), changed = key in this.changes ? this.changes[key] : undefined;
      const own = changed === undefined ? a.own : changed !== null, tag = changed === undefined ? a.tag : changed?.tag ?? auto, who = changed?.who ?? a.who;
      const inner = innerOf(a.activity);
      const kind = [CONFIG.DND5E.activityTypes[inner.type]?.documentClass?.metadata?.title, a.activity.activation?.type === "bonus" ? "bonus action" : null]
        .filter(Boolean).map(x => game.i18n.localize(x).replace(/^Midi /, "")).join(", ");
      const parent = attackLabel(a) !== a.item.name && a.activity.type === "cast" ? ` <em>${esc(a.item.name)}</em>` : "";
      const empty = a.item.actor && !isReady(a) ? " <em>nothing left to use it</em>" : "";
      const option = (value, label, on) => `<option value="${value}" ${on ? "selected" : ""}>${label}</option>`;
      return `<li data-key="${key}" class="${tag ? `tag-${tag}` : ""}"><img src="${esc(inner.item?.img ?? a.item.img)}" alt="">
        <span class="name">${esc(attackLabel(a))}${parent}${empty}<small>${esc(kind)}</small></span>
        <select name="tag" aria-label="Tag">${option("auto", `Automatic: ${nameOf(auto)}`, !own)}${Object.entries(TAGS).map(([k, t]) => option(k, t.label, own && k === tag)).join("")}${option("", "Not used", own && !tag)}</select>
        <select name="who" aria-label="On whom" ${["control", "utility"].includes(tag) ? "" : "disabled"}>${Object.entries(WHO).map(([k, v]) => option(k, v, k === (who ?? ""))).join("")}</select></li>`;
    }).join("");
    div.innerHTML = `<p class="note">Read from what each activity does, and updated when you change it.
        <b>Attack</b> deals damage. <b>Control</b> hinders enemies without damage. <b>Utility</b> heals, protects or helps its own side.
        A use that only posts to chat has no tag.</p>
      <ul class="steps entries tags">${rows || `<li class="empty">Nothing here can be used on its own turn.</li>`}</ul>
      <footer><button type="button" data-action="save"><i class="fa-solid fa-floppy-disk"></i> Save</button></footer>`;
    return div;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    for (const li of this.element.querySelectorAll("[data-key]")) {
      const [tag, who] = li.querySelectorAll("select");
      const change = () => {
        // Choosing only who it is for keeps the tag it has now.
        const current = tag.value === "auto" ? autoTag(actionsOf(this.source).find(a => `${a.item.id}.${a.activity.id}` === li.dataset.key)) : tag.value;
        this.changes[li.dataset.key] = tag.value === "auto" && !who.value ? null : { tag: current, who: who.value };
        this.render();
      };
      tag.addEventListener("change", change);
      who.addEventListener("change", change);
    }
  }
}

/** A small mark on the sheet of an NPC, beside each action: what it is for. Click to change it. */
export function markSheet(actor, root) {
  const byItem = new Map();
  for (const a of actionsOf(actor)) if (a.tag) byItem.set(a.item.id, [...(byItem.get(a.item.id) ?? []), a.tag]);
  for (const row of root.querySelectorAll("li.item[data-item-id]")) {
    const tags = [...new Set(byItem.get(row.dataset.itemId) ?? [])], name = row.querySelector(".item-name .name, .item-name");
    if (!tags.length || !name || row.querySelector(".theia-autopilot-mark")) continue;
    const mark = document.createElement("span");
    mark.className = "theia-autopilot-mark";
    mark.dataset.tooltip = `Autopilot: ${tags.map(nameOf).join(", ")}`;
    mark.innerHTML = tags.map(t => `<i class="${TAGS[t].icon} ${t}" inert></i>`).join("");
    mark.addEventListener("click", ev => {
      ev.preventDefault();
      ev.stopPropagation();
      new TagEditor(actor.items.get(row.dataset.itemId)).render({ force: true });
    });
    (row.querySelector(".item-controls") ?? name).prepend(mark);
  }
}
