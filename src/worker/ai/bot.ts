import type { BotStrategy } from '../../shared/protocol';
import type { Answer } from '../../shared/types';
import { Game, defaultAnswer, type Host, type Saved } from '../game';
import { immediateOutcomes, legalActions, type Dice, type OpenAsk } from './actions';
import { evaluate, shouldRedrawNews } from './policy';

async function scoreOutcome(
  game: Game, saved: Saved, ask: OpenAsk, answer: Answer, strategy: BotStrategy, startRound: number, dice?: Dice,
): Promise<number> {
  const startTurnIndex = saved.checkpoint.turnIndex;
  const casinoVisitId = ask.prompt.k === 'casino' ? ask.prompt.view.visitId : undefined;
  let cashBeforeWager = 0, cashAfterWager: number | undefined;
  let steps = 0, nextDie = 0;
  let done = false, wake: (() => void) | undefined, failure: { error: unknown } | undefined;
  const finish = () => {
    done = true;
    wake?.();
    wake = undefined;
  };
  const rng = () => {
    if (dice && nextDie < dice.length) return (dice[nextDie++] - 0.5) / 6;
    return 0.5;
  };
  const host: Host = {
    emit(event) {
      if (steps && cashAfterWager === undefined && casinoVisitId !== undefined) {
        const view = event.t === 'casino' ? event.view
          : event.t === 'ask' && event.prompt.k === 'casino' && event.prompt.view.stage === 'again' ? event.prompt.view : undefined;
        if (view?.visitId === casinoVisitId) {
          const pendingGain = view.stage === 'cash' ? 0 : view.rolls.at(-1)?.[2] ?? 0;
          cashAfterWager = fork.S.players[ask.player].cash + pendingGain;
        }
      }
    },
    online: () => true,
    bot: () => false,
    anyOnline: () => false,
    save() {},
    dev: false,
    stopAtTurn: (round, turnIndex) => round > startRound || turnIndex !== startTurnIndex,
    onAsk(pending) {
      if (steps === 0) {
        if (pending.id !== ask.id || pending.player !== ask.player || pending.prompt.k !== ask.prompt.k) {
          failure = { error: new Error(`bot-replay-missed-ask:${ask.id}:${ask.prompt.k}`) };
          finish();
          return;
        }
        if (pending.prompt.k === 'casino') {
          cashBeforeWager = fork.S.players[ask.player].cash + (pending.prompt.view.rolls.at(-1)?.[2] ?? 0);
        }
        steps++;
        fork.answer(pending.player, pending.id, answer);
        return;
      }
      // Cash out an open casino follow-up so the pending payout is credited to cash before evaluation.
      if (pending.prompt.k === 'casino' && pending.prompt.view.stage === 'again') {
        steps++;
        fork.answer(pending.player, pending.id, { act: 'cash' });
        return;
      }
      finish();
    },
  };
  const fork = new Game(host, saved.checkpoint, { checkpointing: false, silent: true, rng, match: game.match });
  try {
    void fork.replay(saved).then(finish, (error: unknown) => { failure = { error }; finish(); });
    if (!done) await new Promise<void>((resolve) => { wake = resolve; });
    if (failure) throw failure.error;
    if (!steps) throw new Error(`bot-replay-incomplete:${ask.id}:${ask.prompt.k}`);
    const casinoLiquidity = casinoVisitId === undefined ? undefined
      : { cashBeforeWager, cashAfterWager: cashAfterWager ?? fork.S.players[ask.player].cash };
    return evaluate(fork.S, ask.player, startRound, casinoLiquidity, game.match).utility[strategy];
  } finally {
    fork.dispose();
  }
}

/** Pick an action for a bot using the shared board-valuation model and 1-step lookahead. */
export async function decideBotAction(game: Game, ask: OpenAsk, strategy: BotStrategy, random = Math.random): Promise<Answer> {
  const { prompt } = ask;
  if (prompt.k === 'roll' && !game.S.economy) return true;
  if (prompt.k === 'news') return shouldRedrawNews(prompt.card, game.S, ask.player, game.match);
  const actions = legalActions(ask, game.S, random, game.match);
  if (actions.length <= 1) return actions[0] ?? defaultAnswer(prompt);

  const saved = game.saved;
  const startRound = game.S.round;
  let bestAnswer = actions[0];
  let bestScore = -Infinity;

  for (const candidate of actions) {
    const outcomes = immediateOutcomes(ask, candidate);
    let weightedUtility = 0, totalWeight = 0;
    for (const { dice, weight } of outcomes) {
      weightedUtility += weight * await scoreOutcome(game, saved, ask, candidate, strategy, startRound, dice);
      totalWeight += weight;
    }
    const score = weightedUtility / totalWeight;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestAnswer = candidate;
    }
  }

  // All six Lucky Casino numbers have identical EV; pick one at random so bots feel natural.
  if (prompt.k === 'casino' && prompt.view.variant === 'lucky' && bestAnswer && typeof bestAnswer === 'object' && 'act' in bestAnswer && bestAnswer.act === 'roll') {
    return { ...bestAnswer, pickedNumber: 1 + Math.floor(random() * 6) };
  }
  return bestAnswer;
}
