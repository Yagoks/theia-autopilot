// NPC Autopilot — which regions of the scene NPCs avoid by themselves.

import { MODULE_ID } from "./data.js";
import { isRiskyRegion } from "./grid-map.js";

const esc = s => foundry.utils.escapeHTML(String(s));

export class RegionList extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-regions",
    classes: ["theia-autopilot"],
    window: { title: "Regions NPCs avoid", icon: "fa-solid fa-triangle-exclamation" },
    position: { width: 480, height: "auto" }
  };

  async _renderHTML() {
    const div = document.createElement("div");
    const regions = (canvas.scene?.regions.contents ?? []).filter(r => !r.flags["gambits-premades"] && !r.flags.dnd5e?.item)
      .sort((a, b) => isRiskyRegion(b) - isRiskyRegion(a) || a.name.localeCompare(b.name));
    const rows = regions.map(r => {
      const flag = r.flags[MODULE_ID]?.avoid;
      const guess = isRiskyRegion({ ...r, flags: {}, behaviors: r.behaviors });
      const levels = [...(r.levels ?? [])].map(id => canvas.scene.levels.get(id)?.name).filter(Boolean).join(", ");
      const option = (value, label, on) => `<option value="${value}" ${on ? "selected" : ""}>${label}</option>`;
      return `<li data-id="${r.id}" class="${isRiskyRegion(r) ? "risky" : ""}"><span class="name">${esc(r.name)}<small>${esc(levels)}</small></span>
        <select aria-label="${esc(r.name)}">${option("", `Automatic (${guess ? "avoid" : "walk through"})`, typeof flag !== "boolean" && flag !== "harm")}
          ${option("true", "Avoid", flag === true)}${option("harm", "Harmful: it depends on the attitude", flag === "harm")}${option("false", "Walk through", flag === false)}</select></li>`;
    }).join("");
    div.innerHTML = `<p class="note">Scene: <b>${esc(canvas.scene?.name ?? "")}</b>. Teleports, floor changes and scripts that only run on entering are avoided by themselves. It counts on the floors where the region exists. Mark lava, fire and the like as harmful: each attitude decides whether it walks in. Areas made by spells are not listed: they are recognized by themselves.</p>
      <ul class="steps regions">${rows || `<li class="empty">No regions on this scene.</li>`}</ul>`;
    return div;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    for (const li of this.element.querySelectorAll("[data-id]")) {
      li.querySelector("select").addEventListener("change", async ev => {
        const region = canvas.scene.regions.get(li.dataset.id);
        if (ev.target.value === "") await region.unsetFlag(MODULE_ID, "avoid");
        else await region.setFlag(MODULE_ID, "avoid", ev.target.value === "harm" ? "harm" : ev.target.value === "true");
        this.render();
      });
    }
  }
}
