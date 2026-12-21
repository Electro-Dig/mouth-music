// agy.mjs — Antigravity 这条路：借这台电脑上已经登录的 Antigravity 命令行（agy），花的是登录账号的额度，不用 API key。
//
// 走 agy 官方给外部程序用的接口 `agy acp`（Agent Client Protocol，stdio 上的 JSON-RPC）。
// 不读、不碰登录凭证；登录、额度、地区限制都由 agy 自己处理，报什么错就原样转告。
// 进程常驻（冷启动约 4 秒，只付一次），每听一段开一个新会话，互不串上下文。
// agy 会把每次会话（连同录音副本，约 1 MB）留在 ~/.gemini/antigravity-cli 里，
// 所以听完就把「这里自己建的」会话删掉；别的会话一概不碰。

import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NAME = process.platform === "win32" ? "agy.exe" : "agy";
const EXE = process.env.AGY_BIN || [path.join(os.homedir(), ".gemini", "bin", NAME), ...(process.env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, NAME))].find((f) => fs.existsSync(f)) || "";
const DATA = path.join(os.homedir(), ".gemini", "antigravity-cli");
const LEVELS = ["low", "medium", "high", "xhigh"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 子进程里去掉所有 API key：保证花的是登录账号的额度，不会悄悄变成按量计费
function childEnv() {
  const env = { ...process.env };
  for (const k of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]) delete env[k];
  return env;
}

function explain(message) {
  const m = String(message || "");
  if (/authenticat|unauthori[sz]ed|login|sign in|401/i.test(m)) return `Antigravity 还没登录：在终端运行一次 agy，照着登录。（${m.slice(0, 160)}）`;
  if (/quota|rate limit|exhaust|429|resource_exhausted/i.test(m)) return `Antigravity 额度用完或太频繁：${m.slice(0, 200)}`;
  if (/unknown model/i.test(m)) return `这个 Antigravity 账号现在用不了这个模型：${m.slice(0, 160)}`;
  if (/region|location|not (currently )?available in|eligib/i.test(m)) return `Antigravity 说当前地区或账号不可用：${m.slice(0, 200)}`;
  return m.slice(0, 300);
}

export class AgyBrain {
  id = "agy"; label = "Antigravity"; hears = true; sees = true; pitch = "model"; cost = () => 0; // pitch：Helium 自己能听出唱的是哪几个音
  constructor({ cwd, list = cwd + ".sessions.txt" }) {
    this.cwd = cwd;
    this.proc = null;
    this.booting = null;
    this.error = "";
    this.seq = 0;
    this.waiting = new Map();
    this.turns = new Map();
    this.usageCache = this.asking = null;
    this.trash = new Set();
    this.list = list; // 这里建过、还没删干净的会话。一个服务一份，别放进那个空文件夹
    this.sweepTimer = null;
  }

  async _open() {
    const id = (await this._call("session/new", { cwd: this.cwd, mcpServers: [] })).sessionId;
    try { fs.appendFileSync(this.list, id + "\n"); } catch { /* 记不下就只靠内存 */ }
    return id;
  }

  // 攒几个一起删。会话关了以后 agy 还会占着那个文件一阵子（量过，15 到 45 秒），这时删会失败：停一分钟再删，
  // 还删不掉的留着下一轮；清单在盘上，服务被直接关掉的话，下次启动接着删
  _discard(id) {
    if (!UUID.test(id || "")) return;
    this.trash.add(id);
    this._later(60000);
  }

  _later(ms) { clearTimeout(this.sweepTimer); this.sweepTimer = setTimeout(() => this.sweep(), ms); this.sweepTimer.unref?.(); }

  _leftovers() { try { return fs.readFileSync(this.list, "utf8").split(/\s+/).filter((x) => UUID.test(x)); } catch { return []; } }

  sweep() {
    clearTimeout(this.sweepTimer);
    const ids = [...this.trash].slice(0, 60), there = (id) => fs.existsSync(path.join(DATA, "conversations", id + ".db"));
    if (!ids.length) return Promise.resolve();
    const here = ids.filter(there);
    return new Promise((resolve) => {
      execFile(EXE, here.length ? ["conversations", "clean", "--yes", ...here] : ["--version"], { env: childEnv(), timeout: 30000, windowsHide: true, cwd: this.cwd }, () => {
        const gone = new Set(ids.filter((id) => !there(id)));
        // 自带的清理只删对话库，录音副本留在 brain/<会话 id>/，这里补上
        for (const id of gone) { this.trash.delete(id); try { fs.rmSync(path.join(DATA, "brain", id), { recursive: true, force: true }); } catch { /* 下次再说 */ } }
        try { fs.writeFileSync(this.list, this._leftovers().filter((id) => !gone.has(id)).map((id) => id + "\n").join("")); } catch { /* 下次再说 */ }
        if (this.trash.size) this._later(gone.size && this.trash.size > ids.length - gone.size ? 2000 : 90000);
        resolve();
      });
    });
  }

  static available() { return !!EXE; }
  ready() { return this.ensure(); }

  _send(o) { this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n"); }

  _call(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.proc) return reject(new Error("agy 进程不在"));
      const id = ++this.seq;
      this.waiting.set(id, { resolve, reject });
      this._send({ id, method, params });
    });
  }

  _onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && !m.method) {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (!w) return;
      if (m.error) w.reject(new Error([m.error.message, typeof m.error.data === "string" ? m.error.data : m.error.data ? JSON.stringify(m.error.data) : ""].filter(Boolean).join(" ")));
      else w.resolve(m.result);
      return;
    }
    if (m.method === "session/update") {
      const t = this.turns.get(m.params?.sessionId), u = m.params?.update;
      if (!t || !u) return;
      if (u.sessionUpdate === "agent_message_chunk") { const d = u.content?.text || ""; t.text += d; if (d) t.onText?.(d); }
      else if (u.sessionUpdate === "tool_call") { t.tools.push(u.title || u.kind || "tool"); this._send({ method: "session/cancel", params: { sessionId: m.params.sessionId } }); } // 它只该回文字：一动工具就停，这一句作废
      return;
    }
    // 它只负责听和写 JSON：要跑命令、读写文件一律不批
    if (m.method === "session/request_permission") return this._send({ id: m.id, result: { outcome: { outcome: "cancelled" } } });
    if (m.id !== undefined) this._send({ id: m.id, error: { code: -32601, message: "not supported by this client" } });
  }

  _down(reason) {
    this.proc = null;
    this.booting = null;
    const e = new Error(explain(reason));
    for (const w of this.waiting.values()) w.reject(e);
    this.waiting.clear();
  }

  // 起进程、握手、开第一个会话（最慢的一步放在开机时做掉）
  ensure() {
    if (this.booting) return this.booting;
    this.booting = (async () => {
      if (!AgyBrain.available()) throw new Error("这台电脑上没找到 Antigravity 的命令行 agy");
      fs.mkdirSync(this.cwd, { recursive: true });
      const p = spawn(EXE, ["acp", "--include-default-customizations=false"], { cwd: this.cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      this.proc = p;
      let buf = "", err = "";
      p.stdout.setEncoding("utf8");
      p.stdout.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) this._onLine(line); }
      });
      p.stderr.on("data", (d) => { err = (err + d).slice(-600); });
      p.stdin.on("error", () => {});
      p.on("error", (e) => { if (this.proc === p) this._down(e.message); });
      p.on("exit", (code) => { if (this.proc === p) this._down(err || `agy 进程退出（${code}）`); });
      await this._call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "mouth-music", version: "0.1.0" } });
      for (const id of this._leftovers()) if (!this.turns.has(id)) this._discard(id); // 上一次没删完的
      this.warm = await this._open();
      this.error = "";
    })();
    this.booting.catch((e) => { this.error = explain(e.message); this.stop(); });
    return this.booting;
  }

  // 选模型。agy 刚起来的一两秒模型表还没读完，会说「没有这个模型」：等一下再问，真没有才算没有
  async _pick(sessionId, modelId) {
    for (let k = 0; ; k++) {
      try { return await this._call("session/set_model", { sessionId, modelId }); }
      catch (e) { if (k >= 16 || !/unknown model/i.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
  }

  // spell：把 JSON 的格式也写进说明里（这条接口没有别的办法限定格式）
  async ask({ system, text = "", audio = null, images = [], schema = null, spell = false, level = "low", family = "gemini-helium", timeoutMs = 120000, onText = null }) {
    try { await this.ensure(); } catch (e) { throw new Error(explain(e.message)); }
    const t0 = Date.now();
    let sessionId = this.warm;
    this.warm = null;
    if (!sessionId) sessionId = await this._open();
    const turn = { text: "", tools: [], onText };
    this.turns.set(sessionId, turn);
    const lv = LEVELS.includes(level) ? level : "low";
    let timer;
    try {
      await this._pick(sessionId, `${family}-${lv}`);
      const brief = [
        system,
        audio ? "The recording is attached to this message as audio. Listen to it directly." : "",
        text,
        "Do not use any tools, do not run commands, do not read or write files.",
        schema && spell ? `Reply with ONE JSON object only (no markdown fence, no commentary) that matches this schema:\n${JSON.stringify(schema)}` : "",
      ].filter(Boolean).join("\n\n");
      const prompt = [{ type: "text", text: brief }];
      for (const p of images) prompt.push({ type: "image", mimeType: p.mimeType, data: p.base64 });
      if (audio) prompt.push({ type: "audio", mimeType: audio.mimeType || "audio/webm", data: audio.base64 });
      const late = new Promise((_, rej) => {
        timer = setTimeout(() => {
          if (this.proc) this._send({ method: "session/cancel", params: { sessionId } });
          rej(new Error(`Antigravity ${Math.round(timeoutMs / 1000)} 秒没回，先放弃这一次`));
        }, timeoutMs);
      });
      const r = await Promise.race([this._call("session/prompt", { sessionId, prompt }), late]);
      if (turn.tools.length) throw new Error("模型想动用工具，这一句作废。换个说法再试");
      const u = r?._meta?.usage || r?._meta?.antigravity?.usage || r?.usage || r?._meta || {};
      const thinking = u.thoughtTokens || 0;
      return {
        text: turn.text,
        model: `${family}-${lv}`,
        latencyMs: Date.now() - t0,
        usage: { inputTokens: u.inputTokens || 0, outputTokens: Math.max(0, (u.outputTokens || 0) - thinking), thinkingTokens: thinking, totalTokens: u.totalTokens || 0 },
      };
    } catch (e) {
      throw new Error(explain(e.message));
    } finally {
      clearTimeout(timer);
      this.turns.delete(sessionId);
      if (this.proc) this._call("session/close", { sessionId }).catch(() => {}).then(() => this._discard(sessionId));
      else this._discard(sessionId);
    }
  }

  // 剩余额度（agy usage 是查账，不调模型），一分钟最多查一次；同时来问的等同一次
  usage() {
    if (Date.now() - (this.usageCache?.at || 0) < 60000) return Promise.resolve();
    return (this.asking ||= new Promise((resolve) => {
      execFile(EXE, ["usage"], { env: childEnv(), timeout: 20000, windowsHide: true, cwd: this.cwd }, (e, out) => {
        const pct = (re) => { const m = String(out || "").match(re); return m ? +m[1] : null; };
        if (out) this.usageCache = { at: Date.now(), data: { weekly: pct(/Gemini Models\s+Weekly Limit Remaining\s+(\d+)%/i), fiveHour: pct(/Gemini Models\s+Five Hour Limit Remaining\s+(\d+)%/i) } };
        this.asking = null; resolve();
      });
    }));
  }

  async status({ warm = false } = {}) {
    if (!AgyBrain.available()) return { ok: false, error: "这台电脑上没找到 Antigravity 的命令行 agy" };
    if (warm) { try { await this.ensure(); } catch { return { ok: false, error: this.error }; } }
    else if (!this.proc) return { ok: !this.error, error: this.error }; // 没在用，就只看装没装
    const asked = this.usage(); if (warm) await Promise.race([asked, new Promise((r) => setTimeout(r, 6000).unref())]); // 查账有时要十来秒：没点名要它就不等，先回上次的数
    const q = this.usageCache?.data || {}; return { ok: !this.error, error: this.error, model: "Gemini Helium", fiveHour: q.fiveHour ?? null, weekly: q.weekly ?? null };
  }

  stop() {
    if (this.warm) this._discard(this.warm);
    const p = this.proc;
    this._down("agy 已停");
    this.warm = null;
    if (p) { try { p.stdin.end(); } catch { /* ignore */ } try { p.kill(); } catch { /* ignore */ } }
  }
}
