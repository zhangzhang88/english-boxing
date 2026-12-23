import { describe, expect, it } from "vitest";
import { ALL_READINGS, levelsOf, lookalikeReadings } from "../src/kana/data";
import { Quiz, makeQuestion, poolOf, recordAnswer } from "../src/kana/quiz";
import { adaptTiming, initialTiming } from "../src/kana/timing";
import { Sessions, recordWin, type KeyValue } from "../src/storage";

function memory(): KeyValue & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("english words", () => {
  it("has two tracks of nine levels, twenty words each", () => {
    for (const script of ["hiragana", "katakana"] as const) {
      const levels = levelsOf(script);
      expect(levels.length).toBe(9);
      for (const level of levels) expect(level.kana.length).toBe(20);
    }
    expect(levelsOf("hiragana")[0].kana[0]).toEqual({ glyph: "open", reading: "打开" });
  });

  it("finds look-alike distractors", () => {
    // accept / except are the classic pair, if present; otherwise any non-empty set.
    const r = lookalikeReadings("read");
    expect(r.length).toBeGreaterThan(0);
    expect(r).not.toContain("阅读");
  });

  it("asks with four distinct Chinese meanings, the right one among them", () => {
    for (const script of ["hiragana", "katakana"] as const) {
      const levels = levelsOf(script);
      levels.forEach((level, i) => {
        const others = poolOf(levels, i).map((p) => p.kana.reading);
        for (const kana of level.kana) {
          for (let n = 0; n < 5; n++) {
            const q = makeQuestion(kana, others);
            expect(q.options).toHaveLength(4);
            expect(new Set(q.options).size).toBe(4);
            expect(q.options[q.answer]).toBe(kana.reading);
            expect(q.similar).not.toBe(q.answer);
            for (const option of q.options) {
              expect(ALL_READINGS.has(option), `${option} for ${kana.glyph}`).toBe(true);
            }
          }
        }
      });
    }
  });

  it("reviews the earlier levels and asks the troublesome words more often", () => {
    const levels = levelsOf("hiragana");
    const pool = poolOf(levels, 1);
    expect(pool.map((p) => p.kana.glyph)).toContain("open");
    const stats = {};
    for (let i = 0; i < 3; i++) recordAnswer(stats, "house", false);
    const quiz = new Quiz(pool, stats);
    const counts: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) {
      const g = quiz.next().kana.glyph;
      counts[g] = (counts[g] ?? 0) + 1;
    }
    expect(counts["house"]).toBeGreaterThan(counts["room"]);
    expect(counts["room"]).toBeGreaterThan(counts["open"]);
  });
});

describe("timing", () => {
  it("shrinks for a quick player and grows on timeouts, within bounds", () => {
    let t = initialTiming("keys");
    for (let i = 0; i < 50; i++) t = adaptTiming(t, "keys", true, 0.8);
    expect(t.limit).toBeLessThan(2.5);
    expect(t.limit).toBeGreaterThanOrEqual(1.2);
    const fast = t.limit;
    t = adaptTiming(t, "keys", false, null);
    expect(t.limit).toBeGreaterThan(fast);
    let c = initialTiming("camera");
    for (let i = 0; i < 50; i++) c = adaptTiming(c, "camera", true, 0.5);
    expect(c.limit).toBeGreaterThanOrEqual(2.2);
  });
});

describe("sessions", () => {
  it("keep the progress and open the levels one by one", () => {
    const backend = memory();
    const sessions = new Sessions(backend);
    const s = sessions.create("Kenji");
    expect(s.tracks.hiragana.opened).toBe(1);
    expect(recordWin(s, "hiragana", 0, "hiragana-a", 2, 16)).toBe(true);
    expect(recordWin(s, "hiragana", 0, "hiragana-a", 1, 16)).toBe(false);
    sessions.touch(s);
    const again = new Sessions(backend).last()!;
    expect(again.name).toBe("Kenji");
    expect(again.tracks.hiragana).toEqual({ opened: 2, stars: { "hiragana-a": 2 } });
    expect(again.tracks.katakana.opened).toBe(1);
  });

  it("survive damaged storage", () => {
    const backend = memory();
    backend.setItem("english-boxing-original", "{not json");
    expect(new Sessions(backend).list()).toEqual([]);
  });
});
