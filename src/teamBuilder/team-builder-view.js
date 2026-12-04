import { escapeHtml, escapeAttr, sortAttr } from '../utils/html.js';

// vite `define` stamps the deployed commit; the guard covers dev runs.
const RUNNING_BUILD_ID =
  typeof __BUILD_ID__ !== 'undefined' ? String(__BUILD_ID__) : 'dev';
import { gamesToLikelySee } from './trace-usage.js';
import { renderMovesetPanel } from '../views/moveset-view.js';
import { renderLegalMovesPanel } from '../playthrough/legal-moves-view.js';
import {
  renderBadgePicker,
  renderProgressionPanel,
  renderOpponentTypeBias,
} from '../playthrough/progression-view.js';
import {
  MAX_TEAM_SLOTS,
  teamSlotsOf,
} from '../playthrough/progression.js';
import { monotypeOf } from '../playthrough/monotype.js';
import { analysisTypes } from '../playthrough/type-chart.js';
import { detailsStateAttrs } from '../utils/details-state.js';
import { accessFields, isAccessOpen } from '../games/evolution.js';
import { moveSources } from '../games/legality.js';
import { checkpointShortLabel, getCheckpoint } from '../games/schedule.js';
import { renderTeamAnalysisPanel } from './team-analysis-view.js';
import { OptimizePhase } from './optimize-phase.js';
import { getCurrentSpeciesForChoice } from '../playthrough/current-species.js';
import { describeEvolutionPath } from '../playthrough/evolution-requirements.js';
import { teamMemberKey } from './item-recommendations.js';
import { parseKeptNames, withDonors } from './pool-parsing.js';
import { normalizeName } from './name-utils.js';
import {
  getLineCeilingRanking,
  getLineTraceRanking,
  lineUsageByInputId,
  rowUsageSignals,
} from './usage-line-ranking.js';
import {
  explainSeatedChoice,
  explainExcludedChoice,
} from './explanations.js';
import { getTelemetrySummary, loadTelemetrySamples } from './telemetry.js';
import { getActiveGame } from '../games/registry.js';
import { dex } from '../games/dex.js';

/**
 * Renders the full Team Builder page into `app` and wires up its controls.
 */
export function renderTeamBuilderPage({
  app,
  baseUrl,
  embedded,
  families = [],
  familyLabel,
  formatsIndex,
  pokemonIndex,
  poolStats,
  donorStats = { uniqueCount: 0 },
  // During a run the parts a result fills are left empty here: the page
  // puts back the ones already on screen (page/run-hold.js).
  resultHeld = false,
  setDetails,
  state,
  // The usage family the gamestate reads (pool-widget.js): the analysis
  // panel builds its sets from it, as the optimizer did.
  usageFamily = state.family,
}) {
  // Ordered for playthrough cadence: the pool with the badge picker and
  // the per-fight levers (slots, opponent bias) beside Optimize, then the
  // results and set cards, the gamestate strip making every result
  // self-describing, the rest of the progression (machines, items, access)
  // collapsed at the bottom, and the provenance/performance footer dead
  // last — the average player never needs it.
  const results = () => (state.result
    ? renderResult({
      familyLabel,
      formatsIndex,
      keptNames: parseKeptNames(state.query, pokemonIndex),
      setDetails,
      state,
    })
    : renderEmpty(state));
  const provenance = () => (state.result?.team?.length
    ? renderProvenanceFooter(state.manifest, state.result)
    : '');
  app.innerHTML = `
    ${embedded ? '' : renderStandaloneHeader({ baseUrl })}

    ${renderTeamRail(state, { held: resultHeld })}

    ${renderPoolControls({ embedded, families, poolStats, donorStats, state })}

    <div data-run-held="results">${resultHeld ? '' : results()}</div>

    <details class="progression-collapse" id="progression" ${detailsStateAttrs('progression-panel', false)}>
      <summary>${getActiveGame().shortLabel} Progression <span class="muted">(level cap, TMs, evolution access, items — the save-file settings)</span></summary>
      ${renderProgressionPanel(state.progression, { includeBias: false })}
    </details>

    <div data-run-held="provenance">${resultHeld ? '' : provenance()}</div>
  `;

  // The held results keep what was rendered into them.
  if (resultHeld) return { analysisPanelReady: null };

  renderSelectedSetDetails({ app, pokemonIndex, setDetails, state });
  const analysisPanelReady = renderTeamAnalysisPanel(
    app.querySelector('#reborn-team-analysis-root'),
    {
      family: usageFamily,
      itemAssignments: state.itemRecommendations,
      lines: state.result?.lines || [],
      pokemonIndex,
      poolQuery: withDonors(state.query, state.donorQuery),
      progression: state.progression,
      team: getSortedTeam(
        state.result?.team || [],
        state.teamSort,
        state.teamSortDir,
        state.progression,
        lineUsageByInputId(state.result?.lines),
      ),
    },
  );
  // The Team Analysis (movesets) panel fills asynchronously; callers that
  // schedule heavy post-analysis work wait for this so the sweep never starves
  // the panel the user is actually watching.
  return { analysisPanelReady };
}

function renderStandaloneHeader({ baseUrl }) {
  return `
    <header>
      <h1>Pokémon Party Picker</h1>
    </header>

    <nav class="view-tabs">
      <a class="view-tab" href="${baseUrl}">Main App</a>
    </nav>
  `;
}

// Live numbers instead of a model essay: hovering the Optimize button
// reports how converged THIS run's pool is — the spread of usage trust (w,
// the share of each line's score taken by the usage prior) and how many
// lines are fully there. Before a run there's nothing to report, no tooltip.
function usageTrustTooltip(state) {
  const weights = (state.result?.lines || [])
    .map((line) => (line.best || line.bestNonMega)?.usageWeight)
    .filter((weight) => typeof weight === 'number')
    .sort((a, b) => a - b);
  if (!weights.length) return '';
  const fmt = (value) => value.toFixed(2);
  const median = weights[Math.floor(weights.length / 2)];
  const converged = weights.filter((weight) => weight >= 0.99).length;
  return (
    `Usage trust (w) this run: median ${fmt(median)}, ` +
    `range ${fmt(weights[0])}–${fmt(weights[weights.length - 1])} · ` +
    `${converged}/${weights.length} lines fully converged`
  );
}

/**
 * One-line, read-only summary of the gamestate a recommendation assumes.
 * Every chip opens (and scrolls to) the control that changes it, so "where do
 * I change X" is one click, and a stale assumption is visible at a glance.
 * Exported so light progression edits (level cap typing, bias drags — which
 * deliberately don't re-render the page) can refresh the strip in place.
 * @return {string} The strip's HTML.
 */
export function renderGamestateStrip(progression = {}) {
  const chips = [];
  // A chip's target is the control it names (data-chip-target), one of the
  // progression panel's groups, or with none the panel itself.
  const chip = (label, targetId) =>
    chips.push(
      `<button type="button" class="gamestate-chip" data-open-progression="${escapeAttr(targetId || '')}">${escapeHtml(label)}</button>`,
    );

  const checkpoint = getCheckpoint(progression.checkpoint);
  chip(
    checkpoint
      ? `${checkpointShortLabel(checkpoint)} · cap ${progression.levelCap || checkpoint.levelCap}`
      : progression.levelCap
        ? `Cap ${progression.levelCap}`
        : 'No cap',
    'badges',
  );
  chip(`TMs ${(progression.availableTmIds || []).length}`, 'tms');
  chip(
    `${moveSources().tmxLabel}s ${(progression.availableTmxIds || []).length}`,
    'tmxs',
  );
  chip(`Tutors ${(progression.availableTutorMoveIds || []).length}`, 'tutors');

  const blocked = accessFields().filter(
    (field) => !isAccessOpen(progression, field),
  );
  chip(
    blocked.length
      ? `Evo access: ${blocked.length} blocked`
      : 'Evo access: all',
    'evo-access',
  );

  chip(`Items ${Object.keys(progression.ownedItems || {}).length}`, 'items');
  const slots = teamSlotsOf(progression.teamSlots);
  if (slots < MAX_TEAM_SLOTS) chip(`Slots ${slots}`, 'slots');
  const monotype = monotypeOf(progression);
  if (monotype) chip(`Mono ${monotype}`, 'monotype');

  const bias = Object.entries(progression.opponentTypeBias || {}).filter(
    ([, level]) => level > 0,
  );
  chip(
    bias.length
      ? `Bias: ${bias.map(([type, level]) => `${type} ${level}`).join(', ')}`
      : 'Bias: —',
    'bias',
  );

  if (progression.moveRelearnerUnlocked) chip('Relearner ✓', '');
  if (progression.daycareUnlocked) chip('Daycare ✓', '');
  if (progression.hiddenPowerTypeChangerUnlocked) chip('HP Changer ✓', '');

  return `
    <div class="gamestate-strip" title="The gamestate this page's scores and legality assume. Click a chip to edit it.">
      ${chips.join('')}
    </div>
  `;
}

/**
 * @param {number} count Unique entries in the donor box.
 * @return {string} The box's caption; the widget rewrites it in place when
 *     the pool's entries join the box.
 */
export function donorBoxLabel(count) {
  return `Donor box · ${count} entries · everything the pool ever held`;
}

/** The donor box's hover text: what it is for and how it grows. */
const DONOR_BOX_TITLE =
  'Your whole box. Everything you add to the pool lands here and stays ' +
  'when you remove it; donors supply egg moves, Sketch partners and move ' +
  'transfers, and only the pool is fielded.';

/** The rail's section links, in page order, with the id each one targets. */
export const TEAM_RAIL_SECTIONS = Object.freeze([
  'pool',
  'team',
  'bench',
  'reborn-team-analysis-root',
  'progression',
]);

/**
 * Which rail section is current for a scroll position: the last section
 * whose top has passed the rail's bottom edge, or none when the page is
 * still above the first.
 * @param {!Array<{id: string, top: number}>} sections In page order, tops
 *     measured in the same frame as `railBottom`.
 * @param {number} railBottom
 * @return {?string} The current section's id.
 */
export function currentRailSection(sections, railBottom) {
  let current = null;
  for (const section of sections) {
    if (section.top <= railBottom + 1) current = section.id;
  }
  return current;
}

/**
 * The sticky rail under the tabs: the current team's six names as jumps to
 * their set cards, and links to the page's sections, so the team is always
 * one glance and one click away however far the page has scrolled. Rendered
 * with or without a result so the page never jumps when the first result
 * arrives.
 * @param {!Object} state
 * @return {string}
 */
export function renderTeamRail(state, { held = false } = {}) {
  const result = state.result;
  const picks = result?.team?.length
    ? getSortedTeam(
      result.team,
      state.teamSort,
      state.teamSortDir,
      state.progression,
      lineUsageByInputId(result.lines),
    ).map((row) => {
      const current = getCurrentSpeciesForChoice(row, state.progression);
      return {
        id: current?.id || row.pokemonId,
        name: current?.name || row.name,
      };
    })
    : [];
  const stale = Boolean(state.resultProgressionStale);
  const pickMarkup = picks.length
    ? picks
      .map(
        (pick) =>
          `<button type="button" class="team-rail-pick" data-jump-set-card="${escapeAttr(pick.id)}" title="Jump to this pick's set">${escapeHtml(pick.name)}</button>`,
      )
      .join('')
    : '<span class="muted">not optimized yet</span>';
  return `
    <nav class="team-rail"${stale ? ' data-stale' : ''} aria-label="Team and page sections">
      <a class="team-rail-label" href="#team">Team</a>
      <div class="team-rail-picks" data-run-held="rail-picks">${held ? '' : pickMarkup}</div>
      <div class="team-rail-sections">
        <a href="#pool">Pool</a>
        <a href="#bench">Bench</a>
        <a href="#reborn-team-analysis-root">Sets</a>
        <a href="#progression">Progression</a>
      </div>
    </nav>
  `;
}

// The marks a pool entry can carry (pool-parsing.js reads them), as the
// pool's legend shows them: an example, and what the mark does.
const POOL_ENTRY_MARKS = [
  ['Gengar!', 'locks it into the team'],
  ['Larvesta*', 'keeps it, whatever the bench says'],
  ['Meowth=', 'stays exactly this species: never evolved'],
  ['Munna@14', 'arrived at level 14, which decides its level 1 moves'],
  ['Munna@', 'arrived too late for its level 1 moves'],
  ['Musharna@', 'arrived already evolved: no moves only Munna learns'],
  ['Eevee (Adaptability)', 'caught with that ability'],
  ['Meowstic {Thunder Wave / Psychic}', 'locks those moves into its set'],
  ['Riolu {+Bullet Punch}', 'already knows it: usable now, not locked'],
];

// The pool's status line and the optimize progress under it. Both keep
// their space whether or not a run is on, so starting or finishing one
// moves nothing below. During a run the caption takes the line, and the
// status text keeps its place unseen: a long one would otherwise give a
// line back and take it again. The exception is an answer to the player
// that is still new (page/pool-status.js): it is seen in the caption's
// place until it has been up long enough to read.
function renderPoolStatus(state, optimizing) {
  return `
    <div class="pool-status"${optimizing ? ' data-optimizing' : ''}${state.statusNotice ? ' data-notice' : ''}>
      <span class="muted pool-status-text" data-pool-status role="status">${escapeHtml(state.statusMessage)}</span>
      <span class="muted pool-status-caption" data-optimize-progress-label>${optimizing ? `Optimizing pool against precomputed ${escapeHtml(state.family)} set data...` : ''}</span>
      <div class="optimize-progress">
        <div class="optimize-progress-bar" data-optimize-progress-bar style="width:0%"></div>
      </div>
    </div>
  `;
}

function renderPoolControls({
  embedded,
  families,
  poolStats,
  donorStats = { uniqueCount: 0 },
  state,
}) {
  const optimizing = state.phase === OptimizePhase.OPTIMIZING;
  return `
    <section class="panel" id="pool">
      <div class="panel-header">
        <div>
          <h2>Owned Pokémon Pool</h2>
          <p>List the Pokémon you own and set your badges: the optimizer picks the strongest team you can field right now. Everything is saved in this browser.</p>
        </div>
      </div>

      <div class="toolbar pool-toolbar">
        ${
          embedded
            ? ''
            : `<label>
                <span>Family</span>
                <select id="family-input">
                  ${families.map((family) => `<option value="${escapeAttr(family.id)}" ${state.family === family.id ? 'selected' : ''}>${escapeHtml(family.label)}</option>`).join('')}
                </select>
              </label>`
        }

        <label class="pool-list">
          <span>Pool · fielded · ${poolStats.uniqueCount} entries${poolStats.duplicateCount ? ` · ${poolStats.duplicateCount} duplicates ignored` : ''}</span>
          <textarea id="pool-query-input" rows="10" placeholder="Bulbasaur, Charmander, Squirtle...">${escapeHtml(state.query)}</textarea>
        </label>

        <label class="pool-list">
          <span title="${escapeAttr(DONOR_BOX_TITLE)}">${escapeHtml(donorBoxLabel(donorStats.uniqueCount))}</span>
          <textarea id="donor-query-input" rows="3" placeholder="Ditto, Smeargle, the rest of your PC boxes...">${escapeHtml(state.donorQuery || '')}</textarea>
        </label>
      </div>

      <p class="pool-syntax-lead">Marks an entry can carry:</p>
      <dl class="pool-syntax">
        ${POOL_ENTRY_MARKS.map(([example, effect]) => `
          <div><dt><code>${escapeHtml(example)}</code></dt><dd>${escapeHtml(effect)}</dd></div>`).join('')}
      </dl>

      <div class="actions-row">
        ${renderBadgePicker(state.progression)}
        <label class="team-slots" title="How many of the six party slots the optimizer fills. Set 5 while an egg rides along.">
          <span>Team slots</span>
          <select data-progression-field="teamSlots" data-chip-target="slots">
            ${[6, 5, 4, 3, 2, 1].map((slots) => `<option value="${slots}" ${teamSlotsOf(state.progression?.teamSlots) === slots ? 'selected' : ''}>${slots}</option>`).join('')}
          </select>
        </label>
        ${renderMonotypePicker(state.progression)}
        <button class="view-tab primary-action stable-label" id="optimize-button"${optimizing ? ' aria-busy="true"' : ''}${usageTrustTooltip(state) ? ` title="${escapeAttr(usageTrustTooltip(state))}"` : ''}><span data-label="idle">Normalize + optimize team</span><span data-label="busy">Optimizing...</span></button>
        <button class="view-tab" id="copy-pool-button">Copy pool</button>
        <button class="view-tab" id="export-gamestate-button" title="Copy pool + progression + inventory to the clipboard as JSON. Everything lives in this browser's local storage — one data clear loses it all unless the copy is pasted somewhere safe.">Export gamestate</button>
        <button class="view-tab" id="import-gamestate-button" title="Restore the gamestate export on the clipboard (replaces the current pool and progression). To restore one kept in a file, copy the file's text first.">Import gamestate</button>
        <button class="view-tab" id="generate-availability-button" ${state.result?.lines?.length ? '' : 'disabled'} title="${state.result?.lines?.length ? 'Generate a pasteable list of every available Pokémon, its current move pool, and your held items' : 'Optimize the team first to resolve your pool'}">Generate availability list</button>
        <button class="view-tab danger-button" id="clear-pool-button">Clear saved pool</button>
        ${renderPoolStatus(state, optimizing)}
      </div>

      ${
        // Per-fight lever, so it lives with the per-fight button: set a
        // bias, optimize, fight, clear it.
        renderOpponentTypeBias(state.progression?.opponentTypeBias || {})
      }

      ${renderAvailabilityOutput(state.availabilityText)}
    </section>
  `;
}

const MONOTYPE_TITLE =
  'Field one type only. A Pokémon counts when it has the type or evolves ' +
  'into it, and is never evolved out of it. A Mega counts when it and the ' +
  'Pokémon that Mega Evolves both have the type. Everything else in the ' +
  'pool stays a donor.';

function renderMonotypePicker(progression) {
  const selected = monotypeOf(progression);
  return `
    <label class="monotype-picker" title="${escapeAttr(MONOTYPE_TITLE)}">
      <span>Monotype</span>
      <select data-progression-field="monotype" data-chip-target="monotype">
        <option value="" ${selected ? '' : 'selected'}>Off</option>
        ${analysisTypes().map((type) => `<option value="${escapeAttr(type)}" ${selected === type ? 'selected' : ''}>${escapeHtml(type)}</option>`).join('')}
      </select>
    </label>
  `;
}

// The pool entries a monotype run leaves off the team, named so none goes
// missing from the result without a word.
function renderOutsideMonotype(result, progression) {
  const names = result.outsideMonotype || [];
  const monotype = monotypeOf(progression);
  if (!names.length || !monotype) return '';
  return `<p class="muted">Outside the ${escapeHtml(monotype)} monotype, so not fielded (still donors): ${escapeHtml(names.join(', '))}.</p>`;
}

function renderAvailabilityOutput(availabilityText) {
  if (!availabilityText) return '';

  return `
    <div class="availability-output">
      <div class="availability-output-header">
        <strong>Availability list</strong>
        <span class="availability-output-actions">
          <button type="button" class="view-tab" id="copy-availability-button">Copy</button>
          <button type="button" class="view-tab" id="close-availability-button">Close</button>
        </span>
      </div>
      <textarea id="availability-output-text" rows="12" readonly>${escapeHtml(availabilityText)}</textarea>
    </div>
  `;
}

// The gamestate strip belongs to the result it describes; with no result it
// keeps its place here so the in-place chip refresh always finds it.
function renderEmpty(state) {
  const prompt = !state.query.trim()
    ? 'No team yet. List your Pokémon above, then optimize.'
    : 'No recommendation yet. Click Normalize + optimize team.';
  return `
    <section class="panel" id="team">
      <p class="muted">${prompt}</p>
      ${renderGamestateStrip(state.progression)}
    </section>
  `;
}

function renderResult({
  familyLabel, formatsIndex, keptNames, setDetails, state,
}) {
  const result = state.result;

  if (!result.team.length) {
    return `
      <section class="panel team-results-panel" id="team">
        <h2>Recommended ${escapeHtml(familyLabel)} Team</h2>
        <p class="muted">No viable team picks found from ${result.linesConsidered} resolved input lines.</p>
        ${renderGamestateStrip(state.progression)}
        ${renderOutsideMonotype(result, state.progression)}
        ${renderScoringPoolNote(result)}
      </section>

      ${renderUnresolved(result.unresolved)}
    `;
  }

  // Megas exist from Gen 6 on; a game without them gets no Mega copy.
  const hasMegas = dex().gen >= 6;
  const megaText = result.megaUsed
    ? ` Mega used: ${escapeHtml(result.megaUsed.name)}.`
    : hasMegas
      ? ' No Mega selected.'
      : '';

  const lineUsageByInput = lineUsageByInputId(result.lines);
  const sortedTeam = getSortedTeam(
    result.team,
    state.teamSort,
    state.teamSortDir,
    state.progression,
    lineUsageByInput,
  );
  const progressionStale = Boolean(state.resultProgressionStale);

  const teamPanel = `
    <section class="panel team-results-panel" id="team">
      <div class="panel-header">
        <div>
          <h2 title="Click a row to inspect its set.">Recommended ${escapeHtml(familyLabel)} Team</h2>
          <p>${result.team.length} picks from ${result.linesConsidered} resolved input lines.${megaText}</p>
          ${renderGamestateStrip(state.progression)}
          <p class="muted" data-progression-stale-warning ${progressionStale ? '' : 'hidden'}>Progression changed after this team was optimized. Re-optimize before trusting row scores or legal move notes.</p>
          ${renderOutsideMonotype(result, state.progression)}
          ${result.ignoredLocks?.length ? `<p class="muted">Locked but not fieldable at this progression, so ignored: ${escapeHtml(result.ignoredLocks.join(', '))}.</p>` : ''}
          ${result.ignoredMoveLocks?.length ? `<p class="muted">Braced moves no move in the game answers to, so ignored: ${escapeHtml(result.ignoredMoveLocks.map((lock) => `${lock.name} {${lock.known ? '+' : ''}${lock.move}}`).join(', '))}.</p>` : ''}
        </div>
      </div>
      ${renderSwapAuditCallout(result)}

      <div class="table-wrap">
        <table class="usage-table">
          <thead>
            <tr>
              <th class="num">#</th>
              ${renderSortHeader('current', 'Pick', state)}
              ${renderSortHeader('tier', 'Usage', state)}
              ${renderSortHeader('lead', 'Lead %', state, 'num')}
              ${renderSortHeader('score', 'Score', state, 'num')}
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            ${sortedTeam.map((row, index) => renderTeamRow({ formatsIndex, index, itemRecommendations: state.itemRecommendations, lineUsage: lineUsageByInput.get(row.inputPokemonId), progression: state.progression, progressionStale, row, setDetails })).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  // The bench is its own panel: a full panel break bounds the team table, so
  // scrolling up from the set cards never reads chips as more team.
  const benchLine = renderBenchLine(result, keptNames, formatsIndex);
  const scoringPoolNote = renderScoringPoolNote(result);
  const benchPanel = benchLine || scoringPoolNote
    ? `
    <section class="panel bench-panel" id="bench">
      ${scoringPoolNote}
      ${benchLine}
    </section>
  `
    : '';

  // The constantly-read outputs first (team, then the set cards you act on at
  // the PC), planning views after, diagnostics last. The provenance/perf
  // footer renders at page level, below the progression panel.
  return `
    ${teamPanel}

    ${benchPanel}

    <div id="reborn-team-analysis-root"></div>

    ${renderPostAnalysisSections(state)}
    ${renderExplanationsSection(state)}

    ${renderUnresolved(result.unresolved)}
  `;
}

function renderScoringPoolNote(result) {
  const selection = result.poolSelection;
  if (!selection?.donorOnlyLines && !selection?.duplicateLines) return '';
  const duplicateNote = selection.duplicateLines
    ? ` ${selection.duplicateLines} repeated evolution route${selection.duplicateLines === 1 ? '' : 's'} share${selection.duplicateLines === 1 ? 's' : ''} a bench entry.`
    : '';
  const tailNote = selection.donorOnlyLines
    ? ` The other ${selection.donorOnlyLines} remain listed below and available to breeding, Sketch, interim-donor routes, and usage-team matching.`
    : '';
  return `<p class="muted">Scored ${selection.scoredLines} distinct pool lines in numbered-bench usage order.${duplicateNote}${tailNote}</p>`;
}

/**
 * The analysis step's panels for the run's phase: a notice while it is
 * deferred or skipped, placeholders while it is analyzing, the stability and
 * investment panels once they have landed. Exported for the phase test.
 * @param {!Object} state
 * @return {string}
 */
export function renderPostAnalysisSections(state) {
  return [
    renderPostAnalysisSkippedSection(state),
    renderInvestmentSection(state),
    renderConfidenceSection(state),
  ].join('\n    ');
}

function renderPostAnalysisSkippedSection(state) {
  // Deferred (background-triggered optimize with no persisted copy): the
  // stability sweep + investment projection are two more full optimizer runs
  // — minutes of every-core work — so they only start on request here or on
  // an explicit Optimize click, never from a page load or auto-reoptimize.
  if (state.phase === OptimizePhase.ANALYSIS_DEFERRED) {
    return `
      <section class="panel">
        <h2>Stability and investment</h2>
        <p class="muted">Stability shows how often each pick keeps its seat when the scoring's settings are varied; investment shows which Pokémon are worth training for the next level caps. Each takes a further optimizer run, so they are computed when you click Optimize, not when the page loads or re-optimizes by itself.</p>
        <p><button id="compute-post-analysis-button" type="button">Compute stability and investment</button></p>
      </section>
    `;
  }

  if (state.phase !== OptimizePhase.ANALYSIS_SKIPPED) return '';
  const skipped = state.postAnalysisSkipReason;
  if (!skipped) return '';

  const poolSize = skipped.poolSize || 0;
  const builds = skipped.builds || 0;
  return `
    <section class="panel">
      <h2>Stability and investment</h2>
      <p class="muted">Skipped optional recommendation stability and level-cap investment projections for this large pool (${poolSize} Pokemon, ${builds} candidate builds) to keep the tab responsive. These diagnostics resume automatically at ${skipped.poolLimit} Pokemon / ${skipped.buildLimit} builds or less.</p>
    </section>
  `;
}

// --- Confidence --------------------------------------------------------------
// The recommendation is not "these six, full stop": it is core / likely / flex
// with inclusion frequencies from the robustness sweep, plus the bench mons
// that seat under plausible alternative settings.
function renderConfidenceSection(state) {
  if (state.phase === OptimizePhase.ANALYZING && !state.confidence) {
    return `
      <section class="panel">
        <h2>Recommendation stability</h2>
        <p class="muted">Sweeping alternative model settings…</p>
      </section>
    `;
  }
  const confidence = state.confidence;
  if (!confidence) return '';

  const byTier = { core: [], likely: [], flex: [], fragile: [] };
  for (const member of confidence.members) {
    byTier[member.tier]?.push(member);
  }
  const chip = (member) =>
    `<strong>${escapeHtml(member.inputName)}</strong> ${Math.round(member.frequency * 100)}%`;
  const rows = [];
  if (byTier.core.length)
    rows.push(`<p>Core: ${byTier.core.map(chip).join(' · ')}</p>`);
  if (byTier.likely.length)
    rows.push(`<p>Likely: ${byTier.likely.map(chip).join(' · ')}</p>`);
  if (byTier.flex.length || byTier.fragile.length)
    rows.push(
      `<p>Flex slots (genuine close calls): ${[...byTier.flex, ...byTier.fragile].map(chip).join(' · ')}</p>`,
    );
  if (confidence.alternatives.length) {
    rows.push(
      `<p class="muted">Also seat under some settings: ${confidence.alternatives
        .slice(0, 5)
        .map(
          (alt) =>
            `${escapeHtml(alt.inputName)} ${Math.round(alt.frequency * 100)}%`,
        )
        .join(' · ')}</p>`,
    );
  }
  return `
    <section class="panel">
      <h2>Recommendation stability</h2>
      <p class="muted">Inclusion frequency across ${confidence.settings} settings of every model judgement (usage weight, coverage, utility strictness, readiness gates, friction, ability assumption, shortlist size).</p>
      ${rows.join('\n')}
    </section>
  `;
}

// --- Explanations ------------------------------------------------------------
function renderExplanationsSection(state) {
  const result = state.result;
  if (!result?.team?.length) return '';
  const confidenceByInput = new Map(
    (state.confidence?.members || []).map((member) => [
      member.inputPokemonId,
      member,
    ]),
  );
  const alternativesByInput = new Map(
    (state.confidence?.alternatives || []).map((alt) => [
      alt.inputPokemonId,
      alt,
    ]),
  );

  // Summary lines carry the headline facts (role, seat robustness) so the
  // collapsed list already says something; the details hold the full audit.
  // The picks come in the table's order under the table's names: the form
  // fielded, then the pool entry it comes from.
  const seated = getSortedTeam(
    result.team,
    state.teamSort,
    state.teamSortDir,
    state.progression,
    lineUsageByInputId(result.lines),
  )
    .map((choice) => {
      const fielded =
        getCurrentSpeciesForChoice(choice, state.progression)?.name ||
        choice.name;
      const origin = choice.inputName && choice.inputName !== fielded
        ? ` — from ${escapeHtml(choice.inputName)}`
        : '';
      const confidenceEntry = confidenceByInput.get(choice.inputPokemonId);
      const lines = explainSeatedChoice(choice, result.team, confidenceEntry);
      const headline = [
        choice.currentRole ? String(choice.currentRole).replace(/_/g, ' ') : null,
        confidenceEntry
          ? `seats in ${Math.round(confidenceEntry.frequency * 100)}% of settings`
          : null,
      ]
        .filter(Boolean)
        .join(' · ');
      return `
        <details>
          <summary><strong>${escapeHtml(fielded)}</strong>${origin}${headline ? ` · ${escapeHtml(headline)}` : ''}</summary>
          <ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
        </details>
      `;
    })
    .join('\n');

  const teamIds = new Set(result.team.map((choice) => choice.inputPokemonId));
  const weakestSeat = [...result.team].sort(
    (a, b) => (a.teamScore ?? 0) - (b.teamScore ?? 0),
  )[0];
  const notableBench = (result.lines || [])
    .map((line) => line.best || line.bestNonMega)
    .filter((choice) => choice && !teamIds.has(choice.inputPokemonId))
    .sort((a, b) => (b.teamScore ?? 0) - (a.teamScore ?? 0))
    .slice(0, 5);
  const excluded = notableBench
    .map((choice) => {
      const lines = explainExcludedChoice(
        choice,
        result,
        alternativesByInput.get(choice.inputPokemonId),
      );
      const margin = weakestSeat
        ? Math.round((weakestSeat.teamScore ?? 0) - (choice.teamScore ?? 0))
        : 0;
      const marginNote =
        margin > 0
          ? `−${margin} vs the weakest seat`
          : 'lost on team fit, not raw score';
      return `
        <details>
          <summary>${escapeHtml(choice.inputName)} — benched (${escapeHtml(marginNote)})</summary>
          <ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
        </details>
      `;
    })
    .join('\n');

  return `
    <section class="panel">
      <h2>Why these picks</h2>
      ${seated}
      ${notableBench.length ? `<h3>Notable exclusions</h3>${excluded}` : ''}
    </section>
  `;
}

// --- Investment
// ---------------------------------------------------------------- "Best six
// right now" vs "worth training soon" are different products; future value
// lives HERE, never in selection.
// A score change with its sign. A line's score can fall at a higher cap,
// and "+-3" is what a bare plus made of it.
function signedPoints(value) {
  return value < 0 ? `−${Math.abs(value)}` : `+${value}`;
}

function renderInvestmentSection(state) {
  if (state.phase === OptimizePhase.ANALYZING && !state.investment) {
    return state.confidence
      ? `<section class="panel"><h2>Investment picks</h2><p class="muted">Evaluating the pool at the next level caps…</p></section>`
      : '';
  }
  const plan = state.investment;
  if (!plan) return '';

  // Progressive delivery: the first future cap renders as soon as it lands;
  // this note says the deeper cap is still cooking (hint-grade projections
  // are default-build shortlist runs — see SCORING.md).
  const partialNote = plan.partial
    ? `<p class="muted">Cap ${escapeHtml((plan.pendingCaps || []).join(' / '))} still computing — this list may grow.</p>`
    : '';

  const trainRows = plan.trainSoon
    .slice(0, 8)
    .map((entry) => {
      const bits = [];
      if (entry.evolves) bits.push(`evolves into ${escapeHtml(entry.evolvesInto || '?')}`);
      bits.push(`${signedPoints(entry.gain)} value at cap ${entry.cap}`);
      if (entry.seatsLater) bits.push('projected to SEAT');
      return `<li><strong>${escapeHtml(entry.inputName)}</strong> — ${bits.join(', ')}</li>`;
    })
    .join('');
  const closeRows = plan.closeBench
    .slice(0, 6)
    .map((entry) => `<li>${escapeHtml(entry.inputName)}</li>`)
    .join('');
  const holdRows = plan.holdOff
    .slice(0, 6)
    .map(
      (entry) =>
        `<li>${escapeHtml(entry.inputName)} — ${signedPoints(entry.gain)} at cap ${entry.cap}</li>`,
    )
    .join('');

  return `
    <section class="panel">
      <h2>Level-cap investment projection (caps ${plan.caps.join(' / ')})</h2>
      ${partialNote}
      <p class="muted">Projects only the level cap forward — evolutions and level-up moves that unlock by training. New TMs, tutors, items, and locations from future badges are NOT modeled here.</p>
      ${trainRows ? `<h3>Train for the next caps</h3><ul>${trainRows}</ul>` : ''}
      ${closeRows ? `<h3>Close bench (nearly seat today)</h3><ul>${closeRows}</ul>` : ''}
      ${holdRows ? `<h3>Do not invest yet</h3><ul>${holdRows}</ul>` : `<p class="muted">Nothing else in the pool gains meaningfully at the next caps.</p>`}
    </section>
  `;
}

// --- Provenance --------------------------------------------------------------
function renderProvenanceFooter(manifest, result) {
  const timings = result?.timings;
  if (!manifest && !timings) return '';
  const timingText = timings
    ? ` · resolved in ${(timings.resolveMs / 1000).toFixed(1)}s, searched in ${(timings.searchMs / 1000).toFixed(1)}s`
    : '';
  return `
    <section class="panel">
      <p class="muted fine-print">
        Data: ${escapeHtml(getActiveGame().shortLabel)} ${escapeHtml(manifest?.gameVersions?.[getActiveGame().id] || '?')} ·
        scoring ${escapeHtml(manifest?.scoringVersion || '?')} ·
        signature ${escapeHtml(manifest?.dataSignature || '?')} ·
        built ${escapeHtml((manifest?.generatedAt || '').slice(0, 10))} ·
        build ${escapeHtml(RUNNING_BUILD_ID.slice(0, 7))}${timingText}${renderSwapAuditText(result?.searchPolish)}
      </p>
      ${renderTelemetryDetails()}
    </section>
  `;
}

// The two UNHEALTHY swap-audit outcomes get a visible callout above the team
// table — prominent enough to notice, not a popup. The healthy cases —
// exact search, or audit ran and held — stay footer-only.
function renderSwapAuditCallout(result) {
  const swaps = result?.searchPolish?.swaps || [];
  if (swaps.length) {
    const detail = swaps
      .map((swap) => `${swap.out?.name || swap.out} → ${swap.in?.name || swap.in}`)
      .join(', ');
    return `
      <p class="audit-callout audit-callout--info">
        The quick search seated ${swaps.length === 1 ? 'a beatable pick' : `${swaps.length} beatable picks`};
        the full-pool swap audit corrected this team before display
        (${escapeHtml(detail)}). The table below is the corrected team.
      </p>
    `;
  }
  if (result && result.searchExact === false && !result.searchPolish) {
    return `
      <p class="audit-callout audit-callout--warn">
        This team came from the approximate (shortlist) search and its
        full-pool swap audit did not run — seats may be beatable. Click
        Optimize to re-run with the audit.
      </p>
    `;
  }
  return '';
}

// The swap audit's verdict, including the healthy case: "shortlist held" is
// only reassuring if the reader can see the audit RAN (silence would be
// indistinguishable from "didn't look"). A repair names who came in and why
// the shortlist missed them — the difference between the known blind spot
// (modest individual rank, matched no gate: team-context value the
// individual score can't see) and a heuristic bug (high rank, still missed).
function renderSwapAuditText(searchPolish) {
  if (!searchPolish) return '';
  if (!searchPolish.swaps.length) {
    return ` · swap audit: shortlist held (${searchPolish.audited} lines audited)`;
  }
  const parts = searchPolish.swaps.map((swap) => {
    const attribution = swap.attribution || {};
    const matched = attribution.matched?.length
      ? `matched ${attribution.matched.slice(0, 3).join(', ')}${
        attribution.matched.length > 3
          ? ` +${attribution.matched.length - 3} more`
          : ''
      } but outranked`
      : 'matched no shortlist gate';
    return `${swap.in.name} in for ${swap.out.name}, +${swap.gain} (ranked ${attribution.rank}/${attribution.of}; ${matched})`;
  });
  return ` · swap audit: ${searchPolish.swaps.length} repair${
    searchPolish.swaps.length === 1 ? '' : 's'
  } — ${escapeHtml(parts.join('; '))}`;
}

// Accumulated in-browser performance percentiles:
// p50/p90/p95 resolve and search time segmented by cache temperature AND
// pool-size bucket, for this build/scoring/data only (stale samples from
// before a deploy are excluded, not averaged in), plus this machine's core
// count. "Copy performance report" yields redacted JSON for bug filings; raw
// samples are exportable from the console via __TEAM_TELEMETRY__.
function renderTelemetryDetails() {
  let summary;
  try {
    summary = getTelemetrySummary();
  } catch {
    return '';
  }
  if (!summary || !summary.total) return '';
  const ms = (value) =>
    value == null ? '–' : value >= 10_000 ? `${(value / 1000).toFixed(1)}s` : `${value}ms`;
  const dist = (d) => `${ms(d.p50)} / ${ms(d.p90)} / ${ms(d.p95)}`;
  const range = (r) => (r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`);
  const labels = { cold: 'cold', warm: 'warm cache', result: 'result-cache hit' };
  const rows = summary.segments
    .map(
      (segment) => `
        <tr>
          <td>${escapeHtml(labels[segment.cache] || segment.cache)}</td>
          <td>${escapeHtml(segment.poolBucket)}</td>
          <td>${segment.n}</td>
          <td>${dist(segment.resolveMs)}</td>
          <td>${dist(segment.searchMs)}</td>
          <td>${segment.totalMs ? dist(segment.totalMs) : '–'}</td>
          <td>${range(segment.builds)} (${escapeHtml(segment.buildBucket)})</td>
        </tr>`,
    )
    .join('');
  const staleNote = summary.stale
    ? ` · ${summary.stale} run${summary.stale === 1 ? '' : 's'} from previous builds excluded`
    : '';
  // Phase attribution of the most recent completed run: the "where did my
  // wait actually go" line.
  let lastRunLine = '';
  try {
    const samples = loadTelemetrySamples();
    const last = samples[samples.length - 1];
    if (last?.phases) {
      const parts = Object.entries(last.phases)
        .map(([key, value]) => `${key} ${ms(value)}`)
        .join(' · ');
      const totals = [
        last.totalMs != null ? `team on screen ${ms(last.totalMs)}` : '',
        last.movesetMs != null ? `movesets ${ms(last.movesetMs)}` : '',
        last.fullMs != null ? `everything ${ms(last.fullMs)}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      lastRunLine = `<p>Last run: ${escapeHtml(parts)}${totals ? ` — ${escapeHtml(totals)}` : ''}</p>`;
    }
  } catch {
    lastRunLine = '';
  }
  return `
    <details class="muted fine-print" ${detailsStateAttrs('telemetry', false)}>
      <summary>Performance (${summary.total} run${summary.total === 1 ? '' : 's'} on this build${summary.cores ? `, ${summary.cores} cores` : ''})</summary>
      <div class="table-wrap"><table>
        <thead>
          <tr><th>cache</th><th>pool</th><th>n</th><th>resolve p50/p90/p95</th><th>search p50/p90/p95</th><th>total p50/p90/p95</th><th>builds</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table></div>
      ${lastRunLine}
      <p>
        <button id="copy-perf-report-button" type="button">Copy performance report</button>
        — redacted JSON (timings, workload sizes, versions; no pool or team content)${staleNote}.
        Raw samples: <code>__TEAM_TELEMETRY__.samples()</code> in the console; <code>.clear()</code> resets.
      </p>
    </details>
  `;
}

const SHORT_FORMAT = {
  gen7anythinggoes: 'AG',
  gen7ubers: 'Ubers',
  gen7ou: 'OU',
  gen7uu: 'UU',
  gen7ru: 'RU',
  gen7nu: 'NU',
  gen7pu: 'PU',
  gen7zu: 'ZU',
  gen7nfe: 'NFE',
  gen7lc: 'LC',
  gen7doublesubers: 'D-Ubers',
  gen7doublesou: 'DOU',
  gen7doublesuu: 'DUU',
};

// A tier's short name: the table's, else its format's label without the
// generation ("Gen 7 Mono Fire" reads "Mono Fire"), which every format the
// usage data ranks on has.
function shortFormat(formatId, formatsIndex = []) {
  if (SHORT_FORMAT[formatId]) return SHORT_FORMAT[formatId];
  const label = formatsIndex.find((format) => format.id === formatId)?.label;
  return label ? label.replace(/^Gen \d+ /, '') : formatId;
}

/**
 * One compact line under the team table listing the resolved input lines
 * that did NOT make the team, grouped by the tier where each line's best
 * form first reaches real usage. So a wall of identical 0.0% headline scores
 * becomes a readable "AG 1500 — Ekans 0.1%, … · AG 0 — Patrat 0.1%". Kept
 * entries (Larvesta* in the pool) carry the owner's mark; nothing here says
 * what to cut, since the owner once read a worst-fit flag as exactly that.
 * @param {!Object} result An optimizer result carrying team and lines.
 * @param {!Set<string>=} keptNames Normalized input names marked kept.
 * @param {!Array<!Object>=} formatsIndex The formats index, for tier names.
 * @return {string} The bench line's HTML.
 */
export function renderBenchLine(
  result,
  keptNames = new Set(),
  formatsIndex = [],
) {
  const selectedInputIds = new Set(
    result.team.map((choice) => choice.inputPokemonId),
  );
  const scoredEntries = [];
  const scoredEntryByInputId = new Map();

  for (const line of result.lines || []) {
    const representative = line.best || line.bestNonMega;
    if (!representative) continue;
    const ceiling = getLineCeilingRanking(line.candidates);
    const trace = ceiling ? null : getLineTraceRanking(line.candidates);
    const entry = {
      representative,
      ceiling,
      // Only lines with no meaningful tier anywhere get a trace label — the
      // ceiling keeps sole authority over everything above the bar.
      trace,
      displayKey:
        ceiling?.pokemonId ||
        trace?.pokemonId ||
        representative.pokemonId ||
        representative.inputPokemonId,
      scored: true,
    };
    scoredEntries.push(entry);
    scoredEntryByInputId.set(representative.inputPokemonId, entry);
  }

  const selectedDisplayKeys = new Set(
    [...selectedInputIds]
      .map((inputId) => scoredEntryByInputId.get(inputId)?.displayKey)
      .filter(Boolean),
  );
  const benchByDisplayKey = new Map();
  for (const entry of scoredEntries) {
    if (selectedInputIds.has(entry.representative.inputPokemonId)) continue;
    if (selectedDisplayKeys.has(entry.displayKey)) continue;
    const current = benchByDisplayKey.get(entry.displayKey);
    if (!current || preferBenchEntry(entry, current)) {
      benchByDisplayKey.set(entry.displayKey, entry);
    }
  }

  // Large-pool selection retains a compact usage receipt for every unscored
  // entry. Merge that tail back into the visible list without resolving its
  // builds or feeding it to the team search.
  for (const poolEntry of result.poolUsageEntries || []) {
    if (poolEntry.scored) continue;
    if (selectedDisplayKeys.has(poolEntry.displayKey)) continue;
    if (benchByDisplayKey.has(poolEntry.displayKey)) continue;
    benchByDisplayKey.set(poolEntry.displayKey, {
      representative: {
        inputPokemonId: poolEntry.inputPokemonId,
        inputName: poolEntry.inputName,
        pokemonId: poolEntry.displayPokemonId,
        name: poolEntry.displayName,
      },
      ceiling: poolEntry.ceiling,
      trace: poolEntry.trace,
      displayKey: poolEntry.displayKey,
      scored: false,
    });
  }
  const bench = [...benchByDisplayKey.values()];
  if (!bench.length) return '';

  // The chip names the form that EARNED the group's tier and usage — the
  // line's best-ranked form — not the representative you'd field (a Rattata
  // line fields Raticate, but its meaningful tier is Rattata's own FEAR
  // usage). The fielded representative moves to the tooltip.
  const chipFormName = (entry) =>
    entry.ceiling?.name || entry.trace?.name || entry.representative.name;

  // Two different input lines can share a chip form — disambiguate with the
  // input name instead of rendering two identical chips.
  const nameCounts = new Map();
  for (const entry of bench) {
    const name = chipFormName(entry);
    nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
  }

  // Group by tier (best form's first-meaningful tier), ordered shallow → deep.
  // Below-the-bar lines form a TAIL after every meaningful group: labelled
  // with their best trace row at the relaxed seen-within-N-games horizon
  // ("ZU 1500 (30)"), and only lines with no usage anywhere keep the honest
  // "no usage data" bucket at the very end.
  const groups = new Map();
  for (const entry of bench) {
    const c = entry.ceiling;
    const t = entry.trace;
    const key = c
      ? `${c.formatId}/${c.cutoff}`
      : t
        ? `trace:${t.formatId}/${t.cutoff}/${t.games}`
        : 'none';
    if (!groups.has(key)) {
      groups.set(key, {
        tierRank: c ? c.tierRank : Infinity,
        formatId: (c || t)?.formatId,
        cutoff: (c || t)?.cutoff,
        hasSignal: Boolean(c),
        games: t?.games ?? null,
        // The trace row's position on the format×cutoff ladder — the SAME
        // tier ordering the meaningful groups sort by.
        traceTierRank: t?.tierRank ?? Infinity,
        maxTraceValue: 0,
        entries: [],
      });
    }
    const group = groups.get(key);
    if (t && t.value > group.maxTraceValue) group.maxTraceValue = t.value;
    group.entries.push(entry);
  }

  // Box-position numbering: bench chips in display order are numbered 1–120,
  // four PC boxes' worth (30 slots each), each box in its own colour — so
  // sorting a box by descending usage tier is reading numbers off rather than
  // re-deriving the order, and the box a chip lands in is visible at a glance.
  const BOX_SIZE = 30;
  const MAX_BENCH_INDEX = BOX_SIZE * 4;
  let numberedBenchPosition = 0;

  // Ordering: meaningful tiers shallow → deep first; then the trace tail by
  // games ascending (fewer games to 50%-see one = stronger signal), and
  // WITHIN a horizon by the same ladder order as everything else — shallower
  // tier first (UU 0 (65) before ZU 1630 (65)); "no usage data" dead last.
  const groupOrder = (a, b) => {
    if (a.hasSignal !== b.hasSignal) return a.hasSignal ? -1 : 1;
    if (a.hasSignal) return a.tierRank - b.tierRank;
    const aTrace = a.games != null;
    const bTrace = b.games != null;
    if (aTrace !== bTrace) return aTrace ? -1 : 1;
    if (!aTrace) return 0;
    return a.games - b.games || a.traceTierRank - b.traceTierRank;
  };

  const segments = [...groups.values()]
    .sort(groupOrder)
    .map((group) => {
      group.entries.sort(
        (a, b) =>
          ((b.ceiling || b.trace)?.value || 0) -
            ((a.ceiling || a.trace)?.value || 0) ||
          chipFormName(a).localeCompare(chipFormName(b)),
      );

      const tier = shortFormat(group.formatId, formatsIndex);
      const label = group.hasSignal
        ? `${tier} ${group.cutoff}`
        : group.games != null
          ? `${tier} ${group.cutoff} (${group.games})`
          : 'no usage data';

      const chips = group.entries
        .map((entry) => {
          const { representative, ceiling } = entry;
          if (entry.scored) numberedBenchPosition += 1;
          const boxIndex =
            entry.scored && numberedBenchPosition <= MAX_BENCH_INDEX
              ? `<span class="bench-index bench-index--box${Math.floor((numberedBenchPosition - 1) / BOX_SIZE)}">${numberedBenchPosition}.</span> `
              : '';
          const isKept = keptNames.has(
            normalizeName(representative.inputName),
          );
          const formName = chipFormName(entry);
          const fieldsAs =
            representative.name !== formName
              ? ` · fields as ${representative.name}`
              : '';
          const usage = ceiling
            ? ` <em>${truncatePercent(ceiling.value)}</em>`
            : '';
          const classes = `bench-chip${isKept ? ' kept' : ''}`;
          const collides =
            (nameCounts.get(formName) || 0) > 1 &&
            representative.inputName &&
            representative.inputName !== formName;
          const chipName = collides
            ? `${formName} (${representative.inputName})`
            : formName;
          // The star reads without colour; the underline is the mark fill.
          const keptMark = isKept ? ' ★' : '';
          const keptNote = isKept
            ? ' · kept: marked * in the pool, yours to hold onto whatever the bench says'
            : '';
          const unscoredNote = entry.scored
            ? ''
            : ' · outside the 126-line scored working set; still available for donors and usage-team matching';
          return `<button type="button" class="${classes}" data-lock-input="${escapeAttr(representative.inputName)}" title="from input ${escapeHtml(representative.inputName)}${escapeHtml(fieldsAs)}${escapeHtml(keptNote)}${escapeHtml(unscoredNote)} · click to lock into the team">${boxIndex}${escapeHtml(chipName)}${keptMark}${usage}</button>`;
        })
        .join('');

      // Trace tiers explain their parenthetical: it's a visibility horizon,
      // not a usage percent, and the reader shouldn't have to know the
      // formula to read it.
      const tierTitle =
        group.games != null
          ? ` title="Below the meaningful-usage bar (50% chance of being seen within 25 games ≈ 2.7%) in every tier. Best trace signal: ~${truncatePercent(group.maxTraceValue)} here — 50% chance of being seen within ${group.games} games."`
          : '';
      // A tier names the chips after it, to the next tier: said to a
      // screen reader by the group, and to the eye by the colon and the
      // rule between groups.
      return `<span class="bench-group" role="group" aria-label="${escapeAttr(label)}"><span class="bench-tier" aria-hidden="true"${tierTitle}>${escapeHtml(label)}:</span><span class="bench-chips">${chips}</span></span>`;
    })
    .join('');

  return `
    <div class="bench-line">
      <span class="bench-label">Not selected · by best meaningful tier:</span>
      <span class="bench-items">${segments}</span>
    </div>
  `;
}

function preferBenchEntry(candidate, current) {
  const candidateExact =
    candidate.representative.inputPokemonId === candidate.displayKey;
  const currentExact =
    current.representative.inputPokemonId === current.displayKey;
  if (candidateExact !== currentExact) return candidateExact;
  return candidate.representative.inputName.localeCompare(
    current.representative.inputName,
  ) < 0;
}

// Usage is truncated, not rounded, so the displayed figure never overstates
// the underlying usage.
function truncatePercent(value) {
  return `${(Math.floor((value || 0) * 10) / 10).toFixed(1)}%`;
}

function renderItemRec(item) {
  if (!item) return '';

  let qualifier;
  let title;

  if (item.fallback) {
    qualifier = 'fallback';
    title = 'No commonly-run item owned; filled from your spare inventory.';
  } else if (item.proxy) {
    qualifier =
      typeof item.usage === 'number'
        ? `~${formatItemPercent(item.usage)} proxy`
        : 'proxy';
    title = item.seed
      ? "Reborn Field Seed; demand proxied from this Pokémon's terrain-seed usage."
      : `${getActiveGame().shortLabel} type Gem; competitive demand proxied from the matching Z-Crystal.`;
  } else if (typeof item.usage === 'number') {
    qualifier = formatItemPercent(item.usage);
    title =
      "Share of this Pokémon's observed competitive sets holding this item.";
  } else {
    qualifier = 'situational';
    title =
      "Seen on this Pokémon's sets but without a headline usage share — a real option, just not a statistically ranked one.";
  }

  if (item.unburden) {
    qualifier = qualifier ? `${qualifier}, Unburden` : 'Unburden';
  }

  return `<div class="representative-note item-rec-note"${title ? ` title="${escapeAttr(title)}"` : ''}>Item: ${escapeHtml(item.name)}${qualifier ? ` (${escapeHtml(qualifier)})` : ''}</div>`;
}

// Sub-2% item usage keeps a decimal so a genuine 0.4% never rounds to a
// misleading "(0%)".
function formatItemPercent(value) {
  return value >= 2 ? `${Math.round(value)}%` : `${value.toFixed(1)}%`;
}

// `cellClass` is the class the column's cells carry ("num" for figures).
function renderSortHeader(sortBy, label, state, cellClass = '') {
  const active = state.teamSort === sortBy;
  const arrow = active ? (state.teamSortDir === 'asc' ? ' ▲' : ' ▼') : '';

  return `
    <th${cellClass ? ` class="${cellClass}"` : ''}${sortAttr(active, state.teamSortDir)}>
      <button class="sort-header-button ${active ? 'active' : ''}" data-team-sort="${escapeHtml(sortBy)}">
        ${escapeHtml(label)}${arrow}
      </button>
    </th>
  `;
}

function renderTeamRow({
  formatsIndex,
  index,
  itemRecommendations,
  lineUsage = null,
  progression,
  progressionStale,
  row,
  setDetails,
}) {
  const selected = setDetails.isSelected(row.pokemonId);
  const currentSpecies = getCurrentSpeciesForChoice(row, progression);
  const currentName = currentSpecies?.name || row.name;
  // "from Burmy@20 (Female, in buildings)" — what it takes for the input mon
  // to become the current form. Empty when the input isn't its pre-evolution.
  const evolutionNote = describeEvolutionPath(
    row.inputPokemonId,
    currentSpecies?.id,
  );
  // What the pick becomes is named only when the representative genuinely
  // lies AHEAD of the current form. A representative that is a
  // PRE-evolution (a Noivern pick whose usage bundle is Noibat's) is the
  // pick's past, not its future.
  const eventualDiffers = Boolean(currentSpecies?.representativeIsFuture);
  // Under the name, as the set card says it: where the pick comes from and
  // what it will be. A column of its own was a dash on most rows.
  const pathNote = [
    row.inputName && row.inputName !== currentName
      ? `from ${row.inputName}${evolutionNote}`
      : null,
    eventualDiffers
      ? `→ ${row.name} later${row.isMega ? ' (Mega slot)' : ''}`
      : null,
  ].filter(Boolean).join(' · ');
  const note = progressionStale
    ? 'Progression changed; re-optimize for current scores and legal move notes.'
    : row.note || '';
  const recommendedItem = itemRecommendations?.[teamMemberKey(row)];

  return `
    <tr
      class="team-pick-row ${selected ? 'selected-row' : ''}"
      data-pool-set-id="${escapeHtml(row.pokemonId)}"
      data-team-input-id="${escapeHtml(row.inputPokemonId)}"
      data-team-pokemon-id="${escapeHtml(row.pokemonId)}"
      title="Inspect ${escapeHtml(row.name)} set"
    >
      <td class="num rank">${index + 1}</td>
      <td class="pick">
        <button type="button" class="row-link" aria-pressed="${selected}"><strong>${escapeHtml(currentName)}</strong></button>
        <button type="button" class="set-card-jump" data-jump-set-card="${escapeAttr(currentSpecies?.id || row.pokemonId)}" aria-label="${escapeAttr(`${currentName}'s moves`)}" title="Jump to this pick's recommended set below">moves ↓</button>
        <button type="button" class="set-card-jump" data-lock-toggle="${escapeAttr(row.inputName || '')}" data-lock-state="${row.locked ? 'locked' : 'free'}" aria-label="${escapeAttr(`${row.locked ? 'Unlock' : 'Lock'} ${currentName}`)}" title="${row.locked ? 'Unlock this pick so the optimizer may reconsider its slot' : 'Lock this pick into the team and re-optimize the other slots'}">${row.locked ? 'unlock' : 'lock'}</button>
        ${pathNote ? `<div class="representative-note">${escapeHtml(pathNote)}</div>` : ''}
        ${renderItemRec(recommendedItem)}
      </td>
      <td class="usage">${renderMeaningfulUsage(row, formatsIndex, lineUsage)}</td>
      <td class="num">${formatPercent(row.bundle?.leads?.value)}</td>
      <td class="num">${Number.isFinite(row.score) ? Math.round(row.score).toLocaleString() : ''}</td>
      <td class="notes" data-team-note>${escapeHtml(note)}</td>
    </tr>

    ${
      selected
        ? `<tr class="team-builder-set-row"><td colspan="6"><div id="team-builder-set-details-root"></div></td></tr>`
        : ''
    }
  `;
}

// The pick's FIRST MEANINGFUL usage tier ("AG 1760 · 1.1%"), not its usage at
// the top tier — "0.00 at AG 1760" says nothing about a mon that owns PU. The
// headline top-tier source (with months of data) moves to the tooltip.
// The pick's LINE's usage, as the bench shows it: the best form's first
// meaningful tier, else its trace. A Pidgeotto fielded because the Mega slot
// went elsewhere still ranks through Pidgeot-Mega, and that form is named
// when it is not the row's own.
function renderMeaningfulUsage(row, formatsIndex, lineUsage = null) {
  const { ranking, trace, form } = rowUsageSignals(row, lineUsage);
  const headline = renderSource(row.bundle?.usage, formatsIndex);
  const earned = form ? ` ${escapeHtml(form)}` : '';
  if (!ranking || typeof ranking.value !== 'number') {
    // Below the meaningful bar everywhere: same relaxed seen-within-N-games
    // treatment as the bench tail — "ZU 1500 (65)" reads "at its ZU-1500
    // usage, even odds of seeing one within 65 games" — from the resolver
    // index's trace row. Honest "no usage data" only when the form has no
    // recorded usage at all.
    const games = trace ? gamesToLikelySee(trace.value) : null;
    if (trace && games != null) {
      const label = `${shortFormat(trace.formatId, formatsIndex)} ${trace.cutoff} (${games})`;
      return `<span class="muted" title="${escapeAttr(`Below the meaningful-usage bar (50% chance of being seen within 25 games ≈ 2.7%) in every tier. Best trace signal: ~${truncatePercent(trace.value)} here — 50% chance of being seen within ${games} games. Best available: ${headline || 'none'}`)}">${escapeHtml(label)}${earned}</span>`;
    }
    return `<span class="muted" title="${escapeAttr(`No recorded usage in any tier. Best available: ${headline || 'none'}`)}">no usage data</span>`;
  }
  const label = `${shortFormat(ranking.formatId, formatsIndex)} ${ranking.cutoff}`;
  return `<span title="${escapeAttr(`First meaningful tier of the line's best form. Best available: ${headline || 'none'}`)}">${escapeHtml(label)} · ${escapeHtml(truncatePercent(ranking.value))}${form ? ` <span class="muted">${escapeHtml(form)}</span>` : ''}</span>`;
}

function renderSelectedSetDetails({ app, pokemonIndex, setDetails, state }) {
  const detailsRoot = app.querySelector('#team-builder-set-details-root');
  if (!detailsRoot) return;

  const selected = getSelectedTeamChoice({ setDetails, state });

  if (!selected) {
    detailsRoot.innerHTML = '';
    return;
  }

  const detail = setDetails.getDetail();
  const currentSpecies = getCurrentSpeciesForChoice(
    selected,
    state.progression,
  );

  renderMovesetPanel(detailsRoot, {
    selectedPokemonName: selected.name,
    movesetEntry: detail,
    lookupLabel: detail ? setDetails.describeSource(detail) : '',
    // The set is sourced from the mon's first meaningful usage tier, which is
    // why this evolution stage was chosen over (or instead of) another.
    // Surface that tier's usage so the pick is legible — but only when the
    // shown set actually came from the ranking tier (guard against the
    // deepest-tier fallback and cross-family sourcing, where the number
    // wouldn't match).
    sourceUsageLabel: describeSourceUsage(selected.bundle?.ranking, detail),
    aggregate: true,
    stitched: Boolean(detail?.stitched),
    status: setDetails.getStatus(),
  });

  const legalMovesRoot = document.createElement('div');
  legalMovesRoot.dataset.rebornLegalMovesRoot = 'true';
  detailsRoot.appendChild(legalMovesRoot);
  renderLegalMovesPanel(legalMovesRoot, {
    currentSpecies,
    movesetEntry: detail,
    pokemonIndex,
    poolQuery: withDonors(state.query, state.donorQuery),
    pokemonId: selected.pokemonId,
    pokemonName: selected.name,
    progression: state.progression,
  });

  if (setDetails.getMessage()) {
    detailsRoot.insertAdjacentHTML(
      'afterbegin',
      `<section class="panel"><p class="muted">${escapeHtml(setDetails.getMessage())}</p></section>`,
    );
  }
}

function getSelectedTeamChoice({ setDetails, state }) {
  const selectedPokemonId = setDetails.getSelectedPokemonId();

  if (!selectedPokemonId || !state.result?.team?.length) return null;

  return (
    state.result.team.find((row) => row.pokemonId === selectedPokemonId) || null
  );
}

/**
 * @param {!Array<!Object>} team
 * @param {string} sortBy Column key.
 * @param {string=} sortDir "asc" or "desc".
 * @return {!Array<!Object>} A sorted copy; the input team is not mutated.
 */
/**
 * The columns the team table sorts by; the first is the default, and the
 * only one a name-less saved sort falls back to.
 */
const TEAM_SORTS = Object.freeze(['score', 'current', 'tier', 'lead']);

/**
 * @param {?string} value A saved or linked sort column.
 * @return {string} That column when the table still has it, else the
 *     default.
 */
export const teamSortOf = (value) =>
  (TEAM_SORTS.includes(value) ? value : TEAM_SORTS[0]);

export function getSortedTeam(
  team,
  sortBy,
  sortDir = 'desc',
  progression = {},
  lineUsageByInput = null,
) {
  const rows = [...team];
  const direction = sortDir === 'asc' ? 1 : -1;
  const currentName = (row) =>
    getCurrentSpeciesForChoice(row, progression)?.name || row.name;
  // The tier sort reads the LINE's signals, like the usage column.
  const signalsOf = new Map(rows.map((row) => [
    row,
    rowUsageSignals(row, lineUsageByInput?.get(row.inputPokemonId)),
  ]));

  rows.sort((a, b) => {
    let primary;

    if (sortBy === 'lead') {
      primary = compareNumber(a.bundle?.leads?.value, b.bundle?.leads?.value);
    } else if (sortBy === 'tier') {
      // "Descending" = best tier first (lowest tierRank), then highest usage
      // within the tier — AG 1760 1.14%, AG 1760 1.12%, PU 1500 1.58%, ...
      // Unranked rows form a trace TAIL after every ranked one, ordered the
      // same way as the bench display: seen-within-N games ascending, then
      // the tier ladder, then trace usage; no-trace rows dead last.
      const rankOf = (row) => signalsOf.get(row).ranking?.tierRank ?? Infinity;
      const valueOf = (row) =>
        typeof signalsOf.get(row).ranking?.value === 'number'
          ? signalsOf.get(row).ranking.value
          : -Infinity;
      const traceGamesOf = (row) => {
        const trace = signalsOf.get(row).trace;
        const games = trace ? gamesToLikelySee(trace.value) : null;
        return games == null ? Infinity : games;
      };
      const traceRankOf = (row) =>
        signalsOf.get(row).trace?.tierRank ?? Infinity;
      const traceValueOf = (row) =>
        typeof signalsOf.get(row).trace?.value === 'number'
          ? signalsOf.get(row).trace.value
          : -Infinity;
      primary =
        compareNumber(rankOf(b), rankOf(a)) ||
        compareNumber(valueOf(a), valueOf(b)) ||
        compareNumber(traceGamesOf(b), traceGamesOf(a)) ||
        compareNumber(traceRankOf(b), traceRankOf(a)) ||
        compareNumber(traceValueOf(a), traceValueOf(b));
    } else if (sortBy === 'current') {
      primary = currentName(a).localeCompare(currentName(b));
    } else {
      primary = compareNumber(a.score, b.score);
    }

    if (primary !== 0) return primary * direction;

    return (
      compareNumber(b.score, a.score) ||
      compareNumber(b.bundle?.usage?.value, a.bundle?.usage?.value) ||
      a.name.localeCompare(b.name)
    );
  });

  return rows;
}

function compareNumber(a, b) {
  const safeA = typeof a === 'number' ? a : -Infinity;
  const safeB = typeof b === 'number' ? b : -Infinity;

  return safeA === safeB ? 0 : safeA - safeB;
}

function renderUnresolved(unresolved = []) {
  if (!unresolved.length) return '';

  return `
    <section class="panel">
      <h2>Unresolved inputs</h2>
      <p class="muted">${unresolved.map((line) => escapeHtml(line.inputName)).join(', ')}</p>
    </section>
  `;
}

function renderSource(source, formatsIndex) {
  if (!source) return '';

  const label =
    formatsIndex.find((format) => format.id === source.formatId)?.label ||
    source.formatId;

  return `${escapeHtml(label)} @ ${source.cutoff} (${source.monthsPresent}/${source.monthsAvailable} mo)`;
}

function formatPercent(value) {
  return typeof value === 'number' ? value.toFixed(2) : '';
}

// The mon's usage at the tier its set was sourced from, for the detail pane —
// only when that tier matches the meaningful-tier ranking (so the percentage
// genuinely describes the "Movesets from …" source shown beside it).
function describeSourceUsage(ranking, detail) {
  if (!ranking || !detail || typeof ranking.value !== 'number') return '';
  if (
    ranking.formatId !== detail.formatId ||
    ranking.cutoff !== detail.cutoff
  ) {
    return '';
  }
  return `${formatPercent(ranking.value)}% usage at this tier`;
}

