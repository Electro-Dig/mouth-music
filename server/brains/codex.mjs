// codex.mjs — ChatGPT 这条路：借这台电脑上已经登录的 Codex，花的是 ChatGPT 账号自己的额度，不用 API key。
//
// 走 Codex 官方给外部程序用的接口 `codex app-server`（stdio 上一行一个 JSON）。不读、不碰登录凭证。
// 每句话开一个不存盘的会话（ephemeral），不会出现在 Codex 的会话列表里。
// 它只能回文字：命令行、应用、插件、联网、你自己装的 MCP 工具全部关掉；万一它还是动了工具，这句话就作废，内容不交出去。
// 能不能直接听声音看模型：GPT-6.3-Astra 收音频，旧版本的 Codex 里没有它，这时退回「网页转成文字再给它」。
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LEVELS = ["low", "medium", "high", "xhigh"], home = os.homedir(), CLOSED = ["shell_tool", "apps", "plugins", "multi_agent", "memories", "shell_snapshot"];
const run = (exe, args, timeout = 8000) => new Promise((r) => execFile(exe, args, { timeout, windowsHide: true }, (e, out) => r(e ? "" : String(out).trim())));
const wait = (ms) => new Promise((r) => setTimeout(r, ms).unref());
const num = (v) => { const m = String(v).match(/(\d+)\.(\d+)\.(\d+)/); return m ? +m[1] * 1e6 + +m[2] * 1e3 + +m[3] : 0; };

// 这台电脑上哪些地方可能有 codex：自己指定的、命令行装的、桌面版自带的。挑版本最新的那个
async function findAll() {
  if (process.env.CODEX_BIN) return [process.env.CODEX_BIN];
  const out = [], ls = (d) => { try { return fs.readdirSync(d).map((x) => path.join(d, x)); } catch { return []; } };
  if (process.platform === "win32") {
    const npm = path.join(process.env.APPDATA || "", "npm", "node_modules", "@openai", "codex");
    for (const v of [path.join(npm, "vendor"), ...ls(path.join(npm, "node_modules", "@openai")).map((x) => path.join(x, "vendor"))]) for (const t of ls(v)) out.push(path.join(t, "bin", "codex.exe"), path.join(t, "codex", "codex.exe"));
    out.push(...ls(path.join(process.env.LOCALAPPDATA || "", "OpenAI", "Codex", "bin")).map((d) => (d.endsWith("codex.exe") ? d : path.join(d, "codex.exe"))));
    const app = await run("powershell.exe", ["-NoProfile", "-Command", "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -Last 1).InstallLocation"], 12000);
    if (app) out.push(path.join(app, "app", "resources", "codex.exe"));
    out.push(...(await run("where.exe", ["codex.exe"])).split(/\r?\n/));
  } else {
    out.push("/Applications/Codex.app/Contents/Resources/codex", path.join(home, "Applications/Codex.app/Contents/Resources/codex"));
    out.push(...(await run("/bin/sh", ["-lc", "command -v codex"])).split("\n"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex");
  }
  return [...new Set(out.filter((f) => f && fs.existsSync(f)))];
}
async function findBest() {
  const all = await Promise.all((await findAll()).map(async (exe) => ({ exe, v: await run(exe, ["--version"]) })));
  return all.filter((x) => num(x.v)).sort((a, b) => num(b.v) - num(a.v))[0] || null;
}

function explain(message) {
  const m = String(message || "");
  if (/not logged in|unauthori[sz]ed|401|sign in|log ?in|auth/i.test(m)) return `Codex 还没登录 ChatGPT：打开 Codex 登录一次，或者在终端运行 codex login。（${m.slice(0, 140)}）`;
  if (/usage limit|quota|rate limit|429|too many/i.test(m)) return `ChatGPT 这边的额度用完了，或者太频繁：${m.slice(0, 200)}`;
  if (/not supported|unknown model|model.*not (found|available)/i.test(m)) return `这个 ChatGPT 账号现在用不了这个模型：${m.slice(0, 200)}`;
  return m.slice(0, 300);
}

export class CodexBrain {
  id = "chatgpt"; label = "ChatGPT"; sees = true; pitch = "measure"; cost = () => 0; // pitch：它听得懂话，听不准音高，音高由网页量好告诉它
  constructor({ cwd, model = "" }) { Object.assign(this, { cwd, want: model, proc: null, booting: null, error: "", seq: 0, waiting: new Map(), turns: new Map(), found: null, models: [], quota: null }); this.finding = null; }
  find() { return (this.finding ||= findBest().then((f) => { this.found = f; if (!f) this.finding = null; return f; })); } // 找一次就记住；没找到的话下次再找
  ready() { return this.ensure(); }

  _write(o) { this.proc?.stdin.write(JSON.stringify(o) + "\n"); }
  _call(method, params = {}) { return new Promise((ok, no) => { if (!this.proc) return no(new Error("Codex 进程不在")); const id = ++this.seq; this.waiting.set(id, { ok, no }); this._write({ id, method, params }); }); }
  _onLine(line) {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && !m.method) { const w = this.waiting.get(m.id); this.waiting.delete(m.id); return void (m.error ? w?.no(new Error(m.error.message || JSON.stringify(m.error))) : w?.ok(m.result)); }
    const p = m.params || {}, t = this.turns.get(p.threadId);
    if (m.method === "item/agentMessage/delta") { if (t) { t.text += p.delta; t.onText?.(p.delta); } }
    else if (m.method === "item/started") { const k = p.item?.type; if (t && k && !/userMessage|agentMessage|reasoning/.test(k)) { t.error = "模型想动用工具，这一句作废。换个说法再试"; this._call("turn/interrupt", { threadId: p.threadId, turnId: p.turnId }).catch(() => {}); t.end({ status: "stopped" }); } }
    else if (m.method === "error") { if (t && !p.willRetry) t.error = p.error?.message || JSON.stringify(p.error || p); }
    else if (m.method === "thread/tokenUsage/updated") { if (t) t.usage = p.tokenUsage?.total || p.tokenUsage?.last; }
    else if (m.method === "account/rateLimits/updated") this.quota = { ...this.quota, ...p.rateLimits };
    else if (m.method === "turn/completed") t?.end(p.turn);
    else if (m.id !== undefined) this._write({ id: m.id, error: { code: -32601, message: "this client only takes text" } }); // 它想跑命令、读写文件：一律不给
  }
  _down(reason) { const e = new Error(explain(reason)); this.proc = null; this.booting = null; for (const w of this.waiting.values()) w.no(e); this.waiting.clear(); for (const t of this.turns.values()) t.fail(e); }

  ensure() {
    return (this.booting ||= (async () => {
      await this.find();
      if (!this.found) throw new Error("这台电脑上没找到 Codex。装 Codex（桌面版或命令行都行），登录 ChatGPT，再回来");
      fs.mkdirSync(this.cwd, { recursive: true });
      const off = CLOSED.flatMap((f) => ["-c", `features.${f}=false`]);
      const p = spawn(this.found.exe, [...off, "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0", "app-server"], { cwd: this.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      this.proc = p; let buf = "", err = "";
      p.stdout.setEncoding("utf8"); p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) this._onLine(l); } });
      p.stderr.on("data", (d) => { err = (err + d).slice(-600); }); p.stdin.on("error", () => {});
      p.on("error", (e) => { if (this.proc === p) this._down(e.message); }); p.on("exit", (c) => { if (this.proc === p) this._down(err || `Codex 退出了（${c}）`); });
      await this._call("initialize", { clientInfo: { name: "mouth-music", title: "Mouth Music", version: "0.1.0" }, capabilities: { experimentalApi: true } }); this._write({ method: "initialized" });
      const mine = (await this._call("config/read", { includeLayers: false }).catch(() => null))?.config?.mcp_servers || {}; // 只取名字，好逐个关掉
      this.shut = Object.fromEntries(Object.keys(mine).map((name) => [name, { enabled: false }]));
      this.models = (await this._call("model/list", {})).data || [];
      this.error = "";
    })().catch((e) => { this.error = explain(e.message); this.stop(); throw new Error(this.error); }));
  }
  // 用哪个模型：指定了就用指定的，不然优先能听声音的，再不然用账号的默认
  get model() { const can = (m) => (m.inputModalities || []).includes("audio"); return this.models.find((m) => m.model === this.want) || this.models.find(can) || this.models.find((m) => m.isDefault) || this.models[0]; }
  get hears() { return this.models.length ? !!this.model?.inputModalities?.includes("audio") : null; } // null = 还没接通，不知道

  async ask({ system, text = "", audio = null, images = [], level = "low", timeoutMs = 120000, onText = null }) {
    await this.ensure();
    const t0 = Date.now(), M = this.model, effort = LEVELS.includes(level) ? level : "low";
    if (!M) throw new Error("这个 ChatGPT 账号现在没有能用的模型");
    if (audio && !this.hears) throw new Error("这个版本的 Codex 听不了声音，更新 Codex 再试");
    const th = (await this._call("thread/start", { model: M.model, ephemeral: true, sandbox: "read-only", approvalPolicy: "never", baseInstructions: "You are the text engine inside a music app. Answer with exactly the text asked for. You have no tools: never run commands, never read or write files.", config: { model_reasoning_effort: effort, mcp_servers: this.shut } }).catch((e) => { throw new Error(explain(e.message)); })).thread.id;
    let timer; const turn = { text: "", onText, usage: null, error: "" };
    const ended = new Promise((ok, no) => { turn.end = (r) => (r?.status === "completed" ? ok() : no(new Error(turn.error || r?.error?.message || `没说完就停了（${r?.status}）`))); turn.fail = no; timer = setTimeout(() => no(new Error(`ChatGPT ${Math.round(timeoutMs / 1000)} 秒没回，先放弃这一次`)), timeoutMs); });
    this.turns.set(th, turn); ended.catch(() => {});
    try {
      const input = [{ type: "text", text: [system, audio ? "The recording is attached to this message as audio. Listen to it directly." : "", text].filter(Boolean).join("\n\n"), text_elements: [] }];
      for (const p of images) input.push({ type: "image", url: `data:${p.mimeType};base64,${p.base64}` });
      if (audio) input.push({ type: "audio", url: `data:${audio.mimeType || "audio/wav"};base64,${audio.base64}` });
      await this._call("turn/start", { threadId: th, input, effort, summary: "none" }); await ended;
      const u = turn.usage || {}, think = u.reasoningOutputTokens || 0;
      return { text: turn.text, model: `${M.model}-${effort}`, latencyMs: Date.now() - t0, usage: { inputTokens: u.inputTokens || 0, cachedTokens: u.cachedInputTokens || 0, outputTokens: Math.max(0, (u.outputTokens || 0) - think), thinkingTokens: think, totalTokens: u.totalTokens || 0 } };
    } catch (e) { throw new Error(explain(e.message)); }
    finally { clearTimeout(timer); this.turns.delete(th); if (this.proc) this._call("thread/unsubscribe", { threadId: th }).catch(() => {}); }
  }

  // 剩余额度：查账，不调模型。没接通、也不是正要用它，就只看装没装：起一次 Codex 要四五秒
  async status({ warm = false } = {}) {
    if (!warm && !this.proc) return (await this.find()) ? { ok: !this.error, error: this.error, version: this.found.v } : { ok: false, error: "这台电脑上没找到 Codex" };
    try { await this.ensure(); } catch (e) { return { ok: false, error: e.message }; }
    this.asking ||= Promise.race([this._call("account/rateLimits/read").then((r) => { this.quota = r.rateLimits || this.quota; }), wait(20000)]).catch(() => {}).finally(() => { this.asking = null; }); // 查不到就不写
    if (warm) await Promise.race([this.asking, wait(6000)]); // 没点名要它就不等：先回上次的数
    const left = (w) => (w?.usedPercent == null ? null : Math.max(0, Math.round(100 - w.usedPercent)));
    return { ok: !!this.model, error: this.model ? "" : "这个账号没有能用的模型", model: this.model?.displayName || this.model?.model, version: this.found?.v, fiveHour: left(this.quota?.primary), weekly: left(this.quota?.secondary) };
  }
  stop() { const p = this.proc; if (p) { this._down("Codex 已停"); try { p.stdin.end(); } catch { /* 已停 */ } try { p.kill(); } catch { /* 已停 */ } } else this.booting = null; }
}
