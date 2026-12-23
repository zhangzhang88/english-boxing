// Kana Boxing: the screens (the sessions, the levels, the fight and its
// result), the camera panel, and the loop which drives the arena.

import "./style.css";
import { levelsOf, type Level, type Script } from "./kana/data";
import { PUNCH_LABELS, type Punch } from "./kana/quiz";
import { Arena } from "./game/arena";
import { Sound } from "./game/audio";
import { OPPONENTS, PLAYER_LOOKS, opponentOf } from "./game/characters";
import { Fight, escapeHtml, type FightResult } from "./game/fight";
import { Sessions, recordWin, type Session } from "./storage";
import { VisionClient, now, type Move } from "./vision/client";
import { HandPointer, StickyTargets, type Point, type Reach } from "./vision/pointer";

const sessions = new Sessions();
const sound = new Sound();
const vision = new VisionClient();
const arena = new Arena(document.getElementById("stage")!, PLAYER_LOOKS, OPPONENTS[0].looks);
const screen = document.getElementById("screen")!;
const panel = document.getElementById("camera-panel") as HTMLCanvasElement;

let session: Session | null = null;
let fight: Fight | null = null;
let lastMove: { move: Move; at: number } | null = null;

const levelCache: Record<Script, Level[]> = { hiragana: levelsOf("hiragana"), katakana: levelsOf("katakana") };

const PUNCH_NAMES: Record<string, string> = {
  hook_left: "左摆拳",
  hook_right: "右摆拳",
  uppercut_left: "左上勾拳",
  uppercut_right: "右上勾拳",
  straight_left: "左直拳",
  straight_right: "右直拳",
  kick_left: "左踢腿",
  kick_right: "右踢腿",
};
const practiceCounts: Record<string, number> = {};

vision.onMove = (move) => {
  lastMove = { move, at: now() };
  if (fight === null) {
    // Practice mode on the levels screen: show what was recognized.
    practiceCounts[move.name] = (practiceCounts[move.name] ?? 0) + 1;
    const last = document.querySelector<HTMLElement>(".practice-last");
    if (last) last.textContent = `识别为：${PUNCH_NAMES[move.name] ?? move.name}`;
    const counts = document.querySelector<HTMLElement>(".practice-counts");
    if (counts) {
      counts.textContent = ["hook_left", "hook_right", "kick_left", "kick_right"]
        .map((k) => `${PUNCH_NAMES[k]} ×${practiceCounts[k] ?? 0}`)
        .join("　");
    }
  }
  fight?.move(move);
};
vision.onStatus = () => {
  document.querySelectorAll<HTMLElement>(".vision-status").forEach((el) => (el.textContent = visionText()));
};

function visionText(): string {
  if (vision.state === "running") {
    const on = vision.backend === "webgpu" ? "GPU" : "CPU";
    return vision.seesPlayer ? `摄像头：看到你了 · ${vision.rate.toFixed(0)} 帧/秒（${on}）` : "摄像头：站到镜头前，全身入画";
  }
  return vision.status || "摄像头未开启";
}

window.addEventListener("pointerdown", () => sound.unlock());
window.addEventListener("keydown", () => sound.unlock());

/** The countdown to the next level on the result screen, if any. */
let autoNext = 0;
const AUTO_NEXT_SECONDS = 15;

/** Show a screen; with backdrop, over the picture of the arena instead of the 3D one. */
function show(html: string, backdrop = false): void {
  clearInterval(autoNext);
  screen.innerHTML = html;
  screen.classList.add("visible");
  document.body.classList.toggle("backdrop", backdrop);
}

function hide(): void {
  clearInterval(autoNext);
  document.body.classList.remove("backdrop");
  screen.classList.remove("visible");
  screen.innerHTML = "";
}

function on(selector: string, event: string, handler: (el: HTMLElement, e: Event) => void): void {
  screen.querySelectorAll<HTMLElement>(selector).forEach((el) => el.addEventListener(event, (e) => handler(el, e)));
}

// ---------------------------------------------------------------- the title

function titleScreen(): void {
  arena.setCamera("menu");
  const last = sessions.last();
  show(`
    <div class="title-screen">
      <h1>🥊 英语拳击</h1>
      <div class="menu">
        ${last ? `<button class="primary continue">继续：${escapeHtml(last.name)}</button>` : ""}
        <button class="${last ? "" : "primary"} sessions">${last ? "存档" : "开始"}</button>
      </div>
      <p class="small">看英文单词，出拳选出正确的中文意思。摄像头画面只留在你自己的电脑上。</p>
    </div>`);
  on(".continue", "click", () => openSession(last!));
  on(".sessions", "click", () => sessionsScreen());
}

function sessionsScreen(): void {
  const list = sessions.list();
  const rows = list
    .map((s) => {
      const h = s.tracks.hiragana;
      const k = s.tracks.katakana;
      return `
      <div class="session-row" data-id="${s.id}">
        <button class="open">
          <b>${escapeHtml(s.name)}</b>
          <span>常用基础 ${h.opened}/${levelCache.hiragana.length} · 进阶常用 ${k.opened}/${levelCache.katakana.length} · 胜场 ${s.totals.wins}</span>
          <small>${new Date(s.updated).toLocaleString()}</small>
        </button>
        <button class="delete" title="删除">🗑</button>
      </div>`;
    })
    .join("");
  show(`
    <div class="panel-screen">
      <h2>存档</h2>
      <form class="new-session">
        <input name="name" maxlength="24" placeholder="给你的拳手起个名字" autocomplete="off" />
        <button class="primary" type="submit">新建存档</button>
      </form>
      <div class="session-list">${rows || '<p class="small">还没有存档：在上面给拳手起个名字。</p>'}</div>
      <button class="back">返回</button>
    </div>`);
  screen.querySelector<HTMLInputElement>("input")!.focus();
  on(".new-session", "submit", (form, e) => {
    e.preventDefault();
    const name = (form.querySelector("input") as HTMLInputElement).value;
    openSession(sessions.create(name || "拳手"));
  });
  on(".session-row .open", "click", (el) => openSession(sessions.get(el.parentElement!.dataset.id!)!));
  on(".session-row .delete", "click", (el) => {
    const s = sessions.get(el.parentElement!.dataset.id!)!;
    if (confirm(`删除「${s.name}」的存档和全部进度？`)) {
      sessions.delete(s.id);
      sessionsScreen();
    }
  });
  on(".back", "click", () => titleScreen());
}

function openSession(s: Session): void {
  session = s;
  sessions.touch(s);
  levelsScreen();
}

// ---------------------------------------------------------------- the levels

/** Fill the camera picker when more than one camera is available (e.g. an iPhone as webcam). */
async function populateCameraPicker(): Promise<void> {
  const wrap = document.querySelector<HTMLElement>(".camera-picker");
  const select = document.querySelector<HTMLSelectElement>("#camera-select");
  if (!wrap || !select) return;
  const cameras = await vision.listCameras();
  if (cameras.length < 2) {
    // Before camera permission is granted the browser may report only one
    // device; keep retrying for a few seconds until the full list appears.
    const tries = Number(select.dataset.tries ?? 0);
    if (tries < 12) {
      select.dataset.tries = String(tries + 1);
      window.setTimeout(() => {
        if (document.querySelector("#camera-select")) void populateCameraPicker();
      }, 700);
    }
    return;
  }
  select.dataset.tries = "0";
  // Do not rebuild the list while the player is using the dropdown, and
  // skip rebuilds when nothing changed (devicechange can fire often).
  if (document.activeElement === select) return;
  const signature = cameras.map((c) => c.deviceId).join("|") + "#" + vision.deviceId;
  if (select.dataset.signature === signature && !wrap.hidden) return;
  select.dataset.signature = signature;
  const current = vision.deviceId || cameras[0].deviceId;
  select.innerHTML = cameras
    .map((c, i) => `<option value="${escapeHtml(c.deviceId)}" ${c.deviceId === current ? "selected" : ""}>${escapeHtml(c.label || `摄像头 ${i + 1}`)}</option>`)
    .join("");
  wrap.hidden = false;
  // Cameras can appear later (e.g. iPhone Continuity Camera waking up):
  // refresh the list whenever the set of devices changes.
  navigator.mediaDevices.ondevicechange = () => {
    if (document.querySelector("#camera-select")) void populateCameraPicker();
  };
  select.onchange = () => {
    void vision.switchCamera(select.value).then(() => populateCameraPicker());
  };
}

function levelsScreen(): void {
  const s = session!;
  arena.setCamera("menu");
  const levels = levelCache[s.script];
  const track = s.tracks[s.script];
  if (s.input === "camera") {
    void vision.start();
  }
  const cards = levels
    .map((level, i) => {
      const open = i < track.opened;
      const stars = track.stars[level.id] ?? 0;
      const next = open && stars === 0;
      const opponent = opponentOf(i);
      const sample = level.kana.slice(0, 3).map((k) => k.glyph).join(" · ");
      return `
      <button class="level ${open ? "open" : "locked"} ${next ? "next" : ""}" data-index="${i}" ${open ? "" : "disabled"}>
        <span class="number">${i + 1}</span>
        <span class="sample">${open ? sample : "🔒"}</span>
        <span class="title">${escapeHtml(level.title)}</span>
        <span class="vs">对手 ${escapeHtml(opponent.looks.name)}</span>
        <span class="stars">${open ? "★".repeat(stars) + "☆".repeat(3 - stars) : "打赢第 " + i + " 关解锁"}</span>
      </button>`;
    })
    .join("");
  show(`
    <div class="panel-screen wide levels-screen">
      <div class="levels-head">
        <h2>${escapeHtml(s.name)}</h2>
        <div class="tabs">
          <button class="tab ${s.script === "hiragana" ? "active" : ""}" data-script="hiragana">常用基础</button>
          <button class="tab ${s.script === "katakana" ? "active" : ""}" data-script="katakana">进阶常用</button>
        </div>
        <div class="tabs input">
          <button class="tab ${s.input === "camera" ? "active" : ""}" data-input="camera">📷 摄像头出拳</button>
          <button class="tab ${s.input === "keys" ? "active" : ""}" data-input="keys">⌨ 键盘 / 点击</button>
        </div>
      </div>
      <p class="how">${
        s.input === "camera"
          ? `站在离摄像头 2.5–3 米处，全身入画。用<b>左手</b>或<b>右手</b>打<b>摆拳</b>或<b>踢腿</b>：每一拳选一个中文意思。 <span class="vision-status">${escapeHtml(visionText())}</span>`
          : "Q = 左摆拳，E = 右摆拳，A = 左踢腿，D = 右踢腿（也可以按 1–4，或直接点中文意思）。"
      } 当前每题时限 <b>${s.timing[s.input].limit.toFixed(1)} 秒</b>，会根据你的速度自动调整。</p>
      ${s.input === "camera" ? `<p class="camera-picker" hidden><label>选择摄像头 <select id="camera-select"></select></label></p>
      <div class="practice">
        <div class="practice-title">练习模式：对着摄像头出拳，看识别对不对（不答题）</div>
        <div class="practice-last">识别为：—</div>
        <div class="practice-counts">左摆拳 ×0　右摆拳 ×0　左踢腿 ×0　右踢腿 ×0</div>
        <div class="practice-legs">腿部检测：—（踢腿要膝盖入画，绿圈标在膝盖和脚踝上）</div>
        <button class="practice-reset">清零计数</button>
        <div class="demo">
          <svg viewBox="0 0 200 150" class="demo-svg" aria-label="踢腿路线演示">
            <circle cx="100" cy="38" r="14" fill="none" stroke="#dfe8ff" stroke-width="3"/>
            <path d="M100,52 L100,105 M100,105 L82,140 M100,105 L118,140 M100,65 L72,85 M100,65 L128,85" fill="none" stroke="#dfe8ff" stroke-width="3" stroke-linecap="round"/>
            <path id="demo-path" d="M82,140 Q60,105 78,78" fill="none" stroke="#ffd23f" stroke-width="3" stroke-dasharray="5 4"/>
            <circle id="demo-start" cx="82" cy="140" r="5" fill="#3ddc84"/>
            <circle id="demo-end" cx="78" cy="78" r="5" fill="#ff3355"/>
            <text id="demo-glove" font-size="26" text-anchor="middle" dominant-baseline="central">🥊</text>
          </svg>
          <div>
            <button class="demo-left">演示左踢腿</button>
            <button class="demo-right">演示右踢腿</button>
          </div>
          <div class="demo-note">脚从绿点（地面）沿黄线向前上方踢到红点（腰的高度），照这个路线踢</div>
        </div>
      </div>` : ""}
      <div class="levels">${cards}</div>
      <button class="back">存档</button>
    </div>`, true);
  on(".tab[data-script]", "click", (el) => {
    s.script = el.dataset.script as Script;
    sessions.touch(s);
    levelsScreen();
  });
  on(".tab[data-input]", "click", (el) => {
    s.input = el.dataset.input as Session["input"];
    sessions.touch(s);
    if (s.input === "keys") {
      vision.stop();
    }
    levelsScreen();
  });
  if (s.input === "camera") {
    void populateCameraPicker();
    const demo = (side: "left" | "right") => {
      const path = document.querySelector<SVGPathElement>("#demo-path");
      const glove = document.querySelector<SVGTextElement>("#demo-glove");
      const startDot = document.querySelector<SVGCircleElement>("#demo-start");
      const endDot = document.querySelector<SVGCircleElement>("#demo-end");
      if (!path || !glove || !startDot || !endDot) return;
      const d = side === "left" ? "M82,140 Q60,105 78,78" : "M118,140 Q140,105 122,78";
      path.setAttribute("d", d);
      const len = path.getTotalLength();
      const p0 = path.getPointAtLength(0);
      const p1 = path.getPointAtLength(len);
      startDot.setAttribute("cx", String(p0.x)); startDot.setAttribute("cy", String(p0.y));
      endDot.setAttribute("cx", String(p1.x)); endDot.setAttribute("cy", String(p1.y));
      const t0 = performance.now();
      const step = (nowMs: number) => {
        const cycle = ((nowMs - t0) % 1600) / 1600;
        const eased = cycle < 0.55 ? (cycle / 0.55) ** 2 : 1;
        const pt = path.getPointAtLength(eased * len);
        glove.setAttribute("x", String(pt.x));
        glove.setAttribute("y", String(pt.y));
        if (nowMs - t0 < 4800) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    on(".demo-left", "click", () => demo("left"));
    on(".demo-right", "click", () => demo("right"));
    on(".practice-reset", "click", () => {
      for (const k of Object.keys(practiceCounts)) delete practiceCounts[k];
      const last = document.querySelector<HTMLElement>(".practice-last");
      if (last) last.textContent = "识别为：—";
      const counts = document.querySelector<HTMLElement>(".practice-counts");
      if (counts) counts.textContent = "左摆拳 ×0　右摆拳 ×0　左踢腿 ×0　右踢腿 ×0";
    });
  }
  on(".level.open", "click", (el) => startFight(Number(el.dataset.index)));
  on(".back", "click", () => {
    vision.stop();
    sessionsScreen();
  });
}

// ---------------------------------------------------------------- the fight

function startFight(index: number): void {
  const s = session!;
  const levels = levelCache[s.script];
  const opponent = opponentOf(index);
  hide();
  arena.setOpponent(opponent.looks);
  vision.reset();
  fight = new Fight(
    arena,
    sound,
    s,
    s.script,
    levels,
    index,
    opponent,
    () => sessions.touch(s),
    (result) => endFight(index, result),
    () => leaveFight(),
  );
  fight.start();
}

function leaveFight(): void {
  fight?.dispose();
  fight = null;
  arena.player.resetPose();
  arena.opponent.resetPose();
  levelsScreen();
}

function endFight(index: number, result: FightResult): void {
  const s = session!;
  const levels = levelCache[s.script];
  fight?.dispose();
  fight = null;
  s.totals.fights++;
  let opened = false;
  if (result.won) {
    s.totals.wins++;
    opened = recordWin(s, s.script, index, levels[index].id, result.stars, levels.length);
  }
  sessions.touch(s);
  const hasNext = result.won && index + 1 < levels.length;
  show(`
    <div class="panel-screen result ${result.won ? "won" : "lost"}">
      <h2>${result.won ? "你赢了！" : "你输了"}</h2>
      ${result.won ? `<div class="big-stars">${"★".repeat(result.stars)}${"☆".repeat(3 - result.stars)}</div>` : ""}
      <p>命中 ${result.hits} · 失误 ${result.misses} · 最高连击 ${result.bestCombo}</p>
      ${opened ? `<p class="unlocked">第 ${index + 2} 关已解锁：${escapeHtml(levels[index + 1].title)}</p>` : ""}
      ${!result.won ? "<p>答错的单词之后会更常出现。爬起来，再来一局！</p>" : ""}
      <div class="menu">
        ${hasNext ? `<button class="primary next">下一关 <span class="countdown">(${AUTO_NEXT_SECONDS})</span></button>` : ""}
        <button class="${hasNext ? "" : "primary"} again">${result.won ? "再打一次" : "复仇战"}</button>
        <button class="levels-button">选关</button>
      </div>
    </div>`);
  on(".next", "click", () => startFight(index + 1));
  on(".again", "click", () => startFight(index));
  if (hasNext) {
    // NOTE: On to the next level by itself, so that the player can keep their fists up.
    let left = AUTO_NEXT_SECONDS;
    autoNext = window.setInterval(() => {
      left--;
      const countdown = screen.querySelector(".countdown");
      if (countdown !== null) {
        countdown.textContent = `(${left})`;
      }
      if (left <= 0) {
        startFight(index + 1);
      }
    }, 1000);
  }
  on(".levels-button", "click", () => {
    arena.player.resetPose();
    arena.opponent.resetPose();
    levelsScreen();
  });
}

// ---------------------------------------------------------------- the camera panel

const BONES = [
  [5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 5], [0, 6],
];

function drawPanel(): void {
  const active = vision.state !== "off";
  const dialog = fight === null || fight.paused;
  panel.classList.toggle("visible", active && (fight !== null || screen.classList.contains("visible")));
  // NOTE: In the dialogues the camera covers the whole screen, see-through, behind them: the player points at what they see.
  panel.classList.toggle("full", dialog);
  document.body.classList.toggle("camera-behind", active && dialog && panel.classList.contains("visible"));
  if (!active) {
    return;
  }
  const w = dialog ? window.innerWidth : 320;
  const h = dialog ? window.innerHeight : 240;
  if (panel.width !== w || panel.height !== h) {
    panel.width = w;
    panel.height = h;
  }
  const g = panel.getContext("2d")!;
  const pose = vision.latest;
  const fw = vision.video.videoWidth || pose?.width || 640;
  const fh = vision.video.videoHeight || pose?.height || 480;
  // NOTE: The part of the camera picture to show: while pointing, the reach of the hand, through which the cursor
  // moves, so that the hand is right under it; else all of it (cut to the shape of the screen when it covers it).
  let view: Reach = { x0: 0, y0: 0, w: fw, h: fh };
  if (dialog && pointer.reach !== null) {
    view = pointer.reach;
  } else if (dialog) {
    const aspect = w / h;
    view = fw / fh > aspect ? { x0: (fw - fh * aspect) / 2, y0: 0, w: fh * aspect, h: fh } : { x0: 0, y0: (fh - fw / aspect) / 2, w: fw, h: fw / aspect };
  }
  const pixel = view.w / w;
  g.save();
  g.clearRect(0, 0, w, h);
  // NOTE: Mirrored, so that the player sees themselves as in a mirror.
  g.translate(w, 0);
  g.scale(-1, 1);
  g.scale(w / view.w, h / view.h);
  g.translate(-view.x0, -view.y0);
  if (vision.video.readyState >= 2) {
    g.globalAlpha = dialog ? 1 : 0.75;
    g.drawImage(vision.video, 0, 0, fw, fh);
    g.globalAlpha = 1;
  }
  if (pose?.keypoints && now() - pose.timestamp < 0.5) {
    const sx = fw / pose.width;
    const sy = fh / pose.height;
    const k = pose.keypoints;
    g.lineWidth = 3 * pixel;
    g.strokeStyle = "#7df9ff";
    g.shadowColor = "#00e5ff";
    g.shadowBlur = 8;
    for (const [a, b] of BONES) {
      if (k[a * 3 + 2] < 0.3 || k[b * 3 + 2] < 0.3) continue;
      g.beginPath();
      g.moveTo(k[a * 3] * sx, k[a * 3 + 1] * sy);
      g.lineTo(k[b * 3] * sx, k[b * 3 + 1] * sy);
      g.stroke();
    }
    for (const [i, color] of [
      [9, "#ff3355"],
      [10, "#ff3355"],
      [13, "#3ddc84"],
      [14, "#3ddc84"],
      [15, "#3ddc84"],
      [16, "#3ddc84"],
    ] as const) {
      if (k[i * 3 + 2] < 0.3) continue;
      g.fillStyle = color;
      g.beginPath();
      g.arc(k[i * 3] * sx, k[i * 3 + 1] * sy, 9 * pixel, 0, Math.PI * 2);
      g.fill();
    }
  }
  const legsEl = document.querySelector<HTMLElement>(".practice-legs");
  if (legsEl && pose?.keypoints && now() - pose.timestamp < 0.5) {
    const k = pose.keypoints;
    const kneeL = k[13 * 3 + 2] >= 0.3;
    const kneeR = k[14 * 3 + 2] >= 0.3;
    legsEl.textContent =
      kneeL && kneeR
        ? "腿部检测：双腿都入画了，可以踢腿"
        : kneeL || kneeR
          ? "腿部检测：只有一条腿入画，退后一点"
          : "腿部检测：看不到膝盖！退后到全身入画，踢腿才识别得到";
    legsEl.classList.toggle("bad", !(kneeL && kneeR));
  }
  if (pose?.heads && pose.hands && now() - pose.timestamp < 0.5) {
    // NOTE: While pointing: the head and the hands which YOLOX sees.
    const sx = fw / pose.width;
    const sy = fh / pose.height;
    const draw = (flat: number[], color: string) => {
      g.strokeStyle = color;
      g.lineWidth = 3 * pixel;
      for (let i = 0; i + 4 < flat.length; i += 5) {
        g.strokeRect(flat[i] * sx, flat[i + 1] * sy, (flat[i + 2] - flat[i]) * sx, (flat[i + 3] - flat[i + 1]) * sy);
      }
    };
    draw(pose.heads, "#7df9ff");
    draw(pose.hands, "#ffd23f");
  }
  g.restore();

  let label = vision.pointing ? (point !== null ? "指着呢" : "举起手") : "准备好了";
  let color = "#ffffff";
  if (vision.state !== "running") {
    label = vision.state === "failed" ? "没有摄像头" : "加载中…";
    color = "#ffb74d";
  } else if (!vision.seesPlayer) {
    label = "站到镜头前";
    color = "#ffb74d";
  } else if (lastMove && now() - lastMove.at < 0.9) {
    label = PUNCH_LABELS[lastMove.move.name as Punch] ?? lastMove.move.name.replace("_", " ").toUpperCase();
    color = "#ffd23f";
  }
  const size = dialog ? Math.round(h * 0.045) : 28;
  g.font = `900 ${size}px 'Arial Black', Impact, sans-serif`;
  g.textAlign = "center";
  g.lineWidth = size / 4.5;
  g.strokeStyle = "rgba(0,0,0,0.8)";
  g.strokeText(label, w / 2, h - size * 0.6);
  g.fillStyle = color;
  g.fillText(label, w / 2, h - size * 0.6);
}

// ---------------------------------------------------------------- pointing with a hand

// NOTE: In the dialogues the player points with a raised hand (YOLOX finds the
// hands); in the fight they box (the pose). The cursor sticks to the nearest
// button, and holding it there clicks.
const pointer = new HandPointer();
const sticky = new StickyTargets<HTMLElement>((el) => el.getBoundingClientRect());
// NOTE: The cursor is a boxing glove, with a ring around it which fills up as the click comes.
const cursor = document.createElement("div");
cursor.className = "hand-cursor";
cursor.innerHTML = `
  <div class="ring"></div>
  <svg class="glove" viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <radialGradient id="glove-shine" cx="0.38" cy="0.3" r="0.75">
        <stop offset="0" stop-color="#ff9aab" />
        <stop offset="0.45" stop-color="#e5173f" />
        <stop offset="1" stop-color="#6e0016" />
      </radialGradient>
    </defs>
    <rect x="31" y="66" width="38" height="26" rx="6" fill="#f4f4f4" stroke="#9a9a9a" stroke-width="2" />
    <path d="M38 72 L62 86 M62 72 L38 86" stroke="#b0b0b0" stroke-width="2.5" />
    <path d="M29 70 C13 60 12 30 28 17 C41 6 67 6 78 19 C89 32 87 57 73 70 Z" fill="url(#glove-shine)" stroke="#4a000e" stroke-width="2.5" />
    <path d="M30 62 C16 58 14 42 22 36 C29 31 37 36 37 44 C37 50 34 56 30 62 Z" fill="url(#glove-shine)" stroke="#4a000e" stroke-width="2.5" />
    <ellipse cx="46" cy="24" rx="13" ry="6" fill="#fff" opacity="0.55" transform="rotate(-18 46 24)" />
  </svg>`;
document.body.appendChild(cursor);
let pointedMessage: unknown = null;
let point: Point | null = null;
let hovered: HTMLElement | null = null;

function clickTargets(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("#screen.visible button:not(:disabled), #hud .pause.visible button")].filter(
    (el) => el.offsetWidth > 0 && el.offsetHeight > 0,
  );
}

function updatePointing(dt: number): void {
  pointer.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const dialog = fight === null ? screen.classList.contains("visible") : fight.paused;
  vision.setPointing(vision.state !== "off" && dialog);
  const message = vision.latest;
  if (!vision.pointing) {
    point = null;
    pointer.reset();
  } else if (message !== null && message !== pointedMessage && message.heads !== null && message.hands !== null) {
    pointedMessage = message;
    point = pointer.update(message.timestamp, message.heads, message.hands);
  } else if (message === null || now() - message.timestamp > 0.5) {
    point = null;
  }
  const x = point === null ? null : point.x * window.innerWidth;
  const y = point === null ? null : point.y * window.innerHeight;
  const clicked = sticky.update(dt, x, y, clickTargets());
  const stuck = sticky.stuck;
  if (hovered !== stuck) {
    hovered?.classList.remove("hand-hover");
    stuck?.classList.add("hand-hover");
    // NOTE: A long list scrolls the button under the hand into view.
    stuck?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    hovered = stuck;
  }
  stuck?.style.setProperty("--dwell", String(sticky.progress));
  cursor.classList.toggle("visible", x !== null);
  cursor.classList.toggle("stuck", stuck !== null);
  if (x !== null && y !== null) {
    // NOTE: Stuck, the cursor sits on the button: it is clear what holding still will click.
    const r = stuck?.getBoundingClientRect();
    const at = r === undefined ? { x, y } : { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    cursor.style.transform = `translate(${at.x}px, ${at.y}px)`;
    cursor.style.setProperty("--dwell", String(sticky.progress));
  }
  if (clicked !== null) {
    clicked.classList.remove("hand-hover");
    hovered = null;
    sound.unlock();
    clicked.click();
  }
}

// ---------------------------------------------------------------- the loop

let previous = performance.now();
let statusTimer = 0;
function frame(time: number): void {
  const dt = Math.min(0.05, (time - previous) / 1000);
  previous = time;
  if (!(window as any).freeze) {
    fight?.update();
    arena.update(dt);
  }
  updatePointing(dt);
  drawPanel();
  statusTimer += dt;
  if (statusTimer > 0.5) {
    statusTimer = 0;
    vision.onStatus(vision.state, vision.status);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener("keydown", (e) => {
  if (e.code === "Escape" && fight === null && screen.classList.contains("visible")) {
    if (screen.querySelector(".levels")) {
      vision.stop();
      sessionsScreen();
    } else if (screen.querySelector(".session-list")) {
      titleScreen();
    }
  }
});

if (import.meta.env.DEV) {
  (window as any).vision = vision;
}

// NOTE: For the screenshots of the development: ?demo=fight starts a fight at once.
const demo = new URLSearchParams(location.search).get("demo");
if (demo === "pose") {
  // NOTE: Step the boxers by hand from the console: kb.arena.player.play("hook_left"); kb.step(0.05).
  arena.setCamera("fight");
  (window as any).kb = { arena, step: (dt: number) => arena.update(dt) };
} else if (demo === "fight") {
  (window as any).kb = { arena, get fight() { return fight; } };
  const s = sessions.last() ?? sessions.create("演示");
  s.input = "keys";
  session = s;
  startFight(Number(new URLSearchParams(location.search).get("level") ?? 0));
} else {
  titleScreen();
}
