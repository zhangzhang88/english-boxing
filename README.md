# 英语拳击 English Boxing

**在线试玩：https://jolly-tapioca-fd90a4.netlify.app/**

出拳学英语：屏幕上出现英文单词并自动播放发音，六个选项是中文意思，选对了就打中对手。

- 360 个常用词，两条轨道：「常用基础」和「进阶常用」，各 9 关，每关 20 词
- 玩法：摄像头出拳（姿态识别）、键盘 Q/E/A/D/Z/C、鼠标点击都可以
- 每题自动朗读单词（微软神经网络语音 Aria 美式发音预生成音频），点单词可重听
- 答错的词会更常出现，关卡解锁与星级进度保存在浏览器本地
- 界面全中文

本项目改造自开源游戏 [Kana Boxing](https://github.com/dinamika-games/kana-boxing)
（dinamika-games，MIT 许可证）：原版用来背日语假名读音，3D 拳击台、拳手、
摄像头姿态识别、关卡系统均来自原项目；本版把题库换成英文单词选中文意思，
界面改为中文，并加入单词发音。原项目许可证见 [LICENSE](LICENSE)。

## 本地运行

```bash
npm install
node scripts/prepare-assets.mjs   # 解包发音音频，下载摄像头模型（约 44MB）
npm run dev
```

发音 MP3 与关卡图以 base64 打包在 `assets-pack-*.json` 里，摄像头模型（ONNX）
构建时从原仓库下载，所以仓库里没有直接存放这些二进制文件。

## 修改单词内容（换词、加词、改关卡）

题库只有一个文件：[`src/kana/data.ts`](src/kana/data.ts)。里面的 `TRACKS`
就是两条轨道（`hiragana` = 常用基础，`katakana` = 进阶常用，id 沿用原项目
不用改），每条轨道 9 关，每关一行：

```ts
{ title: "日常动作", pairs: [["open", "打开"], ["close", "关闭"], /* …共 20 个… */] },
```

`pairs` 里每项是 `["英文单词", "中文意思"]`。改单词就是改这里：

1. **换词/改意思**：直接改对应的 `["单词", "意思"]`。中文意思尽量短
   （2–4 个字），太长在拳头选项上会挤；同一轨道内意思不要重复，
   否则会出现两个一样意思的选项。
2. **加关卡**：在轨道数组里照格式加一行（`title` 是关卡名，`pairs`
   放 20 个词；数量可以增减，但每关至少 6 个词，选项才够凑）。
   关卡数变了不用改别处，选关界面和解锁逻辑会自动适配。
3. **生成新词发音**（重要）：发音是预生成的 MP3，换了词必须重新生成，
   否则新词会退回浏览器合成声音。装好 edge-tts 后运行，它只生成缺的词：

   ```bash
   pip install edge-tts
   python3 scripts/generate-audio.py   # 生成 public/audio/<单词>.mp3
   node scripts/pack-assets.mjs        # 把音频重新打包进 assets-pack-*.json
   ```

   想换声音（男声/英式）改 `scripts/generate-audio.py` 里的 `VOICE`
   （如 `en-US-GuyNeural`、`en-GB-SoniaNeural`），删掉 `public/audio`
   后重新运行上面两步即可全量重生成。
4. **验证**：`npm test && npm run build`，再 `npm run dev` 打开玩一关，
   确认新词显示、发音、选项都正常。
5. **发布**：把改动推到你自己的 GitHub 仓库；如果连了 Netlify，
   它会自动重新构建部署（构建时 `scripts/prepare-assets.mjs` 会解包
   音频并下载摄像头模型，无需手动处理）。

注意：玩家的关卡进度存在浏览器本地（localStorage），改了关卡数量或顺序后，
老玩家的解锁进度可能和新关卡对不上，属正常现象，清掉浏览器站点数据即可重开。

## 部署（Netlify）

仓库已带 `netlify.toml`：Netlify 连上本仓库后会自动执行
`node scripts/prepare-assets.mjs && npm run build` 并发布 `dist`，
跨域隔离响应头（摄像头识别的 WASM 多线程需要）也已配好。
部署完成后把 Netlify 给的链接发给别人即可游玩；摄像头模式需要 HTTPS，
Netlify 默认就是 HTTPS。

## 给 AI 助手

用 Muse、Codex 等 AI 编程助手打开本仓库时，它会自动读
[AGENTS.md](AGENTS.md)：里面有项目结构、关键约定、改单词流程和已知坑，
照着做即可接手维护。

## 许可证

MIT。原项目 © dinamika-games，见 [LICENSE](LICENSE)。
