import type { Answer, Ev } from '../src/shared/types.ts';
import { Game, type Saved } from '../src/worker/game.ts';
import { legalActions } from './actions.ts';
import { answerAsk, nextAsk, simulationHost } from './engine.ts';
import { evaluate, playoutAction, type Evaluation } from './policy.ts';
import { deriveSeed, randomFrom, withRandom } from './rng.ts';
import { PERSONAS, type DecisionProbe, type OpenAsk, type Persona, type RolloutConfig } from './types.ts';

interface Trajectory extends Evaluation { stepLimited: boolean }

async function trajectory(
  saved: Saved, ask: OpenAsk, answer: Answer, startRound: number, config: RolloutConfig, seed: number,
): Promise<Trajectory> {
  return withRandom(randomFrom(seed), async () => {
    const horizonRound = startRound + config.horizonRounds;
    let boundary: Evaluation | undefined;
    const host = simulationHost((event: Ev) => {
      if (event.t === 'turn' && event.round >= horizonRound && !boundary) {
        boundary = evaluate(fork.S, ask.player, startRound);
      }
    });
    const fork = new Game(host, structuredClone(saved.checkpoint));
    const policyRandom = randomFrom(deriveSeed(seed, 0));
    let failure: unknown;
    try {
      void fork.resume({ ...saved, tape: structuredClone(saved.tape) }).catch((error: unknown) => { failure = error; });
      // An empty replay tape can suppress the boundary ask event, even though the pending ask exists.
      let pending = await nextAsk(fork, () => failure);
      if (pending?.id !== ask.id || pending.player !== ask.player || pending.prompt.k !== ask.prompt.k) {
        throw new Error(`Replay missed ask ${ask.id} (${ask.prompt.k})`);
      }
      answerAsk(fork, pending, answer);
      let steps = 1;
      pending = await nextAsk(fork, () => failure);
      while (pending && !boundary && fork.S.round < horizonRound && steps < config.maxRolloutSteps) {
        const actions = legalActions(pending, fork.S, policyRandom);
        answerAsk(fork, pending, playoutAction(pending, fork.S, actions, policyRandom));
        steps++;
        pending = await nextAsk(fork, () => failure);
      }
      return {
        ...(boundary ?? evaluate(fork.S, ask.player, startRound)),
        stepLimited: !!pending && !boundary && fork.S.round < horizonRound,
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
  const trajectories: Trajectory[][] = actions.map(() => []);
  for (let sampleIndex = 0; sampleIndex < config.rolloutsPerAction; sampleIndex++) {
    const seed = deriveSeed(decisionSeed, sampleIndex);
    for (const [actionIndex, answer] of actions.entries()) {
      trajectories[actionIndex].push(await trajectory(saved, ask, answer, startRound, config, seed));
    }
  }

  const personaWinners: Record<Persona, number> = { rational: 0, averse: 0, gambler: 0, shark: 0 };
  let bestIndex = 0, secondIndex = 0, normalizedUtilityGap = 0;
  for (const utilityPersona of PERSONAS) {
    const scores = trajectories.map((samples) => samples.reduce((sum, sample) => sum + sample.utility[utilityPersona], 0) / samples.length);
    const [best, second] = scores.map((_, index) => index).sort((left, right) => scores[right] - scores[left]);
    personaWinners[utilityPersona] = best;
    if (utilityPersona === persona) {
      bestIndex = best;
      secondIndex = second;
      normalizedUtilityGap = (scores[best] - scores[second]) / Math.max(1, Math.abs(scores[best]), Math.abs(scores[second]));
    }
  }

  const best = trajectories[bestIndex], second = trajectories[secondIndex];
  let strictWins = 0, ties = 0;
  for (const [index, sample] of best.entries()) {
    const difference = sample.utility[persona] - second[index].utility[persona];
    if (Math.abs(difference) <= 1e-9) ties++;
    else if (difference > 0) strictWins++;
  }
  const pairedWinShare = (strictWins + 0.5 * ties) / best.length;
  const margin = (metric: 'win' | 'firstPlace') => (best.filter((sample) => sample[metric]).length - second.filter((sample) => sample[metric]).length) / best.length;
  const tension = pairedWinShare >= 0.85 ? 'noBrainer' : pairedWinShare < 0.65 ? 'closeCall' : 'intermediate';
  return {
    answer: actions[bestIndex],
    probe: {
      personaWinners, normalizedUtilityGap, pairedDominance: pairedWinShare, tension,
      winRateMargin: margin('win'), horizonWinRateMargin: margin('firstPlace'),
      rollouts: config.rolloutsPerAction * actions.length,
      stepLimitedRollouts: trajectories.flat().filter((sample) => sample.stepLimited).length,
    },
  };
}
