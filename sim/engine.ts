import type { Answer, Prompt } from '../src/shared/types.ts';
import * as engine from '../src/worker/game.ts';
import type { Game, Host } from '../src/worker/game.ts';
import type { OpenAsk } from './types.ts';

// The worker bundle exposes these module-local functions from its in-memory copy of the engine.
export const { simulationCheck: validateAnswer, simulationFallback: engineFallback } = engine as typeof engine & {
  simulationCheck(prompt: Prompt, answer: unknown): Answer | undefined;
  simulationFallback(prompt: Prompt): Answer;
};

export function simulationHost(emit: Host['emit'] = () => {}): Host {
  return { emit, online: () => true, bot: () => false, anyOnline: () => false, save() {}, dev: false };
}

export async function nextAsk(game: Game, readFailure: () => unknown = () => undefined): Promise<OpenAsk | null> {
  const maxMicrotasks = 10_000;
  for (let iteration = 0; iteration < maxMicrotasks; iteration++) {
    const failure = readFailure();
    if (failure !== undefined) throw failure;
    const ask = game.openAskEvent;
    if (ask?.t === 'ask') return ask;
    if (game.S.over) return null;
    await Promise.resolve();
  }
  throw new Error(`Engine did not reach an ask or finish in round ${game.S.round}`);
}

export function answerAsk(game: Game, ask: OpenAsk, answer: Answer): void {
  game.answer(ask.player, ask.id, answer);
  if (game.openAskEvent) throw new Error(`Engine rejected answer for ask ${ask.id} (${ask.prompt.k})`);
}

