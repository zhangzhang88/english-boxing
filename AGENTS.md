# AGENTS.md — 给 AI 助手看的项目说明

本文件写给接手本仓库的 AI 编程助手（Muse、Codex 等）。人类读者请看
[README.md](README.md)。在线试玩：https://jolly-tapioca-fd90a4.netlify.app/

## 这是什么

「英语拳击 English Boxing」：出拳学英语的网页游戏。屏幕出现英文单词并
自动播放发音，四个拳头选项是中文意思，玩家用摄像头出拳（姿态识别）、
键盘 Q/E/A/D 或鼠标点击选答案。360 个常用词，两条轨道各 9 关。

本项目改造自开源游戏 [Kana Boxing](https://github.com/dinamika-games/kana-boxing)
（dinamika-games，MIT，见 LICENSE）。原版背日语假名读音；3D 拳击台/拳手
（three.js）、摄像头姿态识别（onnxruntime-web）、关卡/星级/复习权重系统
均来自原项目。本版改动：题库换成英文单词→中文意思、界面全中文、
加入单词发音（预生成 MP3）。

## 关键约定（改代码前必读）

- **命名沿用原项目，不要「顺手重命名」**：轨道 id 仍是 `"hiragana"`
  （= 常用基础）和 `"katakana"`（= 进阶常用）；`Kana.glyph` = 英文单词，
  `Kana.reading` = 中文意思。大量逻辑（出题、干扰项、存档）依赖这些名字，
  改名会连锁破坏存档兼容。
- **题库只有一个文件**：`src/kana/data.ts` 的 `TRACKS`。每关一行
  `{ title, pairs: [["word", "意思"], …] }`，每关 20 词。中文意思保持
  2–4 字、同轨道内不重复（否则选项会撞）。干扰项由
  `lookalikeReadings()` 按拼写相近自动生成，不用手写。
- **发音是预生成的，不要改回浏览器 speechSynthesis 做主路径**：
  `public/audio/<word>.mp3`，微软 Edge 神经网络语音 en-US-AriaNeural。
  换词后必须重新生成并打包（见下「改单词流程」）；speechSynthesis
  只是音频加载失败时的兜底（`src/game/fight.ts` 的 `speakSynth`）。
- **仓库里没有二进制大文件**，靠两个机制在构建时补齐：
  - 发音 MP3 + 关卡图 `src/images/levels.webp` 以 base64 存在
    `assets-pack-1..4.json`，`scripts/prepare-assets.mjs` 解包；
  - 摄像头模型 `public/models/**/*.onnx`（约 44MB）由同一脚本从
    原仓库 dinamika-games/kana-boxing 的固定 commit 下载。
  所以克隆后**先跑 `node scripts/prepare-assets.mjs`** 再 dev/build，
  否则没发音、摄像头报错。不要把 mp3/onnx 直接提交进仓库
  （`.gitignore` 已忽略它们）。
- **摄像头需要跨域隔离**：onnxruntime-web 多线程 WASM 需要
  `Cross-Origin-Opener-Policy: same-origin` +
  `Cross-Origin-Embedder-Policy: require-corp` 响应头。
  `netlify.toml` 已配；本地 `server.py`（部署包里）也带。
  换托管平台时务必保留这两个头，否则摄像头模式变慢或不可用。
  摄像头还要求 HTTPS（localhost 除外）。
- **存档在浏览器 localStorage**，key 是 `english-boxing-original`
  （`src/storage.ts`）。改关卡数量/顺序会让老玩家进度错位，属已知取舍。
- **界面文案全中文**，新增 UI 文案也用中文；英文只出现在单词本身和
  代码标识符里。

## 目录速览

- `src/kana/data.ts` — 题库（两轨道、18 关、360 词）与干扰项逻辑
- `src/kana/quiz.ts` — 出题、拳法标签（左摆拳/右摆拳/左踢腿/右踢腿（上勾拳左右识别不准、直拳朝摄像头打骨骼看不见，2026-12-23 应玩家要求换成踢腿；同日曾扩到六选项加回上勾拳，玩家实测仍不准后撤回））
- `src/game/fight.ts` — 战斗流程、HUD、发音播放（点单词重听）
- `src/game/arena.ts` / `boxer.ts` / `characters.ts` — three.js 场景与拳手
- `src/game/audio.ts` — WebAudio 合成音效（出拳/铃声/欢呼，M 键静音）
- `src/vision/` — 摄像头姿态识别（worker + ONNX 模型推理）；`client.ts` 含摄像头选择器逻辑（多摄像头时选关页出现下拉框，选择记在 localStorage `english-boxing-camera`，设备消失自动回退默认）
- `src/main.ts` — 菜单、选关、模式选择（摄像头/键盘/点击）
- `src/storage.ts` — localStorage 存档
- `scripts/prepare-assets.mjs` — 解包音频 + 下载模型（构建前必跑）
- `scripts/generate-audio.py` — 为新词生成发音（需 `pip install edge-tts`）
- `scripts/pack-assets.mjs` — 把音频重新打包进 assets-pack-*.json
- `scripts/copy-ort.mjs` — 复制 onnxruntime wasm 到 public/ort（构建自动跑）
- `test/` — vitest 测试（`npm test`）
- `netlify.toml` — Netlify 构建命令与响应头

## 常用命令

```bash
npm install
node scripts/prepare-assets.mjs   # 首次克隆必跑：解包音频、下载模型
npm run dev                       # 本地开发
npm test                          # 跑测试
npm run build                     # 生产构建到 dist/
```

## 改单词流程（最常见的任务）

1. 改 `src/kana/data.ts` 里的 `pairs`（换词/改意思/加关卡照格式加一行）。
2. 生成新词发音并重新打包：
   ```bash
   pip install edge-tts
   python3 scripts/generate-audio.py   # 只生成缺发音的词
   node scripts/pack-assets.mjs
   ```
   换声音改 `scripts/generate-audio.py` 的 `VOICE`，删 `public/audio`
   后重跑上面两步。
3. `npm test && npm run build` 验证，再本地玩一关确认显示/发音/选项。
4. 提交时带上 `src/kana/data.ts` 和更新后的 `assets-pack-*.json`；
   不要提交 `public/audio/*.mp3`（已被 gitignore）。

## 部署

Netlify 连仓库即自动部署（`netlify.toml` 已配构建命令、发布目录和
响应头）。推到 main 分支后自动重新构建，链接不变。其他静态托管也可以，
但必须能设置 COOP/COEP 响应头（见上），且构建命令要先跑
`node scripts/prepare-assets.mjs`。

## 已知坑

- 模型文件若是 133 字节左右的文本，那是 Git LFS 指针不是真模型，
  摄像头会报 protobuf 解析失败——删掉后重跑 prepare-assets 重新下载。
- 浏览器缓存过旧模型/音频时强制刷新（Cmd+Shift+R）；模型 URL 带
  `?v=` 版本号就是为绕缓存，改模型时记得 bump（`src/vision/worker.ts`）。
- `test/words.test.ts` 是占位测试（原假名整词功能已移除），
  题库覆盖在 `test/game.test.ts`。
