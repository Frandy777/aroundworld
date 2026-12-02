import type { Answer } from '../src/shared/types.ts';
import { defaultAnswer as engineFallback, validateAnswer, type Game, type Host } from '../src/worker/game.ts';
import type { OpenAsk } from './types.ts';

export { engineFallback, validateAnswer };

interface SimulationHooks {
  emit: Host['emit'];
  answerImmediately?: (ask: OpenAsk) => boolean;
  onTelemetry?: Host['onTelemetry'];
  stopAtTurn?: Host['stopAtTurn'];
}

export function simulationHost({ emit, answerImmediately, onTelemetry, stopAtTurn }: SimulationHooks) {
  let pending: OpenAsk | null | undefined;
  let failure: { error: unknown } | undefined;
  let wake: (() => void) | undefined;
  const publish = (ask: OpenAsk | null) => {
    pending = ask;
    wake?.();
    wake = undefined;
  };
  const host: Host = {
    emit, onTelemetry, stopAtTurn, online: () => true, bot: () => false, anyOnline: () => false, save() {}, dev: false,
    onAsk(ask) { if (!answerImmediately?.(ask)) publish(ask); },
  };
  return {
    host,
    track(run: Promise<void>) {
      void run.then(() => publish(null), (error: unknown) => { failure = { error }; publish(null); });
    },
    async nextAsk(): Promise<OpenAsk | null> {
      if (pending === undefined) await new Promise<void>((resolve) => { wake = resolve; });
      if (failure) throw failure.error;
      const ask = pending ?? null;
      if (ask) pending = undefined;
      return ask;
    },
  };
}

export function answerAsk(game: Game, ask: OpenAsk, answer: Answer): void {
  game.answer(ask.player, ask.id, answer);
  if (game.openAskEvent) throw new Error(`Engine rejected answer for ask ${ask.id} (${ask.prompt.k})`);
}

