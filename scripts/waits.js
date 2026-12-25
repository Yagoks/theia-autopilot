// NPC Autopilot — knows when somebody is still being asked something.
// Midi keeps its own list. Gambit's Premades doesn't: its questions and the rolls that follow are counted here.

const ASKS = ["queryDialog", "handleDialogPromises", "queryUser"];
let pending = 0;

/** Counts Gambit's questions from now on, without changing what they do. */
export function watchGambit() {
  const { gps } = game;
  if (!gps) return;
  for (const name of ASKS) {
    const original = gps[name];
    if (typeof original !== "function") continue;
    try {
      gps[name] = async function (...args) {
        pending++;
        try {
          return await original.apply(this, args);
        } finally {
          pending--;
        }
      };
    } catch (err) {
      console.warn(`theia-autopilot | could not follow Gambit's ${name}`, err);
    }
  }
}

export const isAsking = () => pending > 0 || !!globalThis.MidiQOL.playerWaits?.known?.().length;
