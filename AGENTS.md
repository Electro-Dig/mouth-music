# 给 AI Agent 的说明

这是一个本机网页：人按住空格说话、哼唱、嘴打节奏，模型把听到的改进一份乐谱（JSON），网页在下一小节换上，画面跟着变。你可能要做三件事之一：帮人装好打开、用你自己来写谱、改这个项目。

## 1. 帮人装好、打开

1. 查 `node --version`，要 22.9 以上；要走代理的话装最新的 LTS（22.21 或 24.5 以上才认代理设置）。没有就请他装 https://nodejs.org 。
2. 在仓库根目录跑 `npm install`。
3. 开服务。最好请他自己双击 `start.cmd`（Windows）或 `start.command`（Mac），也可以在普通终端里跑 `npm start`。它要一直开着。**在你的沙箱里起的话，它可能连不上网，也叫不动他电脑上的 Codex 和 Antigravity。**
   端口默认 9841，课堂用 9842。被占了就在 `.env` 里写 `PORT=9850`、`ROOM_PORT=9851`，服务和 `agent.mjs` 都认；用环境变量设的话，两边都要设。
4. 让他用 Chrome 或 Edge 打开 http://localhost:9841 ，点右上角齿轮，选一条路。戴耳机最好，不然外放的音乐会录进去。

先问他手上有什么，再照这张表接：

| 他有 | 要做的 |
| --- | --- |
| ChatGPT 账号 | 装 Codex（桌面版或 `npm i -g @openai/codex`），登录 ChatGPT。页面里选「ChatGPT」。新版 Codex 里的 GPT-6.3-Astra 能直接听录音；列不出它就自动改用「网页转文字」 |
| Google Antigravity 账号 | 装 Antigravity 的命令行 `agy`，在终端跑一次 `agy` 登录。页面里选「Antigravity」 |
| Gemini 的 API key | 把 `.env.example` 复制成 `.env`，填 `GEMINI_API_KEY`，重开服务 |
| DeepSeek、Kimi、通义千问、Claude…… 的 API key | 同上，填 `API_BASE_URL`、`API_KEY`、`API_MODEL`（任何 OpenAI 格式的接口） |
| 只有你（Claude Code、Cursor……），没有 key | 看下面第 2 节，由你来写谱 |

**key 让他自己填进 `.env`。不要让他贴在聊天里，不要打印、不要提交这个文件。**

怎么知道好了没有：`curl http://localhost:9841/api/ears` 会列出每条路能不能用、差什么。加 `?warm=chatgpt` 会真的接通那一条（不花额度）。

## 2. 用你自己来写谱（不用 key）

人在网页上说，你在终端里写。网页负责听：把话转成文字，把哼的音高和嘴打的节奏量成数字，一起交给你。

1. 服务开着，网页里选「我的 AI Agent」。
2. 运行 `node agent.mjs start`。它会等到有人说话，然后打印：全套写法、现在的歌、他这一句。输出很长，**整份都要看，别截断**（别接 `head`、`Select-Object -First`）。
3. 照写法写出一个 JSON，存成 `data/answer.txt`，运行它最后一行给你的命令：`node agent.mjs answer 编号 data/answer.txt`。交上去就响了。**这条命令交完不会马上返回，它在等下一句**，等到了就打印出来。
4. 一直循环，直到他说停。以后每句只打印简短版，写法以第一次那份为准；你忘了写法（比如上下文被压缩过），或者命令被打断、那句话没看到，就重新 `start` 一次，没交的那句会再给你。

要点：

- **他拿着麦克风在等。** 直接写，不要解释，不要先列计划，不要写脚本去生成。一句话最好 20 秒内交回去。
- 默认等 100 秒没人说话就返回，再跑 `node agent.mjs next`。你的工具能在后台等的话（Claude Code 的 `run_in_background`），用 `--wait 1800`，有人说话才会叫醒你。
- 只写他要的改动，没提到的轨原样不动，也不用重写。
- 歌已经在放，`play` 写 `keep`；没在放才写 `play`。打字的句子（开头是 Typed instead of spoken）没有时间，`heard` 给空数组就行。
- 任务是 `picture` 的时候写的是一段 Three.js 代码，格式在打印出来的说明里。
- 交上去如果说 JSON 有问题，改好用同一个编号再交一次。一句话超过 5 分钟没交就过期。

## 3. 改这个项目

```
server/start.mjs       入口（处理代理）→ index.mjs 本机服务，只听 127.0.0.1
server/brains/         几条路，每条一个类：codex（ChatGPT）、agy（Antigravity）、api（两种 key）、agent（你）
server/contracts/      给模型的说明书。take 听一句话改谱，wall 写画面，hum 记哼唱。改完存盘，下一句就生效，不用重启
server/studio.mjs      问模型的三件事都从这里走
server/room.mjs        课堂：同一个 WiFi 的人用的那个端口，单独的白名单、次数、排队
web/score.js           谱的格式，合并改动，算出每个音什么时候响。先读它
web/engine.js voices.js voicefx.js   发声
web/sampler.js         录音当采样：剪、切、修音，还有量音高、量节奏的「尺子」
web/stage.js           画面
web/main.js            把上面这些接起来
data/                  这台电脑上自己的录音、歌、证书。不进仓库
```

- 改完跑 `npm test`：用假模型，不花额度，几秒钟。
- **不要写死音乐内容。** 没有指令表，没有预设的节奏、和弦、音色，也没有「没听清就放一段默认的」。说什么、写什么都由模型决定；想改它的口味，改 `server/contracts/take.mjs` 里的说明。
- 接新模型：照 `server/brains/index.mjs` 开头写的样子加一个类。音高听不准的模型把 `pitch` 设成 `"measure"`，网页会把量好的音高给它。
- `server/http.mjs` 和 `server/room.mjs` 里的白名单是为了不让 `.env`、录音、额度漏给同一个 WiFi 的人。加新地址的时候，先想清楚客人能不能碰。
- 哪条路出错就报哪条路的错，不要自动换到另一条：换路可能要花钱，得人来点。

## 常见问题

- **说话没反应**：地址栏旁边看麦克风权限；页面写「没录到声音」就是麦克风没开或者太远。
- **转文字连不上**：Chrome 的语音识别要连 Google。国内不走代理就换 Edge，或者点键盘图标打字，或者换一条能直接听的路。
- **连不上模型**：要走代理的，在 `.env` 里填 `HTTPS_PROXY`，重开服务。
- **课堂里别的手机打不开**：电脑和手机要在同一个 WiFi；Windows 第一次会问要不要放行 Node.js，点允许（专用和公用网络都勾上）；有些场地的 WiFi 不让设备互相访问，改用手机热点。
- **端口被占**：`.env` 里改 `PORT`、`ROOM_PORT`，见第 1 节第 3 步。
