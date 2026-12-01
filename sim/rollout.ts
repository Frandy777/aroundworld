import type { Answer } from '../src/shared/types.ts';
import { Game, type Saved } from '../src/worker/game.ts';
import { answerAsk, simulationHost } from './engine.ts';
import { evaluate, playoutAction, type Evaluation } from './policy.ts';
import { deriveSeed, randomFrom, withRandom } from './rng.ts';
import { PERSONAS, type DecisionProbe, type OpenAsk, type Persona, type RolloutConfig } from './types.ts';

interface Trajectory extends Evaluation { stepLimited: boolean }
type Dice = readonly [number, number];
// Dice weights count ordered pairs and are normalized over the outcome classes for each seed.
interface Outcome { dice?: Dice; weight: number }

function immediateOutcomes({ prompt }: OpenAsk, answer: Answer): Outcome[] {
  if (prompt.k !== 'casino' || !answer || typeof answer !== 'object' || !('act' in answer) || answer.act !== 'roll') {
    return [{ weight: 1 }];
  }
  const { variant, stage, rolls } = prompt.view;
  if (variant === 'lucky') {
    const pickedNumber = answer.pickedNumber ?? 6;
    const miss = pickedNumber === 1 ? 2 : 1;
    return [
      { dice: [miss, pickedNumber <= 2 ? 3 : 2], weight: 25 },
      { dice: [pickedNumber, miss], weight: 10 },
      { dice: [pickedNumber, pickedNumber], weight: 1 },
    ];
  }

  const previous = stage === 'again' ? rolls.at(-1) : undefined;
  const outcomesByResult = new Map<number | 'jail', Outcome>();
  for (let dieA = 1; dieA <= 6; dieA++) {
    for (let dieB = 1; dieB <= 6; dieB++) {
      const sum = dieA + dieB;
      const jailed = previous && sum > 7
        && ((dieA === previous[0] && dieB === previous[1]) || (dieA === previous[1] && dieB === previous[0]));
      const key = jailed ? 'jail' : sum;
      const outcome = outcomesByResult.get(key);
      if (outcome) outcome.weight++;
      else outcomesByResult.set(key, { dice: [dieA, dieB], weight: 1 });
    }
  }
  return [...outcomesByResult.values()];
}

async function trajectory(
  saved: Saved, ask: OpenAsk, answer: Answer, startRound: number, config: RolloutConfig, seed: number, dice?: Dice,
): Promise<Trajectory> {
  let engineRandom = randomFrom(seed);
  let forcedDice: Dice | undefined, nextCasinoDie = 0;
  const random = () => {
    if (!forcedDice) return engineRandom();
    const die = forcedDice[nextCasinoDie++];
    if (nextCasinoDie === forcedDice.length) forcedDice = undefined;
    return (die - 0.5) / 6;
  };
  return withRandom(random, async () => {
    const horizonRound = startRound + config.horizonRounds;
    const startTurnIndex = saved.checkpoint.turnIndex;
    const stopAtTurn = (round: number, turnIndex: number) => round > horizonRound || (round === horizonRound && turnIndex >= startTurnIndex);
    const playerCount = saved.checkpoint.S.players.length;
    let turnSlot = startTurnIndex, extraTurns = 0;
    let policyRandom = randomFrom(deriveSeed(seed, 0));
    let steps = 0;
    const casinoVisitId = ask.prompt.k === 'casino' ? ask.prompt.view.visitId : undefined;
    let cashBeforeWager = 0, cashAfterWager: number | undefined;
    const replayMissedAsk = () => new Error(`Replay missed ask ${ask.id} (${ask.prompt.k})`);
    const simulation = simulationHost({
      emit(event) {
        if (steps && cashAfterWager === undefined && casinoVisitId !== undefined) {
          const view = event.t === 'casino' ? event.view
            : event.t === 'ask' && event.prompt.k === 'casino' && event.prompt.view.stage === 'again' ? event.prompt.view : undefined;
          if (view?.visitId === casinoVisitId) {
            // The engine publishes the roll before crediting the payout. Cash-out is emitted after crediting it.
            const pendingGain = view.stage === 'cash' ? 0 : view.rolls.at(-1)?.[2] ?? 0;
            cashAfterWager = fork.S.players[ask.player].cash + pendingGain;
          }
        }
        if (event.t !== 'turn' || stopAtTurn(event.round, event.turnIndex)) return;
        forcedDice = undefined; // A failed wager payment can end the turn before any dice are drawn.
        // Keep later turns paired even when a choice adds a prompt or dice draw to an earlier turn.
        const nextSlot = (event.round - startRound) * playerCount + event.turnIndex;
        extraTurns = nextSlot === turnSlot ? extraTurns + 1 : 0;
        turnSlot = nextSlot;
        const turnSeed = deriveSeed(deriveSeed(seed, turnSlot), extraTurns);
        engineRandom = randomFrom(turnSeed);
        policyRandom = randomFrom(deriveSeed(turnSeed, 0));
      },
      answerImmediately(pending) {
        if (!steps) {
          if (pending.id !== ask.id || pending.player !== ask.player || pending.prompt.k !== ask.prompt.k) throw replayMissedAsk();
          if (pending.prompt.k === 'casino') {
            // The previous roll's payout is still pending when the engine asks whether to continue.
            cashBeforeWager = fork.S.players[ask.player].cash + (pending.prompt.view.rolls.at(-1)?.[2] ?? 0);
          }
          answerAsk(fork, pending, answer);
          forcedDice = dice;
        } else {
          if (steps >= config.maxRolloutSteps) return false;
          answerAsk(fork, pending, playoutAction(pending, fork.S, policyRandom));
        }
        steps++;
        return true;
      },
      stopAtTurn,
    });
    const fork = new Game(simulation.host, saved.checkpoint, { checkpointing: false, silent: true });
    try {
      simulation.track(fork.replay(saved));
      const pending = await simulation.nextAsk();
      if (!steps) throw replayMissedAsk();
      const casinoLiquidity = casinoVisitId === undefined ? undefined
        : { cashBeforeWager, cashAfterWager: cashAfterWager ?? fork.S.players[ask.player].cash };
      return {
        ...evaluate(fork.S, ask.player, startRound, casinoLiquidity),
        stepLimited: !!pending,
      };
    } finally {
      fork.dispose();
    }
  });
}

export async function rolloutAction(
  game: Game, ask: OpenAsk, actions: Answer[], persona: Persona, config: RolloutConfig, decisionSeed: number,
): Promise<{ answer: Answer; probe: DecisionProbe }> {
  const startRound = game.S.round, saved = game.saved;
  const outcomesByAction = actions.map((answer) => immediateOutcomes(ask, answer));
  const weightPerSeed = (outcomes: Outcome[]) => outcomes.reduce((total, { weight }) => total + weight, 0);
  let rollouts = 0, stepLimitedRollouts = 0;
  const sampleActions = async (actionIndices: number[], seedCount: number, seedOffset: number) => {
    const samplesByAction = actionIndices.map((): Trajectory[][] => []);
    for (let seedIndex = 0; seedIndex < seedCount; seedIndex++) {
      const seed = deriveSeed(decisionSeed, seedOffset + seedIndex);
      for (const [sampleIndex, actionIndex] of actionIndices.entries()) {
        const samples: Trajectory[] = [];
        for (const { dice } of outcomesByAction[actionIndex]) {
          const sample = await trajectory(saved, ask, actions[actionIndex], startRound, config, seed, dice);
          samples.push(sample);
          rollouts++;
          stepLimitedRollouts += Number(sample.stepLimited);
        }
        samplesByAction[sampleIndex].push(samples);
      }
    }
    return samplesByAction;
  };

  const actionIndices = actions.map((_, index) => index);
  const selection = await sampleActions(actionIndices, config.rolloutsPerAction, 0);
  const rankActions = (utilityPersona: Persona) => {
    const scores = selection.map((samples, actionIndex) => {
      const outcomes = outcomesByAction[actionIndex];
      let totalUtility = 0;
      for (const continuation of samples) {
        for (const [outcomeIndex, { weight }] of outcomes.entries()) {
          totalUtility += weight * continuation[outcomeIndex].utility[utilityPersona];
        }
      }
      return totalUtility / (samples.length * weightPerSeed(outcomes));
    });
    return [...actionIndices].sort((left, right) => scores[right] - scores[left]);
  };
  const [bestIndex, secondIndex] = rankActions(persona);
  const [best, second] = config.probeRollouts > 0
    ? await sampleActions([bestIndex, secondIndex], config.probeRollouts, config.rolloutsPerAction)
    : [selection[bestIndex], selection[secondIndex]];
  const probePersonas = config.probeRollouts > 0 && actions.length === 2;
  const personaUtilityGaps = PERSONAS.map(() => 0);

  const bestOutcomes = outcomesByAction[bestIndex], secondOutcomes = outcomesByAction[secondIndex];
  const pairedOutcomes = bestOutcomes.length > 1 ? bestOutcomes : secondOutcomes;
  let bestUtility = 0, secondUtility = 0, pairedWins = 0, winMargin = 0, horizonLeadMargin = 0;
  for (const [seedIndex, bestContinuation] of best.entries()) {
    const secondContinuation = second[seedIndex];
    for (const [outcomeIndex, { weight }] of pairedOutcomes.entries()) {
      // Cashing out has one continuation per seed, shared across all of the roll's outcomes.
      const bestSample = bestContinuation[outcomeIndex] ?? bestContinuation[0];
      const secondSample = secondContinuation[outcomeIndex] ?? secondContinuation[0];
      const difference = bestSample.utility[persona] - secondSample.utility[persona];
      bestUtility += weight * bestSample.utility[persona];
      secondUtility += weight * secondSample.utility[persona];
      pairedWins += weight * (Math.abs(difference) <= 1e-9 ? 0.5 : Number(difference > 0));
      winMargin += weight * (Number(bestSample.win) - Number(secondSample.win));
      horizonLeadMargin += weight * (Number(bestSample.firstPlace) - Number(secondSample.firstPlace));
      if (probePersonas) {
        for (const [index, utilityPersona] of PERSONAS.entries()) {
          personaUtilityGaps[index] += weight * (bestSample.utility[utilityPersona] - secondSample.utility[utilityPersona]);
        }
      }
    }
  }
  const personaWinners = Object.fromEntries(PERSONAS.map((utilityPersona, index) => {
    if (!probePersonas) return [utilityPersona, utilityPersona === persona ? bestIndex : rankActions(utilityPersona)[0]];
    const gap = personaUtilityGaps[index];
    if (gap === 0) return [utilityPersona, Math.min(bestIndex, secondIndex)];
    return [utilityPersona, gap > 0 ? bestIndex : secondIndex];
  })) as Record<Persona, number>;
  const totalWeight = best.length * weightPerSeed(pairedOutcomes);
  const normalizedUtilityGap = (bestUtility - secondUtility) / Math.max(totalWeight, Math.abs(bestUtility), Math.abs(secondUtility));
  const pairedWinShare = pairedWins / totalWeight;
  const tension = pairedWinShare >= 0.85 ? 'noBrainer' : pairedWinShare < 0.65 ? 'closeCall' : 'intermediate';
  return {
    answer: actions[bestIndex],
    probe: {
      personaWinners, normalizedUtilityGap, pairedDominance: pairedWinShare, tension,
      winRateMargin: winMargin / totalWeight, horizonWinRateMargin: horizonLeadMargin / totalWeight,
      rollouts, stepLimitedRollouts,
    },
  };
}
