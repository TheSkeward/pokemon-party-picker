# Pokemon Party Picker

A static web app for planning playthrough teams from the Pokemon you
currently have available, for Pokemon Reborn, Pokemon HeartGold and
SoulSilver (HGSS), and Pokemon Black 2 and White 2 (B2W2).

The app uses Smogon usage data of the game's generation (Gen 7 for Reborn,
Gen 4 for HGSS, Gen 5 for B2W2) as a prior for which forms, sets, and teammates are
worth considering, then checks those ideas against the game's progression:
level caps, TMs and HMs, tutors, move relearner, daycare, evolution access,
held items, legal moves, coverage, and defensive fit.

Live site:

https://theskeward.github.io/pokemon-party-picker/

## Features

- Paste an owned Pokemon pool and get a recommended team.
- Lock a Pokemon into the team by suffixing it with `!` (`Gengar!`);
  the optimizer fills the remaining slots around it.
- Set how many party slots the team may fill (Team slots, next to
  Optimize) when an egg or anything else rides along; the setting is part
  of the saved progression.
- Plan a monotype run by naming its type (Monotype, next to Team slots).
  The team is fielded only from Pokemon that have the type or evolve into
  it: a Charmander belongs to a Flying run for the Charizard it becomes. A
  Pokemon is never evolved out of the type (Eevee stays Eevee in a Normal
  run), and a line aims only at forms that have it (Eevee becomes Flareon
  in a Fire run). Mega Evolution is not evolution: a Mega is fielded only
  when it and the Pokemon that Mega Evolves both have the type, so Mega
  Charizard X belongs to a Fire run and to neither a Flying nor a Dragon
  one. The rest of the pool stays as donors, and the result names them.
  The setting is part of the saved progression. In Singles a monotype run
  takes its usage data from Smogon's Gen 7 Monotype teams of its type
  before the Singles data: the Pokemon those teams ran most rank highest,
  and their sets are the ones built. A Pokemon they did not run falls back
  to the Singles data, and one the Monotype format bans keeps its Singles
  standing. Doubles has no Monotype ladder and keeps its own data.
- Keep a Pokemon by suffixing it with `*` (`Larvesta*`): the bench marks
  it as one you mean to hold onto, so it never reads as a cut. Scoring
  ignores the mark.
- Field a Pokemon as exactly the species named by suffixing it with `=`
  (`Meowth=`): it is built, scored and planned as that species and never
  as an evolution, so an ability its evolution loses stays (`Meowth=
  (Pickup)`). The card names the evolution not assumed.
- Record the level a Pokemon arrived at with `@` (`Munna@14`). A traded or
  late-caught Pokemon knows only the four most recent level-up moves at that
  level, so its level 1 moves count only if that window still reaches them;
  otherwise they wait for the Move Relearner or a re-bred hatchling. A bare
  `@` (`Munna@`) means it arrived too late to have them at all. Everything
  it learns at level 2 or above is reachable by candying down. The mark
  names the form it arrived as: one that arrived already evolved
  (`Musharna@`) was never its earlier forms, so it is offered nothing that
  only they learn by level.
- Lock moves into a Pokemon's set with braces (`Meowstic {Thunder Wave /
  Psychic}`): they are that Pokemon's own canonical moves, seated first in
  every set the optimizer builds for it and scored as such. Fewer than four
  leaves the rest to the recommendation; a lock the game cannot teach yet
  waits, and the readiness line says when it arrives. A lock learned only
  before evolving (`Gastrodon {Recover}`) is taken as already held: it
  seats at no cost and the card names the hold.
- Mark a move the Pokemon already knows with a plus inside the braces
  (`Riolu {+Bullet Punch}`), as when a wild or gift Pokemon arrives with an
  egg move before the daycare opens. The move is available now at no cost
  on the Pokemon and everything it evolves into, whatever its routes, even
  one its learnset lacks; the readiness line calls it already known. It is
  not a lock: the optimizer seats it only on its merits. One pair of braces
  can carry both (`Riolu {Crunch / +Bullet Punch}`), and a move written both
  ways (`{Bullet Punch / +Bullet Punch}`) is known and locked.
- The pool is written back alphabetized after each optimize: plain entries
  share comma-joined lines, and an entry with an ability or a braced move
  stands on its own line.
- The donor box is your whole box: everything you add to the pool lands
  there and stays when you remove it from the pool. Donors supply egg moves,
  Sketch partners, and move transfers; only the pool is fielded.
- Track each game's progression locally in your browser. Mega Evolution
  follows the game's Mega ring: in Reborn the Mega-Z Ring quest opens after
  Titania, so Megas appear only from badge 15, with the evolution-access
  checkbox overriding the schedule either way.
- Inspect legal current moves, recommended sets, breeding chains, item picks,
  coverage, defensive profile, confidence, and level-cap investment.
- Look up observed set details for a Pokemon or evolutionary line.
- Browse the underlying usage data (Usage Data), a table each for Pokemon,
  moves and items. The move table shows how often each move is run by the
  Pokemon that can learn it, each learner counted equally, beside the TM or
  tutor that teaches it and the badge it opens after. The item table shows
  how often each item is held, each Pokemon counted equally, and how many
  Pokemon hold it above any other, beside the game's supply of it: each
  copy by the badge it turns up after, then the source that restocks it.

## Games

The usage-data families in the top tabs (singles and doubles for Gen 4,
Gen 5, Gen 7, and Gen 9 National Dex) come from the data pipeline, and each
activates the game whose prior it is: HGSS for Gen 4, B2W2 for Gen 5,
Reborn for Gen 7, Rejuvenation for Gen 9. The tabs run in generation
order, each game's families together. A game is a descriptor in
`src/games/` naming its dex generation, usage families, progression
schedule, machines and tutors, item content, evolution rules, and the
mechanics it has (Reborn's Common Candy level-downs and Hidden Power Type
Changer, for instance); its curated data lives in `src/reborn/`,
`src/rejuv/`, `src/hgss/`, or `src/b2w2/`. Legal moves come from the
game's own data: Reborn's and Rejuvenation's from their mons.dat (the
Rejuvenation extracts and their map onto the Gen 9 dex are committed under
`scripts/rejuv/`), a mainline game's from `@pkmn/dex` with the game's
level-up lists taken from Bulbapedia where its generation's games differ.

Held items are timed by supply. A source that restocks an item makes it
unlimited from its badge: a shop or prize counter, a wild Pokemon that
holds it, Pickup, regrowth, or a gift that repeats. Before that its copies
are counted: each one-per-save copy, and what the mining rocks reached so
far yield on average, since a rock is dug once. Six copies equip a team
and count as unlimited; so does one Z-Crystal, which stays in the Bag when
it is given to hold. An item a battle uses up (a Berry, a Gem, Focus Sash)
counts only from a restocking source, since one copy is one battle's
worth. The held-item list can be set to the counts expected at the current
badge in one step. Reborn's sources are typed this way; the other games
record a first source and shop stock until they are audited the same way.

Reborn's evolution items are spent from the held-item list, with no box to
tick. A stone, the Link Stone or a Metal Coat on the list pays for one
evolution a copy, six or more for any number, and an item not on the list
pays for none; the reason names the item's sources. Setting the list to
the expected counts therefore plans with what the game has handed out by
the current badge. The other games keep a box per stone and one for the
rest until their sources are audited.

The usage prior is per generation, not per game: competitive play describes
a mainline game well enough that only Reborn, whose mechanics stray far from
it, carries a calibration corpus (see `SCORING.md`). Rejuvenation's prior
is National Dex play, which fields every species with Megas and Z-Moves as
the game does; what has no Gen 9 identity (its Aevian and Rift forms, its
own species and moves, the Crests) stays outside the planner.

The tool wears the active game's palette: its descriptor supplies the
shell, text, state, and accent colors and whether they are a dark or light
scheme, all drawn from the game's own UI (Reborn's dark menus and relic
gems; HGSS's cream-and-white screens; B2W2's black screens and Bag
blues). Only the fills for actions, focus,
progress, and highlights hold across games. Every text color clears WCAG AA
on the game's surfaces, pinned by test.

## Running Locally

```bash
npm install
npm run dev
```

The dev server runs at:

```text
http://localhost:5173/
```

Production build:

```bash
npm run build
npm run preview
```

## Useful Commands

```bash
npm test                       # fast mechanical/correctness tests
npm run validate:calibration   # badge-bucket scorer calibration
npm run e2e                    # browser-level smoke tests
npm run build:site             # manifest + Vite build + copied static data
npm run refresh:data           # regenerate checked-in Smogon/Reborn-derived data
```

Changes to the scoring engine, its mechanical/data inputs, its generators, the
calibration harness, or dependencies trigger the scoring-calibration CI
workflow. Such changes must pass both `npm test` and
`npm run validate:calibration`; UI-only and documentation-only changes do not
pay for the expensive calibration run.

The app is fully static. Runtime data is checked in under `site-data/data/`,
and generated JS modules are checked in under `src/generated/`, so ordinary
builds do not need network access.

## Project Layout

```text
index.html / src/main.js      Main app
pool.html  / src/pool-app.js   Team Builder-only page
src/app/                       App shell and page wiring
src/views/                     Shared render views
src/teamBuilder/               Pool parsing, scoring, search, analysis, UI
src/playthrough/               Progression state, move legality, evolution, breeding
src/games/                     Game registry and descriptors (Reborn, HGSS, B2W2)
src/reborn/, src/hgss/, src/b2w2/  Each game's curated data
src/resolver/                  Input-name and representative resolution
src/setDetails/                Precomputed set-detail loading
src/generated/                 Checked-in generated modules
site-data/data/                Checked-in runtime JSON
scripts/                       Data generation scripts
test/                          Fast correctness, E2E, and badge-anchor calibration
```

The scoring model and its change policy are documented in `SCORING.md`.
Read that before changing optimizer behavior or scoring constants.

## Data And Cache Notes

- If generated data changes, run `npm run build:manifest` before committing.
  The manifest hashes runtime data and generated modules so browser caches can
  invalidate correctly.
- If optimizer output changes without a data-signature change, bump
  `RESULT_CACHE_VERSION` in `src/teamBuilder/team-optimizer.js`.
- `npm run refresh:data` may need network access because it downloads Smogon
  stats.

## Deploy

GitHub Actions builds and deploys the app to GitHub Pages from `main`.
Scheduled refreshes can update generated data and commit those results back to
the repository.

The deployment leaves out the raw monthly Smogon sources
(`site-data/data/sources`), which on their own exceed what a Pages artifact
may hold; the site's default "All available" mode reads only the indexes
built from them, and the deployed site offers no other period. A local
checkout serves single months. The exclusion is set by `DEPLOY_EXCLUDE_DATA`
in the deploy workflow and recorded in the manifest.
