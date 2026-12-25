// NPC Autopilot — the GM-only card on the creature's turn, and the bar while it plays. It never posts to chat.

import { MODULE_ID, cannotAct, isEnemy, targetsFor } from "./data.js";
import { turnAge } from "./conditions.js";
import { TurnRun } from "./engine.js";
import { TargetList } from "./target-list.js";

const esc = s => foundry.utils.escapeHTML(String(s));
const COUNTDOWN = 3;

const isAuto = combatant => !!combatant.getFlag(MODULE_ID, "auto");

export class TurnCard extends foundry.applications.api.ApplicationV2 {
  static current = null;
  /** Grows with every turn change, so a card that took long to open knows it is late. */
  static #turn = 0;

  static DEFAULT_OPTIONS = {
    id: "theia-autopilot-turn",
    classes: ["theia-autopilot", "theia-autopilot-turn"],
    window: { title: "Autopilot", icon: "fa-solid fa-robot" },
    position: { width: 340, height: "auto" },
    actions: {
      play() { return this.play(); },
      async keep() { await this.setAuto(true); return this.play(); },
      dismiss() { this.close(); },
      targets() { new TargetList([this.td]).render({ force: true }); },
      async autoOff() { this.#stopCountdown(); await this.setAuto(false); this.render(); },
      notNow() { this.close(); },
      takeOver() { this.run?.cancel(); this.#release(); this.status = "Stopping…"; this.render(); },
      skip() { this.run.fast = true; this.render(); },
      resume() { this.#release(); }
    }
  };

  constructor(combatant) {
    super({ position: { left: 120, top: 120 } });
    this.combatant = combatant;
    this.turn = `${combatant.combat?.round}.${combatant.combat?.turn}`;
    this.td = combatant.token;
    this.targetId = null;
    this.picked = false;
    this.run = null;
    this.status = null;
    this.result = null;
    this.paused = null;
    this.countdown = isAuto(combatant) ? COUNTDOWN : null;
  }

  static async open(combatant) {
    const closing = this.shut(), turn = this.#turn;
    await closing;
    if (turn !== this.#turn) return null;
    const card = this.current = new this(combatant);
    await card.render({ force: true });
    if (card.countdown !== null && this.current === card) card.#startCountdown();
    return card;
  }

  /** The turn changed or the combat ended: stop whatever is running. */
  static async shut() {
    this.#turn++;
    const card = this.current;
    this.current = null;
    card?.run?.cancel();
    if (card?.rendered) await card.close();
  }

  /** Foundry can put the turn back without telling anybody, so the card checks for itself. */
  get late() {
    const { combat } = this.combatant;
    return !combat?.started || combat.combatant !== this.combatant;
  }

  /** Is this the card of this very turn? */
  isFor(combatant) { return this.combatant === combatant && this.turn === `${combatant.combat?.round}.${combatant.combat?.turn}`; }

  setAuto(on) { return on ? this.combatant.setFlag(MODULE_ID, "auto", true) : this.combatant.unsetFlag(MODULE_ID, "auto"); }

  #startCountdown() {
    this.timer = setInterval(() => {
      if (!this.rendered || this.run || this.late) return this.#stopCountdown();
      this.countdown--;
      if (this.countdown > 0) return this.render();
      this.#stopCountdown();
      this.play();
    }, 1000);
  }

  #stopCountdown() {
    clearInterval(this.timer);
    this.timer = null;
    this.countdown = null;
  }

  #release() {
    const resume = this.paused?.resume;
    this.paused = null;
    resume?.();
  }

  /* -------------------------------------------- */

  async _renderHTML() {
    const div = document.createElement("div");
    const head = `<header><img src="${esc(this.td.texture.src)}" alt=""><h3>${esc(this.td.name)}</h3></header>`;
    div.innerHTML = head + (this.run ? this.#bar() : this.#offer());
    return div;
  }

  #bar() {
    const { run } = this;
    const log = run.log.map(l =>
      `<li class="${(l.result ?? "").replace(/ /g, "-")}">${esc(l.name)}${l.target ? ` → ${esc(l.target)}` : ""}${l.result ? `: <b>${l.result}</b>` : ""}</li>`).join("");
    const auto = isAuto(this.combatant) ? `<button type="button" data-action="autoOff">Turn off auto</button>` : "";
    let buttons;
    if (this.result) buttons = `<button type="button" data-action="dismiss">Close</button>${auto}`;
    else if (this.paused) {
      buttons = `<button type="button" data-action="resume"><i class="fa-solid fa-play"></i> Resume</button>
        <button type="button" data-action="takeOver"><i class="fa-solid fa-hand"></i> I'll finish it</button>`;
    } else {
      buttons = `<button type="button" data-action="takeOver" ${run.cancelled ? "disabled" : ""}><i class="fa-solid fa-hand"></i> Take over</button>
        <button type="button" data-action="skip" ${run.fast ? "disabled" : ""}><i class="fa-solid fa-forward"></i> Skip pauses</button>`;
    }
    const left = this.paused ? `<p class="note">Movement left: ${Math.round(run.budget)} ${esc(canvas.scene.grid.units)}</p>` : "";
    return `<p class="${this.paused ? "warn" : "status"}">${esc(this.paused?.text ?? this.status ?? "Working…")}</p>${left}<ul class="log">${log}</ul>
      <div class="buttons">${buttons}</div>`;
  }

  #offer() {
    const problem = cannotAct(this.td);
    let plan = null, targets = [];
    if (!problem) {
      const run = new TurnRun(this.td);
      targets = targetsFor(this.td, null, run.scope);
      if (this.picked) run.picked = this.td.parent.tokens.get(this.targetId) ?? null;
      plan = run.decide();
      if (!this.picked) this.targetId = plan.target?.id ?? targets[0]?.token.id ?? null;
      if (plan.target && !targets.some(t => t.token === plan.target)) targets = [{ token: plan.target }, ...targets];
    }
    const options = targets.map(({ token, distance }) => `<option value="${token.id}" ${token.id === this.targetId ? "selected" : ""}>${esc(token.name)}${
      distance === undefined ? "" : ` (${Math.round(distance)} ${esc(canvas.scene.grid.units)})`}</option>`).join("");
    const able = plan && plan.kind !== "none";
    const body = problem ? `<p class="warn">You play this one: ${esc(problem)}.</p>`
      : `${options ? `<label class="row">Target <select name="target">${options}</select>
          <button type="button" class="icon fa-solid fa-list-ol" data-action="targets" data-tooltip="Attitude and target list of this token" aria-label="Target list"></button></label>` : ""}
        <p class="${able ? "status" : "warn"}">${esc(plan.text)}</p>${plan.note ? `<p class="note">${esc(plan.note)}</p>` : ""}`;
    const buttons = this.countdown !== null && able
      ? `<button type="button" data-action="play"><i class="fa-solid fa-play"></i> Playing in ${this.countdown}…</button>
         <button type="button" data-action="notNow">Not this turn</button><button type="button" data-action="autoOff">Turn off auto</button>`
      : `<button type="button" data-action="play" ${able ? "" : "disabled"}><i class="fa-solid fa-play"></i> Play this turn</button>
         <button type="button" data-action="keep" ${able ? "" : "disabled"} data-tooltip="Plays this and its next turns by itself until the combat ends">Keep on auto</button>
         <button type="button" data-action="dismiss">I'll play it</button>`;
    // Nothing it can do by itself: an automatic turn waits for the GM instead.
    if (!able && this.countdown !== null) this.#stopCountdown();
    return `${body}<div class="buttons">${buttons}</div>`;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _onRender() {
    this.element.querySelector("[name=target]")?.addEventListener("change", ev => this.pick(ev.target.value));
  }

  /** The GM chose a target, on the card or by targeting a token on the map. */
  pick(id) {
    const token = this.td.parent.tokens.get(id);
    if (this.run || !token || !isEnemy(this.td, token, { downed: true, anyone: true })) return;
    this.targetId = id;
    this.picked = true;
    if (this.rendered) this.render();
  }

  /** Closing the window by its X must also stop the run. */
  _onClose(options) {
    super._onClose(options);
    this.#stopCountdown();
    if (!this.result) this.run?.cancel();
    this.#release();
    if (TurnCard.current === this) TurnCard.current = null;
  }

  /** Distances are only right once every token has finished its movement animation. */
  async update() {
    await Promise.all(canvas.tokens.placeables.map(t => t.movementAnimationPromise));
    if (this.rendered && !this.run) this.render();
  }

  /* -------------------------------------------- */

  async play() {
    if (this.run) return;
    this.#stopCountdown();
    if (this.late) return void ui.notifications.warn(`It is not ${this.td.name}'s turn.`);
    const show = () => { if (this.rendered) this.render(); };
    this.run = new TurnRun(this.td, {
      target: this.picked ? this.td.parent.tokens.get(this.targetId) : null,
      onStatus: s => { if (!this.run.cancelled) this.status = s; show(); },
      onReaction: who => new Promise(resume => {
        this.paused = { text: `${who} used a reaction. The turn is yours: resume it when you want.`, resume };
        show();
      })
    });
    try {
      this.result = await this.run.play();
    } catch (err) {
      console.error("theia-autopilot |", err);
      this.result = { ok: false, reason: "an attack failed (see the console)" };
    }
    const { ok, reason } = this.result;
    const fell = !ok && !this.run.cancelled && (this.td.actor?.system.attributes?.hp?.value ?? 1) <= 0;
    this.status = ok ? "Done." : `Stopped: ${reason}.`;
    show();
    if (ok || fell) await this.#endTurn(fell);
    else if (!this.run.cancelled) ui.notifications.warn(`Autopilot stopped for ${this.td.name}: ${reason}.`);
    return this.result;
  }

  /** Pass the turn, unless somebody already did or the GM stepped in during the last pause. */
  async #endTurn(fell) {
    // A turn passed in its first moments can come back: Foundry is still saving the one before.
    await new Promise(r => setTimeout(r, Math.max(this.run.fast ? 200 : 1000, 1800 - turnAge())));
    const { combat } = this.combatant;
    if (this.run.cancelled || TurnCard.current !== this || !combat?.started || combat.combatant !== this.combatant) return;
    if (fell) ui.notifications.info(`${this.td.name} fell during its own turn: passed to the next one.`);
    const first = combat.round === 1 && combat.turn === 0;
    await combat.nextTurn();
    // The start of the combat can still be on its way to the server, and undo this.
    for (let i = 0; first && i < 12; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (!combat.started || combat.round !== 1) return;
      if (combat.combatant === this.combatant) return void await combat.nextTurn();
    }
  }
}
