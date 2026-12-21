# 用嘴做歌

按住空格说话、哼一段、用嘴打个节奏，一层一层做出一首歌，画面跟着变。

![页面截图](docs/page.jpg)

上图的画面来自一句「换成夜里的海边小镇，窗户的灯跟着音符一盏一盏亮」，亮起来的每扇窗都是一个音。

没有固定指令。模型听完你这一句，直接改谱，下一小节换上；右边写清楚改了哪一轨、改了什么，不喜欢可以单独退回。

[English](#english)

## 让你的 AI 帮你装

把下面这段发给 Claude Code、Codex、Cursor，或者别的能在你电脑上干活的 AI：

```
https://github.com/Electro-Dig/mouth-music
帮我把这个项目装到这台电脑上、打开，我要对着它说话做歌。
先读仓库里 AGENTS.md 的原文，再动手。
```

## 自己装

1. 装 [Node.js](https://nodejs.org)（22.9 以上；要走代理的话装最新的 LTS）。
2. 下载这个仓库（绿色的 Code 按钮 → Download ZIP，解压），双击 `start.cmd`（Windows）或 `start.command`（Mac）。也可以在终端里跑 `npm install`，再跑 `npm start`。Mac 上还没实测过，双击打不开就用终端。
3. 用 Chrome 或 Edge 打开 http://localhost:9841 ，点右上角的齿轮，选一条路，按住空格说话。

戴耳机：外放的话，正在放的音乐会一起录进去。

## 用谁的模型

| 你有 | 怎么接 | 它怎么听 | 花什么 |
| --- | --- | --- | --- |
| ChatGPT 账号 | 装 [Codex](https://openai.com/codex)（桌面版或命令行），登录一次 | 直接听你说的话；哼的音高由网页量好给它 | 你的 ChatGPT 额度 |
| Google Antigravity 账号 | 装 Antigravity 的命令行，在终端跑一次 `agy` 登录 | 直接听，音高也自己听（Gemini Helium） | 你的 Antigravity 额度 |
| Gemini 的 API key | `.env.example` 复制成 `.env`，填 `GEMINI_API_KEY` | 同上 | 按量计费，说一句 1 到 2 美分，画一张画面十几美分 |
| DeepSeek、Kimi、通义千问、Claude…… 的 API key | 同一个文件，填 `API_BASE_URL`、`API_KEY`、`API_MODEL` | 听不见：浏览器把话转成文字，网页把音高和节奏量成数字，一起给它 | 按量计费 |
| Claude Code、Cursor 这类 AI，没有 key | 对它说「读 AGENTS.md，用你自己来写谱」 | 同上 | 你那个 AI 的额度 |

哪条路接不上，设置里会写明白差什么。出错不会自动换到要花钱的那条。

## 可以说什么

想到什么说什么，下面只是例子：

- 「来一个慢一点的鼓，再加一条低沉的贝斯」
- 哼一段，然后说「这个变成钢琴」。不说的话，留下的是你的原声
- 「鼓照这个来」，然后用嘴打一遍
- 录一句话、敲一下杯子，说「切碎了当节奏」「变成机器人的声音」
- 「贝斯圆润一点，鼓不要动」「撤销」「存下来」
- 「画面换成夜里的海边小镇，灯跟着音符亮」。截图可以直接粘贴进来当参考

歌库里能重新听、接着改，也能导出成声音文件。

## 课堂：同一个 WiFi 一起玩

没有 AI 账号的人，扫码就能用，花的是你这台电脑上选的那条路。

1. 设置里点「课堂」的「打开」，点一下二维码放大。
2. 别人用手机扫码。第一次会提醒「不安全」：页面是从你电脑直接发过去的，照着说明点继续就行。
3. 每人每小时几次、一共几次，在设置里改。用完就停。

他们看不到你的 key、额度、走的哪条路、录音记录和歌库；他们说的话不留录音，歌存在自己手机里。

手机打不开的话：Windows 第一次会问要不要放行 Node.js，点允许；有些场地的 WiFi 不让设备互相访问，改用手机热点；微信里点右上角「在浏览器打开」。

## 你的东西放在哪

- key 在 `.env`，录音和歌在 `data/`，都只在你电脑上，git 不会带上它们。
- 你说的话会发给你选的那个模型。选了听不见的模型时，Chrome 会把声音送去 Google 转文字（Edge 送去微软）。
- 每一句的录音、它听成了什么、改动前后的歌，都能在「记录」里回放，方便核对。想全部清掉：删掉 `data/`，再在浏览器里清一下 localhost:9841 的网站数据（里面存着上一首歌和剪好的录音）。

## 改它

给模型的说明书在 `server/contracts/`，改完存盘，下一句就生效。想接别的模型，在 `server/brains/` 里加一个类。结构和约定见 [AGENTS.md](AGENTS.md)。`npm test` 用假模型跑，不花额度。

做法来自 Google 的 Gemini Helium 演示：边说边做一首歌。代码是重新写的。画面用 [three.js](https://threejs.org)，二维码用 [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)。MIT 许可。

---

## English

Hold the space bar and talk, hum or beatbox. A model hears the take, rewrites the score, and the change comes in on the next bar. The picture is code the model writes on the spot. There is no command list. The interface is in Chinese; you can speak any language the model understands.

**Set up with your own AI agent:** give it this repository and say "install and open this project, read AGENTS.md first".

**By hand:** Node.js 22.9+, then `npm install && npm start`, open http://localhost:9841 in Chrome or Edge, pick a path in the settings (gear, top right).

| You have | How | It hears |
| --- | --- | --- |
| a ChatGPT account | install Codex and sign in | your voice directly; hummed pitch is measured by the page |
| a Google Antigravity account | install the `agy` command line tool and sign in | everything (Gemini Helium) |
| a Gemini API key | copy `.env.example` to `.env`, set `GEMINI_API_KEY` | everything |
| any OpenAI-compatible API key (DeepSeek, Kimi, Claude …) | same file, `API_BASE_URL`, `API_KEY`, `API_MODEL` | speech recognition plus measured pitch and rhythm |
| Claude Code, Cursor or another agent, no key | tell it "read AGENTS.md and write the score yourself" | same as above |

**Classroom:** switch it on in the settings and let people on the same WiFi scan the code. They use the path you picked, with limits per person and in total. They never see your keys, quota, recordings or songs.

Your key stays in `.env`, recordings and songs stay in `data/`; both are ignored by git. MIT licence.
