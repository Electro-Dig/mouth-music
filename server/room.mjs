// room.mjs — 课堂：同一个 WiFi 里的人扫码就能用，花的是这台电脑上选中的那条路。
// 单独开一个端口，跟本机页面分开。客人能碰到的只有下面这几样，别的一律 404：
//   网页本身 · 说一句话 · 画一张画面 · 记一段谱 · 自己还剩几次
// 看不到：key、额度、走的哪条路、设置、记录、歌库、真乐器录音。客人的声音只在内存里过一下，不存盘；他们的歌存在自己手机里。
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import qrcode from "qrcode-generator";
import { certFor } from "./cert.mjs";
import { DATA, PORT, env } from "./config.mjs";
import { body, file, json, lines } from "./http.mjs";

const VIRTUAL = /vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|^br-|^veth|tap|tun|tailscale|zerotier|loopback|bluetooth|蓝牙/i;
// 这台电脑在局域网里的地址，无线网卡排前面
export function addresses() {
  const out = []; for (const [name, list] of Object.entries(os.networkInterfaces())) if (!VIRTUAL.test(name)) for (const a of list || []) if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) out.push({ name, ip: a.address });
  const rank = (a) => (/wlan|wi-?fi|无线|^en0$|^wl/i.test(a.name) ? 0 : 2) + (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.ip) ? 0 : 1); return out.sort((a, b) => rank(a) - rank(b));
}
const cap = (v, n) => String(v ?? "").slice(0, n), int = (v, lo, hi, d) => (Number.isFinite(+v) && +v > 0 ? Math.max(lo, Math.min(hi, Math.round(+v))) : d);

export class Room {
  constructor({ studio, brains }) { Object.assign(this, { studio, brains, port: +env.ROOM_PORT || PORT + 1, on: false, ear: "", each: 20, total: 120, votes: 3, used: 0, people: new Map(), now: { all: 0, big: 0 }, line: [], socks: new Set(), trouble: null }); this.parallel = int(env.ROOM_PARALLEL, 1, 10, 3); }

  async open({ ear, each, total, votes }) {
    this.set({ ear, each, total, votes }); if (this.on) return;
    const s = await this.brains.get(this.ear).status({ warm: true }); if (!s.ok) throw new Error(`先把这条路接通再开课：${s.error}`);
    const at = addresses(); if (!at.length) throw new Error("这台电脑没连上 WiFi 或网线");
    const { cert, key } = certFor([...at.map((a) => a.ip), "localhost"], path.join(DATA, "cert"), env);
    const safe = https.createServer({ cert, key }, (req, res) => this.serve(req, res).catch((e) => { try { json(res, e.status || 500, { error: this.soft(e) }); } catch { res.destroy(); } }));
    const plain = http.createServer((req, res) => { if (!file(res, "/join.html")) res.end(); }); // 没带 https 的先到说明页
    // 同一个端口两种都接：TLS 的第一个字节一定是 0x16
    this.server = net.createServer((s) => { this.socks.add(s); s.on("error", () => {}); s.on("close", () => this.socks.delete(s)); s.setTimeout(300000, () => s.destroy()); s.once("data", (b) => { s.pause(); s.unshift(b); (b[0] === 0x16 ? safe : plain).emit("connection", s); process.nextTick(() => s.resume()); }); });
    await new Promise((ok, no) => { this.server.once("error", (e) => no(new Error(e.code === "EADDRINUSE" ? `端口 ${this.port} 被别的程序占着，在 .env 里用 ROOM_PORT 换一个` : e.message))); this.server.listen(this.port, "0.0.0.0", ok); });
    this.on = true; this.used = 0; this.people.clear();
  }
  set({ ear, each, total, votes }) { this.votes = int(votes, 1, 5, this.votes); if (ear) this.ear = this.brains.get(ear).id; this.each = int(each, 1, 500, this.each); this.total = int(total, 1, 5000, this.total); }
  close() { if (!this.on) return; this.on = false; this.server.close(); for (const s of this.socks) s.destroy(); for (const w of this.line.splice(0)) w.no(Object.assign(new Error("课堂关了"), { status: 503 })); }

  // 给这台电脑自己看的
  info() {
    const links = this.on ? addresses().map((a) => ({ name: a.name, url: `http://${env.ROOM_HOST || a.ip}:${this.port}` })) : [];
    let qr = ""; if (links[0]) { const q = qrcode(0, "M"); q.addData(links[0].url); q.make(); qr = q.createSvgTag({ scalable: true, margin: 2 }); }
    return { on: this.on, links, qr, ear: this.ear, each: this.each, total: this.total, used: this.used, people: [...this.people.values()].filter((p) => p.n).length, waiting: this.line.length, trouble: this.trouble && Date.now() - this.trouble.at < 6e5 ? { why: this.trouble.why, ago: Math.round((Date.now() - this.trouble.at) / 6e4) } : null };
  }

  // 出错的细节只给这台电脑看（设置面板里有），客人只看到一句能照着做的话
  soft(e) { if (e.status) return e.message; this.trouble = { at: Date.now(), why: e.message }; return "这一句没弄成，再说一次。一直这样就告诉开课的人"; }
  // 每人每小时几次、一共几次、同时几个：都过了才轮到。big = 画画面，一张要一两分钟，总给说话的人留一个位子
  fits(big) { return this.now.all < this.parallel && (!big || this.now.big < Math.max(1, this.parallel - 1)); }
  take(big) { this.now.all++; if (big) this.now.big++; }
  async turn(ip, big = false, tell = null) {
    const p = this.people.get(ip), now = Date.now(), no = (why) => { throw Object.assign(new Error(why), { status: 429 }); }; if (now - p.from > 36e5) Object.assign(p, { from: now, n: 0 });
    if (p.busy >= 3) no("上一句还没弄完，等一下再说");
    if (this.used >= this.total) no("这堂课的次数用完了");
    if (p.n >= this.each) no(`你这一小时的 ${this.each} 次用完了，${Math.ceil((36e5 - now + p.from) / 6e4)} 分钟以后再来`);
    p.n++; p.busy++; this.used++;
    const back = () => {
      p.busy--; this.now.all--; if (big) this.now.big--;
      for (let i = 0; i < this.line.length; ) { const w = this.line[i]; if (this.fits(w.big)) { this.line.splice(i, 1); this.take(w.big); w.ok(); } else i++; }
      this.line.forEach((w, i) => w.tell?.(i + 1));
    };
    if (this.fits(big)) { this.take(big); return back; }
    tell?.(this.line.length + 1);
    try { await new Promise((ok, no) => this.line.push({ ok, no, tell, big })); } catch (e) { p.busy--; p.n--; this.used--; throw e; } return back;
  }

  async serve(req, res) {
    const url = (req.url || "/").split("?")[0], ip = req.socket.remoteAddress || "?"; if (!this.people.has(ip)) this.people.set(ip, { from: Date.now(), n: 0, busy: 0 });
    const p = this.people.get(ip), brain = this.brains.get(this.ear);
    if (req.method === "GET") {
      if (url === "/api/ears") return json(res, 200, { guest: true, left: Math.max(0, Math.min(this.each - p.n, this.total - this.used)), brains: [{ id: "room", label: "课堂", set: true, ok: true, hears: !!brain.hears, sees: !!brain.sees, pitch: brain.pitch }] });
      if (file(res, url, { only: (f) => !/^\/(log|join)\b/.test(f), edit: url === "/" || url === "/index.html" ? (h) => h.replace("<html ", '<html class="guest" ') : null })) return;
    }
    if (req.method === "POST" && ["/api/take", "/api/wall", "/api/notes"].includes(url)) {
      const b = await body(req, 9e6); let back;
      // 客人发来的只取这几项，长度都封顶；想多深由这台电脑定
      const c = { level: "low", thinking: "medium", votes: this.votes, audioBase64: b.audioBase64, mimeType: cap(b.mimeType, 40), images: b.images, shot: b.shot, playing: !!b.playing, score: b.score, music: b.music, mode: cap(b.mode, 12), surprise: !!b.surprise, keep: cap(b.keep, 40), from: +b.from || 0, to: +b.to || null, spoken: !!b.spoken, session: b.session, text: cap(b.text, 600), words: cap(b.words, 800), want: typeof b.want === "string" ? cap(b.want, 900) : b.want ? { as: b.want.as === "notes" ? "notes" : "sample", track: cap(b.want.track, 40) } : null, file: cap(b.file, 80), ruler: cap(b.ruler, 6000), notes: cap(b.notes, 4000), wall: cap(b.wall, 1500), at: cap(b.at, 60), current: b.current ? cap(b.current, 40000) : undefined, previousCode: cap(b.previousCode, 40000), previousError: cap(b.previousError, 600), compare: cap(b.compare, 900), hint: cap(b.hint, 160), recent: (Array.isArray(b.recent) ? b.recent : []).slice(-8).map((r) => ({ said: cap(r?.said, 300), reply: cap(r?.reply, 200) })), used: (Array.isArray(b.used) ? b.used : []).slice(-10).map((u) => cap(u, 200)), layers: (Array.isArray(b.layers) ? b.layers : []).slice(0, 8).map((l) => cap(l, 300)) };
      if ([[b.score, 6e4], [b.music, 1e4], [b.session, 4000]].some(([x, n]) => JSON.stringify(x || {}).length > n)) throw Object.assign(new Error("这首歌太长了，发不出去"), { status: 413 });
      if (url === "/api/notes") { back = await this.turn(ip, false); try { return json(res, 200, { runs: (await this.studio.notes(c, brain, { guest: true })).runs }); } finally { back(); } }
      const send = lines(res), tidy = (o) => (o.done ? { done: true, name: o.name, concept: o.concept, keep: o.keep, code: o.code, latencyMs: o.latencyMs } : o.error ? { error: this.soft(new Error(o.error)) } : o); // 用的哪条路、什么模型、多少钱，不告诉客人
      try { back = await this.turn(ip, url === "/api/wall", (n) => send({ wait: n })); send({ wait: 0 }); await this.studio[url === "/api/take" ? "take" : "wall"](c, brain, (o) => send(tidy(o)), { guest: true }); } catch (e) { send({ error: this.soft(e) }); } finally { back?.(); }
      return res.end();
    }
    json(res, 404, { error: "没有这个地址" });
  }
}
