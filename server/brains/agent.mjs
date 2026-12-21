// agent.mjs — 让一个正在跟你聊天的 AI Agent（Claude Code、Codex、Cursor……）当场写谱，不用 key。
// 页面收到一句话，先放在这里排队；Agent 在它自己的终端里跑 `node agent.mjs` 取走，写好再交回来（用法见 AGENTS.md）。
import { randomBytes } from "node:crypto";

export class AgentBrain {
  id = "agent"; label = "我的 AI Agent"; hears = false; sees = false; pitch = "measure"; cost = () => null;
  constructor() { this.jobs = []; this.waiting = []; this.seen = 0; }
  get here() { return this.waiting.length > 0 || Date.now() - this.seen < 150000 || this.jobs.some((j) => j.taken); } // 正等着、刚来过、手上有活，都算在
  async status() { return { ok: this.here, error: this.here ? "" : "还没有 Agent 接上：跟它说「读 AGENTS.md，用你自己来写谱」", model: "" }; }

  // 页面这边：交一件活，等答案
  ask({ system, text = "", brief = "", kind = "take", timeoutMs = 0, onText = null }) {
    const t0 = Date.now(), job = { id: randomBytes(3).toString("hex"), kind, full: [system, text].filter(Boolean).join("\n\n"), brief: brief ? [brief, text].filter(Boolean).join("\n\n") : "", taken: 0 };
    return new Promise((ok, no) => {
      const over = (fn, v) => { clearTimeout(job.timer); this.jobs = this.jobs.filter((j) => j !== job); fn(v); };
      job.done = (answer) => { onText?.(answer); over(ok, { text: answer, model: "agent", latencyMs: Date.now() - t0, usage: {} }); };
      job.timer = setTimeout(() => over(no, new Error(job.taken ? "你的 Agent 接了这句话，但一直没交回来" : "没有 Agent 来接这句话。跟它说「读 AGENTS.md，用你自己来写谱」")), Math.max(timeoutMs, 300000));
      this.jobs.push(job); this._give();
    });
  }
  // Agent 这边：取下一件活（没有就等），交答案
  next(ms) { this.seen = Date.now(); return new Promise((ok) => { const w = { ok }; w.timer = setTimeout(() => { this.waiting = this.waiting.filter((x) => x !== w); this.seen = Date.now(); ok(null); }, ms); w.end = () => { clearTimeout(w.timer); this.waiting = this.waiting.filter((x) => x !== w); }; this.waiting.push(w); this._give(); }); }
  _give() { while (this.waiting.length) { const job = this.jobs.find((j) => !j.taken || Date.now() - j.taken > 240000); if (!job) return; const w = this.waiting[0]; w.end(); job.taken = Date.now(); this.seen = Date.now(); w.ok({ id: job.id, kind: job.kind, full: job.full, brief: job.brief }); } }
  answer(id, text) { this.seen = Date.now(); const j = this.jobs.find((x) => x.id === id); if (!j) return false; j.done(String(text)); return true; }
  stop() { for (const w of [...this.waiting]) { w.end(); w.ok(null); } }
}
