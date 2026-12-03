import { workerData } from 'node:worker_threads';
import { setVisits, steadyStateVisits, type VisitProbabilities } from '../src/worker/ai/visits.ts';
import type { WorkerJob } from './types.ts';

export type { VisitProbabilities };

const visits = (workerData as WorkerJob | null)?.visits ?? steadyStateVisits();
setVisits(visits);

export const { landProb, passProb, jailRate } = visits;
