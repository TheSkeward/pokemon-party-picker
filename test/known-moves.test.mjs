// Known moves: "Riolu {+Bullet Punch}" in the pool says the Pokémon in hand
// already knows the move, as a wild or gift Pokémon may arrive with an egg
// move long before the daycare opens. The move is available now at no cost,
// on the Pokémon and on what it evolves into, whatever its routes; it is not
// a lock, so the builder seats it only on its merits.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bestChoice,
  lineFor,
  loadShared,
  progressionAt,
  runPool,
} from './helpers/harness.mjs';

const {
  normalizePoolText,
  parseKnownMoves,
  parseLockedMoves,
} = await import('../src/teamBuilder/pool-parsing.js');
const {
  knownMovesByPokemonId,
  lockedMovesByPokemonId,
  unknownMoveLocks,
  withPoolAnnotations,
} = await import('../src/teamBuilder/input-groups.js');
const { getAvailableMoves, knownMoveIdsFor, loadLegalMoveData } =
  await import('../src/playthrough/legal-moves.js');
const { computeSetReadiness } = await import(
  '../src/playthrough/set-readiness.js',
);

// Badge 1 with the daycare shut: Riolu's Bullet Punch is an egg move only.
const early = progressionAt({ badge: 1, levelCap: 25 });
const ids = (moves) => moves.map((move) => move.id);
const knows = (progression, byPokemon) => ({
  ...progression,
  knownMovesByPokemon: byPokemon,
});

test('a plus inside the braces marks a known move, apart from the locks', async () => {
  const { pokemonIndex } = await loadShared();
  const query = 'riolu {+Bullet Punch / Crunch}, Eevee';
  const normalized = normalizePoolText(query, pokemonIndex);
  // The locks lead the braces and the known moves follow with their plus,
  // so the text survives the normalize before every optimize.
  assert.equal(normalized, 'Eevee\nRiolu {Crunch / +Bullet Punch}');
  assert.equal(normalizePoolText(normalized, pokemonIndex), normalized);
  assert.deepEqual(
    [...parseKnownMoves(normalized, pokemonIndex)],
    [['riolu', ['Bullet Punch']]],
  );
  assert.deepEqual(
    [...parseLockedMoves(normalized, pokemonIndex)],
    [['riolu', ['Crunch']]],
  );
  assert.deepEqual(knownMovesByPokemonId(query, pokemonIndex), {
    riolu: ['bulletpunch'],
  });
  assert.deepEqual(lockedMovesByPokemonId(query, pokemonIndex), {
    riolu: ['crunch'],
  });
  assert.deepEqual(
    withPoolAnnotations({ levelCap: '25' }, query, pokemonIndex)
      .knownMovesByPokemon,
    { riolu: ['bulletpunch'] },
  );
  // A plain entry carries no braces at all.
  assert.equal(
    normalizePoolText('Riolu {+Bullet Punch}', pokemonIndex),
    'Riolu {+Bullet Punch}',
  );
  // Written both ways, a move is both known and locked.
  const both = 'Riolu {Bullet Punch / +Bullet Punch}';
  assert.equal(normalizePoolText(both, pokemonIndex), both);
  assert.deepEqual(knownMovesByPokemonId(both, pokemonIndex), {
    riolu: ['bulletpunch'],
  });
  assert.deepEqual(lockedMovesByPokemonId(both, pokemonIndex), {
    riolu: ['bulletpunch'],
  });
});

test('a known name no move answers to is reported as it was written', async () => {
  const { pokemonIndex } = await loadShared();
  assert.deepEqual(
    unknownMoveLocks('Riolu {+Bulet Punch / Thunderwav}', pokemonIndex),
    [
      { name: 'Riolu', move: 'Thunderwav' },
      { name: 'Riolu', move: 'Bulet Punch', known: true },
    ],
  );
  assert.deepEqual(knownMovesByPokemonId('Riolu {+Bulet Punch}', pokemonIndex), {});
});

test('a known egg move is available before the daycare, on what it becomes', async () => {
  const riolu = await loadLegalMoveData('riolu');
  assert.ok(!ids(getAvailableMoves(riolu, early)).includes('bulletpunch'));

  const progression = knows(early, { riolu: ['bulletpunch'] });
  const bulletPunch = getAvailableMoves(riolu, progression)
    .find((move) => move.id === 'bulletpunch');
  assert.ok(bulletPunch, 'Bullet Punch is available');
  assert.deepEqual(
    bulletPunch.availableSources.map((source) => source.kind),
    ['known'],
  );
  assert.equal(bulletPunch.delayedEvolution, false);
  assert.equal(bulletPunch.evolveAfter, null);

  // The Lucario it evolves into keeps the move; another line has none.
  const lucario = await loadLegalMoveData('lucario');
  assert.ok(ids(getAvailableMoves(lucario, progression)).includes('bulletpunch'));
  assert.deepEqual(knownMoveIdsFor(progression, 'lucario'), ['bulletpunch']);
  assert.deepEqual(knownMoveIdsFor(progression, 'eevee'), []);
});

test('a known move leads the sources of a move with routes of its own', async () => {
  // Force Palm is Riolu's own level-up move by the cap.
  const riolu = await loadLegalMoveData('riolu');
  const plain = getAvailableMoves(riolu, early)
    .find((move) => move.id === 'forcepalm');
  assert.ok(plain, 'Force Palm is learnable by the cap');
  const known = getAvailableMoves(
    riolu, knows(early, { riolu: ['forcepalm'] }),
  ).find((move) => move.id === 'forcepalm');
  assert.deepEqual(
    known.availableSources.map((source) => source.kind),
    ['known', ...plain.availableSources.map((source) => source.kind)],
  );
});

test('a known move the learnset lacks still counts: the move is on the Pokémon', async () => {
  const riolu = await loadLegalMoveData('riolu');
  assert.ok(!riolu.moves.some((move) => move.id === 'spore'));
  const spore = getAvailableMoves(riolu, knows(early, { riolu: ['spore'] }))
    .find((move) => move.id === 'spore');
  assert.ok(spore, 'Spore is available');
  assert.equal(spore.type, 'Grass');
  assert.equal(spore.category, 'Status');
  assert.deepEqual(
    spore.availableSources.map((source) => source.kind),
    ['known'],
  );
  // A bare Hidden Power names no type to plan with.
  assert.ok(
    !ids(getAvailableMoves(riolu, knows(early, { riolu: ['hiddenpower'] })))
      .some((id) => id.startsWith('hiddenpower')),
  );
});

test('the readiness line calls a known lock ready, not an egg to wait for', async () => {
  const riolu = await loadLegalMoveData('riolu');
  const locked = { ...early, lockedMovesByPokemon: { riolu: ['bulletpunch'] } };
  const waiting = computeSetReadiness({
    legalMoveData: riolu,
    availableMoves: getAvailableMoves(riolu, locked),
    topSet: null,
    progression: locked,
  }).lockedMoves[0];
  assert.equal(waiting.status, 'later');
  assert.equal(waiting.eggOnly, true);
  assert.match(waiting.detail, /egg move — needs the daycare/);

  const known = knows(locked, { riolu: ['bulletpunch'] });
  const ready = computeSetReadiness({
    legalMoveData: riolu,
    availableMoves: getAvailableMoves(riolu, known),
    topSet: null,
    progression: known,
  });
  assert.deepEqual(
    ready.lockedMoves.map((move) => [move.id, move.status, move.detail]),
    [['bulletpunch', 'ready', 'already known']],
  );
});

test('the optimizer builds with a known move, and seats it when it is also locked', async () => {
  const plain = bestChoice(
    await runPool({ pool: ['Riolu'], progression: early }), 'Riolu',
  );
  assert.ok(!plain.legalityProfile.sourceCounts.known);

  const known = bestChoice(
    await runPool({ pool: ['Riolu {+Bullet Punch}'], progression: early }),
    'Riolu',
  );
  assert.equal(known.legalityProfile.sourceCounts.known, 1);
  assert.deepEqual(
    known.legalityProfile.recommendedMoves
      .filter((move) => move.locked)
      .map((move) => move.id),
    [],
  );

  // Locked alone, the egg move waits; known as well, it seats first.
  const lockOnly = bestChoice(
    await runPool({ pool: ['Riolu {Bullet Punch}'], progression: early }),
    'Riolu',
  );
  assert.ok(
    !lockOnly.legalityProfile.recommendedMoves
      .some((move) => move.id === 'bulletpunch'),
  );
  const both = await runPool({
    pool: ['Riolu {Bullet Punch / +Bullet Punch}'], progression: early,
  });
  const seated = bestChoice(both, 'Riolu');
  for (const build of [seated, ...(seated.buildAlternatives || [])]) {
    assert.equal(
      build.legalityProfile.recommendedMoves[0].id, 'bulletpunch',
      build.buildKey,
    );
  }
  assert.deepEqual(both.ignoredMoveLocks, []);
});

test('an entry with a known move fields itself, not what its line could hatch', async () => {
  const daycare = {
    ...progressionAt({ badge: 5, levelCap: 50 }),
    daycareUnlocked: true,
    moveRelearnerUnlocked: true,
  };
  const candidates = async (entry) =>
    lineFor(await runPool({ pool: [entry], progression: daycare }), 'Vaporeon')
      .candidates.map((row) => row.candidate?.id);
  assert.ok((await candidates('Vaporeon')).includes('espeon'));
  assert.ok(!(await candidates('Vaporeon {+Wish}')).includes('espeon'));
});
