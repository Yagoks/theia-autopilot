// NPC Autopilot — the list of strategies, shared by the creature's window and the preset editor.

import { MOVES } from "./library.js";

const esc = s => foundry.utils.escapeHTML(String(s));

/** Reorder an array by dragging the grip of its rows up or down. */
export function dragSort(list, array, done) {
  const rows = [...(list?.querySelectorAll(":scope > [data-index]") ?? [])];
  for (const row of rows) {
    const grip = row.querySelector(".fa-grip-vertical");
    grip?.addEventListener("pointerdown", down => {
      if (down.button !== 0) return;
      down.preventDefault();
      down.stopPropagation();
      grip.setPointerCapture(down.pointerId);
      const from = rows.indexOf(row);
      let to = from;
      row.classList.add("dragging");
      const move = ev => {
        const over = rows.findIndex(r => ev.clientY < r.getBoundingClientRect().bottom);
        to = over < 0 ? rows.length - 1 : over;
        rows.forEach((r, i) => {
          r.classList.toggle("drop-before", i === to && to < from);
          r.classList.toggle("drop-after", i === to && to > from);
        });
      };
      const end = ev => {
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", end);
        grip.removeEventListener("pointercancel", end);
        if (ev.type === "pointerup" && to !== from) array.splice(to, 0, ...array.splice(from, 1));
        done();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", end);
      grip.addEventListener("pointercancel", end);
    });
  }
}

/**
 * @param {object[]} strategies   edited in place
 * @param {{value: string, label: string, step: object}[]} attacks   what an attack step can be
 * @param {(step: object) => string} valueOf
 * @param {number|null} limit     attacks its Multiattack allows
 */
export function strategiesHTML(strategies, attacks, valueOf, limit = null) {
  const row = (step, i) => {
    const other = step.type in MOVES, value = other ? step.type : valueOf(step);
    const missing = !other && !attacks.some(a => a.value === value);
    const options = attacks.map(a => `<option value="${esc(a.value)}" ${a.value === value ? "selected" : ""}>${esc(a.label)}</option>`).join("");
    return `<li data-index="${i}"><i class="fa-solid fa-grip-vertical"></i><span class="n">${i + 1}</span>
      <select name="step" aria-label="Step ${i + 1}">${missing ? `<option value="" selected>Missing attack</option>` : ""}${Object.entries(MOVES).map(([k, label]) => `<option value="${k}" ${k === value ? "selected" : ""}>${label}</option>`).join("")}${options}</select>
      <button type="button" class="icon fa-solid fa-trash" data-edit="remove" aria-label="Remove step"></button></li>`;
  };
  const boxes = strategies.map((s, i) => {
    const over = limit && s.steps.filter(x => x.type === "attack").length > limit;
    return `<fieldset data-strategy="${i}">
      <div class="row"><span class="n">${i + 1}.</span><input type="text" name="strategy-name" value="${esc(s.name)}" placeholder="Strategy name (optional)">
        <button type="button" class="icon fa-solid fa-arrow-up" data-edit="raise" ${i ? "" : "disabled"} data-tooltip="Higher priority" aria-label="Higher priority"></button>
        <button type="button" class="icon fa-solid fa-trash" data-edit="removeStrategy" ${strategies.length > 1 ? "" : "disabled"} aria-label="Remove strategy"></button></div>
      <ol class="steps">${s.steps.map(row).join("") || `<li class="empty">No steps yet.</li>`}</ol>
      <div class="buttons">
        <button type="button" data-edit="add"><i class="fa-solid fa-plus"></i> Add attack</button>
        <button type="button" data-edit="addMove"><i class="fa-solid fa-person-running"></i> Add move</button>
        <button type="button" data-edit="addRetreat"><i class="fa-solid fa-person-walking-arrow-loop-left"></i> Add step back</button>
      </div>
      ${over ? `<p class="warn"><i class="fa-solid fa-triangle-exclamation"></i> More attacks than its Multiattack (${limit}).</p>` : ""}
    </fieldset>`;
  }).join("");
  return `<p class="note">Tried from top to bottom: the first one that can make all its attacks is used. Move walks only as far as the next attack needs. Without a Move, the creature attacks from where it stands. Step back uses the movement left to get away from enemies without provoking opportunity attacks.</p>
    ${boxes}<button type="button" data-edit="addStrategy"><i class="fa-solid fa-plus"></i> Add strategy</button>`;
}

export const newStrategy = () => ({ name: "", steps: [{ type: "move" }] });

export function bindStrategies(root, strategies, attacks, done) {
  const stepFor = value => (value in MOVES ? { type: value } : { type: "attack", ...attacks.find(a => a.value === value)?.step });
  for (const button of root.querySelectorAll("[data-edit]")) {
    button.addEventListener("click", () => {
      const s = Number(button.closest("[data-strategy]")?.dataset.strategy);
      const i = Number(button.closest("[data-index]")?.dataset.index);
      const steps = strategies[s]?.steps;
      switch (button.dataset.edit) {
        case "add": steps.push(stepFor(attacks[0].value)); break;
        case "addMove": steps.push({ type: "move" }); break;
        case "addRetreat": steps.push({ type: "retreat" }); break;
        case "remove": steps.splice(i, 1); break;
        case "addStrategy": strategies.push(newStrategy()); break;
        case "removeStrategy": strategies.splice(s, 1); break;
        case "raise": strategies.splice(s - 1, 0, ...strategies.splice(s, 1)); break;
      }
      done();
    });
  }
  for (const box of root.querySelectorAll("[data-strategy]")) {
    const strategy = strategies[Number(box.dataset.strategy)];
    box.querySelector("[name=strategy-name]").addEventListener("change", ev => { strategy.name = ev.target.value.trim(); });
    for (const li of box.querySelectorAll("[data-index]")) {
      li.querySelector("select").addEventListener("change", ev => {
        if (ev.target.value) strategy.steps[Number(li.dataset.index)] = stepFor(ev.target.value);
        done();
      });
    }
    dragSort(box.querySelector(".steps"), strategy.steps, done);
  }
}
