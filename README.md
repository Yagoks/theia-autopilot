# NPC Autopilot

Plays the turns of simple NPCs for the GM (Foundry VTT v14, dnd5e 6, Midi-QOL). You build the creature's turn once; on its
turn it moves, attacks, waits for the players' reactions and passes on. It follows fixed rules: nothing is sent anywhere.

Only NPCs can be automated. Creatures owned or summoned by a player never are.

## On the creature's turn
A card only the GM sees shows what the creature is about to do:
- **Play this turn** plays this one and asks again next time.
- **Keep on auto** plays this and its next turns until the combat ends, with a 3-second countdown.
- **I'll play it** leaves it to you.

While it plays, **Take over** stops it at once. Change its target on the card, or by targeting a token on the map.

## On the creature's sheet
*⋮ › Autopilot* opens its window.
- **Strategies** are tried from top to bottom; the first one that can make all its attacks is used. Each is a sequence of
  attacks, **Move** (only as far as the next attack needs) and **Step back** (away from enemies with what is left).
- **Suggest from Multiattack** reads the sheet and fills them in.
- **Never automate this creature** keeps it out for good.

If no strategy reaches anybody, it uses another attack of the sheet that does, or Dashes.

## Attitudes
| Attitude | Goes for |
|---|---|
| Simple | The nearest enemy it can reach |
| Focused | The first name on the token's target list it can reach, then anybody else |
| Hunter | Only the first name on the list, and finishes it when it falls |
| Opportunist | The enemy with the fewest hit points it can reach; never provokes opportunity attacks |
| Coward | The nearest; once hurt and at 10 HP or less, it Disengages and runs away |
| Vengeful | Whoever hit it last |

The robot button on the token HUD gives one or more tokens an attitude and a target list of their own.

## Library
**Autopilot library**, in the Actors tab:
- **Presets** use roles (Melee 1, Ranged 1…) in place of attacks, so many creatures can share one.
- **Set up from Multiattack…** prepares many creatures at once.
- Edit the attitudes or make new ones.
- Export and import everything as a file.

## Rules it follows
- Walls, creatures in the way, its own size, difficult terrain and the movement already spent.
- Opportunity attacks (Gambit's Premades) stop its movement until they are answered.
- A shooter with an enemy next to it switches to melee; without a melee attack it Disengages as a bonus action if it can, or
  walks out and takes the opportunity attack.
- It stands up when prone, stays put when grappled, and gives the turn back when frightened, charmed or hidden by the GM.
- With no enemy in sight it spends its action looking for a hidden one: Perception against Stealth with advantage.
- It keeps out of teleports, floor changes and regions with a script that only runs on entering. Review them in the
  settings, under **Regions NPCs avoid**.

## Settings
- **Movement:** step by step, or direct.
- **Hand over after a reaction:** waits for you when somebody uses a reaction against the creature. Off by default.
- **Follow with the camera:** your screen only.

## Limits
- It moves on square grids only. On hex and gridless scenes it attacks from where it stands.
- One floor at a time: it doesn't change floors or open doors.
- It doesn't cast spells, use recharge abilities, or take legendary and lair actions.

## Installation
Foundry › Add-on Modules › Install Module, with this manifest:

`https://github.com/Yagoks/theia-autopilot/releases/latest/download/module.json`

Requires [Midi-QOL](https://foundryvtt.com/packages/midi-qol). Opportunity attacks need
[Gambit's Premades](https://foundryvtt.com/packages/gambits-premades).
