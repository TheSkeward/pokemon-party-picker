/**
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Array<string>} Canonical Pokémon names, one per recognized pool
 *     token, duplicates preserved.
 */
export function parsePoolTokens(query, pokemonIndex) {
  return extractPoolNames(query, pokemonIndex);
}

/**
 * Ability annotations: a pool line like "Froakie (Torrent)" or
 * "Froakie [Torrent]" declares the CAUGHT mon's actual ability, replacing the
 * competitive-primary assumption for that line. The optimizer validates the
 * text against the line's real ability options and silently ignores anything
 * that doesn't match, so ordinary parenthetical noise in pasted lists can't
 * corrupt scoring. A move lock ("{Thunder Wave}") beside it is not an
 * annotation.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Map<string, string>} Normalized pokemon name -> annotation text.
 */
export function parseAbilityAnnotations(query, pokemonIndex) {
  const annotations = new Map();
  for (const rawLine of String(query || '').split(/\n+/)) {
    for (const part of rawLine.split(',')) {
      const match =
        /^(.*?)\s*[([]\s*([A-Za-z][A-Za-z' -]{1,28})\s*[)\]]\s*$/.exec(
          stripMoveLock(part).trim(),
        );
      if (!match) continue;
      const name = findPokemonNameInText(match[1], pokemonIndex);
      if (!name) continue;
      annotations.set(normalizeName(name), match[2].trim());
    }
  }
  return annotations;
}

/**
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {{totalCount: number, uniqueCount: number, duplicateCount: number}}
 */
export function getPoolStats(query, pokemonIndex) {
  const tokens = parsePoolTokens(query, pokemonIndex);
  const unique = new Set(tokens.map(normalizeName).filter(Boolean));

  return {
    totalCount: tokens.length,
    uniqueCount: unique.size,
    duplicateCount: Math.max(0, tokens.length - unique.size),
  };
}

/**
 * Lock markers: a pool entry written as "Gothitelle!" (or "!Gothitelle") is
 * pinned into the team. The marker sits outside any ability annotation, so
 * "Gothitelle! (Shadow Tag)" carries both.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Set<string>} Normalized names of locked entries.
 */
export function parseLockedNames(query, pokemonIndex) {
  const locked = new Set();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.locked) locked.add(normalizeName(entry.canonical));
  }
  return locked;
}

/**
 * Keep markers: a pool entry written as "Larvesta*" (or "*Larvesta") is one
 * the owner means to hold onto whatever the bench says of it. The optimizer
 * ignores the mark; the bench shows it, so the entry is never read as a cut.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Set<string>} Normalized names of kept entries.
 */
export function parseKeptNames(query, pokemonIndex) {
  const kept = new Set();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.kept) kept.add(normalizeName(entry.canonical));
  }
  return kept;
}

/**
 * Exact marks: a pool entry written as "Meowth=" (or "=Meowth") is fielded
 * as exactly that species. The owner is not evolving it, so nothing the
 * tool builds, scores or plans for the entry assumes an evolution.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Set<string>} Normalized names of exact entries.
 */
export function parseExactNames(query, pokemonIndex) {
  const exact = new Set();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.exact) exact.add(normalizeName(entry.canonical));
  }
  return exact;
}

/**
 * Met levels: a pool entry written as "Munna@14" arrived at level 14, so it
 * never had the level-1 moves the game's starting window at 14 leaves out;
 * a bare "Munna@" arrived too late to have any of them. The mark names the
 * form it arrived as, so "Musharna@" was never a Munna (legal-moves.js,
 * receivedForm). First annotation of a name wins.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Map<string, (number|true)>} Normalized name -> level, or true
 *     for a bare mark.
 */
export function parseMetLevels(query, pokemonIndex) {
  const levels = new Map();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.metLevel != null) {
      levels.set(normalizeName(entry.canonical), entry.metLevel);
    }
  }
  return levels;
}

/**
 * Move locks: a pool entry written as "Meowstic {Thunder Wave / Psychic}"
 * fixes those moves in every set built for the line, in that order, as the
 * player's own canonical moves; fewer than four leaves the rest of the set
 * to the builder. Names are kept as written; input-groups.js resolves them
 * against the move catalog.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Map<string, !Array<string>>} Normalized name -> move names.
 */
export function parseLockedMoves(query, pokemonIndex) {
  const locks = new Map();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.moves.length) {
      locks.set(normalizeName(entry.canonical), entry.moves);
    }
  }
  return locks;
}

/**
 * Known moves: a move written with a leading plus inside the braces
 * ("Riolu {+Bullet Punch}") is one the Pokémon in hand already knows, as a
 * wild or gift Pokémon may arrive with an egg move long before the daycare.
 * It is usable now whatever its routes, and it is not a lock: the builder
 * seats it only on its merits. Names are kept as written, without the plus;
 * input-groups.js resolves them against the move catalog.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {Map<string, !Array<string>>} Normalized name -> move names.
 */
export function parseKnownMoves(query, pokemonIndex) {
  const known = new Map();
  for (const entry of poolEntries(query, pokemonIndex).values()) {
    if (entry.knownMoves.length) {
      known.set(normalizeName(entry.canonical), entry.knownMoves);
    }
  }
  return known;
}

/**
 * Rewrites the pool text in canonical form with one entry locked or
 * unlocked. Same output shape as normalizePoolText.
 * @param {string} query
 * @param {string} name Any spelling the pool resolver accepts.
 * @param {boolean} locked
 * @param {Array<Object>} pokemonIndex
 * @return {string}
 */
export function setPoolEntryLock(query, name, locked, pokemonIndex) {
  const entries = poolEntries(query, pokemonIndex);
  const canonical = findPokemonNameInText(name, pokemonIndex);
  const entry = canonical && entries.get(normalizeName(canonical));
  if (entry) entry.locked = locked;
  return formatPoolEntries(entries);
}

/**
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {string} Deduplicated canonical names, alphabetized, each keeping
 *     its lock, keep and exact markers, ability annotation, move locks and
 *     known moves. Plain entries share comma-joined lines; an entry with an
 *     ability or a braced move stands on its own line.
 *     Annotations must survive normalization: the widget normalizes the pool
 *     text before every optimize, so anything dropped here never reaches
 *     the optimizer.
 */
export function normalizePoolText(query, pokemonIndex) {
  return formatPoolEntries(poolEntries(query, pokemonIndex));
}

/**
 * @return {Map<string, {canonical: string, ability: ?string,
 *     locked: boolean, kept: boolean, exact: boolean,
 *     metLevel: ?(number|true), moves: !Array<string>,
 *     knownMoves: !Array<string>}>} Normalized name -> entry, deduplicated;
 *     a name locked, kept, marked exact or annotated on any of its
 *     occurrences keeps that fact, and its move locks and known moves
 *     accumulate in order.
 */
function poolEntries(query, pokemonIndex) {
  const annotations = parseAbilityAnnotations(query, pokemonIndex);
  const entries = new Map();
  for (const rawLine of String(query || '').split(/\n+/)) {
    const parts = rawLine.includes(',') ? rawLine.split(',') : [rawLine];
    for (const part of parts) {
      const name = extractNameFromPoolToken(part, pokemonIndex);
      if (!name) continue;
      const canonical = findPokemonNameInText(name, pokemonIndex);
      if (!canonical) continue;
      const key = normalizeName(canonical);
      const entry = entries.get(key) || {
        canonical,
        ability: annotations.get(key) || null,
        locked: false,
        kept: false,
        exact: false,
        metLevel: null,
        moves: [],
        knownMoves: [],
      };
      if (hasLockMarker(part)) entry.locked = true;
      if (hasKeepMarker(part)) entry.kept = true;
      if (hasExactMarker(part)) entry.exact = true;
      if (entry.metLevel == null) entry.metLevel = metLevelOf(part);
      for (const move of movesOf(part)) {
        if (!entry.moves.some((seen) => sameMove(seen, move))) {
          entry.moves.push(move);
        }
      }
      for (const move of movesOf(part, true)) {
        if (!entry.knownMoves.some((seen) => sameMove(seen, move))) {
          entry.knownMoves.push(move);
        }
      }
      entries.set(key, entry);
    }
  }
  return entries;
}

// "Munna@14": the level the mon arrived at, as the form named, which decides
// which of its level-1 moves it ever had and which earlier forms it never
// was (legal-moves.js, receivedForm). A bare "Munna@" says only that it
// arrived too late to have them. The mark sits after the name with nothing
// but markers behind it, so "Gengar @ Life Orb" from a pasted Showdown set
// is a plain entry.
const MET_MARK = /@\s*(\d{1,3})?(?=[\s!*=]*$)/;
// A met level's digits anywhere in a token, for name resolution: "Porygon@2"
// must not read as Porygon2.
const MET_DIGITS = /@\s*\d{1,3}(?!\d)/;
// "{Psychic / Thunder Wave}": the moves locked into the entry's set, slash-
// separated. Braces, because parentheses and brackets carry the ability
// annotation and the comma separates entries.
const MOVE_LOCK = /\{([^}]*)\}/g;
// "{+Bullet Punch}": a leading plus marks a move the Pokémon already knows
// rather than a lock, so one pair of braces can carry both.
const KNOWN_MOVE = /^\+\s*/;

function stripMoveLock(token) {
  return String(token || '').replace(MOVE_LOCK, ' ');
}

const sameMove = (a, b) => a.toLowerCase() === b.toLowerCase();

// The braced move names of a token, as written, deduplicated: the locks, or
// with `known` the moves marked as already known, without their plus.
function movesOf(token, known = false) {
  const names = [];
  for (const match of String(token || '').matchAll(MOVE_LOCK)) {
    for (const raw of match[1].split('/')) {
      const text = raw.trim();
      if (KNOWN_MOVE.test(text) !== known) continue;
      const name = text.replace(KNOWN_MOVE, '').replace(/\s+/g, ' ');
      if (name && !names.some((seen) => sameMove(seen, name))) {
        names.push(name);
      }
    }
  }
  return names;
}

// The token without its move lock or trailing ability annotation. The lock
// goes first: it may follow the annotation, and a move name must never read
// as a marker or a Pokémon name.
function stripAnnotation(token) {
  return stripMoveLock(token)
    .trim()
    .replace(/\s*[([][^)\]]*[)\]]\s*$/, '');
}

// The level for "@14", true for a bare "@", null when absent or out of range.
function metLevelOf(token) {
  const match = MET_MARK.exec(stripAnnotation(token));
  if (!match) return null;
  if (match[1] == null) return true;
  const level = Number(match[1]);
  return level >= 1 && level <= 100 ? level : null;
}

// The token without its trailing ability annotation or met mark, where the
// markers live.
function bareToken(token) {
  return stripAnnotation(token).replace(MET_MARK, ' ').trim();
}

// "Gengar!", "! Gengar", "Gengar!*": a bang among the leading or trailing
// marker characters.
function hasLockMarker(token) {
  const bare = bareToken(token);
  return /^[!*=]*!\s*\S/.test(bare) || /\S\s*![!*=]*$/.test(bare);
}

// "Larvesta*", "*Larvesta", "Larvesta!*": a star among the markers. The
// prefix form must touch the name, so a pasted "* Larvesta" bullet is a
// plain entry, not a keep.
function hasKeepMarker(token) {
  const bare = bareToken(token);
  return /^[!*=]*\*\S/.test(bare) || /\S\s*\*[!*=]*$/.test(bare);
}

// "Meowth=", "=Meowth", "Meowth=!": an equals sign among the markers. The
// prefix form must touch the name, as the keep marker's does.
function hasExactMarker(token) {
  const bare = bareToken(token);
  return /^[!*=]*=\S/.test(bare) || /\S\s*=[!*=]*$/.test(bare);
}

// The pool text written back: alphabetical, with each run of plain entries
// (a name and its markers) comma-joined on one line and every entry that
// carries an ability or a braced move on a line of its own, so a pool of
// bare names stays one line and an annotated entry reads at a glance.
function formatPoolEntries(entries) {
  const formatted = [...entries.values()]
    .map((entry) => ({
      text: formatPoolEntry(entry),
      annotated: Boolean(
        entry.ability || entry.moves.length || entry.knownMoves.length,
      ),
    }))
    .sort((a, b) => a.text.localeCompare(b.text));
  const lines = [];
  let run = [];
  const flush = () => {
    if (run.length) lines.push(run.join(', '));
    run = [];
  };
  for (const { text, annotated } of formatted) {
    if (!annotated) {
      run.push(text);
      continue;
    }
    flush();
    lines.push(text);
  }
  flush();
  return lines.join('\n');
}

// The locks lead the braces and the known moves follow, each with its plus.
function formatPoolEntry({
  canonical, ability, locked, kept, exact, metLevel, moves, knownMoves,
}) {
  const braced = [...moves, ...knownMoves.map((name) => `+${name}`)];
  return canonical +
    (metLevel === true ? '@' : metLevel ? `@${metLevel}` : '') +
    (exact ? '=' : '') + (locked ? '!' : '') + (kept ? '*' : '') +
    (ability ? ` (${ability})` : '') +
    (braced.length ? ` {${braced.join(' / ')}}` : '');
}

function extractPoolNames(query, pokemonIndex) {
  const names = [];

  for (const rawLine of String(query || '').split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.includes(',')) {
      for (const part of line.split(',')) {
        const name = extractNameFromPoolToken(part, pokemonIndex);
        if (name) names.push(name);
      }
      continue;
    }

    const name = extractNameFromPoolToken(line, pokemonIndex);
    if (name) names.push(name);
  }

  return names;
}

function extractNameFromPoolToken(value, pokemonIndex) {
  const text = String(value || '').trim();
  if (!text) return '';

  const anywhere = findPokemonNameInText(text, pokemonIndex);
  if (anywhere) return anywhere;

  for (const cell of text.split('\t')) {
    const fromCell = findPokemonNameInText(cell, pokemonIndex);
    if (fromCell) return fromCell;
  }

  const beforeNumericColumns = text.split(/\s+(?=\d|--|#)/)[0]?.trim();
  if (beforeNumericColumns && beforeNumericColumns !== text) {
    const fromPrefix = findPokemonNameInText(
      beforeNumericColumns,
      pokemonIndex,
    );
    if (fromPrefix) return fromPrefix;
  }

  return '';
}

function findPokemonNameInText(value, pokemonIndex) {
  const text = stripMoveLock(value).replace(MET_DIGITS, ' ').trim();
  const key = normalizeName(text);
  if (!key) return null;

  const named = namedEntries(pokemonIndex);
  const exact = named.find((entry) => entry.key === key);
  if (exact) return exact.pokemon.name;

  const matches = named
    .filter((entry) => entry.key && key.includes(entry.key))
    .sort((a, b) => b.key.length - a.key.length);

  return matches[0]?.pokemon.name || null;
}

// An index's entries under every name each answers to: its own, then the
// others the game knows it by (data.js, filterToActiveGame). Whichever name
// matches, the entry's own is the canonical one. Kept per index, since a
// pool is parsed many times over against the same one.
const NAMED_ENTRIES = new WeakMap();
function namedEntries(pokemonIndex) {
  let named = NAMED_ENTRIES.get(pokemonIndex);
  if (!named) {
    named = pokemonIndex.flatMap((pokemon) =>
      [pokemon.name, ...(pokemon.aliases || [])].map((name) => ({
        pokemon, key: normalizeName(name),
      })));
    NAMED_ENTRIES.set(pokemonIndex, named);
  }
  return named;
}

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * The pool text every move-transfer reader sees: the fielded pool plus the
 * donor box (Pokémon owned but never fielded, kept for egg moves, Sketch
 * partners and move transfers), one entry per line.
 * @param {string} query
 * @param {string=} donorQuery
 * @return {string}
 */
export function withDonors(query, donorQuery = '') {
  const donors = String(donorQuery || '').trim();
  return donors ? `${String(query || '')}\n${donors}` : String(query || '');
}

/**
 * The donor box after the pool's entries join it: every Pokémon named in the
 * pool, as a plain name (no lock or keep marker, no ability annotation),
 * merged with the donors already listed, deduplicated and alphabetized. The
 * widget calls this whenever the pool is committed, never when something
 * leaves the pool, so the donor box only grows: the box is everything the
 * player has listed, and the pool is its fieldable subset.
 * @param {string} donorQuery
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {string}
 */
export function absorbPoolIntoDonors(donorQuery, query, pokemonIndex) {
  const names = parsePoolTokens(query, pokemonIndex);
  if (!names.length) return String(donorQuery || '');
  return normalizePoolText(
    `${String(donorQuery || '')}\n${names.join(', ')}`,
    pokemonIndex,
  );
}
