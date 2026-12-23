// The questions: which kana comes next, and the six readings to choose from
// (the right one, one of a kana which looks or sounds alike, and four of other
// kana of the level). Every option is a real reading of some kana.

import { pickMisreadings } from "./words";
import { ALL_READINGS, lookalikeReadings, soundalikeReadings, type Kana, type Level } from "./data";

/** The six moves, in the order of the answer slots. */
export const PUNCHES = ["hook_left", "hook_right", "uppercut_left", "uppercut_right", "kick_left", "kick_right"] as const;
export type Punch = (typeof PUNCHES)[number];

export const PUNCH_LABELS: Record<Punch, string> = {
  hook_left: "左摆拳",
  hook_right: "右摆拳",
  uppercut_left: "左上勾拳",
  uppercut_right: "右上勾拳",
  kick_left: "左踢腿",
  kick_right: "右踢腿",
};

export interface Question {
  readonly kana: Kana;
  /** The reading of each slot (see PUNCHES). */
  readonly options: readonly string[];
  readonly answer: number;
  /** Which slot holds the look-alike, for the stats. */
  readonly similar: number;
}

/** How well the player knows a kana. */
export interface KanaStat {
  seen: number;
  correct: number;
  /** The recent misses count more: decays with every right answer. */
  trouble: number;
}

export type Random = () => number;

function pick<T>(items: readonly T[], random: Random): T {
  return items[Math.floor(random() * items.length)];
}

export function shuffle<T>(items: T[], random: Random): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** The kana of a level with their weights: its own kana, and those of the levels before it, if it reviews. */
export function poolOf(levels: readonly Level[], index: number): { kana: Kana; weight: number }[] {
  const level = levels[index];
  const pool = new Map<string, { kana: Kana; weight: number }>();
  for (const k of level.kana) {
    pool.set(k.glyph, { kana: k, weight: 3 });
  }
  if (level.review) {
    for (let i = 0; i < index; i++) {
      for (const k of levels[i].kana) {
        if (!pool.has(k.glyph)) {
          pool.set(k.glyph, { kana: k, weight: 1 });
        }
      }
    }
  }
  return [...pool.values()];
}

export class Quiz {
  private last: string[] = [];

  constructor(
    private readonly pool: { kana: Kana; weight: number }[],
    private readonly stats: Record<string, KanaStat>,
    private readonly random: Random = Math.random,
    private readonly words = false,
  ) {
    if (pool.length === 0) {
      throw new Error("A quiz needs at least one kana.");
    }
  }

  /** The next question: the kana the player has trouble with come more often, the last few not at all. */
  next(): Question {
    const recent = new Set(this.last.slice(-Math.min(3, this.pool.length - 1)));
    const candidates = this.pool.filter((p) => !recent.has(p.kana.glyph));
    const weights = candidates.map((p) => {
      const stat = this.stats[p.kana.glyph];
      const fresh = stat === undefined || stat.seen < 2 ? 1.5 : 1;
      return p.weight * fresh * (1 + 2 * (stat?.trouble ?? 0));
    });
    let r = this.random() * weights.reduce((a, b) => a + b, 0);
    let chosen = candidates[candidates.length - 1].kana;
    for (let i = 0; i < candidates.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        chosen = candidates[i].kana;
        break;
      }
    }
    this.last.push(chosen.glyph);
    return this.words ? makeWordQuestion(chosen, this.random) : makeQuestion(chosen, this.pool.map((p) => p.kana.reading), this.random);
  }
}

/**
 * The question of a kana: its reading, the reading of a kana which looks or
 * sounds alike, and four readings of other kana, preferably of the level
 * (`others`), so that the player must know them all.
 */
export function makeQuestion(kana: Kana, others: readonly string[] = [], random: Random = Math.random): Question {
  const lookalikes = lookalikeReadings(kana.glyph);
  const soundalikes = soundalikeReadings(kana.reading);
  const similar =
    lookalikes.length > 0 && (soundalikes.length === 0 || random() < 0.7) ? pick(lookalikes, random) : pick(soundalikes, random);
  const taken = new Set([kana.reading, similar]);
  const fromLevel = shuffle([...new Set(others)].filter((r) => !taken.has(r)), random);
  // NOTE: A small level has too few kana: take the readings of others of the same shape (e.g., "kya" for "sho").
  const shape = (r: string) => (r.length === 3 && r[1] === "y") || ["sha", "shu", "sho", "cha", "chu", "cho", "ja", "ju", "jo"].includes(r);
  const fromAll = shuffle(
    [...ALL_READINGS].filter((r) => !taken.has(r) && !fromLevel.includes(r) && shape(r) === shape(kana.reading)),
    random,
  );
  // NOTE: Readings of the same shape first, so that the shape gives nothing away.
  const sameShape = (r: string) => shape(r) === shape(kana.reading);
  const rest = [...fromLevel.filter(sameShape), ...fromAll, ...fromLevel.filter((r) => !sameShape(r))].slice(0, 4);
  const options = shuffle([kana.reading, similar, ...rest], random);
  return { kana, options, answer: options.indexOf(kana.reading), similar: options.indexOf(similar) };
}

/** The question of a whole word: its reading and three which differ from it in one subtle spot. */
export function makeWordQuestion(word: Kana, random: Random = Math.random): Question {
  const wrong = pickMisreadings(word.glyph, random);
  if (wrong.length < 3) {
    throw new Error(`Found only ${wrong.length} misreadings of ${word.glyph}.`);
  }
  const options = shuffle([word.reading, ...wrong], random);
  return { kana: word, options, answer: options.indexOf(word.reading), similar: options.indexOf(wrong[0]) };
}

/** Update the stats of a kana after an answer. */
export function recordAnswer(stats: Record<string, KanaStat>, glyph: string, right: boolean): void {
  const stat = (stats[glyph] ??= { seen: 0, correct: 0, trouble: 0 });
  stat.seen++;
  if (right) {
    stat.correct++;
    stat.trouble = Math.max(0, stat.trouble * 0.6 - 0.1);
  } else {
    stat.trouble = Math.min(3, stat.trouble + 1);
  }
}
