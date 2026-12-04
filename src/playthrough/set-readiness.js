/**
 * @fileoverview Canonical-set readiness (display only): how much of a mon's
 * competitive set — its top-4 usage moves plus canonical item — is assemblable
 * right now, and the cap at which it completes ("L*"). The pool's move locks
 * are priced beside it, never counted in it.
 *
 * Definitional rules:
 *   - A level-scaling move in the canonical set (Seismic Toss class: damage =
 *     user level) means the set is not fully online until cap 100, period.
 *   - L* is min(100, earliest cap at which every element is obtainable under
 *     the walkthrough schedule): level-up moves at their level, TM/tutor moves
 *     at their unlock badge's cap, items at their timeline badge's cap.
 *   - Abilities are ALWAYS ready: a set's ability is one the mon can have at
 *     catch (Reborn also hands out hidden abilities at catch and sells
 *     Ability Capsules), and a caught ability declared in the pool
 *     overrides the set's.
 *   - Hidden Power is blocked in a game with no Type Changer: its type
 *     follows IVs, so it is learnable but never plannable.
 *
 * This annotates the analysis display; it feeds no scoring input.
 */

import { getItemUnlockBadge } from '../games/items.js';
import {
  badgesHeldOf,
  getUnlockBadge,
  levelCapAtBadges,
} from '../games/schedule.js';
import { lockedMoveIdsFor, receivedForm } from './legal-moves.js';
import { normalizeLevelCap } from './progression.js';
import { mechanics, teachingRoutesByMove } from '../games/legality.js';
import { fixedMoveDamage } from '../teamBuilder/damage-model.js';
import { getMoveMetaById } from '../move-meta.js';
import { toId } from '../utils/ids.js';
import { dex } from '../games/dex.js';
import { getActiveGame } from '../games/registry.js';

/** Moves in a canonical set — a full Showdown moveset. */
export const CANONICAL_SET_SIZE = 4;

// Damage scales with user level (Seismic Toss / Night Shade / Psywave class):
// derived from the damage model itself so the two can never drift.
function isLevelScalingMove(moveId) {
  const low = fixedMoveDamage(moveId, 1);
  return low != null && low !== fixedMoveDamage(moveId, 100);
}

// The earliest machine or tutor that teaches a move at a known badge, with
// the label the card names it by ("TM04", "TMX7", "Tutor").
function earliestTeachingRoute(moveId) {
  const [first] = teachingRoutesByMove().get(moveId) || [];
  return first && first.badge != null ? first : null;
}

const badgePhrase = (badge) =>
  badge === 0 ? 'from the start' : `@${badge} badge${badge === 1 ? '' : 's'}`;

/**
 * The badge count at which an item first comes, when that is still ahead
 * of the player: they hold none and have fewer badges. Null when they
 * hold one, can already get one, or its timing or theirs is not known.
 * @param {?string} itemName
 * @param {!Object} progression
 * @return {?number}
 */
export function itemAheadBadge(itemName, progression) {
  const itemId = toId(itemName || '');
  if (!itemId || (progression.ownedItems || {})[itemId] > 0) return null;
  const badge = getItemUnlockBadge(itemId);
  const held = badgesHeldOf(progression);
  return badge != null && held != null && badge > held ? badge : null;
}

/**
 * The canonical competitive set: the pool's locked moves in their order,
 * then the top usage moves of the represented form until the set holds N.
 * @param {?Map<string, number>} moveUsage Move id -> usage %.
 * @param {number=} size
 * @param {!Array<string>=} lockedMoveIds
 * @return {Array<string>}
 */
export function canonicalMoveIds(
  moveUsage, size = CANONICAL_SET_SIZE, lockedMoveIds = [],
) {
  const ids = [];
  for (const id of lockedMoveIds || []) {
    if (!ids.includes(id)) ids.push(id);
  }
  const byUsage = moveUsage?.size
    ? [...moveUsage.entries()].sort((a, b) => b[1] - a[1])
    : [];
  for (const [id] of byUsage) {
    if (ids.length >= size) break;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids.slice(0, size);
}

/**
 * Prices the canonical set against the current progression: per-element status
 * with a human detail (moves: "ready" / "scaling" / "later" / "blocked"; item:
 * "ready" / "later" / "unknown" / "none") and the cap at which the set
 * completes.
 * @return {?Object} Null when there is no canonical set (no usage data and
 *     no locked move). `fullAtCap` is null when the set is complete now;
 *     `pendingPickups` marks sets gated only on pickups already reachable
 *     at the current cap; `needsRebreed` marks a set the fielded individual
 *     can never complete (an egg-only canonical move with no egg possible
 *     yet). Each move says whether the pool locked it and whether a lock
 *     took its seat in the built set (`displaced`); `lockedMoves` prices
 *     the locks outside the competitive set without counting them.
 */
export function computeSetReadiness({
  legalMoveData,
  availableMoves = [],
  topSet,
  progression = {},
}) {
  const locked = lockedMoveIdsFor(progression, legalMoveData?.pokemonId);
  const canonical = canonicalMoveIds(topSet?.moveUsage);
  if (!canonical.length && !locked.length) return null;
  const lockedIds = new Set(locked);

  const availableIds = new Set(availableMoves.map((move) => move.id));
  // Usage data collapses every Hidden Power variant to the single id
  // "hiddenpower", but the legal pool carries only expanded per-type ids
  // (hiddenpowerice, ...) once the Type Changer unlocks — so any expanded
  // variant must satisfy the canonical id.
  const isMoveAvailable = (id) =>
    availableIds.has(id) ||
    (id === 'hiddenpower' &&
      [...availableIds].some((moveId) => moveId.startsWith('hiddenpower')));
  // The four the builder seats: the locks it can seat now, then the
  // record. A record move outside them has given its seat to a lock; it is
  // still priced here. A lock that waits on its route holds no seat.
  const seated = new Set(
    canonicalMoveIds(
      topSet?.moveUsage, CANONICAL_SET_SIZE, locked.filter(isMoveAvailable),
    ),
  );
  const rawById = new Map(
    (legalMoveData?.moves || []).map((move) => [move.id, move]),
  );
  const speciesIsEvolved = Boolean(
    dex().progressionSpecies[legalMoveData?.pokemonId]?.prevoId,
  );
  const received = receivedForm(legalMoveData, progression);
  const capNeeds = []; // cap-equivalents of everything not ready yet
  let scaling = false;

  // Prices one move: its status now and, for a move of the competitive set
  // (`counts`), the cap-equivalent of its earliest route.
  const price = (id, counts) => {
    const label =
      availableMoves.find((move) => move.id === id)?.name ||
      getMoveMetaById(id)?.name ||
      id;
    if (counts && isLevelScalingMove(id)) scaling = true;

    if (id === 'hiddenpower' && !mechanics().hiddenPowerTypeChanger) {
      return {
        id,
        label,
        status: 'blocked',
        detail: `type follows IVs (no Type Changer in ${getActiveGame().shortLabel})`,
      };
    }

    if (isMoveAvailable(id)) {
      // A move the pool says the Pokémon knows ("Riolu {+Bullet Punch}")
      // says so, since nothing else on the line explains an egg move that is
      // ready before the daycare.
      const known = availableMoves
        .find((move) => move.id === id)
        ?.availableSources?.some((source) => source.kind === 'known');
      return isLevelScalingMove(id)
        ? { id, label, status: 'scaling', detail: 'level-scaling — full power at 100' }
        : { id, label, status: 'ready', detail: known ? 'already known' : '' };
    }

    const raw = rawById.get(id);
    if (!raw) {
      return { id, label, status: 'blocked', detail: `not learnable in ${getActiveGame().shortLabel}` };
    }

    // Earliest way to get it, as a cap-equivalent. Level-1 entries on an
    // evolved form are NOT a leveling route (they're relearner-gated — you
    // never level up to 1), so they can't set the cap-equivalent.
    const candidates = [];
    const levelEntries = [
      ...(raw.sources?.levelUp || []).map((level) => ({
        level,
        from: legalMoveData?.pokemonId,
      })),
      ...(raw.sources?.preEvolutionLevelUp || []).map((entry) =>
        typeof entry === 'number' ? { level: entry, from: null } : entry,
      ),
    ];
    // A level-1 entry the individual arrived without (receivedForm) is no
    // leveling route either, and no entry of a form it never was is one.
    const neverHeld = (entry) =>
      Boolean(received?.neverHeld(entry.level, entry.from));
    const neverWas = (entry) => Boolean(received?.neverWas(entry.from));
    const leveled = levelEntries.filter(
      (entry) =>
        !(speciesIsEvolved && entry.level === 1) &&
        !neverHeld(entry) &&
        !neverWas(entry),
    );
    if (leveled.length) {
      const level = Math.min(...leveled.map((entry) => entry.level));
      // Name the learner when it is a pre-evolution: an elective evolution
      // closes that route, so the owner sees what evolving first forfeits.
      const learnerId = leveled.find((entry) => entry.level === level).from;
      const learner =
        learnerId && learnerId !== legalMoveData?.pokemonId
          ? dex().progressionSpecies[learnerId]?.name
          : null;
      candidates.push({
        cap: level,
        detail: `level-up @${level}${learner ? ` as ${learner}` : ''}`,
      });
    }
    const hasLevelOneRelist =
      (speciesIsEvolved && (raw.sources?.levelUp || []).includes(1)) ||
      // Head-of-block level-1 relists (flagged at build time) are
      // relearner-only on ANY form — a level-1 mon knows just the last four
      // moves of its ≤1 learnset, never the relist catalog above them.
      Boolean(raw.sources?.levelOneRelist);
    if (raw.sources?.tm || raw.sources?.tmx || raw.sources?.tutor) {
      const route = earliestTeachingRoute(id);
      if (route) {
        candidates.push({
          cap: levelCapAtBadges(route.badge) ?? 100,
          detail: `${route.label} ${badgePhrase(route.badge)}`,
        });
      }
    }
    if (
      !candidates.length &&
      levelEntries.some((entry) => neverHeld(entry) && !neverWas(entry))
    ) {
      // The relearner restores it to this individual; with the daycare on,
      // a hatchling would already have made it available.
      const badge = getUnlockBadge('moveRelearnerUnlocked');
      if (badge == null) {
        return {
          id,
          label,
          status: 'later',
          detail: 'level 1 move it arrived without — needs the relearner or the daycare',
        };
      }
      candidates.push({
        cap: levelCapAtBadges(badge) ?? 100,
        detail: `level 1 move it arrived without — relearner ${badgePhrase(badge)}`,
      });
    }
    if (!candidates.length && raw.sources?.egg) {
      // An egg is the only route and none can be made yet: the fielded
      // individual can never carry this move, so the final set is a
      // re-bred one.
      return {
        id,
        label,
        status: 'later',
        eggOnly: true,
        detail: progression.daycareUnlocked
          ? 'egg move — needs a chain parent in your pool'
          : 'egg move — needs the daycare',
      };
    }
    if (!candidates.length && hasLevelOneRelist) {
      // Its only route is the relearner (a level-1 relist on an evolved
      // form); no cap-equivalent — the gate is the unlock, not a level.
      return { id, label, status: 'later', detail: 'needs the move relearner' };
    }
    if (!candidates.length) {
      // Learned by level only as a form this individual never was.
      const lost = levelEntries.find(neverWas);
      const form = dex().progressionSpecies[lost?.from]?.name;
      return {
        id,
        label,
        status: 'blocked',
        detail: form
          ? `learned as ${form}, which this one never was`
          : 'no reachable source yet',
      };
    }

    candidates.sort((a, b) => a.cap - b.cap);
    if (counts) capNeeds.push(candidates[0].cap);
    // Every route is worth knowing: a pre-evolution's level-up closes when
    // the stone is used, and the TM is the way back.
    const detail = candidates
      .map((candidate) => candidate.detail)
      .join(' · or ');
    return { id, label, status: 'later', detail };
  };
  const moves = canonical.map((id) => ({
    ...price(id, true),
    locked: lockedIds.has(id),
    displaced: !seated.has(id),
  }));
  // The pool's locks outside the competitive set, priced the same way but
  // counted in neither the ready ratio nor the completion cap: those
  // measure how far the mon is toward the set its usage describes, and a
  // lock is the player's canon, not the ladder's.
  const lockedMoves = locked
    .filter((id) => !canonical.includes(id))
    .map((id) => ({ ...price(id, false), locked: true }));

  const itemName = topSet?.item || null;
  const itemId = itemName ? toId(itemName) : '';
  let item = { name: itemName, status: 'none', detail: '' };
  if (itemName) {
    if ((progression.ownedItems || {})[itemId] > 0) {
      item = { name: itemName, status: 'ready', detail: 'owned' };
    } else {
      const badge = getItemUnlockBadge(itemId);
      if (badge != null) {
        capNeeds.push(levelCapAtBadges(badge) ?? 100);
        item = {
          name: itemName,
          status: 'later',
          detail: badgePhrase(badge),
        };
      } else {
        item = { name: itemName, status: 'unknown', detail: 'timing untracked' };
      }
    }
  }

  if (scaling) capNeeds.push(100);
  let fullAtCap = capNeeds.length ? Math.min(100, Math.max(...capNeeds)) : null;

  // fullAtCap at or below the current cap means everything missing is already
  // reachable — the gate is pickups (unchecked TMs, unclaimed items), not
  // future progression. "Pending" requires something actually pending; the
  // scaling sentinel alone (a fully-ready set at cap 100) is not a pickup.
  const currentCap = normalizeLevelCap(progression.levelCap);
  const hasPending =
    moves.some((move) => move.status === 'later') ||
    (item.name != null && item.status === 'later');
  let pendingPickups = false;
  if (fullAtCap != null && fullAtCap <= currentCap) {
    fullAtCap = null;
    pendingPickups = hasPending;
  }

  return {
    pendingPickups,
    moves,
    lockedMoves,
    readyMoveCount: moves.filter(
      (move) => move.status === 'ready' || move.status === 'scaling',
    ).length,
    item,
    scaling,
    // null = the set is complete right now (and nothing scales with level).
    fullAtCap,
    // The fielded individual is interim: a canonical move is egg-only and
    // no egg can be made yet, so the final set belongs to a re-bred one.
    // Its competitive spread describes that future hatch, not this mon.
    needsRebreed: moves.some((move) => move.eggOnly),
  };
}
