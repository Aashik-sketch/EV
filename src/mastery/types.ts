// Shared types for the Mastery 2.0 engine. Compiled to js/mastery/*.js with `npm run build`.
export type Dim = 'recall' | 'understanding' | 'procedure' | 'transfer' | 'calibration' | 'durability' | 'efficiency';
export const DIMS: Dim[] = ['recall', 'understanding', 'procedure', 'transfer', 'calibration', 'durability', 'efficiency'];

export type Kind = 'recall' | 'explain' | 'procedure' | 'transfer' | 'mutation' | 'viva';

export type ErrorClass = 'concept' | 'formula' | 'sign' | 'unit' | 'condition' | 'arithmetic' | 'recall' | 'reading' | 'rushed';

export type Stage = 'new' | 'exploring' | 'practicing' | 'stable' | 'transfer-ready' | 'durable';
export const STAGES: Stage[] = ['new', 'exploring', 'practicing', 'stable', 'transfer-ready', 'durable'];

// One consented learning event ("Cognitive Flight Recorder"). Compact on purpose: no raw chat text.
export interface Evidence {
  id: string;
  course: string;
  concept: string;
  kind: Kind;
  correct: number;        // 0..1 credit
  confidence: number | null; // 0..1, what the student said before seeing the answer
  hints: number;
  secs: number;
  error: ErrorClass | null;
  at: number;              // ms epoch
}

export interface ConceptState {
  p: number;            // BKT probability the skill is known
  stability: number;    // days; memory half-life-like constant
  last: number;         // ms of last practice (0 = never)
  attempts: number;
  correct: number;
  dims: Record<Dim, number>;
  independentDays: number[]; // day numbers with an unaided success
  lastHints: number;
  lastConfidence: number;
  lastSecs: number;
  brierSum: number;
  brierN: number;
  bestGapSuccessDays: number; // longest gap (days) followed by an unaided success
}
