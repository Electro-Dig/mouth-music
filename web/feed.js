// feed.js — 右侧信息流。每说一句 = 一张卡，平时只有两行字：你说的话，和「加了 / 改了 / 去掉了哪一轨 + 几个字」，下面是前后两张小谱。
// 完整的话、它的回复、具体数值、用时、原始数据都收着，点一下卡片头才展开。更早的卡自动收成一行。
import { describeTrack } from "./score.js";

const ICON = {
  mic: '<svg viewBox="0 0 24 24"><rect x="8.5" y="2.5" width="7" height="12" rx="3.5"/><path d="M5 11.5a7 7 0 0 0 14 0M12 18.5v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  text: '<svg viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7 14h10M7 10h1M12 10h1M16 10h1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  clip: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 9l5 3-5 3z"/></svg>',
  wall: '<svg viewBox="0 0 24 24"><path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"/></svg>',
  ear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="2.8" y="13.5" width="4.4" height="6.5" rx="2" fill="currentColor"/><rect x="16.8" y="13.5" width="4.4" height="6.5" rx="2" fill="currentColor"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M5 4.5c5-2.5 8 2.5 14 0v9c-6 2.5-9-2.5-14 0z"/></svg>',
  song: '<svg viewBox="0 0 24 24"><path d="M6.5 3.5h11a1 1 0 0 1 1 1V21l-6.5-4.6L5.5 21V4.5a1 1 0 0 1 1-1z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7H4V2"/><path d="M4.6 6.9A8.5 8.5 0 1 1 3.5 13"/></svg>',
};
const OP = { add: "新加", change: "改了", remove: "去掉" };
const KIND = { sung: "唱", beatbox: "打", sound: "录" };

export function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
function iconBtn(name, title, fn) { const b = el("button", "ib"); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.innerHTML = ICON[name]; b.onclick = fn; return b; }

// ---------- 小谱 ----------
// 一格一格从左到右是时间，上下是高低（鼓是一件一行）。notes 里 dim 的画淡，hollow 的画空心
export function drawRoll(cv, { len, barSteps = 16, notes = [], all = null, color = "#fff", marks = null, plain = false, wave = null }) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = cv.clientWidth || 300, H = cv.clientHeight || 36, g = cv.getContext("2d");
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); g.scale(dpr, dpr); g.clearRect(0, 0, W, H);
  const span = all || notes, names = [...new Set(span.filter((n) => n.lane != null).map((n) => n.name))], ms = span.filter((n) => n.midi != null).map((n) => n.midi);
  const lo = Math.min(...ms) - 1, hi = Math.max(...ms) + 1, x = (s) => (s / len) * W, top = plain ? 1 : 9, bottom = H - 2, dh = names.length && ms.length ? (bottom - top) * 0.4 : names.length ? bottom - top : 0;
  const bars = Math.max(1, Math.round(len / barSteps));
  for (let b = 0; b < bars; b++) {
    if (marks?.has(b + 1)) { g.fillStyle = "rgba(255,255,255,.1)"; g.fillRect(x(b * barSteps), 0, W / bars, H); }
    if (b) { g.fillStyle = "rgba(255,255,255,.16)"; g.fillRect(x(b * barSteps) - 0.5, 0, 1, H); }
    if (!plain) { g.fillStyle = marks?.has(b + 1) ? "rgba(255,255,255,.9)" : "rgba(255,255,255,.42)"; g.font = "8px sans-serif"; g.fillText(String(b + 1), x(b * barSteps) + 3, 8); }
  }
  if (wave) { // 录音画成波形
    const mid = (top + bottom) / 2, half = (bottom - top) / 2, w = W / wave.length; g.fillStyle = color;
    wave.forEach((v, i) => { if (v < 0.015) return; const h = Math.max(0.6, Math.pow(v, 0.7) * half); g.globalAlpha = 0.55 + 0.45 * v; g.fillRect(i * w, mid - h, Math.max(0.8, w * 0.8), h * 2); }); g.globalAlpha = 1;
    return;
  }
  for (const n of notes) {
    let y, h, w = Math.max(2, x(n.len ?? 1) - 1);
    if (n.lane != null) { const k = names.indexOf(n.name), lh = dh / names.length; h = Math.max(1.6, Math.min(5, lh - 1)); y = bottom - (k + 0.5) * lh - h / 2; w = Math.max(2, Math.min(4, W / len)); }
    else { const hh = bottom - top - dh; h = Math.max(2, Math.min(5, hh / Math.max(5, hi - lo))); y = top + (1 - (n.midi - lo) / Math.max(1, hi - lo)) * (hh - h); }
    const X = x(n.grid ?? n.step);
    if (n.hollow) { g.globalAlpha = 0.85; g.strokeStyle = "#fff"; g.lineWidth = 1; g.strokeRect(X + 0.5, y + 0.5, Math.max(1.5, w - 1), Math.max(1.5, h - 1)); }
    else { g.globalAlpha = n.dim ? 0.38 : 0.55 + 0.45 * Math.min(1, n.vel ?? 0.8); g.fillStyle = color; g.beginPath(); g.roundRect ? g.roundRect(X, y, w, h, 1.2) : g.rect(X, y, w, h); g.fill(); }
    g.globalAlpha = 1;
  }
}

// ---------- 一张卡 ----------
class Card {
  constructor(feed, { icon = "mic", label = "", said = "" }) {
    this.feed = feed;
    this.root = el("article", "card wait");
    const hd = el("button", "hd"); hd.type = "button"; hd.title = "点一下看全部"; hd.innerHTML = ICON[icon] || "";
    this.saidEl = el("span", "said", said || label); this.state = el("span", "st"); hd.append(this.saidEl, this.state);
    hd.onclick = () => { this.root.classList.contains("old") ? this.root.classList.remove("old") : this.root.classList.toggle("open"); this.redraw(); };
    this.replyEl = el("p", "reply"); this.rows = el("div", "rows"); this.extra = el("div", "extra"); this.foot = el("footer");
    this.flagBtn = iconBtn("flag", "没做对，记一笔（记录页里能翻到）", () => { const on = this.root.classList.toggle("flagged"); this.feed.onFlag?.(this.id, on); }); this.flagBtn.classList.add("flag");
    this.root.append(this.flagBtn, hd, this.replyEl, this.rows, this.extra, this.foot);
    this.label = label; this.rolls = [];
    this.t0 = performance.now(); this.word = "在听"; this._tick(); this.timer = setInterval(() => this._tick(), 500);
    // 只留最近两张是展开的样子，更早的收成一行
    [...feed.box.children].slice(0, -1).forEach((c) => { if (!c.classList.contains("wait")) c.classList.add("old"); });
    feed.box.append(this.root);
    while (feed.box.children.length > 60) feed.box.firstChild.remove();
    feed.scroll();
  }
  _tick() { this.state.textContent = `${this.word} ${Math.round((performance.now() - this.t0) / 1000)} 秒`; }
  phase(word) { if (this.word !== word) { this.word = word; this._tick(); } }
  redraw() { requestAnimationFrame(() => this.rolls.forEach((f) => f())); }
  heard(list) {
    this.saidEl.textContent = "";
    for (const h of list || []) {
      const s = el("span", h.kind !== "speech" ? "mouth" : "", h.text || "");
      if (h.kind !== "speech") s.dataset.k = KIND[h.kind] || "";
      this.saidEl.append(s);
    }
  }
  // 跟这句话一起发出去的参考图
  refs(list) { if (!list?.length) return; const b = el("div", "refrow"); for (const r of list) { const i = el("img"); i.src = r.url; i.alt = "参考图"; b.append(i); } this.root.insertBefore(b, this.rows); }
  reply(text) { if (this.replyEl.textContent !== text) { this.replyEl.textContent = text; this.feed.scroll(); } }

  // d = diffScores 的结果；what = { 声部 id: 几个字说改了什么 }；before = 这句话之前的谱（退回用）
  changes(d, what = {}, before = null) {
    this.rows.textContent = ""; this.rolls = [];
    this.root.classList.toggle("changed", d.song.length + d.tracks.length > 0);
    const main = d.song.filter((x) => x.what !== "摇摆");
    if (main.length) {
      const r = el("div", "row whole"), h = el("div", "rh"); h.append(el("b", "op all", "整首"), el("span", "what", main.map((x) => (x.from ? `${x.from} → ${x.to}` : x.to)).join(" · ")));
      r.append(h); this.rows.append(r);
    }
    for (const t of d.tracks) this.rows.append(this._row(t, what[t.id], d.barSteps, before));
    this.feed.scroll();
  }
  _head(op, word, name, what, tools) {
    const h = el("div", "rh"), box = el("span", "tools"); h.append(el("b", `op ${op}`, word), el("strong", "", name));
    if (what) { const w = el("span", "what", what); w.title = what; h.append(w); }
    box.append(...tools); h.append(box);
    return h;
  }
  _row(t, what, barSteps, before) {
    const r = el("div", `row ${t.op}`), color = this.feed.colorOf(t.id, t.color), tools = [];
    r.style.setProperty("--c", color); r.dataset.id = t.id;
    if (t.op !== "remove") tools.push(iconBtn("ear", "只听这一轨，再点一下恢复", () => this.feed.onSolo(t.id)));
    if (before) tools.push(iconBtn("back", t.op === "add" ? "不要这一轨" : t.op === "remove" ? "把这一轨加回来" : "这一轨退回原样", (e) => { this.feed.onRevert(t.id, before, this); r.classList.add("undone"); e.currentTarget.remove(); }));
    const src = t.now || t.was, all = [...t.kept, ...t.added, ...t.gone], lanes = new Set(all.filter((n) => n.lane != null).map((n) => n.name)).size, bars = Math.max(1, Math.round(t.len / barSteps)), touched = t.bars || [];
    r.append(this._head(t.op, OP[t.op], t.name, what || (t.op === "change" ? t.words.slice(0, 2).map((x) => x.w).join("，") : ""), tools));
    const dim = t.kept.map((n) => ({ ...n, dim: true })), marks = touched.length < bars ? new Set(touched) : null;
    const wave = (x) => this.feed.waveOf?.(x) || null, roll = (label, notes, of = src) => {
      const box = el("div", "roll"), cv = el("canvas"); if (label) box.append(el("small", "", label)); box.append(cv);
      cv.style.height = `${lanes && all.every((n) => n.lane != null) ? Math.min(46, 12 + lanes * 7) : 32}px`; r.append(box);
      const w = wave(of), paint = () => drawRoll(cv, { len: w ? of.lenSteps : t.len, barSteps, notes, all, color, marks: w ? null : marks, wave: w }); this.rolls.push(paint); requestAnimationFrame(paint);
    };
    if (t.op === "add") roll("", t.added);
    else if (t.op === "remove") roll("", t.gone.map((n) => ({ ...n, hollow: true })));
    else if (touched.length) { roll("原来", [...dim, ...t.gone.map((n) => ({ ...n, hollow: true }))], t.was); roll("现在", [...dim, ...t.added], t.now); }
    // 收起来的细节
    const fine = t.op !== "change" ? [describeTrack(src, barSteps)] : [touched.length ? (touched.length === bars ? "每小节都改了音" : `第 ${touched.join("、")} 小节改了音`) : "音没动，只改了声音", ...t.words.map((x) => (x.v ? `${x.w}（${x.v}）` : x.w))];
    r.append(el("p", "fine", fine.join(" · ")));
    return r;
  }
  rowOf(id) { return this.rows.querySelector(`[data-id="${CSS.escape(id)}"]`); }

  // 哼进来的那一轨：几次听法不一样时，列出来让人挑
  sung(id, { names, shift, readings, pick, onPick }) {
    const r = this.rowOf(id); if (!r) return;
    r.querySelector(".sung")?.remove();
    const b = el("div", "sung"); b.append(el("p", "fine", `听出 ${names.length} 个音：${names.slice(0, 12).join(" ")}${names.length > 12 ? " …" : ""}${shift ? ` · 整句${shift > 0 ? "抬高" : "降低"} ${Math.abs(shift / 12)} 个八度` : ""}`));
    if (readings?.length > 1) {
      const box = el("div", "picks"); box.append(el("small", "", "换种听法"));
      readings.forEach((x, i) => { const k = el("button", i === pick ? "on" : "", x.names.slice(0, 4).join(" ")); k.type = "button"; k.title = `${x.votes} 遍听成这样：${x.names.join(" ")}`; k.onclick = () => { box.querySelectorAll("button").forEach((y) => y.classList.toggle("on", y === k)); onPick(i); }; box.append(k); });
      b.append(box);
    }
    r.append(b); this.feed.scroll();
  }
  // 唱的那一段：原声 / 旋律，一键换另一种
  swap(id, label, fn) { const r = this.rowOf(id); if (!r) return; r.querySelector(".swap")?.remove(); const b = el("button", "act swap", label); b.type = "button"; b.onclick = () => { b.remove(); fn(); }; r.append(b); this.feed.scroll(); }
  // 画面换了什么
  picture({ op, name, concept, onOff }) {
    const kind = op === "remove" ? "remove" : op === "change" ? "change" : "add", r = el("div", `row pic ${kind}`);
    r.append(this._head(kind, { whole: "换了", change: "改了", add: "新加", remove: "去掉" }[op], "画面", name, onOff ? [iconBtn("back", "换回之前的画面", (e) => { onOff(); r.classList.add("undone"); e.currentTarget.remove(); })] : []));
    if (concept) r.append(el("p", "fine", concept));
    this.rows.querySelector(".pic")?.remove(); this.rows.append(r); this.root.classList.add("changed"); this.feed.scroll();
  }
  line(text, cls = "") { const p = el("p", `note ${cls}`, text); this.extra.append(p); this.feed.scroll(); return p; }
  button(text, fn) { const b = el("button", "act", text); b.type = "button"; b.onclick = () => { b.remove(); fn(); }; this.extra.append(b); this.feed.scroll(); return b; }
  settle(cls = "") { clearInterval(this.timer); this.root.classList.remove("wait"); if (cls) this.root.classList.add(cls); }
  // wait = 还有几秒到下一条小节线
  done({ secs, path, wait = null, raw = "", quiet = "" }) {
    this.settle();
    if (wait === null) this.state.textContent = quiet;
    else { this.state.textContent = "下一小节换上"; setTimeout(() => { if (!this.root.classList.contains("undone")) { this.state.textContent = "在响了"; this.root.classList.add("live"); } }, Math.max(0, wait) * 1000); }
    this.foot.textContent = "";
    this.foot.append(el("span", "", [this.label, secs ? `用了 ${secs.toFixed(1)} 秒` : "", path].filter(Boolean).join(" · ")));
    if (raw) { const d = el("details"); d.append(el("summary", "", "原始数据"), el("pre", "", raw)); this.foot.append(d); }
    this.feed.scroll();
  }
  fail(message) { this.settle("bad"); this.state.textContent = "没成"; this.line(message); }
  undone(text = "已撤销") { this.root.classList.add("undone"); this.root.classList.remove("live"); this.state.textContent = text; }
}

export class Feed {
  constructor(box, { colorOf, waveOf, onSolo, onRevert, onFlag }) { Object.assign(this, { box, colorOf, waveOf, onSolo, onRevert, onFlag }); }
  begin(o) { return new Card(this, o); }
  scroll() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.box.scrollTo({ top: this.box.scrollHeight, behavior: "smooth" })); }
}
