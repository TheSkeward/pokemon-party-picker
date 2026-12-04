import { resolveQueryEntries } from '../data.js';
import {
  parseExactNames,
  parseKnownMoves,
  parseLockedMoves,
  parseMetLevels,
  parsePoolTokens,
} from './pool-parsing.js';
import { normalizeName } from './name-utils.js';
import { getMoveMeta } from '../move-meta.js';
import { toId } from '../utils/ids.js';

/**
 * The pool's met levels by species id ("Munna@14" -> { munna: 14 }),
 * resolved through the same lookup the groups use, so the id is the one the
 * legality pass keys on.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Object<string, number>}
 */
function metLevelsByPokemonId(query, pokemonIndex) {
  const byName = parseMetLevels(query, pokemonIndex);
  const byId = {};
  if (!byName.size) return byId;
  for (const group of buildInputGroups(query, pokemonIndex)) {
    if (group.unresolved) continue;
    const level = byName.get(normalizeName(group.input.name));
    if (level != null && byId[group.input.id] == null) {
      byId[group.input.id] = level;
    }
  }
  return byId;
}

/**
 * The pool's move locks by species id ("Meowstic {Thunder Wave}" ->
 * { meowstic: ['thunderwave'] }), in the pool's order, each name resolved
 * through the move catalog. A name the catalog lacks is left out here and
 * reported by unknownMoveLocks.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Object<string, !Array<string>>}
 */
export function lockedMovesByPokemonId(query, pokemonIndex) {
  return resolveMoveNames(parseLockedMoves(query, pokemonIndex), query,
    pokemonIndex).byId;
}

/**
 * The pool's known moves by species id ("Riolu {+Bullet Punch}" ->
 * { riolu: ['bulletpunch'] }), resolved as the locks are.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Object<string, !Array<string>>}
 */
export function knownMovesByPokemonId(query, pokemonIndex) {
  return resolveMoveNames(parseKnownMoves(query, pokemonIndex), query,
    pokemonIndex).byId;
}

/**
 * The braced move names no move in the game answers to, with the entry
 * that carries each, for the pool's input report; a known move's is marked
 * `known`, so the report can write it as it was written.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Array<{name: string, move: string, known: (boolean|undefined)}>}
 */
export function unknownMoveLocks(query, pokemonIndex) {
  const locks = resolveMoveNames(
    parseLockedMoves(query, pokemonIndex), query, pokemonIndex);
  const known = resolveMoveNames(
    parseKnownMoves(query, pokemonIndex), query, pokemonIndex);
  return [
    ...locks.unknown,
    ...known.unknown.map((entry) => ({ ...entry, known: true })),
  ];
}

function resolveMoveNames(byName, query, pokemonIndex) {
  const byId = {};
  const unknown = [];
  if (!byName.size) return { byId, unknown };
  for (const group of buildInputGroups(query, pokemonIndex)) {
    if (group.unresolved) continue;
    const names = byName.get(normalizeName(group.input.name));
    if (!names || byId[group.input.id]) continue;
    const ids = [];
    for (const name of names) {
      if (!getMoveMeta(name)) {
        unknown.push({ name: group.input.name, move: name });
        continue;
      }
      const id = toId(name);
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length) byId[group.input.id] = ids;
  }
  return { byId, unknown };
}

/**
 * The pool's exact marks by species id ("Meowth=" -> { meowth: true }): the
 * entries the owner fields as exactly the species named.
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Object<string, boolean>}
 */
function exactByPokemonId(query, pokemonIndex) {
  const names = parseExactNames(query, pokemonIndex);
  const byId = {};
  if (!names.size) return byId;
  for (const group of buildInputGroups(query, pokemonIndex)) {
    if (group.unresolved) continue;
    if (names.has(normalizeName(group.input.name))) {
      byId[group.input.id] = true;
    }
  }
  return byId;
}

/**
 * The progression with the pool's per-entry marks stamped in: met levels as
 * metLevelByPokemon, move locks as lockedMovesByPokemon, known moves as
 * knownMovesByPokemon and exact marks as exactByPokemon, so every legality
 * pass (optimizer, analysis, legal-moves panel, availability list) reads the
 * same ones. The progression itself
 * when the pool carries none, so cache keys are untouched for pools without
 * them.
 * @param {!Object} progression
 * @param {string} query
 * @param {Array<Object>} pokemonIndex
 * @return {!Object}
 */
export function withPoolAnnotations(progression, query, pokemonIndex) {
  if (!query || !Array.isArray(pokemonIndex)) return progression;
  const marks = {};
  const metLevelByPokemon = metLevelsByPokemonId(query, pokemonIndex);
  if (Object.keys(metLevelByPokemon).length) {
    marks.metLevelByPokemon = metLevelByPokemon;
  }
  const lockedMovesByPokemon = lockedMovesByPokemonId(query, pokemonIndex);
  if (Object.keys(lockedMovesByPokemon).length) {
    marks.lockedMovesByPokemon = lockedMovesByPokemon;
  }
  const knownMovesByPokemon = knownMovesByPokemonId(query, pokemonIndex);
  if (Object.keys(knownMovesByPokemon).length) {
    marks.knownMovesByPokemon = knownMovesByPokemon;
  }
  const exactByPokemon = exactByPokemonId(query, pokemonIndex);
  if (Object.keys(exactByPokemon).length) {
    marks.exactByPokemon = exactByPokemon;
  }
  return Object.keys(marks).length ? { ...progression, ...marks } : progression;
}

/**
 * @param {string} query
 * @param {Object} pokemonIndex
 * @return {Array<{token: string, input: Object, entries: Array<Object>,
 *     unresolved: boolean}>} One group per pool token; unresolved tokens
 *     carry a synthetic input and empty entries.
 */
export function buildInputGroups(query, pokemonIndex) {
  const tokens = parsePoolTokens(query, pokemonIndex);
  const groups = [];

  for (const token of tokens) {
    const entries = resolveQueryEntries(token, pokemonIndex);

    if (!entries.length) {
      groups.push({
        token,
        input: { id: normalizeName(token), name: token, token },
        entries: [],
        unresolved: true,
      });
      continue;
    }

    const exact = entries.find(
      (entry) => normalizeName(entry.name) === normalizeName(token),
    );
    const chosen = exact || entries[0];

    groups.push({
      token,
      input: chosen,
      entries: [chosen],
      ambiguousCount: entries.length,
      unresolved: false,
    });
  }

  return groups;
}
