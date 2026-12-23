// One fight: a level against its opponent. Every question shows a kana and
// four readings, one per punch; the right punch in time lands on the
// opponent, a wrong one or none and the opponent lands one on you. The time to
// answer adapts to you (see kana/timing.ts).

import type { Level, Script } from "../kana/data";
import { PUNCHES, PUNCH_LABELS, Quiz, poolOf, recordAnswer, type Punch, type Question } from "../kana/quiz";
import { adaptTiming, timingKey, type TimingKey } from "../kana/timing";
import type { Session } from "../storage";
import { now, type Move } from "../vision/client";
import type { Arena } from "./arena";
import type { Sound } from "./audio";
import type { Opponent } from "./characters";

export interface FightResult {
  won: boolean;
  stars: number;
  hits: number;
  misses: number;
  bestCombo: number;
  answered: number;
}

type Phase = "intro" | "question" | "resolving" | "over" | "paused";

const KEYS: Record<string, number> = {
  KeyQ: 0, KeyE: 1, KeyA: 2, KeyD: 3,
  Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3,
  Numpad7: 0, Numpad9: 1, Numpad1: 2, Numpad3: 3,
};

const HIT_REACTION: Record<Punch, "hit_hook_left" | "hit_hook_right" | "hit_uppercut"> = {
  // NOTE: A left hook lands on the right side of the face of the other.
  hook_left: "hit_hook_right",
  hook_right: "hit_hook_left",
  kick_left: "hit_uppercut",
  kick_right: "hit_uppercut",
};

export class Fight {
  private phase: Phase = "intro";

  /** Whether the pause dialog is open (then the player points at its buttons). */
  get paused(): boolean {
    return this.phase === "paused";
  }
  private quiz: Quiz;
  private question: Question | null = null;
  private shownAt = 0;
  private deadline = 0;
  private hitsNeeded: number;
  private opponentHealth = 1;
  private playerHealth = 1;
  private combo = 0;
  private result: FightResult = { won: false, stars: 0, hits: 0, misses: 0, bestCombo: 0, answered: 0 };
  private timers: number[] = [];
  private lastTick = 0;
  private readonly hud: HTMLElement;
  private readonly onKey = (e: KeyboardEvent) => this.key(e);
  private pausedAt = 0;
  private readonly words: boolean;

  constructor(
    private readonly arena: Arena,
    private readonly sound: Sound,
    private readonly session: Session,
    private readonly script: Script,
    levels: Level[],
    private readonly levelIndex: number,
    private readonly opponent: Opponent,
    private readonly save: () => void,
    private readonly onOver: (result: FightResult) => void,
    private readonly onLeave: () => void,
  ) {
    const pool = poolOf(levels, levelIndex);
    this.words = levels[levelIndex].kind === "words";
    this.quiz = new Quiz(pool, session.stats, Math.random, this.words);
    this.hitsNeeded = Math.round(Math.min(12, Math.max(6, 4 + levels[levelIndex].kana.length / 2.5)));
    this.hud = document.getElementById("hud")!;
    this.buildHud();
    window.addEventListener("keydown", this.onKey);
  }

  get mode() {
    return this.session.input;
  }

  private get timingKey(): TimingKey {
    return timingKey(this.mode, this.words);
  }

  start(): void {
    this.arena.player.resetPose();
    this.arena.opponent.resetPose();
    this.arena.setCamera("intro");
    this.hud.classList.add("visible");
    this.updateBars();
    this.announce(`LEVEL ${this.levelIndex + 1}`, "round", 1300);
    this.later(1400, () => {
      this.sound.bell(1);
      this.announce("FIGHT!", "fight", 900);
      this.arena.setCamera("fight");
    });
    this.later(2300, () => this.ask());
  }

  /** Stop everything (leaving the fight). */
  dispose(): void {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    window.removeEventListener("keydown", this.onKey);
    this.hud.classList.remove("visible");
    this.hud.innerHTML = "";
  }

  /** A move from the camera. */
  move(move: Move): void {
    const slot = PUNCHES.indexOf(move.name as Punch);
    if (this.phase !== "question") {
      return;
    }
    // NOTE: A punch which the camera saw before the question showed is no answer to it.
    if (move.time < this.shownAt + 0.15) {
      return;
    }
    if (slot < 0) {
      if (move.name.startsWith("uppercut") || move.name.startsWith("straight")) {
        this.flashHint("只用摆拳和踢腿！");
      }
      return;
    }
    this.answer(slot);
  }

  update(): void {
    if (this.phase !== "question" || this.question === null) {
      return;
    }
    const left = this.deadline - now();
    const limit = this.deadline - this.shownAt;
    const fraction = Math.max(0, left / limit);
    const clock = this.hud.querySelector<HTMLElement>(".clock")!;
    clock.style.setProperty("--fraction", fraction.toFixed(3));
    clock.querySelector(".seconds")!.textContent = Math.max(0, left).toFixed(1);
    clock.classList.toggle("hurry", fraction < 0.3);
    if (left < 2 && Math.ceil(left) !== this.lastTick && left > 0) {
      this.lastTick = Math.ceil(left);
      this.sound.tick();
    }
    if (left <= 0) {
      this.resolve(null);
    }
  }

  private later(ms: number, f: () => void): void {
    this.timers.push(window.setTimeout(f, ms));
  }

  private key(e: KeyboardEvent): void {
    if (e.code === "Escape") {
      e.preventDefault();
      this.togglePause();
      return;
    }
    if (e.code === "KeyM") {
      this.sound.toggleMute();
      return;
    }
    const slot = KEYS[e.code];
    if (slot !== undefined && this.phase === "question") {
      e.preventDefault();
      this.answer(slot);
    }
  }

  private togglePause(): void {
    const pause = this.hud.querySelector<HTMLElement>(".pause")!;
    if (this.phase === "paused") {
      pause.classList.remove("visible");
      this.phase = "question";
      const pausedFor = now() - this.pausedAt;
      this.deadline += pausedFor;
      this.shownAt += pausedFor;
    } else if (this.phase === "question") {
      this.phase = "paused";
      this.pausedAt = now();
      pause.classList.add("visible");
    }
  }

  private ask(): void {
    if (this.phase === "over") {
      return;
    }
    this.question = this.quiz.next();
    this.phase = "question";
    this.shownAt = now();
    this.deadline = this.shownAt + this.session.timing[this.timingKey].limit;
    this.lastTick = -1;
    const card = this.hud.querySelector<HTMLElement>(".kana")!;
    card.textContent = this.question.kana.glyph;
    const length = [...this.question.kana.glyph].length;
    card.classList.toggle("long", length > 1);
    card.style.setProperty("--chars", String(Math.max(1, length)));
    this.hud.querySelector(".options")!.classList.toggle("words", this.words);
    card.classList.remove("pop");
    void card.offsetWidth;
    card.classList.add("pop");
    speakWord(this.question.kana.glyph);
    this.hud.querySelectorAll<HTMLElement>(".option").forEach((el, i) => {
      el.classList.remove("right", "wrong", "dim");
      el.querySelector(".reading")!.textContent = this.question!.options[i];
    });
    this.hud.querySelector(".options")!.classList.add("live");
  }

  private answer(slot: number): void {
    if (this.phase !== "question") {
      return;
    }
    this.resolve(slot);
  }

  private resolve(slot: number | null): void {
    const q = this.question!;
    this.phase = "resolving";
    this.hud.querySelector(".options")!.classList.remove("live");
    const seconds = now() - this.shownAt;
    const right = slot === q.answer;
    const timing = this.session.timing[this.timingKey];
    this.session.timing[this.timingKey] = adaptTiming(timing, this.timingKey, right, slot === null ? null : seconds);
    recordAnswer(this.session.stats, q.kana.glyph, right);
    this.result.answered++;
    this.session.totals.punches += slot === null ? 0 : 1;

    const options = this.hud.querySelectorAll<HTMLElement>(".option");
    options.forEach((el, i) => {
      if (i === q.answer) {
        el.classList.add("right");
      } else if (i === slot) {
        el.classList.add("wrong");
      } else {
        el.classList.add("dim");
      }
    });

    if (right) {
      this.landPunch(PUNCHES[slot!], seconds / timing.limit);
    } else {
      this.takePunch(slot === null ? "太慢了！" : "没打中！", q, slot);
    }
    this.save();
  }

  private landPunch(punch: Punch, speed: number): void {
    const critical = speed < 0.35;
    this.combo++;
    this.result.hits++;
    this.result.bestCombo = Math.max(this.result.bestCombo, this.combo);
    this.session.totals.hits++;
    this.sound.right();
    this.sound.whoosh();
    const damage = (1 / this.hitsNeeded) * (critical ? 1.5 : 1) * (1 + Math.min(0.3, (this.combo - 1) * 0.1));
    this.arena.player.play(punch, () => {
      this.opponentHealth = Math.max(0, this.opponentHealth - damage);
      this.updateBars();
      const at = this.arena.opponent.headWorld();
      this.arena.impact(at, critical ? 0xff6a00 : 0xffd23f, critical ? 1.5 : 1);
      this.arena.opponent.hitFlash();
      this.sound.punch(critical);
      if (this.opponentHealth <= 0) {
        this.finish(true);
        return;
      }
      this.arena.opponent.play(HIT_REACTION[punch]);
      if (critical) {
        this.announce("CRITICAL!", "critical", 700);
      } else if (this.combo >= 2) {
        this.announce(`${this.combo} HIT COMBO!`, "combo", 700);
      }
    });
    this.later(1100, () => this.ask());
  }

  private takePunch(text: string, q: Question, slot: number | null): void {
    this.combo = 0;
    this.result.misses++;
    this.sound.wrong();
    this.announce(text, "miss", 900);
    this.flashHint(`${q.kana.glyph} = ${q.kana.reading}`, true);
    this.showPunchGuide(slot, q.answer);
    const counter = PUNCHES[Math.floor(Math.random() * 4)];
    this.later(250, () => {
      this.sound.whoosh();
      this.arena.opponent.play(counter, () => {
        this.playerHealth = Math.max(0, this.playerHealth - 0.2);
        this.updateBars();
        this.arena.impact(this.arena.player.headWorld(), 0xff2244, 1.1);
        this.arena.player.hitFlash();
        this.sound.punch(true);
        document.body.classList.remove("hurt");
        void document.body.offsetWidth;
        document.body.classList.add("hurt");
        if (this.playerHealth <= 0.001) {
          this.finish(false);
          return;
        }
        this.arena.player.play(HIT_REACTION[counter]);
      });
    });
    // NOTE: A moment longer, to read the right answer.
    this.later(2100, () => this.ask());
  }

  /** On a miss, show how the correct punch should travel. */
  private showPunchGuide(slot: number | null, answer: number): void {
    const correct = PUNCHES[answer];
    const paths: Record<Punch, { d: string; start: [number, number]; end: [number, number]; tip: string }> = {
      hook_left: { d: "M45,75 Q25,35 92,42", start: [45, 75], end: [92, 42], tip: "左拳从身体左侧横着抡向中间，肘部弯曲，拳头走弧线到脸的高度" },
      hook_right: { d: "M155,75 Q175,35 108,42", start: [155, 75], end: [108, 42], tip: "右拳从身体右侧横着抡向中间，肘部弯曲，拳头走弧线到脸的高度" },
      kick_left: { d: "M82,140 Q60,105 78,78", start: [82, 140], end: [78, 78], tip: "抬起左腿，向前上方踢出，脚到腰的高度；站稳，另一只脚不动" },
      kick_right: { d: "M118,140 Q140,105 122,78", start: [118, 140], end: [122, 78], tip: "抬起右腿，向前上方踢出，脚到腰的高度；站稳，另一只脚不动" },
    };
    const g = paths[correct];
    const did = slot === null ? "你没有出拳" : `你打的是${PUNCH_LABELS[PUNCHES[slot]]}`;
    const guide = document.createElement("div");
    guide.className = "punch-guide";
    guide.innerHTML = `
      <div class="punch-guide-title">${did}，正确是<b>${PUNCH_LABELS[correct]}</b></div>
      <svg viewBox="0 0 200 150" aria-label="${PUNCH_LABELS[correct]}轨迹示意图">
        <defs><marker id="guide-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ffd23f"/></marker></defs>
        <circle cx="100" cy="38" r="14" fill="none" stroke="#dfe8ff" stroke-width="3"/>
        <path d="M100,52 L100,105 M100,105 L82,140 M100,105 L118,140 M100,65 L72,85 M100,65 L128,85" fill="none" stroke="#dfe8ff" stroke-width="3" stroke-linecap="round"/>
        <path d="${g.d}" fill="none" stroke="#ffd23f" stroke-width="4" stroke-linecap="round" marker-end="url(#guide-arrow)"/>
        <circle cx="${g.start[0]}" cy="${g.start[1]}" r="6" fill="#3ddc84"/>
        <circle cx="${g.end[0]}" cy="${g.end[1]}" r="6" fill="#ff3355"/>
        <text x="${g.start[0]}" y="${g.start[1] + 18}" fill="#3ddc84" font-size="11" text-anchor="middle">起点</text>
        <text x="${g.end[0]}" y="${g.end[1] - 12}" fill="#ff8899" font-size="11" text-anchor="middle">终点</text>
      </svg>
      <div class="punch-guide-tip">${g.tip}；另一只手保持不动，正对摄像头。</div>`;
    this.hud.appendChild(guide);
    window.setTimeout(() => guide.remove(), 2050);
  }

  /** The end of the fight: no knockout, the winner celebrates. */
  private finish(won: boolean): void {
    this.phase = "over";
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    const winner = won ? this.arena.player : this.arena.opponent;
    // NOTE: Out of the way of the celebration.
    this.hud.querySelector(".options")!.classList.add("gone");
    this.sound.bell(3);
    this.sound.cheer(won ? 1.5 : 0.6);
    this.later(350, () => {
      winner.play("victory");
      this.arena.winnerCamera(winner);
    });
    this.announce(won ? "你赢了！" : "你输了", won ? "win" : "lose", 2600);
    this.result.won = won;
    this.result.stars = !won ? 0 : this.result.misses === 0 ? 3 : this.result.misses <= 2 ? 2 : 1;
    this.later(3600, () => {
      if (won) {
        this.sound.fanfare();
      }
      this.onOver(this.result);
    });
  }

  private announce(text: string, kind: string, ms: number): void {
    const banner = document.createElement("div");
    banner.className = `banner ${kind}`;
    banner.textContent = text;
    banner.style.setProperty("--ms", `${ms}ms`);
    this.hud.querySelector(".banners")!.appendChild(banner);
    window.setTimeout(() => banner.remove(), ms + 50);
  }

  private flashHint(text: string, teach = false): void {
    const hint = this.hud.querySelector<HTMLElement>(".hint")!;
    hint.textContent = text;
    hint.classList.toggle("teach", teach);
    hint.classList.remove("show");
    void hint.offsetWidth;
    hint.classList.add("show");
  }

  private updateBars(): void {
    const set = (selector: string, value: number) => {
      const bar = this.hud.querySelector<HTMLElement>(selector)!;
      bar.querySelector<HTMLElement>(".fill")!.style.width = `${value * 100}%`;
      // NOTE: The red trail shrinks a moment later, as in the fighting games.
      window.setTimeout(() => (bar.querySelector<HTMLElement>(".trail")!.style.width = `${value * 100}%`), 400);
      bar.classList.toggle("low", value < 0.3);
    };
    set(".bar.player", this.playerHealth);
    set(".bar.opponent", this.opponentHealth);
  }

  private buildHud(): void {
    const options = PUNCHES.map(
      (p, i) => `
      <button class="option ${p}" data-slot="${i}">
        <span class="glove ${p.endsWith("left") ? "l" : "r"} ${p.startsWith("hook") ? "hook" : "upper"}"></span>
        <span class="punch">${PUNCH_LABELS[p]}</span>
        <span class="reading"></span>
        <span class="keyhint">${["Q", "E", "A", "D"][i]}</span>
      </button>`,
    ).join("");
    this.hud.innerHTML = `
      <div class="top">
        <div class="fighter left">
          <div class="name">${escapeHtml(this.session.name)}</div>
          <div class="bar player"><div class="trail"></div><div class="fill"></div></div>
        </div>
        <div class="clock"><svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="44"/><circle class="arc" cx="50" cy="50" r="44"/></svg><span class="seconds"></span></div>
        <div class="fighter right">
          <div class="name">${escapeHtml(this.opponent.looks.name)} <small>“${escapeHtml(this.opponent.title)}”</small></div>
          <div class="bar opponent"><div class="trail"></div><div class="fill"></div></div>
        </div>
      </div>
      <div class="hint"></div>
      <div class="banners"></div>
      <div class="options ${this.mode}">
        <div class="kana-wrap"><div class="kana"></div><div class="script">${this.script === "hiragana" ? "常用基础" : "进阶常用"} · 第 ${this.levelIndex + 1} 关 · 🔊 点单词听发音</div></div>
        ${options}
      </div>
      <div class="pause"><div class="panel"><h2>暂停</h2><button class="resume">继续</button><button class="leave">离开战斗</button></div></div>
    `;
    this.hud.querySelectorAll<HTMLButtonElement>(".option").forEach((button) => {
      button.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        this.sound.unlock();
        this.answer(Number(button.dataset.slot));
      });
    });
    this.hud.querySelector<HTMLElement>(".kana-wrap")!.addEventListener("pointerdown", () => {
      if (this.question) speakWord(this.question.kana.glyph);
    });
    this.hud.querySelector(".resume")!.addEventListener("click", () => this.togglePause());
    this.hud.querySelector(".leave")!.addEventListener("click", () => this.onLeave());
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Play the pre-generated neural-TTS pronunciation; fall back to speech synthesis. */
let currentAudio: HTMLAudioElement | null = null;
function speakWord(word: string): void {
  try {
    currentAudio?.pause();
    const audio = new Audio(new URL(`audio/${word}.mp3`, document.baseURI).href);
    currentAudio = audio;
    void audio.play().catch(() => speakSynth(word));
  } catch {
    speakSynth(word);
  }
}

function speakSynth(word: string): void {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.lang = "en-US";
    utterance.rate = 0.9;
    synth.speak(utterance);
  } catch {
    // No speech: the game goes on silently.
  }
}
