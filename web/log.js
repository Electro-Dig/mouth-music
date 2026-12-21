// log.js — 记录页。左边一句一行，右边是这一句：你的录音、它听成了什么、改动前后的歌、画面前后，最后可以记一笔对不对。
import { SongEngine } from "./engine.js";
import { drawRoll, el } from "./feed.js";
import { EMPTY, compile, diffScores } from "./score.js";
import { clipsIn, fetchClips, waveOf } from "./sampler.js";

const $ = (id) => document.getElementById(id), KIND = { speech: "说", sung: "唱", beatbox: "打", sound: "录" }, USE = { sample: "当采样", notes: "变旋律", rhythm: "变鼓点", talk: "" }, OP = { add: "加", change: "改", remove: "去掉", song: "整首" }, WALL = { whole: "整张换掉", change: "在原来的上面改", add: "加了一层", remove: "换回隧道" };
const HUES = ["#ff7ab8", "#6fd3ff", "#ffd45e", "#8dff9a", "#c59bff", "#ff9d5c", "#5ce1d0", "#f2f2f2"];
const FILTERS = [["all", "全部", () => true], ["issue", "有问题", (t) => t.verdict === "bad" || t.undone || t.error || t.state === "failed" || t.state === "running"], ["mouth", "唱和打", (t) => (t.heard || []).some((h) => h.kind !== "speech")], ["wall", "画面", (t) => t.wall || t.source === "wall"]];
const st = { all: [], day: null, filter: "all", id: null, take: null, side: "after" };
const engine = new SongEngine(); // 只在点了播放以后才真的开声音
const dayOf = (t) => { const d = new Date(t.ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }, hm = (t) => new Date(t.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const send = (id, patch) => fetch("/api/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...patch }) });
const PLAY = '<svg viewBox="0 0 24 24" class="p"><path d="M7 4.5v15l13-7.5z"/></svg><svg viewBox="0 0 24 24" class="s"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
function button(cls, text, fn, title) { const b = el("button", cls, text); b.type = "button"; b.onclick = fn; if (title) { b.title = title; b.setAttribute("aria-label", title); } return b; }
const words = (t) => (t.heard?.length ? t.heard : t.text ? [{ kind: "speech", text: t.text }] : []);

// ---------- 左边 ----------
async function load() {
  let r; try { r = await (await fetch("/api/log")).json(); } catch { return; }
  const next = r.takes, sig = JSON.stringify(next.map((t) => [t.id, t.state, t.verdict, t.undone, t.wall?.name, t.reply])); if (sig === st.sig) return;
  st.sig = sig; st.all = next; paintBar(); paintList();
  if (!st.id && shown().length) open(shown()[0].id);
}
const shown = () => { const f = FILTERS.find((x) => x[0] === st.filter)[2]; return st.all.filter((t) => (!st.day || dayOf(t) === st.day) && f(t)); };
function paintBar() {
  const days = [...new Set(st.all.map(dayOf))].sort().reverse(), today = dayOf({ ts: Date.now() }); st.day ||= days[0]; $("days").textContent = "";
  for (const d of days) $("days").append(button(d === st.day ? "on" : "", `${d === today ? "今天" : `${+d.slice(5, 7)} 月 ${+d.slice(8)} 日`} ${st.all.filter((t) => dayOf(t) === d).length} 句`, () => { st.day = d; paintBar(); paintList(); }));
  $("filters").textContent = ""; for (const [k, name] of FILTERS) $("filters").append(button(k === st.filter ? "on" : "", name, () => { st.filter = k; paintBar(); paintList(); }));
}
function paintList() {
  const box = $("list"), L = shown(), top = box.scrollTop; box.textContent = "";
  if (!L.length) { box.append(el("p", "empty", st.filter === "all" ? "还没有。去说一句，这里就会多一行" : "这一类还没有")); return; }
  for (const t of L) {
    const b = button(`it${t.id === st.id ? " on" : ""}${t.undone ? " undone" : ""}`, "", () => open(t.id)), box2 = el("div"), line = el("div", "t"), c = el("div", "c"); b.dataset.id = t.id;
    for (const h of words(t)) { const s = el("span"); if (h.kind !== "speech") s.append(el("i", `k ${h.kind}`, KIND[h.kind])); s.append(`${h.text || ""} `); line.append(s); }
    if (!words(t).length) line.append(t.label || (t.state === "running" ? "还在听" : "没听出话"));
    if (t.verdict === "bad") c.append(el("span", "tag bad", "没做对")); if (t.verdict === "good") c.append(el("span", "tag good", "做对了")); if (t.error || t.state === "failed") c.append(el("span", "tag bad", "出错")); if (t.undone) c.append(el("span", "tag", "撤销过"));
    for (const x of (t.lines || []).slice(0, 4)) { const s = el("span"); s.append(el("b", "", x.op === "song" ? x.name : OP[x.op] || ""), ` ${x.op === "song" ? x.what : x.name}`); c.append(s); }
    if (t.wall) { const s = el("span"); s.append(el("b", "", "画面"), ` ${t.wall.name}`); c.append(s); }
    if (!c.childNodes.length && t.reply) c.append(t.reply);
    box2.append(line, c); b.append(el("time", "", hm(t)), box2); box.append(b);
  }
  box.scrollTop = top;
}

// ---------- 右边 ----------
async function open(id) {
  const brief = st.all.find((t) => t.id === id); if (!brief) return;
  stopVoice(); if (engine.playing) engine.stop();
  st.id = id; for (const b of $("list").children) b.classList.toggle("on", b.dataset.id === id);
  const t = await (await fetch(`/api/log/${id}`)).json(); if (st.id !== id) return;
  st.take = t; st.side = t.after ? "after" : "before"; st.rolls = [];
  const v = $("view"); v.textContent = ""; v.scrollTop = 0;
  v.append(voicePart(t)); if (t.before?.tracks?.length || t.after?.tracks?.length) v.append(songPart(t)); if (t.wall || t.wallError) v.append(wallPart(t)); v.append(checkPart(t), footPart(t));
}
function voicePart(t) {
  const s = el("div"), h = el("h2"); s.append(h); st.buf = null;
  if (t.voice) { const go = button("go", "", () => playVoice(), "放你的录音（空格）"); go.innerHTML = PLAY; go.id = "goVoice"; h.append(go); }
  h.append(t.source === "text" ? "你打的字" : t.source === "wall" ? "你点的" : t.label || "你说的", el("small", "", `${new Date(t.ts).toLocaleString("zh-CN", { hour12: false })}${t.secs ? ` · ${t.secs.toFixed(1)} 秒` : ""}`));
  if (t.voice) {
    const box = el("div", "voice"), cv = el("canvas"), hd = el("div", "head"); hd.id = "voiceHead"; box.append(cv, hd); s.append(box); box.onclick = (e) => { const r = box.getBoundingClientRect(); playVoice(((e.clientX - r.left) / r.width) * (st.buf?.duration || 0)); };
    fetch(`/api/log/${t.id}/${t.voice}`).then((r) => r.arrayBuffer()).then((b) => new OfflineAudioContext(1, 1, 48000).decodeAudioData(b)).then((buf) => { if (st.id !== t.id) return; st.buf = buf; drawVoice(cv, buf, t); }).catch((e) => { box.replaceWith(el("p", "err", `录音打不开：${e.message}`)); });
  }
  const w = el("div", "words"); for (const x of words(t)) { const q = el("span"); if (x.kind !== "speech" || t.voice) q.append(el("i", `k ${x.kind}`, `${KIND[x.kind] || ""}${USE[x.use] && x.kind !== "speech" ? ` · ${USE[x.use]}` : ""}`)); q.append(x.text || ""); if (t.voice && x.t != null) { q.title = `第 ${(+x.t).toFixed(1)} 秒，点一下从这里听`; q.onclick = () => playVoice(+x.t, x.end ? +x.end + 0.1 : null); } w.append(q); }
  if (w.childNodes.length) s.append(w);
  if (t.pics?.length) { const p = el("div", "pics"); for (const f of t.pics) { const i = el("img"); i.src = `/api/log/${t.id}/${f}`; i.alt = "你给的参考图"; p.append(i); } s.append(p); }
  if (t.reply) { const a = el("p", "answer", "它回你："); a.append(el("b", "", t.reply)); s.append(a); }
  if (t.error) s.append(el("p", "err", `出错：${t.error}`));
  for (const x of t.warn || []) s.append(el("p", "warn", x));
  return s;
}
// 波形：听成「说」的灰，唱的蓝，打的橙，录的绿。对不对一眼能看出来
function drawVoice(cv, buf, t) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight, g = cv.getContext("2d"), d = buf.getChannelData(0), n = Math.floor(W / 3), css = getComputedStyle(document.documentElement); cv.width = W * dpr; cv.height = H * dpr; g.scale(dpr, dpr);
  const peak = []; for (let i = 0; i < n; i++) { let m = 0; for (let k = Math.floor((i * d.length) / n); k < ((i + 1) * d.length) / n; k += 6) m = Math.max(m, Math.abs(d[k])); peak.push(m); }
  const top = Math.max(0.02, ...peak), seg = (s) => words(t).find((h) => h.t != null && s >= +h.t - 0.05 && s <= (h.end != null ? +h.end : 1e9) + 0.05);
  peak.forEach((v, i) => { const h = seg(((i + 0.5) / n) * buf.duration), y = Math.max(1, (v / top) * (H / 2 - 7)); g.fillStyle = h ? css.getPropertyValue(`--${h.kind}`) : "#cfccd8"; g.fillRect(i * 3, H / 2 - y, 2, y * 2); });
}
let src = null, raf = 0;
function stopVoice() { cancelAnimationFrame(raf); try { src?.stop(); } catch { /* 已停 */ } src = null; $("goVoice")?.classList.remove("on"); $("voiceHead")?.classList.remove("on"); }
function playVoice(from = 0, to = null) {
  const was = !!src; stopVoice(); if ((was && !from && to === null) || !st.buf) return;
  if (engine.playing) engine.stop(); engine.init(); if (engine.ctx.state === "suspended") engine.ctx.resume();
  const { ctx } = engine, s = ctx.createBufferSource(), t0 = ctx.currentTime, len = (to ?? st.buf.duration) - from, hd = $("voiceHead"); let top = 0; { const d = st.buf.getChannelData(0); for (let i = 0; i < d.length; i += 7) top = Math.max(top, Math.abs(d[i])); }
  const g = ctx.createGain(); g.gain.value = Math.min(8, 0.7 / Math.max(0.01, top)); s.buffer = st.buf; s.connect(g); g.connect(engine.spk); s.start(0, from, len); src = s; $("goVoice").classList.add("on"); hd.classList.add("on");
  s.onended = () => { if (src === s) stopVoice(); };
  const move = () => { if (src !== s) return; hd.style.left = `${((from + ctx.currentTime - t0) / st.buf.duration) * 100}%`; raf = requestAnimationFrame(move); }; move();
}

// 歌：改之前 / 改之后，放着的时候也能来回切
function songPart(t) {
  const s = el("div"), h = el("h2"), a = t.before || EMPTY, b = t.after || a, d = diffScores(a, b), both = !!t.after && d.song.length + d.tracks.length > 0, A = compile(a), B = compile(b), go = button("go", "", () => playSong(), "放这首歌"); go.innerHTML = PLAY; go.id = "goSong"; h.append(go, "歌");
  if (both) { const ab = el("div", "ab"); for (const [k, name] of [["before", "改之前"], ["after", "改之后"]]) { const x = button(k === st.side ? "on" : "", name, () => side(k), k === "before" ? "快捷键 1" : "快捷键 2"); x.dataset.side = k; ab.append(x); } h.append(ab); }
  { const keep = button("keep", "存进歌库", async () => { keep.disabled = true; try { const r = await (await fetch("/api/songs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ score: songOf() }) })).json(); if (r.error) throw new Error(r.error); keep.textContent = r.same ? `已经在歌库里：「${r.title}」` : `存好了：「${r.title}」`; } catch (e) { keep.textContent = `没存上：${e.message}`; } setTimeout(() => { keep.disabled = false; keep.textContent = "存进歌库"; }, 4000); }, "把现在选中的这一版存进歌库，回去就能接着做"); h.append(keep); }
  h.append(el("small", "", [b.title, b.bpm && `${b.bpm} BPM`, b.key, d.song.filter((x) => x.from).map((x) => `${x.what} ${x.from} → ${x.to}`).join("，")].filter(Boolean).join(" · ") + (both ? "" : " · 这一句没改歌"))); s.append(h);
  const box = el("div"), draws = [], color = (x, i) => x.color || HUES[i % HUES.length], ids = [...new Set([...A.tracks, ...B.tracks].map((x) => x.id))]; s.append(box);
  const roll = (host, label, tr, notes, which, col, len, barSteps) => { const r = el("div", "roll"), w = el("div", "w"), cv = el("canvas"), i = el("i"); r.append(el("small", "", label)); w.append(cv, i); r.append(w); host.append(r); st.rolls.push({ r, i, which, id: tr.id }); const draw = () => { const wave = waveOf(tr); drawRoll(cv, { len: wave ? tr.lenSteps : len, barSteps, notes, all: notes, color: col, wave }); }; draws.push(draw); requestAnimationFrame(draw); };
  for (const x of d.tracks) {
    const row = el("div", "trk"), n = el("div", "n"), rolls = el("div", "rolls"), col = color(x.now || x.was, ids.indexOf(x.id)), line = (t.lines || []).find((q) => q.id === x.id); const nm = el("div"); nm.append(el("b", "", x.name), el("span", `op ${x.op}`, OP[x.op])); n.append(nm, el("p", "", line?.what || "")); row.append(n, rolls); box.append(row);
    if (x.op !== "add") roll(rolls, "之前", x.was, x.op === "remove" ? x.was.pattern : [...x.kept, ...x.gone], "before", col, x.len, d.barSteps);
    if (x.op !== "remove") roll(rolls, "之后", x.now, [...x.kept, ...x.added], "after", col, x.len, d.barSteps);
  }
  const same = B.tracks.filter((x) => !d.tracks.some((q) => q.id === x.id)); if (same.length) box.append(el("p", "same", `没动：${same.map((x) => x.name).join("、")}`));
  fetchClips([...clipsIn(a), ...clipsIn(b)]).then(() => { if (st.id === t.id) draws.forEach((f) => f()); }); // 用到录音的那几轨，取回来以后画成波形
  paintSide(); return s;
}
const songOf = () => (st.side === "before" ? st.take.before : st.take.after) || st.take.before || EMPTY;
function paintSide() { for (const b of document.querySelectorAll("[data-side]")) b.classList.toggle("on", b.dataset.side === st.side); for (const x of st.rolls || []) x.r.classList.toggle("dim", !!st.take.after && x.which !== st.side); }
async function side(k) { st.side = k; paintSide(); if (engine.playing) { const s = songOf(); if (!s.tracks.length) engine.stop(); else await engine.setScore(s); } }
async function playSong() {
  if (engine.playing) return engine.stop();
  stopVoice(); engine.init(); if (engine.ctx.state === "suspended") engine.ctx.resume();
  const s = songOf(); if (!s.tracks.length) return side(st.side === "before" ? "after" : "before");
  await engine.setScore(s); engine.start();
}
engine.on("play", (on) => { $("goSong")?.classList.toggle("on", on); if (!on) for (const x of st.rolls || []) x.r.classList.remove("live"); });
(function heads() { requestAnimationFrame(heads); if (!engine.playing || !engine.ctx) return; const p = engine.position(); for (const x of st.rolls || []) { const tr = x.which === st.side ? p.comp.tracks.find((q) => q.id === x.id) : null; x.r.classList.toggle("live", !!tr); if (tr) x.i.style.left = `${((((p.rel % tr.lenSteps) + tr.lenSteps) % tr.lenSteps) / tr.lenSteps) * 100}%`; } })();

function wallPart(t) {
  const s = el("div"), h = el("h2", "", "画面"); s.append(h); if (t.wallError) { s.append(el("p", "err", t.wallError)); if (!t.wall) return s; }
  h.append(el("small", "", WALL[t.wall.op] || "")); const two = el("div", "two"), fig = (n, cap) => { const f = el("figure"), i = el("img"); i.src = `/api/log/${t.id}/wall${n}.jpg`; i.alt = cap; i.onerror = () => i.remove(); f.append(i, el("figcaption", "", cap)); two.append(f); }; fig(0, "之前"); fig(1, `之后：${t.wall.name}`); s.append(two);
  if (t.wall.concept) s.append(el("p", "answer", t.wall.concept));
  return s;
}
function checkPart(t) {
  const s = el("div", "check"), i = el("input"), set = (v) => { t.verdict = t.verdict === v ? "" : v; paint(); send(t.id, { verdict: t.verdict }).then(load); }, good = button("good", "做对了", () => set("good")), bad = button("bad", "没做对", () => set("bad")), paint = () => { good.classList.toggle("on", t.verdict === "good"); bad.classList.toggle("on", t.verdict === "bad"); };
  i.placeholder = "哪里不对，记一句（自动保存）"; i.value = t.note || ""; let tm = 0; i.oninput = () => { clearTimeout(tm); tm = setTimeout(() => send(t.id, { note: i.value.trim() }), 500); }; paint(); s.append(good, bad, i);
  return s;
}
function footPart(t) {
  const s = el("div"); if (!t.before && !t.after) for (const x of t.lines || []) s.append(el("p", "answer", `${OP[x.op]} ${x.name}${x.what ? `：${x.what}` : ""}`)); // 没存下歌的，只有文字
  const d = el("details"), info = [t.ms && `模型用了 ${(t.ms / 1000).toFixed(1)} 秒`, t.total && `整个过程 ${(t.total / 1000).toFixed(1)} 秒`, t.ear && `${{ chatgpt: "ChatGPT 额度", agy: "Antigravity 额度", api: "Gemini API", other: "API", agent: "我的 AI Agent" }[t.ear] || t.ear}${t.cost ? ` $${t.cost.toFixed(4)}` : ""}`, t.model].filter(Boolean).join(" · ");
  if (t.raw) { d.append(el("summary", "", `${info} · 看模型的原话`), el("pre", "", t.raw)); s.append(d); } else s.append(el("p", "answer", info));
  return s;
}
window.addEventListener("keydown", (e) => {
  if (e.target.matches("input")) return; const L = shown(), i = L.findIndex((t) => t.id === st.id);
  if (e.code === "ArrowDown" || e.code === "ArrowUp") { e.preventDefault(); const t = L[i + (e.code === "ArrowDown" ? 1 : -1)]; if (t) { open(t.id); $("list").querySelector(`[data-id="${t.id}"]`)?.scrollIntoView({ block: "nearest" }); } }
  else if (e.code === "Space") { e.preventDefault(); playVoice(); } else if (e.key === "1") side("before"); else if (e.key === "2") side("after");
});
load(); setInterval(() => { if (!document.hidden) load(); }, 4000);
window.__log = { st, engine };
