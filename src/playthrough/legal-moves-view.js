import { escapeHtml, escapeAttr } from '../utils/html.js';
import {
  getAvailableMoveMap,
  getAvailableMoves,
  getLegalMoveId,
  loadLegalMoveData,
} from './legal-moves.js';
import {
  applyBreedingContextToProgression,
} from './breeding.js';
import {
  applySketchContextToProgression,
  buildMoveTransferContexts,
} from './sketch.js';
import { withPoolAnnotations } from '../teamBuilder/input-groups.js';
import { getActiveGame } from '../games/registry.js';
import { mechanics } from '../games/legality.js';

const HIDDEN_MOVESET_ENTRY_KEYS = new Set(['other', 'nothing']);
const SOURCE_TONE = {
  // A move the Pokémon already knows wears the free route's tone.
  known: 'level',
  'level-up': 'level',
  relearner: 'relearner',
  tm: 'machine',
  tmx: 'machine',
  tutor: 'tutor',
  sketch: 'sketch',
  egg: 'egg',
};

/**
 * Renders the legal-moves panel into `container`: a loading state immediately,
 * then (async) the observed-set legality check and the full legal move pool
 * under the given progression. Legality is checked against the CURRENT form
 * (options.currentSpecies) when it differs from the usage representative.
 * A stale async result is dropped when the container has since been re-rendered
 * for a different pokemon/progression.
 * @param {Element} container
 * @param {{currentSpecies: ?Object, movesetEntry: ?Object, pokemonId: string,
 *     pokemonName: string, progression: Object, pokemonIndex: ?Object,
 *     poolQuery: ?string}} options
 */
export function renderLegalMovesPanel(container, options) {
  const { currentSpecies, movesetEntry, pokemonId, pokemonName } = options;
  // The pool's met levels and move locks ride the progression here as in
  // the optimizer.
  const progression = withPoolAnnotations(
    options.progression,
    options.poolQuery,
    options.pokemonIndex,
  );
  const legalityPokemonId = currentSpecies?.id || pokemonId;
  const legalityPokemonName = currentSpecies?.name || pokemonName;
  const renderKey = JSON.stringify({
    pokemonId,
    progression,
    poolQuery: options.poolQuery,
  });
  container.dataset.legalMovesKey = renderKey;
  container.innerHTML = `
    <section class="panel details-panel reborn-legal-panel">
      <h3>${getActiveGame().shortLabel} Legal Moves</h3>
      <p class="muted">Checking current progression...</p>
    </section>
  `;

  Promise.all([
    loadLegalMoveData(legalityPokemonId),
    buildMoveTransferContexts({
      pokemonIndex: options.pokemonIndex,
      progression,
      query: options.poolQuery,
    }),
  ])
    .then(([legalMoveData, { breedingContext, sketchContext }]) => {
      if (container.dataset.legalMovesKey !== renderKey) return;
      container.innerHTML = renderLoadedPanel({
        breedingContext,
        sketchContext,
        currentSpecies,
        legalMoveData,
        legalityPokemonName,
        movesetEntry,
        pokemonName,
        progression,
      });
    })
    .catch((error) => {
      if (container.dataset.legalMovesKey !== renderKey) return;
      container.innerHTML = `
        <section class="panel details-panel reborn-legal-panel">
          <h3>${getActiveGame().shortLabel} Legal Moves</h3>
          <p class="muted">${escapeHtml(error.message || error)}</p>
        </section>
      `;
    });
}

function renderLoadedPanel({
  breedingContext,
  sketchContext,
  currentSpecies,
  legalMoveData,
  legalityPokemonName,
  movesetEntry,
  pokemonName,
  progression,
}) {
  if (!legalMoveData) {
    return `
      <section class="panel details-panel reborn-legal-panel">
        <h3>${getActiveGame().shortLabel} Legal Moves</h3>
        <p class="muted">No generated legality data found for ${escapeHtml(pokemonName)}.</p>
      </section>
    `;
  }

  const progressionWithMoveTransfers = applySketchContextToProgression(
    applyBreedingContextToProgression(
      progression,
      legalMoveData.pokemonId,
      breedingContext,
    ),
    legalMoveData.pokemonId,
    sketchContext,
  );
  const availableMoves = getAvailableMoves(
    legalMoveData,
    progressionWithMoveTransfers,
  );
  const availableMoveMap = getAvailableMoveMap(
    legalMoveData,
    progressionWithMoveTransfers,
  );
  const eggMoveCount =
    breedingContext?.byPokemonId?.[legalMoveData.pokemonId]?.moveIds?.length ||
    0;
  const observedMoves = cleanObservedMoves(movesetEntry?.moves || []);
  const observedAvailableCount = observedMoves.reduce(
    (count, move) =>
      count + (availableMoveMap.has(getLegalMoveId(move.name)) ? 1 : 0),
    0,
  );

  return `
    <section class="panel details-panel reborn-legal-panel">
      <div class="panel-header">
        <div>
          <h3>${getActiveGame().shortLabel} Legal Moves</h3>
          <p>${availableMoves.length} currently legal move options for ${escapeHtml(legalityPokemonName)} from ${escapeHtml(legalMoveData.learnsetPokemonName)} learnset data.</p>
          ${
            currentSpecies?.differsFromRepresentative
              ? `<p class="muted">Long-term representative: ${escapeHtml(currentSpecies.representativeName)}. Current progression is checked against ${escapeHtml(currentSpecies.name)}.</p>`
              : ''
          }
          ${
            progression.daycareUnlocked
              ? `<p class="muted">${eggMoveCount} egg moves are supported by the current pool breeding chain.</p>`
              : ''
          }
          ${
            observedMoves.length
              ? `<p>${observedAvailableCount}/${observedMoves.length} observed Smogon moves are available under this progression.</p>`
              : '<p class="muted">Load set details to compare observed Smogon moves against legality.</p>'
          }
        </div>
      </div>

      ${renderObservedMoves(observedMoves, availableMoveMap)}

      <details class="legal-move-details">
        <summary>Show legal move pool (${availableMoves.length})</summary>
        ${renderMovePool(availableMoves)}
      </details>
    </section>
  `;
}

function renderObservedMoves(observedMoves, availableMoveMap) {
  if (!observedMoves.length) return '';

  return `
    <section class="legal-move-section">
      <h4>Observed Set Moves</h4>
      <div class="legal-observed-grid">
        ${observedMoves
          .map((entry) => {
            const moveId = getLegalMoveId(entry.name);
            const availableMove = availableMoveMap.get(moveId);
            // Without a Type Changer, Hidden Power is never coming: say so
            // instead of "now".
            const unavailableText =
              moveId.startsWith('hiddenpower') &&
              !mechanics().hiddenPowerTypeChanger
                ? 'Type follows IVs'
                : 'Unavailable now';
            return `
              <div class="legal-observed-row ${availableMove ? 'available' : 'unavailable'}">
                <strong>${escapeHtml(entry.name)}</strong>
                ${
                  availableMove
                    ? renderSourcePills(availableMove.availableSources)
                    : `<span class="legal-source-pill unavailable">${unavailableText}</span>`
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

function renderMovePool(availableMoves) {
  if (!availableMoves.length) {
    return '<p class="muted">No moves are currently available. Set a level cap or unlock progression options above.</p>';
  }

  return `
    <div class="legal-move-pool">
      ${availableMoves
        .map(
          (move) => `
            <div class="legal-move-row">
              <span>
                <strong>${escapeHtml(move.name)}</strong>
                <small>${escapeHtml(move.type)} / ${escapeHtml(move.category)}</small>
              </span>
              ${renderSourcePills(move.availableSources)}
            </div>
          `,
        )
        .join('')}
    </div>
  `;
}

function renderSourcePills(sources) {
  return `
    <span class="legal-source-list">
      ${sources
        .map(
          (source) => `
            <span
              class="legal-source-pill ${escapeAttr(SOURCE_TONE[source.kind] || source.kind)}"
              title="${escapeAttr(source.sourceTitle || source.detail || source.label)}"
            >
              ${escapeHtml(source.singleCopy ? `${source.label} · one copy` : source.label)}
            </span>
          `,
        )
        .join('')}
    </span>
  `;
}

function cleanObservedMoves(entries = []) {
  return entries.filter(
    (entry) => !HIDDEN_MOVESET_ENTRY_KEYS.has(getLegalMoveId(entry.name)),
  );
}


