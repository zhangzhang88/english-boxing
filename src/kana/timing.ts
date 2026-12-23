// The time to answer adapts to the player: it follows how fast they answer
// right, with room to spare, shrinks as they get quicker and grows when the
// clock beats them. The camera needs more time than the keys: the classifier
// sees a punch only once it is thrown, a few tenths of a second late.

export type InputMode = "camera" | "keys";

/** The timing of an input mode, for single kana or for whole words (which take longer to read). */
export type TimingKey = InputMode | `${InputMode}-words`;

export function timingKey(mode: InputMode, words: boolean): TimingKey {
  return words ? `${mode}-words` : mode;
}

export interface Timing {
  /** The smoothed time of the right answers, in seconds. */
  reaction: number;
  /** The time to answer now, in seconds. */
  limit: number;
}

const BOUNDS: Record<TimingKey, { min: number; max: number; start: number; slack: number }> = {
  camera: { min: 2.6, max: 10, start: 7, slack: 0.9 },
  keys: { min: 1.5, max: 9, start: 6, slack: 0.5 },
  "camera-words": { min: 3.5, max: 15, start: 10, slack: 1.2 },
  "keys-words": { min: 2.2, max: 14, start: 9, slack: 0.8 },
};

export function initialTiming(mode: TimingKey): Timing {
  const b = BOUNDS[mode];
  return { reaction: b.start / 1.6, limit: b.start };
}

/** Adapt the timing after an answer (`seconds` is how long it took; null on a timeout). */
export function adaptTiming(timing: Timing, mode: TimingKey, right: boolean, seconds: number | null): Timing {
  const b = BOUNDS[mode];
  let { reaction, limit } = timing;
  if (seconds === null) {
    // NOTE: Too slow: give clearly more time, at once.
    reaction = Math.max(reaction, limit / 1.6);
    limit = limit * 1.2;
  } else if (right) {
    reaction = reaction * 0.75 + seconds * 0.25;
    const target = reaction * 1.5 + b.slack;
    // NOTE: Shrink gently, but grow at once when the right answers came late.
    limit = target < limit ? limit * 0.85 + target * 0.15 : target;
  } else {
    // NOTE: A wrong answer under pressure: ease off a little.
    limit = limit * 1.05;
  }
  return { reaction, limit: Math.min(b.max, Math.max(b.min, limit)) };
}
