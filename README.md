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

If no strategy reaches anybody, it uses another attack of the sheet that does (never one that runs out), or Dashes.

## Action tags
Every action, feature and spell gets a tag by itself, read from what its activity does:
- **Attack** deals damage: weapons, breaths, Fireball.
- **Control** hinders enemies without dealing damage: Bane, Hold Person, Slow.
- **Utility** heals, protects or helps its own side: Healing Word, Shield of Faith, Bless.

A new feature with no activity, or with a use that only posts to chat, has no tag. Give it damage, a save or an effect and the
tag appears; change the activity and the tag follows. One creature can have any mix of the three.

Small icons on the NPC sheet show the tags. Click one, or use *⋮ › Autopilot tags* on the item, to choose another tag, who it
is for, or **Not used**. Your choice goes with the item wherever it is copied; **Automatic** goes back to reading the activity.

- **Any attack**, in a strategy, picks the strongest Attack action that can be used at that moment.
- An attack that costs a bonus action comes on top of the turn, never in place of the action.
- Control is not wasted on a creature that is immune, already helpless, or of a kind the spell can't affect.
- **Special attack** picks only among those that run out or have no attack roll: breaths, spells with slots, homebrew saves.
- Control and Utility are used by creatures whose attitude says so, like Controller, Healer and Support.
- **Suggest** also picks the attitude of a creature that is still Simple: Versatile when it has Control and attacks, Controller when
  it has only Control, Healer when it only heals others. Creatures with nothing but attacks stay Simple.
- What comes after something else (the poison of a bite, the damage at the end of a turn) has no tag.
- Uses, recharges, spell slots and concentration are respected.
- Areas are placed on the map by themselves where they catch the most enemies, and never on an ally.

## Attitudes
| Attitude | What it does |
|---|---|
| Simple | Attacks the nearest enemy it can reach |
| Focused | The first name on the token's target list it can reach, then anybody else |
| Hunter | Only the first name on the list, and finishes it when it falls |
| Executioner | Follows the list and finishes whoever falls |
| Opportunist | The enemy with the fewest hit points; never provokes opportunity attacks |
| Skirmisher | Like Opportunist, and steps back after attacking |
| Coward | The nearest; at half its HP or less it Disengages and runs away |
| Vengeful | Whoever hit it last |
| Survivor | Whoever hit it last; runs away at half its HP or less |
| Bodyguard | Stays within 10 ft of an ally and attacks whoever is next to it |
| Mage hunter | Whoever is concentrating, then whoever cast a spell last |
| Pack hunter | An enemy that already has one of its allies beside it |
| Bully | An enemy that is prone, grappled, restrained or worse |
| Tank buster | The enemy with the highest AC |
| Berserker | Follows the list; at half its HP or less, attacks whoever is nearest, friend or foe |
| Sentry | Only fights within 30 ft of its post, then goes back to it |
| Territorial | Chases up to 60 ft from its post, then gives up and goes back |
| Zombie | The first enemy it meets, and no other until that one falls |
| Random | A different enemy every round, at random |
| Healer | Heals allies at half HP or less with its healing actions, attacks from afar and keeps its distance |
| Support | Uses its other Utility actions on allies who lack them, then heals or attacks |
| Controller | Uses its Control actions on enemies who don't have them yet, then attacks |
| Versatile | Alternates: Control one round, attacks the next. Heals allies at half HP or less first |

Every number can be changed in the library, and the same options make new attitudes. The post is where the creature stood
when the combat began. A Bodyguard protects the nearest ally unless you choose one on its token.

### Harmful ground
Areas of spells that hurt or hold (Spike Growth, Wall of Fire, Cloud of Daggers, Web…) are recognized by themselves. Each attitude
has its own way with them, and you can change it in the library:
- **Walks through it:** Hunter, Executioner, Vengeful, Bodyguard, Berserker, Zombie, Random.
- **Goes around it**, even if it takes a Dash, and crosses only when there is no other way and it would survive: Simple, Focused,
  Mage hunter, Pack hunter, Bully, Tank buster, Territorial, Versatile.
- **Never walks into it**, and shoots or waits instead: Opportunist, Skirmisher, Coward, Survivor, Sentry, Healer, Support,
  Controller.

A creature immune to the damage walks through, a flyer passes over what is on the floor, and one that is caught inside leaves
first. Mark lava and the like as **Harmful** in the settings, under **Regions NPCs avoid**.

The robot button on the token HUD gives one or more tokens an attitude, a target list and an ally to protect.

## Library
**Autopilot library**, in the Actors tab:
- **Presets** use roles (Melee 1, Ranged 1…) in place of attacks, so many creatures can share one.
- **Set up from Multiattack…** prepares many creatures at once.
- Edit the attitudes or make new ones.
- Export and import everything as a file.

## Rules it follows
- Walls, creatures in the way, its own size, difficult terrain and the movement already spent.
- Opportunity attacks and the other reactions Gambit's Premades asks about hold it until they are answered.
- A shooter with an enemy next to it switches to melee; without a melee attack it Disengages as a bonus action if it can, or
  walks out and takes the opportunity attack.
- Its speed as it is at that moment: Slow, Ray of Frost, exhaustion, Haste. Losing speed on the way stops it.
- **Slow:** a single attack, and an action or a bonus action.
- **Confusion:** follows the d10 that Gambit's Premades rolls, or rolls its own when the spell has no automation: walks at
  random, does nothing, attacks whoever is in reach (allies too) or acts normally.
- **Levitate:** acts from where it is. **Silenced:** no spells with verbal components.
- Under Command, Compulsion and the like it gives the turn back.
- It stands up when prone, stays put when grappled, and gives the turn back when frightened, charmed or hidden by the GM.
- With nobody in sight it heads for the fight, as if it heard it: it walks, looks again, attacks if it can, and Dashes if not.
  Creatures that guard a post stay there.
- With only hidden enemies left it spends its action looking for one: Perception against Stealth with advantage.
- It keeps out of teleports, floor changes and regions with a script that only runs on entering. Review them in the
  settings, under **Regions NPCs avoid**.

## Settings
- **Movement:** step by step, or direct.
- **Hand over after a reaction:** waits for you when somebody uses a reaction against the creature. Off by default.
- **Follow with the camera:** your screen only.

## Limits
- It moves on square grids only. On hex and gridless scenes it attacks from where it stands.
- One floor at a time: it doesn't change floors or open doors.
- The automatic tag can miss: spells whose effect is only written in the description may get none. It doesn't summon, teleport, or take legendary and lair actions.

## Installation
Foundry › Add-on Modules › Install Module, with this manifest:

`https://github.com/Yagoks/theia-autopilot/releases/latest/download/module.json`

Requires [Midi-QOL](https://foundryvtt.com/packages/midi-qol). Opportunity attacks need
[Gambit's Premades](https://foundryvtt.com/packages/gambits-premades).
