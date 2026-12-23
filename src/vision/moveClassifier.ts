// Find the moves of the player from their poses, with the XGBoost model
// trained on labelled recordings.
//
// The classes form groups: all strikes (straight, hook, uppercut, kick of
// both sides) are one group, every other move a group of its own. Merging
// both sides arbitrates left against right over the whole movement: an
// uppercut often lights up the wrong side first, and the side with the most
// accumulated probability is the hand that actually moved. A
// group triggers when the probability of one of its classes rises over
// onThreshold. A strike then decides within decisionTime (or as soon as all its
// classes fell under offThreshold) on the class of the most probability over
// the movement: a hook starts like a straight, so the straight would else fire
// first. A group triggers again only after it fell quiet and the refractory
// time passed.

import { GradientBoostedTrees } from "./gbt";
import { MoveFeatures } from "./moveFeatures";

export interface MoveDescription {
  classes: string[];
  offsets: number[];
  format: string;
  model: string;
}

export interface ClassifiedMove {
  time: number;
  /** The class, e.g., "hook_left" (the player's own left hand). */
  name: string;
  probability: number;
}

const NONE = "none";
const COVER = "cover";
const STRIKES = ["straight", "hook", "uppercut", "kick"];

const enum Phase {
  Idle,
  Deciding,
  Waiting,
}

interface Group {
  members: number[];
  decides: boolean;
  phase: Phase;
  triggeredAt: number;
  firedAt: number;
  sums: Float64Array;
  peaks: Float64Array;
}

export class MoveClassifier {
  onThreshold = 0.4;
  offThreshold = 0.3;
  refractory = 0.3;
  decisionTime = 0.25;

  readonly features: MoveFeatures;
  readonly probabilities: Float32Array;
  covering = false;

  private readonly featureValues: Float32Array;
  /** Recent wrist positions (t, leftX, leftY, rightX, rightY, shoulderWidth), for side correction. */
  private wristHistory: number[][] = [];
  private readonly groups: Group[];
  private readonly cover: number;

  constructor(
    readonly classes: readonly string[],
    offsets: readonly number[],
    private readonly model: GradientBoostedTrees,
  ) {
    if (model.classCount !== classes.length) {
      throw new Error(`The model gives ${model.classCount} classes, but the description lists ${classes.length}.`);
    }
    this.features = new MoveFeatures(offsets);
    if (model.featureCount !== this.features.count) {
      throw new Error(`The model reads ${model.featureCount} features, but the game computes ${this.features.count}.`);
    }
    this.featureValues = new Float32Array(this.features.count);
    this.probabilities = new Float32Array(classes.length);
    this.cover = classes.indexOf(COVER);

    const byKey = new Map<string, number[]>();
    classes.forEach((name, c) => {
      if (name === NONE || name === COVER) {
        return;
      }
      let key = name;
      for (const strike of STRIKES) {
        for (const side of ["left", "right"]) {
          if (name === `${strike}_${side}`) {
            key = "strike";
          }
        }
      }
      const members = byKey.get(key) ?? [];
      members.push(c);
      byKey.set(key, members);
    });
    this.groups = [...byKey.values()].map((members) => ({
      members,
      decides: members.length > 1,
      phase: Phase.Idle,
      triggeredAt: 0,
      firedAt: Number.NEGATIVE_INFINITY,
      sums: new Float64Array(members.length),
      peaks: new Float64Array(members.length),
    }));
  }

  static fromDescription(description: MoveDescription, modelJson: string | object): MoveClassifier {
    if (description.format !== "xgboost") {
      throw new Error(`Only the XGBoost move models run in the browser, but got: ${description.format}`);
    }
    return new MoveClassifier(description.classes, description.offsets, GradientBoostedTrees.fromJson(modelJson as string));
  }

  reset(): void {
    this.features.reset();
    for (const group of this.groups) {
      group.phase = Phase.Idle;
      group.firedAt = Number.NEGATIVE_INFINITY;
    }
    this.probabilities.fill(0);
    this.covering = false;
  }

  /** Observe the pose (17 key points as x, y, score, in pixels) at the time t; give the moves which fire now. */
  observe(t: number, pose: ArrayLike<number>): ClassifiedMove[] {
    const fired: ClassifiedMove[] = [];
    // COCO key points: 5/6 shoulders, 9/10 wrists (the player's own left/right).
    const shoulderWidth = Math.hypot(pose[5 * 3] - pose[6 * 3], pose[5 * 3 + 1] - pose[6 * 3 + 1]) || 1;
    this.wristHistory.push([t, pose[9 * 3], pose[9 * 3 + 1], pose[10 * 3], pose[10 * 3 + 1], shoulderWidth]);
    while (this.wristHistory.length > 2 && this.wristHistory[1][0] < t - 0.6) {
      this.wristHistory.shift();
    }
    this.features.observe(t, pose);
    if (!this.features.compute(this.featureValues)) {
      return fired;
    }
    this.model.predict(this.featureValues, this.probabilities);
    this.decide(t, this.probabilities, fired);
    return fired;
  }

  decide(t: number, probabilities: ArrayLike<number>, fired: ClassifiedMove[]): void {
    for (const group of this.groups) {
      let highest = 0;
      for (const c of group.members) {
        highest = Math.max(highest, probabilities[c]);
      }
      const quiet = highest < this.offThreshold;
      switch (group.phase) {
        case Phase.Idle:
          if (highest >= this.onThreshold && t - group.firedAt >= this.refractory) {
            group.phase = Phase.Deciding;
            group.triggeredAt = t;
            group.sums.fill(0);
            group.peaks.fill(0);
            accumulate(group, probabilities);
            if (!group.decides) {
              this.fire(group, t, fired);
            }
          }
          break;
        case Phase.Deciding:
          if (!quiet) {
            accumulate(group, probabilities);
          }
          if (quiet || t - group.triggeredAt >= this.decisionTime) {
            this.fire(group, t, fired);
          }
          break;
        case Phase.Waiting:
          break;
      }
      if (group.phase === Phase.Waiting && quiet) {
        group.phase = Phase.Idle;
      }
    }
    if (this.cover >= 0) {
      const p = probabilities[this.cover];
      this.covering = this.covering ? p >= this.offThreshold : p >= this.onThreshold;
    }
  }

  private fire(group: Group, t: number, fired: ClassifiedMove[]): void {
    let best = 0;
    for (let i = 1; i < group.members.length; i++) {
      if (group.sums[i] > group.sums[best]) {
        best = i;
      }
    }
    let name = this.classes[group.members[best]];
    name = this.correctSide(name, t);
    fired.push({ time: t, name, probability: group.peaks[best] });
    group.firedAt = t;
    group.phase = Phase.Waiting;
  }

  /**
   * The model sometimes names the wrong hand for uppercuts (the wrists cross
   * and occlude each other). Trust the wrists themselves: if the other wrist
   * clearly moved more over the strike, flip the side.
   */
  private correctSide(name: string, t: number): string {
    const match = name.match(/^(straight|hook|uppercut|kick)_(left|right)$/);
    if (!match || this.wristHistory.length < 2) return name;
    const nowRow = this.wristHistory[this.wristHistory.length - 1];
    let past = this.wristHistory[0];
    for (const row of this.wristHistory) {
      if (row[0] <= t - 0.3) past = row;
    }
    const scale = nowRow[5] || 1;
    const leftMove = Math.hypot(nowRow[1] - past[1], nowRow[2] - past[2]) / scale;
    const rightMove = Math.hypot(nowRow[3] - past[3], nowRow[4] - past[4]) / scale;
    // Upward travel of each wrist (image y grows downward).
    const leftUp = (past[2] - nowRow[2]) / scale;
    const rightUp = (past[4] - nowRow[4]) / scale;
    const side = match[2];
    if (match[1] === "uppercut") {
      // For uppercuts the model's left/right is unreliable: the hand that
      // travelled up (and moved) most is the hand that punched.
      const leftScore = leftUp * 2 + leftMove;
      const rightScore = rightUp * 2 + rightMove;
      if (Math.abs(leftScore - rightScore) > 0.08) {
        return `uppercut_${leftScore > rightScore ? "left" : "right"}`;
      }
      return name;
    }
    const chosen = side === "left" ? leftMove : rightMove;
    const other = side === "left" ? rightMove : leftMove;
    if (other > 0.35 && other > chosen * 1.6) {
      return `${match[1]}_${side === "left" ? "right" : "left"}`;
    }
    return name;
  }
}

function accumulate(group: Group, probabilities: ArrayLike<number>): void {
  for (let i = 0; i < group.members.length; i++) {
    const p = probabilities[group.members[i]];
    group.sums[i] += p;
    group.peaks[i] = Math.max(group.peaks[i], p);
  }
}
