// main.js — 页面。按住说话 → 模型听完直接改谱 → 下一小节换上，画面和右侧信息流一起变。
// 这里没有指令表，也没有音乐内容：说什么、写什么都由模型决定（server/contracts/take.mjs），谱的格式见 score.js。
import { SongEngine } from "./engine.js";
import { Stage } from "./stage.js";
import { Feed, drawRoll, el } from "./feed.js";
import { EMPTY, applyEdit, chordInfo, compile, diffScores, guessKey, keyInfo, midiName, noteToMidi, partialTake } from "./score.js";
import { processMelody, pickConsensus, groupReadings, midiToHz, noteName } from "./sung.js";
import { Library } from "./library.js";
import { openCabinet } from "./real.js";
import { clipFrom, clipsIn, fetchClips, pitchTrack, ruler, rulerLine, shelf, steadyNotes, waveOf, wavOf } from "./sampler.js";
import { listenWords } from "./words.js";

const params = new URLSearchParams(location.search), $ = (id) => document.getElementById(id);
const MUTED = params.get("mute") === "1", GUEST = document.documentElement.classList.contains("guest"); // GUEST = 课堂里扫码进来的人
const clone = (o) => JSON.parse(JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(`disco.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`disco.${k}`, JSON.stringify(v)); } catch { /* 隐私模式 */ } },
};

const engine = new SongEngine({ muted: MUTED });
let viewNote = 0; // 画面断了要不要说一声：一秒多就接回来的不说
const stage = new Stage($("stage"), {
  onView: (on) => { clearTimeout(viewNote); if (on) { $("noview").classList.add("hidden"); lookBright(); } else viewNote = setTimeout(() => $("noview").classList.remove("hidden"), 1300); },
  onLayerError: (name, e, was) => {
    const card = feed.begin({ icon: "wall", label: "画面" }); saveWall();
    card.fail(e === "slow" ? `「${name}」太吃显卡，撤下来了。可以说「画面简单一点」再试` : e === "gpu" ? `放着「${name}」，显卡连着断了两次，先撤下来了` : `「${name}」画到一半出错，已经撤下：${e}`);
    if (e === "gpu") card.button("再放回来", () => { stage[was.world ? "setWorld" : "addLayer"](was.code, was); saveWall(); });
  },
});
const colors = {}; // 声部 id -> 墙上用的颜色，信息流和左侧列表跟着用
const feed = new Feed($("feed"), {
  colorOf: (id, c) => colors[id] || c || "#fff",
  waveOf: (t) => waveOf(t),
  onSolo: (id) => engine.toggleSolo(id),
  onFlag: (id, on) => note(id, { verdict: on ? "bad" : "" }),
  onRevert: (id, before, card) => { note(card?.id, { reverted: before.tracks.find((t) => t.id === id)?.name || engine.score.tracks.find((t) => t.id === id)?.name || id }); const s = clone(engine.score), was = before.tracks.find((t) => t.id === id), i = s.tracks.findIndex((t) => t.id === id); if (was) { if (i >= 0) s.tracks[i] = clone(was); else s.tracks.push(clone(was)); } else if (i >= 0) s.tracks.splice(i, 1); commit(s); },
});
const state = { undo: [], recent: [], queue: [], busy: false, hit: new Set(), cost: 0, tokens: 0, ear: "", ears: null, left: null, used: store.get("used", []) };

// ---------- 用哪条路让模型听 ----------
// 有哪几条路、能不能用，问本地服务（server/brains/）。一条路出错不会自动换到另一条：换路可能要花钱，得人点。
const brainOf = (id) => state.ears?.find((b) => b.id === id) || { id, label: "", hears: true, sees: true, pitch: "model" }, earOf = (take) => take?.ear || state.ear;
// 右上角的设置，记在本机：改歌 / 画面的推理强度，一段哼唱同时记几次谱（取大家都同意的）
const opts = { level: "low", paint: "low", votes: "3", ...store.get("opts", {}) }, votes = () => Math.max(1, Math.min(5, +(params.get("votes") || opts.votes)));
const groups = [...document.querySelectorAll("#setPanel [data-set]")], paintOpts = () => { for (const g of groups) for (const b of g.children) { const on = opts[g.dataset.set] === b.dataset.v; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); } };
for (const g of groups) g.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; opts[g.dataset.set] = b.dataset.v; store.set("opts", opts); b.blur(); paintOpts(); if (room.on) post("/api/room", { votes: votes() }).catch(() => {}); };
paintOpts();
const openSet = (on) => { $("setPanel").classList.toggle("hidden", !on); $("setBtn").setAttribute("aria-expanded", on); };
$("setBtn").onclick = () => { openSet($("setPanel").classList.contains("hidden")); $("setBtn").blur(); };
window.addEventListener("pointerdown", (e) => { if (!e.target.closest("#settings")) openSet(false); });
// 额度平时收着，点冒号才展开。只有接不上才亮红点
$("earBtn").onclick = () => { const shut = $("earInfo").classList.toggle("hidden"); $("earBtn").setAttribute("aria-expanded", !shut); $("earBtn").blur(); if (!shut) refreshEars(state.ear); };
const PAID = ["api", "other"], tokens = (n) => (n >= 1e4 ? `${(n / 1e4).toFixed(1)} 万` : String(n));
function paintEar() {
  const b = state.ears && brainOf(state.ear), info = $("earInfo"), bad = !!b && b.ok === false;
  info.textContent = !b ? "正在接通…" : GUEST ? `这一小时还能用 ${state.left} 次` : bad ? `接不上：${b.error || "原因不明"}` : PAID.includes(b.id) ? (state.cost ? `这次打开花了 $${state.cost.toFixed(3)}` : `这次打开用了 ${tokens(state.tokens)} token`) : b.fiveHour != null ? `5 小时额度剩 ${b.fiveHour}%${b.weekly != null ? ` · 本周剩 ${b.weekly}%` : ""}` : asking ? "正在查额度…" : b.label;
  info.classList.toggle("bad", bad); $("earBtn").classList.toggle("bad", bad); if (GUEST || !state.ears) return;
  // 设置里的列表：每条路一行，右边写它能不能直接听。两种 API 都没填，就只留一行「API」
  const box = $("ear"), list = state.ears.filter((x) => !PAID.includes(x.id) || x.set); if (!list.some((x) => PAID.includes(x.id))) list.splice(list.length - 1, 0, { ...brainOf("api"), label: "API" });
  box.textContent = "";
  for (const x of list) { const row = el("button", x.id === state.ear ? "on" : ""); row.type = "button"; row.dataset.ear = x.id; row.setAttribute("aria-pressed", x.id === state.ear); row.append(el("span", "", x.label), el("i", "", x.ok === false ? (x.id === "agent" ? "没接上" : x.set ? "用不了" : "没填 key") : x.id === "agent" ? "接上了" : x.hears === null ? "还没接通" : x.hears ? "直接听" : "听不见，靠转文字")); row.onclick = () => useEar(x.id); box.append(row); }
  $("earWhy").textContent = bad ? b.error : b.model || ""; $("votesBox").classList.toggle("hidden", b.pitch !== "model");
}
let asking = 0; // 额度有时十来秒才查得出来：不等它，过几秒再来拿，最多五次
async function refreshEars(warm = "") {
  try { const r = await (await fetch(`/api/ears?warm=${warm}`)).json(); state.ears = r.brains; state.left = r.left ?? null; } catch { state.ears = [{ id: state.ear, label: "", ok: false, error: "本地服务没开", hears: true, sees: true, pitch: "model" }]; }
  if (GUEST) state.ear = state.ears[0].id;
  const again = !!warm && brainOf(state.ear).fiveHour === null && asking < 5; asking = again ? asking + 1 : 0; if (again) setTimeout(() => refreshEars(warm), 3000);
  paintEar(); if (room.on) paintRoom(room);
}
function useEar(id) { state.ear = id; store.set("ear", id); paintEar(); refreshEars(id); if (room.on) post("/api/room", { ear: id }).then(paintRoom).catch(() => {}); }
function spend(r) { state.cost += r.cost || 0; state.tokens += r.usage?.totalTokens || 0; paintEar(); return r.cost || 0; }
const pathName = (ear, cost) => (GUEST ? "" : PAID.includes(ear) ? `${brainOf(ear).label}${cost ? ` $${cost.toFixed(3)}` : ""}` : ear === "agent" ? "我的 AI Agent" : `${brainOf(ear).label} 额度`);

// ---------- 课堂：给同一个 WiFi 里的人扫码 ----------
let room = { on: false };
function paintRoom(r) {
  room = r; $("roomBtn").textContent = r.on ? "关掉" : "打开"; $("roomBtn").setAttribute("aria-pressed", r.on); $("roomBox").classList.toggle("hidden", !r.on); $("roomWhy").textContent = r.on ? "" : "扫码就能用，花的是你现在选的这条路。他们看不到你的 key、额度、记录和歌"; if (!r.on) return $("bigQr").classList.add("hidden");
  $("roomQr").innerHTML = r.qr; $("bigQr").innerHTML = r.qr; $("bigQr").append(el("b", "", r.links[0]?.url.replace("http://", "") || "")); $("roomUrl").textContent = "";
  for (const l of r.links) { const a = el("a", "", l.url.replace("http://", "")); a.href = l.url; a.target = "_blank"; a.title = l.name; $("roomUrl").append(a); }
  for (const [id, k] of [["roomEach", "each"], ["roomTotal", "total"]]) if (document.activeElement !== $(id)) $(id).value = r[k];
  $("roomInfo").textContent = `${r.people} 个人用过，一共用了 ${r.used} 次${r.waiting ? `，${r.waiting} 句在排队` : ""}。说一句算 1 次，哼旋律 2 次，画一张画面 2 到 3 次。走的是 ${brainOf(r.ear).label}${r.trouble ? `。${r.trouble.ago} 分钟前有一句没弄成：${r.trouble.why}` : ""}`;
}
if (!GUEST) {
  const set = (b) => post("/api/room", b).then(paintRoom).catch((e) => { paintRoom(room); $("roomWhy").textContent = e.message; });
  $("roomBtn").onclick = () => { $("roomBtn").blur(); if (!room.on) $("roomBtn").textContent = "正在接通…"; set(room.on ? { on: false } : { on: true, ear: state.ear, each: $("roomEach").value, total: $("roomTotal").value, votes: votes() }); };
  $("roomEach").onchange = $("roomTotal").onchange = () => set({ each: $("roomEach").value, total: $("roomTotal").value });
  $("roomQr").onclick = () => $("bigQr").classList.remove("hidden"); $("bigQr").onclick = () => $("bigQr").classList.add("hidden");
  const look = () => fetch("/api/room").then((r) => r.json()).then(paintRoom).catch(() => {}); look();
  setInterval(() => { if ($("setPanel").classList.contains("hidden")) return; look(); if (state.ear === "agent" || !brainOf(state.ear).ok) refreshEars(); }, 4000);
}

// ---------- 请求 ----------
function b64(buf) { const a = new Uint8Array(buf); let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); }
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
// 边写边收：每来一段文字叫一次 onText，最后给出用时和用量
async function stream(url, body, onText, onWait = null) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = "", end = null;
  for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf("\n")) >= 0) { const o = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (o.error) throw new Error(o.error); if (o.wait != null) onWait?.(o.wait); if (o.d) onText(o.d); if (o.done) end = o; }
  }
  if (!end) throw new Error("本地服务中途断了，再说一次");
  return end;
}

// ---------- 记录 ----------
// 每句话一个编号。录音、听成了什么、改动前后的歌、画面前后的样子都存在本机，/log.html 能逐句回放
const newId = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`; };
const note = (id, patch) => { if (id && !GUEST) post("/api/log", { id, ...patch }).catch((e) => console.info("这一句没记下来：", e.message)); };
const linesOf = (a, b, what = {}) => { const d = diffScores(a, b); return [...d.song.map((x) => ({ op: "song", name: x.what, what: x.from ? `${x.from} → ${x.to}` : String(x.to) })), ...d.tracks.map((t) => ({ op: t.op, id: t.id, name: t.name, what: what[t.id] || (t.words || []).slice(0, 2).map((x) => x.w).join("，") }))]; };

// ---------- 换谱 ----------
async function commit(score, { undo = true } = {}) {
  if (undo) state.undo.push({ score: clone(engine.score) });
  const r = await engine.setScore(score);
  if (!compile(score).tracks.some((t) => t.pattern.length)) engine.stop();
  return r;
}
function undoLast() { const u = state.undo.pop(); if (!u) return false; note(u.card?.id, { undone: true }); if (u.wall) { setWall(u.wall); if (u.score) engine.setScore(u.score).then(() => { if (!u.score.tracks.length) engine.stop(); }); u.card?.undone(); return true; } engine.setScore(u.score).then(() => { if (!u.score.tracks.length) engine.stop(); }); u.card?.undone(); return true; }
engine.on("score", ({ score, comp }) => {
  stage.setScore(comp);
  for (const [id, s] of stage.seats) colors[id] = `#${s.color.getHexString()}`;
  paintSong(comp);
  if (score.tracks.length) store.set("song", score);
});
engine.on("play", (on) => { $("playBtn").classList.toggle("playing", on); awake(on); });
engine.on("gates", () => paintGates());

// 手机上放着歌的时候别让屏幕自己关掉：一关声音就停
let lock = null;
async function awake(on) { if (!TOUCH || !navigator.wakeLock) return; try { if (!on) { await lock?.release(); lock = null; } else if (!lock || lock.released) lock = await navigator.wakeLock.request("screen"); } catch { /* 不给就算了 */ } }
document.addEventListener("visibilitychange", () => { if (!document.hidden && engine.playing) { wake(); awake(true); } });

// 模型对每一轨说的那句话（鼓有时写在每一件下面，合起来）
const whatOf = (edit) => Object.fromEntries((edit.tracks || []).map((t) => [t.id, t.what || (t.drums || []).map((d) => d.what).filter(Boolean).join(" ")]));

// ---------- 一句话 ----------
const isStructural = (g) => !!g && (g.bpm || g.key || g.beats || g.chords?.length);
function enqueue(take) {
  take.card ||= feed.begin({ icon: { mic: "mic", text: "text", clip: "clip" }[take.source], label: take.label || (take.source === "text" ? "你打字说" : `你说了 ${take.secs.toFixed(1)} 秒`), said: take.text || "" });
  take.id = take.card.id = newId();
  take.card.refs(take.images);
  state.queue.push(take);
  if (!state.busy) drain();
}
async function drain() {
  state.busy = true; $("mic").classList.add("busy");
  while (state.queue.length) {
    const take = state.queue.shift(), ear = earOf(take);
    try { await runTake(take); }
    catch (e) {
      take.card.fail(String(e.message || e)); note(take.id, { state: "failed", error: String(e.message || e) });
      take.card.button("再试一次", () => enqueue({ ...take, card: null }));
      const paid = !PAID.includes(ear) && state.ears?.find((b) => PAID.includes(b.id) && b.ok); if (paid) take.card.button(`这一句改走 ${paid.label}（要花钱）`, () => enqueue({ ...take, card: null, ear: paid.id }));
    }
    if (!PAID.includes(ear)) refreshEars(ear);
  }
  state.busy = false; $("mic").classList.remove("busy");
}

const tuneChanged = (a, b) => { const d = diffScores(a, b); return d.song.length + d.tracks.length > 0; };
async function runTake(take) {
  engine.init();
  const { card } = take, ear = earOf(take), own = brainOf(ear).pitch === "model", before = clone(engine.score), t0 = performance.now(), jobs = [];
  let acc = "", shown = 0, wait = null, cost = 0, warn = []; if (take.images?.length && !brainOf(ear).sees) warn.push(`${GUEST ? "这里" : brainOf(ear).label} 看不了图，只按你说的话来`);
  const show = (score, edit) => card.changes(diffScores(before, score), whatOf(edit), before);
  const play = async (score) => { const r = await engine.setScore(score); if (!engine.playing && compile(score).tracks.some((t) => t.pattern.length)) { engine.start(); r.wait = 0; } if (r.wait !== undefined) wait = r.wait; };

  const end = await stream("/api/take", { page: 2, level: opts.level, id: take.id, meta: { source: take.source, label: take.label, secs: take.secs, playing: !!take.pos }, ear, audioBase64: take.base64, mimeType: take.mime, text: take.text, words: take.words, notes: own ? "" : notesText(take), score: before, recent: state.recent, used: state.used, wall: wallText(), ruler: rulerText(take), want: take.want ? { as: take.want, track: take.replace } : null, images: send(take.images), file: take.file || "", playing: !!take.pos, at: take.pos ? `bar ${take.pos.bar + 1}, beat ${(take.pos.beat + 1).toFixed(1)} of the loop` : "" }, (d) => {
    acc += d;
    const p = partialTake(acc);
    if (p.heard && p.writing !== "heard" && !jobs.heard) { jobs.heard = p.heard; card.heard(p.heard); card.phase("在写"); if (own && p.heard.some((h) => h.use === "notes")) jobs.sung = listenSung(settle(p.heard, take).filter((h) => h.kind !== "sung" || h.use === "notes"), take, before); }
    if (p.reply) card.reply(p.reply);
    const n = p.tracks?.length || 0;
    if (n) card.phase(`写好 ${n} 轨，还在写`);
    // 写完一轨就先响一轨。只有「正在放的歌要换调、换和弦、换速度」得等全写完，不然新旧会打架
    if (n > shown && !["stop", "undo"].includes(p.play) && (!before.tracks.length || !isStructural(p.song))) { shown = n; adopt(p, take); keyFromVoice(p, before); const r = applyEdit(before, p); show(r.score, p); play(r.score); }
  }, (n) => card.phase(n ? `排队，前面 ${n} 句` : "在听"));
  cost += spend(end);

  let edit = partialTake(acc);
  try { const s = acc.replace(/```(?:json)?/gi, ""); edit = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1)); } catch { if (!edit.done) warn.push("它的回复没写完整，只用了写完的部分"); }
  const heard = edit.heard || [], said = take.text || heard.map((h) => h.text).join(" ");
  card.heard(take.text ? [{ kind: "speech", text: take.text }] : heard);
  if (edit.reply) card.reply(edit.reply);
  if (!heard.length && !edit.reply) card.reply("没听清，什么也没改。");
  state.recent.push({ said, reply: edit.reply || "" }); state.recent = state.recent.slice(-10);

  let now = before;
  if (edit.play === "undo") card.line(undoLast() ? "回到上一步了" : "已经是最开始，没有可以撤的");
  else {
    warn.push(...adopt(edit, take)); keyFromVoice(edit, before);
    const r = applyEdit(before, edit); now = r.score; warn.push(...r.warn);
    if (edit.play === "stop") { await engine.setScore(now); engine.stop(); } else if (JSON.stringify(now) !== JSON.stringify(before)) await play(now); else if (edit.play === "play" && now.tracks.length && !engine.playing) engine.start();
    show(now, edit);
    // 哼的、唱的：另外仔细听一遍，记成谱
    const lines = (edit.tracks || []).filter((t) => t.sung && !t.remove && now.tracks.some((x) => x.id === t.id));
    const old = lines.length ? lines.map((t) => before.tracks.find((x) => x.id === t.id)?.sample?.clip).find((id) => shelf.has(id)) : null, sang = heard.some((h) => h.kind === "sung" || h.use === "notes");
    if (lines.length && (sang ? take.base64 : old)) {
      card.phase("在记你唱的谱");
      // 这次没唱、是要把以前录的那段变成旋律：拿架子上那段录音去听
      const segs = await (jobs.sung || (sang ? listenSung(take.heard || heard, take, before) : listenSung([{ t: 0, end: shelf.get(old).secs, kind: "sung", text: "" }], fromShelf(old, before, lines[0].id, ear), before)));
      if (!sang) take = { ...take, ...fromShelf(old, before, lines[0].id, ear) };
      for (const x of segs) cost += x.cost;
      // 分几口气唱的，却只有一轨要它：接成一句。不然后一口气会把前一口气盖掉
      while (segs.length > lines.length) { const b = segs.pop(), a = segs.at(-1); a.runs = a.runs.map((r, i) => [...r, ...(b.runs[i % b.runs.length] || [])]); }
      for (let i = 0; i < segs.length; i++) { const got = await placeSung(segs[i], lines[Math.min(i, lines.length - 1)], take, before, engine.score, card, edit); if (got) { now = got.score; wait = got.wait; } else warn.push("唱的那一段没听出音高"); }
    }
    if (tuneChanged(before, now) || (JSON.stringify(now) !== JSON.stringify(before) && !edit.scene?.picture)) { state.undo.push({ score: before, card }); remember(before, now); }
    // 唱的那一段：现在是原声就给「变成旋律」，现在是旋律就给「用原声」
    if (take.base64 && heard.some((h) => h.kind === "sung")) for (const t of now.tracks) {
      const mine = (edit.tracks || []).find((x) => x.id === t.id && !x.remove); if (!mine) continue;
      if (t.sample && mine.sample) card.swap(t.id, "变成旋律", () => enqueue({ ...take, card: null, label: "变成旋律", want: "notes", replace: t.id }));
      else if (t.from === "sung") card.swap(t.id, "用我的原声", () => enqueue({ ...take, card: null, label: "用我的原声", want: "sample", replace: t.id }));
    }
  }
  for (const w of warn) card.line(w, "warn");
  if (edit.play === "save") { const r = await saveSong(); if (r) card.line(`存进歌库了：「${r.title}」`); }
  const changed = tuneChanged(before, now);
  const pic = edit.scene?.picture, wish = pic?.what || edit.scene?.add;
  if (edit.play === "undo") { await engine.queue; now = clone(engine.score); }
  note(take.id, { heard: take.text ? [{ kind: "speech", use: "talk", text: take.text }] : take.heard || heard, reply: edit.reply, play: edit.play, after: JSON.stringify(now) !== JSON.stringify(before) ? now : undefined, lines: linesOf(before, now, whatOf(edit)), warn: warn.length ? warn : undefined, total: Math.round(performance.now() - t0), cost, state: "done", wish: wish || undefined });
  if (changed) keepDraft(); // 每改好一句，歌库里那份底稿跟着更新
  if (wish || pic?.do === "remove") {
    const alone = !changed && edit.play !== "undo"; // 只说了画面：就在这张卡片上接着画，不另开一张
    if (alone) card.raw = acc.trim();
    paintLater({ mode: ["whole", "change", "add", "remove"].includes(pic?.do) ? pic.do : "add", want: [said, wish].filter(Boolean).join("\n(in other words: ") + (said && wish ? ")" : ""), images: take.images, was: alone ? before : null, id: take.id }, said || "换回原来的样子", ear, alone ? card : null, cost);
    if (alone) return;
  }
  card.done({ secs: (performance.now() - t0) / 1000, path: pathName(ear, cost), wait: changed && engine.playing ? wait ?? 0 : null, quiet: edit.play === "stop" ? "停了" : edit.play === "save" ? "存好了" : changed ? "改好了" : "没有改动", raw: acc.trim() });
}

// ---------- 采样 ----------
// 模型说「要这次录音的几秒到几秒」：剪下来放上架，谱里只留编号和量好的资料
function adopt(edit, take) {
  const warn = [], own = (s) => s && !s.clip && s.from != null && s.to != null;
  const one = (s, name) => {
    if (!own(s)) return s;
    if (!take.pcm) { warn.push(`「${name}」要用录音，但这次没有录音`); return undefined; }
    const h = (take.heard || []).find((x) => x.was != null && Math.abs(x.was - s.to) < 0.3), to = h ? h.end : +s.to; // 结尾补长过的，剪的时候也跟着
    const c = clipFrom(take, +s.from, to), a = c.at, words = (take.heard || []).filter((h) => h.kind !== "speech" || h.use === "sample").filter((h) => +h.t < +s.to && (+h.end || 1e9) > +s.from).map((h) => h.text).join(" ").slice(0, 80), live = take.source === "mic" && take.pos;
    return { ...s, clip: c.id, secs: c.secs, sounds: c.sounds, notes: c.notes, key: c.key, at: live ? take.pos.rel + a / take.pos.comp.sps : undefined, sps: live ? take.pos.comp.sps : undefined, words: words || undefined };
  };
  if (edit.heard) take.heard = settle(edit.heard, take);
  for (const t of edit.tracks || []) {
    if (t.sample) t.sample = one(t.sample, t.name || t.id);
    for (const d of t.drums || []) if (d.sample) d.sample = one(d.sample, d.name);
    // 变成旋律的那段，原声也留着，以后想换回来还在
    if (t.sung && !t.voice && take.pcm) { const h = (take.heard || []).find((x) => x.use === "notes") || (take.heard || []).find((x) => x.kind === "sung"); if (h) t.voice = one({ from: h.t, to: h.end ?? take.secs }, t.name || t.id); }
  }
  return warn;
}
// 它常把一段的结尾说早。后面紧接着、没有别的段认领的声音，算在前面这段里
function settle(heard, take) {
  return heard.map((h, i) => {
    if (h.kind === "speech" || h.end == null) return h;
    const next = heard[i + 1] ? +heard[i + 1].t : Infinity, was = +h.end; let end = was;
    for (const s of take.sounds || []) if (s.end > end && s.t < end + 0.5 && s.t < next - 0.15) end = s.end;
    return end > was + 0.1 ? { ...h, end, was } : h;
  });
}
// 空歌上清唱的：调从真正唱的音里认，不听它猜的
function keyFromVoice(edit, before) {
  if (before.key || before.tracks.some((t) => t.bars) || (edit.tracks || []).some((t) => t.bars && !t.sample)) return;
  const L = (edit.tracks || []).flatMap((t) => t.sample?.notes || []), raws = L.flatMap((n) => Array(Math.max(1, Math.round((n.end - n.t) * 8))).fill(n.midi)); if (L.length < 3) return;
  const k = keyInfo(edit.song?.key); if (k && raws.filter((m) => k.pcs.includes(((Math.round(m) % 12) + 12) % 12)).length / raws.length >= 0.85) return;
  edit.song = { ...edit.song, key: guessKey(raws) };
}
// 尺子：这段录音里每个声音从几秒到几秒；歌在放的时候，再写上落在第几小节第几拍
const rulerText = (take) => rulerLine(take.sounds, take.source === "mic" ? take.pos : null);
// 架子上的一段录音，当成一次新录音拿去听
function fromShelf(id, before, trackId, ear) { const c = shelf.get(id), s = before.tracks.find((t) => t.id === trackId)?.sample, live = s?.at != null; return { base64: b64(wavOf(c)), mime: "audio/wav", pcm: c.pcm, sr: c.sr, sounds: c.sounds, steady: null, source: live ? "mic" : "clip", ear, pos: live ? { rel: s.at, comp: { sps: s.sps } } : null, secs: c.secs }; }
// 拆开录音。浏览器的「自动增益」会把一句长音越压越小（三秒掉 15 分贝），所以关掉它，录完在这里整段一起调响
async function unpack(buf, mime = "") {
  const a = await engine.ctx.decodeAudioData(buf.slice(0)), pcm = a.getChannelData(0).slice(), sr = a.sampleRate, W = Math.round(sr * 0.05), loud = [];
  for (let i = 0; i + W <= pcm.length; i += W) { let e = 0; for (let k = i; k < i + W; k++) e += pcm[k] * pcm[k]; loud.push(Math.sqrt(e / W)); }
  loud.sort((x, y) => x - y); const top = loud.at(-1) || 0, floor = loud[Math.floor(loud.length * 0.2)] || 0;
  if (top < 0.0015 || (top < 0.02 && top < 2 * floor)) return { silent: true }; // 空的，或者只有底噪：有的模型听到空录音会自己编一句话出来，所以不发
  const gain = Math.min(40, 0.2 / Math.max(1e-5, top)), out = { pcm, sr, sounds: ruler(pcm, sr) };
  const odd = !/webm|ogg|wav/.test(mime) || brainOf(state.ear).pitch !== "model"; // iPhone 录出来的 mp4 有的模型不认：换成 wav
  if ((gain < 1.4 || top < 0.0015) && !odd) return out;
  const half = new Float32Array(pcm.length >> 1); for (let i = 1; i < half.length - 1; i++) half[i] = (pcm[2 * i - 1] + 2 * pcm[2 * i] + pcm[2 * i + 1]) * 0.25 * (top < 0.0015 ? 1 : Math.max(1, gain));
  return { ...out, base64: b64(wavOf({ pcm: half, sr: Math.round(sr / 2) })), mime: "audio/wav" }; // 录得太轻：给模型听调响过的
}

// 记下用过的开头，刷新以后再要一段也不会写回同一句
function remember(before, now) {
  for (const t of now.tracks) if (t.bars && JSON.stringify(before.tracks.find((x) => x.id === t.id)?.bars) !== JSON.stringify(t.bars)) state.used.push(`${now.key || "?"} ${now.bpm || "?"} bpm, ${t.id}: ${t.bars[0]}`);
  state.used = state.used.slice(-24); store.set("used", state.used);
}

// ---------- 哼唱 ----------
// Helium：快的那一遍听得懂话，但音高记不准；所以唱的部分另外用更仔细的一档，同时听 3 遍。
// 别的模型听不准音高：用页面自己量的（sampler.js 的 steadyNotes），不再问它
function measured(take, from = 0, to = null) {
  if (!take.pcm) return [];
  take.steady ||= steadyNotes(pitchTrack(take.pcm, take.sr), take.sounds || ruler(take.pcm, take.sr)).filter((n, i, L) => { const m = L[i + 1]; if (n.end - n.t < 0.13 && m && m.t - n.end < 0.03 && m.end - m.t > 1.5 * (n.end - n.t)) { m.t = n.t; return false; } return n.end - n.t >= 0.07; }); // 滑上去的那一小截并进后面的音
  return take.steady.filter((n) => n.t >= from - 0.05 && (to === null || n.t <= to + 0.05)).map((n) => ({ t: n.t, dur: n.end - n.t, hz: midiToHz(n.midi), note: noteName(Math.round(n.midi)), syllable: "" }));
}
const notesText = (take) => measured(take).slice(0, 60).map((n) => `${n.t.toFixed(2)}-${(n.t + n.dur).toFixed(2)} ${n.note}`).join("; ");
function listenSung(heard, take, before) {
  // 要变成旋律的：唱的、哼的，也可以是一句话的语调（一句话常被标点拆成几段，先并起来再听）
  const all = (heard || []).map((h, i, a) => ({ ...h, i, to: h.end ?? a[i + 1]?.t ?? null })), segs = [];
  for (const h of all.some((x) => x.use === "notes") ? all.filter((x) => x.use === "notes") : all.filter((x) => x.kind === "sung")) {
    const p = segs.at(-1);
    if (p && h.kind === "speech" && p.kind === "speech" && p.i === h.i - 1 && p.to != null && h.t - p.to < 2.5) Object.assign(p, { i: h.i, to: h.to, text: `${p.text || ""} ${h.text || ""}` }); else segs.push({ ...h });
  }
  if (!segs.length || !take.base64) return Promise.resolve([]);
  if (brainOf(earOf(take)).pitch !== "model") return Promise.resolve(segs.map((h) => ({ runs: [measured(take, Math.max(0, (+h.t || 0) - 0.1), h.to ? +h.to + 0.1 : null)], cost: 0 })));
  const session = { bpm: before.bpm, key: before.key, progression: before.chords.map((c) => ({ chord: c.name })) };
  return Promise.all(segs.map(async (h) => {
    const from = Math.max(0, (+h.t || 0) - 0.25), to = h.to ? +h.to + 0.3 : null, body = { ear: earOf(take), audioBase64: take.base64, mimeType: take.mime, spoken: h.kind === "speech", from, to, session, thinking: "medium", hint: h.text || "", votes: votes() };
    const r = await post("/api/notes", body);
    return { runs: r.runs.map((L) => L.filter((n) => n.t >= from - 0.3 && (to === null || n.t <= to + 0.3))), cost: spend(r) };
  }));
}
async function placeSung(seg, line, take, before, score, card, edit) {
  // 空歌上哼的：调从唱的音里认，不往任何默认调上拉
  const base = clone(score), raws = seg.runs.flat().map((n) => 69 + 12 * Math.log2(n.hz / 440)).filter(Number.isFinite), k = keyInfo(base.key);
  if (!raws.length) return null;
  if (!before.key && !base.tracks.some((t) => t.bars) && (!k || raws.filter((m) => k.pcs.includes(((Math.round(m) % 12) + 12) % 12)).length / raws.length < 0.85)) base.key = guessKey(raws);
  const c = compile(base), inSong = take.source === "mic" && !!take.pos && before.tracks.length > 0;
  const chordAt = (s) => { const n = c.chordOf.length; return n ? chordInfo(c.chordOf[((Math.floor(s / c.barSteps) % n) + n) % n])?.pcs || [] : []; };
  const opt = { bpm: base.bpm || 100, scale: keyInfo(base.key)?.pcs || null, center: noteToMidi(line.center || "") ?? null, barSteps: c.barSteps, align: inSong ? "transport" : "first-note", clipStartStep: take.pos?.rel, chordAt, maxLoopBars: before.tracks.length ? Math.max(1, c.loopBars) : 8 };
  const done = seg.runs.map((r) => processMelody(r, opt)), groups = groupReadings(done), pick = pickConsensus(done);
  if (!groups.length) return null;
  const best = groups.map((g) => g.reduce((a, i) => ((pick.scores[i] ?? 0) > (pick.scores[a] ?? 0) ? i : a), g[0])), names = (r) => r.notes.map((n) => n.meta.name);
  const put = async (r) => {
    const s = clone(engine.score); s.key = base.key; if (!s.bpm) s.bpm = opt.bpm;
    const next = applyEdit(s, { tracks: [{ id: line.id, name: line.name, notes: r.notes, lenBars: r.loopBars }] }, { from: "sung" }).score, w = await engine.setScore(next);
    if (!engine.playing) { engine.start(); w.wait = 0; }
    card.changes(diffScores(before, next), whatOf(edit), before);
    return { score: next, wait: w.wait };
  };
  const info = (i) => ({ names: names(done[best[i]]), shift: done[best[i]].shift, readings: groups.map((g, j) => ({ names: names(done[best[j]]), votes: g.length })), pick: i, onPick: async (j) => { await put(done[best[j]]); card.sung(line.id, info(j)); } });
  const res = await put(done[best[0]]);
  card.sung(line.id, info(0));
  return res;
}

// ---------- 画面 ----------
// 说要什么，模型就现写一段 Three.js。整个换掉（world）、在现在的画面上改、加一层，三种
const bare = ({ name, concept, keep, code }) => ({ name, concept, keep, code });
const wallNow = () => ({ world: stage.world ? bare(stage.world) : null, layers: stage.layers.map(bare) });
const wallText = () => [stage.world ? `the whole picture is "${stage.world.name}": ${stage.world.concept}` : "a plain tunnel: a ring for every beat, the notes fly in as simple solids", ...stage.layers.map((l) => `on top: "${l.name}": ${l.concept || ""}`)].join("; ");
function saveWall() { store.set("wall", wallNow()); }
function setWall(w) { lookBright(); for (const l of [...stage.layers]) stage.removeLayer(l); if (w?.world) stage.setWorld(w.world.code, w.world); else stage.clearWorld(); for (const l of w?.layers || []) stage.addLayer(l.code, l); saveWall(); }
// 画一张要几十秒：放到后台画，不挡后面说的话；连着要好几张就排队
let painting = Promise.resolve();
function paintLater(job, said, ear, same = null, spent = 0) {
  const card = same || feed.begin({ icon: "wall", label: "画面", said }), wait = painting; card.id ||= job.id; card.phase("排队等画");
  if (job.images?.length) { state.refs = job.images; if (!same) card.refs(job.images); }
  painting = (async () => {
    await wait;
    const t0 = performance.now(); if (!same) card.t0 = t0;
    try { const cost = spent + await paint(job, card, ear); card.done({ raw: card.raw || "", secs: (performance.now() - t0) / 1000, path: pathName(ear, cost), quiet: "换上了" }); if (!PAID.includes(ear)) refreshEars(ear); }
    catch (e) { card.fail(String(e.message || e)); note(job.id, { wallError: String(e.message || e) }); }
  })();
  return painting;
}
async function paint({ mode, want, surprise = false, images, was = null, id = null }, card, ear) {
  const shot0 = stage.snapshot(640).catch(() => null), logged = async (x, wait = 2400) => { await sleep(wait); const a = await shot0, b = await stage.snapshot(640).catch(() => null); note(id, { wall: { op: mode, name: x.name, concept: x.concept, want, code: x.code }, shots: { before: a?.base64, after: b?.base64 } }); };
  const before = wallNow(), target = mode === "change" ? stage.world || stage.layers[stage.layers.length - 1] : null;
  if (mode === "remove") { setWall(null); state.undo.push({ wall: before, score: was, card }); card.picture({ op: "remove", name: before.world?.name || before.layers.map((l) => l.name).join("、") || "画面", concept: "换回原来的隧道", onOff: () => setWall(before) }); logged({ name: "原来的隧道" }); return 0; }
  if (!stage.live) throw new Error("画面现在开不起来，这张先不画。等它接上了再说一次");
  if (mode === "change" && !target) mode = "add";
  // 这次给了图就照这次的；没给、是在原来那张上改，就把当初照着画的那张再给它看一眼
  const sees = brainOf(ear).sees, refs = !sees ? null : images?.length ? images : mode === "change" && target?.refs ? target.refs : null;
  let cost = 0;
  const music = () => ({ bpm: engine.score.bpm, chord: (engine.playing && engine.position()?.chord) || "", tracks: engine.tracks.map((t) => ({ id: t.id, name: t.name, look: t.look })) });
  // 让它写一份、当场跑；跑不通把错误给它看，再写一次
  const write = async ({ mode, target = null, shot = null, compare = "" }) => {
    let previousError = null, previousCode = null;
    for (let k = 0; k < 2; k++) {
      let acc = "";
      if (!compare) card.phase(k ? "有一处没跑通，在改" : "在想画什么");
      const r = await stream("/api/wall", { page: 2, id, ear, want, mode, surprise, current: target?.code, layers: wallText().split("; "), music: music(), previousError, previousCode, images: send(refs), shot: send(shot && [shot])?.[0], compare, keep: target ? ["rings", "clock", "notes"].filter((x) => target.keep?.[x]).join(", ") || "none" : "", level: opts.paint }, (d) => {
        acc += d;
        const c = acc.match(/CONCEPT\W*[:：]\s*(.+)\n/i)?.[1]; if (c && !compare) card.reply(c.replace(/\*/g, "").trim());
        const n = acc.indexOf("```"); if (n > 0 && !compare) card.phase(`在画，写了 ${acc.slice(n).split("\n").length} 行`);
      }, (n) => { if (!compare) card.phase(n ? `排队，前面 ${n} 句` : "在想画什么"); });
      cost += spend(r);
      if (compare && (stage.world !== target || !r.code)) return null; // 这中间画面已经被人换掉了；或者它看完觉得没问题
      if (compare) r.keep = target.keep;
      const whole = mode === "whole" || !!target?.world, ok = !r.code ? { ok: false, error: "no code block in the reply" } : whole ? stage.setWorld(r.code, r) : stage.addLayer(r.code, r);
      if (ok.ok) { if (refs) ok.entry.refs = refs; return { ...r, entry: ok.entry }; }
      previousError = ok.error; previousCode = r.code; console.info("画面第一次没跑通，让它改：", ok.error);
    }
    throw new Error(`画面写了两次都没跑通，没有换上去（${previousError}）`);
  };
  const r = await write({ mode, target, shot: sees && mode === "change" ? await stage.snapshot() : null });
  if (mode === "whole") for (const l of [...stage.layers]) stage.removeLayer(l);
  if (target && !target.world) stage.removeLayer(target);
  state.undo.push({ wall: before, score: was, card }); saveWall(); lookBright();
  const done = (x) => { card.reply(""); card.picture({ op: mode, name: x.name, concept: x.concept, onOff: () => setWall(before) }); };
  done(r); logged(r); keepDraft(); // 歌库里那份底稿，画面也跟着换
  // 画完抓一张自己的成果再看一眼：有参考图的跟图对，没有的就看点名要的东西在不在、有没有挡住。先换上第一版，不让人等
  if (sees && r.entry.world && (refs || mode === "whole")) {
    card.phase(refs ? "第一版换上了，对着参考图再改" : "换上了，再检查一眼"); await sleep(2600);
    const mine = await stage.snapshot();
    if (mine && stage.world === r.entry) {
      try { const x = await write({ mode: "change", target: r.entry, shot: mine, compare: refs ? `The reference: ${await measure(refs[0].url)}. Yours: ${await measure(mine.url)}.` : "self" }); if (x) { saveWall(); lookBright(); done(x); logged(x); keepDraft(); } }
      catch (e) { console.info("第二版没跑通，留着第一版：", e.message); }
    }
  }
  return cost;
}
// 量一张图：多亮、主要是哪几种颜色。模型看图说不准绝对亮度，给它数字
async function pixels(url, w = 64, h = 36) { const im = await createImageBitmap(await (await fetch(url)).blob()), c = el("canvas"); c.width = w; c.height = h; const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(im, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; }
const lum = (d, i) => (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
async function measure(url) {
  const d = await pixels(url), n = d.length / 4, bins = new Map(); let sum = 0, hot = 0;
  for (let i = 0; i < d.length; i += 4) { const l = lum(d, i); sum += l; if (l > 0.5) hot++; const k = (d[i] >> 4) * 256 + (d[i + 1] >> 4) * 16 + (d[i + 2] >> 4), b = bins.get(k) || [0, 0, 0, 0]; b[0]++; b[1] += d[i]; b[2] += d[i + 1]; b[3] += d[i + 2]; bins.set(k, b); }
  const top = []; for (const b of [...bins.values()].sort((x, y) => y[0] - x[0])) { const c = [b[1] / b[0], b[2] / b[0], b[3] / b[0]], near = top.find((t) => Math.hypot(t.c[0] - c[0], t.c[1] - c[1], t.c[2] - c[2]) < 42); if (near) near.n += b[0]; else if (top.length < 6) top.push({ c, n: b[0] }); }
  return `average brightness ${Math.round((sum / n) * 100)} %, ${Math.round((hot / n) * 100)} % of the area is brighter than half, main colours ${top.map((t) => `#${t.c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")} (${Math.round((t.n / n) * 100)} %)`).join(", ")}`;
}
// 画面很亮的时候，左下角没有底板的字换成深色
async function lookBright() { await sleep(1200); const s = await stage.snapshot(320); if (!s) return; const d = await pixels(s.url, 32, 20); let a = 0, n = 0; for (let y = 13; y < 17; y++) for (let x = 0; x < 6; x++) { a += lum(d, (y * 32 + x) * 4); n++; } document.body.classList.toggle("bright", a / n > 0.42); }

// ---------- 参考图、声音文件 ----------
// 截图后粘贴、拖进来、点按钮选，三种都行。图先停在按钮上面，跟下一句话一起发；声音文件直接当采样
const waiting = [], send = (list) => (list?.length ? list.map(({ base64, mimeType }) => ({ base64, mimeType })) : undefined);
function takeRefs() { const r = waiting.splice(0); paintRefs(); return r; }
function paintRefs() {
  const box = $("refs"); box.textContent = ""; box.classList.toggle("hidden", !waiting.length); document.body.classList.toggle("has-refs", waiting.length > 0); if (!waiting.length) return;
  for (const r of waiting) { const w = el("span", "th"), i = el("img"), x = el("button", "", "×"); i.src = r.url; i.alt = r.name; x.type = "button"; x.title = "不要这张"; x.onclick = () => { waiting.splice(waiting.indexOf(r), 1); paintRefs(); }; w.append(i, x); box.append(w); }
  const go = el("button", "act", "照这张画"); go.type = "button"; go.title = "不说话也行：直接让画面照着它画"; go.onclick = () => { engine.init(); enqueue({ text: waiting.length > 1 ? "画面照这几张图的感觉来" : "画面照这张图的感觉来", source: "text", secs: 0, pos: whereNow(), images: takeRefs() }); };
  box.append(el("span", "", "按住说话，图会一起发过去"), go);
}
async function shrink(file) { // 长边缩到 1280，够它看清，发得也快
  const im = await createImageBitmap(file), k = Math.min(1, 1280 / Math.max(im.width, im.height)), c = el("canvas"), g = c.getContext("2d"); c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = "high"; g.drawImage(im, 0, 0, c.width, c.height); im.close?.();
  const url = c.toDataURL("image/jpeg", 0.88); return { name: file.name || "截图", url, mimeType: "image/jpeg", base64: url.slice(url.indexOf(",") + 1) };
}
async function soundFile(file) {
  engine.init(); wake();
  const a = await engine.ctx.decodeAudioData(await file.arrayBuffer()), n = Math.min(a.length, Math.round(a.sampleRate * 30)), pcm = new Float32Array(n); for (let c = 0; c < a.numberOfChannels; c++) { const d = a.getChannelData(c); for (let i = 0; i < n; i++) pcm[i] += d[i] / a.numberOfChannels; }
  const half = new Float32Array(n >> 1); for (let i = 1; i < half.length - 1; i++) half[i] = (pcm[2 * i - 1] + 2 * pcm[2 * i] + pcm[2 * i + 1]) * 0.25;
  if (a.length > n) status("声音只取了前 30 秒");
  enqueue({ base64: b64(wavOf({ pcm: half, sr: Math.round(a.sampleRate / 2) })), mime: "audio/wav", source: "clip", secs: n / a.sampleRate, pos: null, label: `放进来一段声音：${file.name}`, file: file.name, pcm, sr: a.sampleRate, sounds: ruler(pcm, a.sampleRate) });
}
async function addFiles(files) {
  for (const f of files) {
    try {
      if (f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name)) { waiting.push(await shrink(f)); if (waiting.length > 3) waiting.shift(); status(""); }
      else if (f.type.startsWith("audio/") || /\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(f.name)) await soundFile(f);
      else status(`「${f.name}」放不进来，只收图片和声音文件`);
    } catch (e) { console.warn("这个文件打不开", f.name, e); status(`「${f.name || "这个文件"}」打不开`); }
  }
  paintRefs();
}
$("imgBtn").onclick = () => $("imgFile").click();
$("imgFile").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
window.addEventListener("paste", (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } });
{ let deep = 0; const has = (e) => [...(e.dataTransfer?.types || [])].includes("Files"), show = (on) => $("drop").classList.toggle("hidden", !on);
  window.addEventListener("dragenter", (e) => { if (has(e)) { deep++; show(true); } });
  window.addEventListener("dragleave", (e) => { if (has(e) && --deep <= 0) { deep = 0; show(false); } });
  window.addEventListener("dragover", (e) => { if (has(e)) e.preventDefault(); });
  window.addEventListener("drop", (e) => { if (!has(e)) return; e.preventDefault(); deep = 0; show(false); addFiles([...e.dataTransfer.files]); }); }

// ---------- 麦克风：按住说话 ----------
// 手机上录完就把麦克风还回去：一直占着，喇叭会被当成打电话，声音又小又闷
const mic = { stream: null, rec: null, t0: 0, analyser: null, raf: 0, held: false }, TOUCH = matchMedia("(pointer: coarse)").matches, session = (type) => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* 只有 iPhone 有 */ } };
const wake = () => { if (engine.ctx.state !== "running") engine.ctx.resume(); };
const status = (text) => { $("status").textContent = text || ""; };
function flash(text) { status(text); setTimeout(() => { if ($("status").textContent === text) status(""); }, 5000); } // 说一声，过几秒自己收掉
const whereNow = () => (engine.playing ? engine.position(audioNow()) : null); // 按耳朵听到的那一刻算
async function micDown() {
  if (mic.rec) return;
  mic.held = true; status("");
  engine.init(); wake();
  if (!navigator.mediaDevices) { mic.held = false; status("这个浏览器不给用麦克风。换 Chrome、Edge 或 Safari 打开"); return; }
  session("play-and-record"); if (!mic.stream) $("micLabel").textContent = "在开麦克风";
  try { mic.stream ||= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 } }); }
  catch (e) { mic.held = false; $("micLabel").textContent = "按住说话"; status(e.name === "NotAllowedError" ? "麦克风没有打开：在地址栏旁边把它设成「允许」" : `拿不到麦克风：${e.message}`); return; }
  wake(); // 手机上，开始收音以后才允许网页出声
  // 第一次用会弹授权框，点「允许」时手已经松开了：这时不能自己录起来，等下一次按住
  if (!mic.held) { $("micLabel").textContent = "按住说话"; status("麦克风开好了，按住再说一次"); letGo(); return; }
  if (mic.rec) return;
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(mic.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 128000 }), chunks = [];
  engine.soften(true); // 你一开口，音乐先让一让：听得清，录进来的也干净
  let t0 = performance.now(), pos = whereNow(); const words = brainOf(state.ear).hears !== false ? null : listenWords(mic.stream.getAudioTracks()[0]);
  mic.rec = rec; mic.t0 = t0;
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstart = () => { mic.t0 = t0 = performance.now(); pos = whereNow(); if (TOUCH) navigator.vibrate?.(12); };
  rec.onstop = async () => {
    cancelAnimationFrame(mic.raf); $("micLabel").textContent = "按住说话";
    const secs = (performance.now() - t0) / 1000; letGo(); const said = words ? await words.stop() : "";
    if (secs < 0.35 || !chunks.length) return;
    if (words && !said) flash(words.error === "none" ? "这个浏览器不会转文字：换 Chrome 或 Edge，或者打字" : words.error ? `转文字连不上（${words.error}）：打字，或者在设置里换一条能直接听的路` : "没转出文字，只按音高和节奏来");
    const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
    const buf = await blob.arrayBuffer(), raw = await unpack(buf, blob.type).catch((e) => { console.warn("录音拆不开，这次没法当采样用", e); return {}; });
    if (raw.silent) { flash("没录到声音：麦克风可能没开，或者离得太远"); return; }
    enqueue({ base64: b64(buf), mime: (blob.type || "audio/webm").split(";")[0], source: "mic", secs, pos, words: said || undefined, images: takeRefs(), ...raw });
  };
  rec.start(); $("mic").classList.add("rec"); wave();
}
function micUp() { mic.held = false; if (TOUCH && engine.ctx) wake(); if (!mic.rec) return; try { mic.rec.stop(); } catch { /* 已停 */ } mic.rec = null; engine.soften(false); $("mic").classList.remove("rec"); }
function letGo() { if (!TOUCH || !mic.stream) return; mic.stream.getTracks().forEach((t) => t.stop()); mic.stream = null; mic.analyser = null; session("playback"); }
function wave() {
  if (!mic.analyser) { mic.analyser = engine.ctx.createAnalyser(); mic.analyser.fftSize = 512; engine.ctx.createMediaStreamSource(mic.stream).connect(mic.analyser); }
  const cv = $("wave"), g = cv.getContext("2d"), buf = new Uint8Array(512);
  const draw = () => {
    mic.raf = requestAnimationFrame(draw); mic.analyser.getByteTimeDomainData(buf);
    g.clearRect(0, 0, cv.width, cv.height); g.strokeStyle = "#fff"; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < 512; i += 4) { const x = (i / 512) * cv.width, y = cv.height / 2 + ((buf[i] - 128) / 128) * cv.height * 0.9; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke(); $("micLabel").textContent = `${((performance.now() - mic.t0) / 1000).toFixed(1)}s`;
  };
  draw();
}

// ---------- 歌库 ----------
const songNow = () => ({ score: clone(engine.score), wall: wallNow(), colors: { ...colors }, said: state.recent.map((r) => r.said).filter(Boolean) });
const library = new Library($("lib"), {
  now: songNow, say: flash, open: openSong, fresh: newSong, count: (n) => { $("libCount").textContent = n || ""; },
  shot: async () => (engine.playing ? (await stage.snapshot(480))?.base64 : null),
});
// 替你留一份底稿：做到哪留到哪，同一首歌只占一格。只有一轨、又没有你的声音的，不留
let keeping = Promise.resolve();
function keepDraft(song = songNow()) {
  if (!song.score.tracks.length || (song.score.tracks.length < 2 && !clipsIn(song.score).length)) return keeping;
  return (keeping = keeping.then(async () => { const r = await library.save({ ...song, auto: true, id: store.get("draft") }); if (r) { store.set("draft", r.auto ? r.id : null); library.mark(r.id); } }).catch((e) => console.info("底稿没留下来：", e.message)));
}
async function saveSong() {
  if (!engine.score.tracks.length) { flash("还没有音乐，先做一段再存"); return null; }
  try { const r = await library.save({}); if (r.id === store.get("draft")) store.set("draft", null); library.mark(r.id); $("saveBtn").classList.add("on"); flash(`存进歌库了：「${r.title}」${r.lost.length ? `，但有 ${r.lost.length} 段录音没找到` : ""}`); return r; }
  catch (e) { flash(`没存上：${e.message}`); return null; }
}
async function openSong(song) {
  await keepDraft(); // 换歌之前，手上这首先留好
  const before = clone(engine.score), wall = wallNow(), card = feed.begin({ icon: "song", label: "歌库", said: `打开「${song.title}」` });
  engine.init(); wake(); engine.stop();
  const lost = await fetchClips(clipsIn(song.score)); await engine.setScore(song.score); setWall(song.wall); engine.start();
  state.undo.push({ score: before, wall, card }); state.recent = []; store.set("draft", song.auto ? song.id : null); $("saveBtn").classList.toggle("on", !song.auto);
  if (lost.length) card.line(`有 ${lost.length} 段录音找不到了，那几轨不响`, "warn");
  card.done({ secs: 0, quiet: "在响了" });
}
async function newSong() {
  await keepDraft();
  const before = clone(engine.score), wall = wallNow(), card = feed.begin({ icon: "song", label: "歌库", said: "开一首新歌" });
  engine.stop(); await engine.setScore(EMPTY); setWall(null); state.undo.push({ score: before, wall, card }); state.recent = []; store.set("draft", null);
  card.done({ secs: 0, quiet: "空的" });
}
$("libBtn").onclick = () => library.toggle();
$("saveBtn").onclick = saveSong;
window.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") { e.preventDefault(); saveSong(); } if (e.key === "Escape") { library.toggle(false); openSet(false); } });

// ---------- 左侧：现在这首歌 ----------
const heads = new Map();
function paintSong(comp) {
  $("bpm").textContent = comp.bpm ? `${comp.bpm} BPM` : ""; $("key").textContent = comp.key || "";
  $("title").textContent = comp.title || "";
  const box = $("tracks"); box.textContent = ""; heads.clear();
  for (const t of comp.tracks) {
    const b = el("button", "tr"); b.type = "button"; b.dataset.id = t.id; b.title = "点一下静音，再点恢复"; b.style.setProperty("--c", colors[t.id]);
    const cv = el("canvas"), ph = el("i", "ph"), wrap = el("span", "rl"); wrap.append(cv, ph);
    b.append(el("i", "dot"), el("span", "nm", t.name), wrap); b.onclick = () => engine.toggleMute(t.id);
    box.append(b); heads.set(t.id, { b, ph, len: t.lenSteps });
    requestAnimationFrame(() => drawRoll(cv, { len: t.lenSteps, barSteps: comp.barSteps, notes: t.pattern, color: colors[t.id], plain: true, wave: waveOf(t) }));
  }
  $("again").classList.add("hidden"); $("saveBtn").classList.remove("on"); // 书签亮着 = 现在这一版已经存过
  paintGates();
}
function paintGates() {
  for (const [id, h] of heads) h.b.classList.toggle("off", !engine.audible(id));
  for (const r of $("feed").querySelectorAll(".row[data-id]")) r.classList.toggle("solo", engine.solo === r.dataset.id);
}

// ---------- 按钮、键盘 ----------
const micBtn = $("mic"), typing = () => document.activeElement === $("typeInput");
micBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); micBtn.setPointerCapture(e.pointerId); micDown(); });
micBtn.addEventListener("contextmenu", (e) => e.preventDefault()); micBtn.addEventListener("pointerup", micUp); micBtn.addEventListener("pointercancel", micUp);
window.addEventListener("keydown", (e) => { if (e.code !== "Space" || typing()) return; e.preventDefault(); if (!e.repeat) micDown(); });
window.addEventListener("keyup", (e) => { if (e.code !== "Space" || typing()) return; e.preventDefault(); micUp(); });
window.addEventListener("blur", micUp); // 切走窗口、点授权框：收不到松开事件，按松开处理
$("playBtn").onclick = () => { engine.init(); if (engine.playing) engine.stop(); else if (engine.score.tracks.length) engine.start(); else status("还没有音乐，按住说一句，或者哼一段"); };
$("undoBtn").onclick = () => { if (!undoLast()) status("已经是最开始"); };
$("typeBtn").onclick = () => { $("typeForm").classList.toggle("hidden"); if (!$("typeForm").classList.contains("hidden")) $("typeInput").focus(); };
$("typeForm").onsubmit = (e) => { e.preventDefault(); const text = $("typeInput").value.trim(); if (!text) return; $("typeInput").value = ""; status(""); engine.init(); wake(); enqueue({ text, source: "text", secs: 0, pos: whereNow(), images: takeRefs() }); };
$("vjBtn").onclick = () => { engine.init(); const id = newId(), said = "随便长点新东西出来"; note(id, { source: "wall", ear: state.ear, heard: [{ kind: "speech", use: "talk", text: said }], before: clone(engine.score), state: "done" }); paintLater({ mode: "add", surprise: true, id }, said, state.ear); };
{ // 上次那首还在的话，给一个接着做的按钮
  const last = store.get("song"), b = $("again");
  if (last?.tracks?.length) keepDraft({ score: last, wall: store.get("wall"), colors: Object.fromEntries(last.tracks.filter((t) => t.color).map((t) => [t.id, t.color])), said: [] }); // 上次那首：一打开就先放进歌库，不怕丢
  else if (!store.get("used", []).length) status("按住说一句，或者哼一段、用嘴打个节奏");
  if (last?.tracks?.length) { b.textContent = `接着上次那首（${last.bpm} BPM，${last.tracks.length} 轨）`; b.classList.remove("hidden"); b.onclick = async () => { engine.init(); wake(); const lost = await fetchClips(clipsIn(last)); if (lost.length) status(`有 ${lost.length} 段录音没存下来，那几轨先不响`); await engine.setScore(last); engine.start(); const w = store.get("wall"); if (w?.world || w?.layers?.length) setWall(w); }; }
}
if (MUTED) { // 自动测试用的页面默认不出声；想听就点一下
  const b = el("button", "muted", "静音测试中 · 点一下开声音"); b.type = "button";
  b.onclick = () => { engine.init(); wake(); engine.setMuted(!engine.muted); b.classList.toggle("on", !engine.muted); b.textContent = engine.muted ? "静音测试中 · 点一下开声音" : "声音开着 · 点一下静音"; };
  document.querySelector(".topleft").append(b);
}
// 先看看有哪几条路；上次选过就用上次的，没选过就挑第一条能用的
session("playback");
(async () => {
  const want = params.get("ear") || store.get("ear"); if (!GUEST) state.ear = want || ""; await refreshEars(); if (GUEST) return;
  if (!state.ears.some((b) => b.id === state.ear)) state.ear = (state.ears.find((b) => b.ok) || state.ears[0]).id;
  paintEar(); await refreshEars(state.ear); if (!brainOf(state.ear).ok && !state.ears.some((b) => b.ok)) { openSet(true); status("还没接上模型：在右上角的设置里选一条路"); }
})();

// ---------- 每一帧 ----------
let ctPrev = 0, ctAt = 0, prev = performance.now() / 1000;
function audioNow() { const { ctx } = engine, ct = ctx.currentTime, pn = performance.now() / 1000; if (ct !== ctPrev) { ctPrev = ct; ctAt = pn; } return ct + Math.min(0.05, pn - ctAt) - (ctx.outputLatency || ctx.baseLatency || 0); }
function noteCard(n) {
  const m = n.meta; $("notecard").classList.remove("hidden"); $("ncNote").textContent = m.name; $("ncHz").textContent = `${m.hz.toFixed(1)} Hz`;
  $("ncRow").textContent = `你唱的是 ${m.heard}（${m.heardHz} Hz） · ${m.ms} 毫秒`;
}
function frame() {
  requestAnimationFrame(frame);
  const t = performance.now() / 1000, dt = t - prev;
  if (engine.muted && dt < 0.09) return; // 静音测试：一秒画十来帧就够，别抢机器
  prev = t;
  const { playing } = engine, now = playing ? audioNow() : 0, up = playing ? engine.peek(4.7, 0.6, now) : [], p = playing ? engine.position(now) : null, hits = [], alive = new Set();
  for (const n of up) { alive.add(n.id); if (n.start <= 0 && n.start > -0.3 && !state.hit.has(n.id)) { state.hit.add(n.id); hits.push(n); } }
  for (const id of state.hit) if (!alive.has(id)) state.hit.delete(id);
  const lv = engine.levels, energy = Math.min(1, Object.values(lv).reduce((a, b) => a + b, 0) / 4);
  stage.frame({ time: t, dt, playing, bpm: engine.score.bpm, upcoming: up, hits, levels: lv, energy, silent: (id) => !engine.audible(id), chord: p?.chord || "", bar: p?.bar ?? -1, beat: p ? p.rel / 4 : 0, barSteps: p?.barSteps || 16, loopBars: p?.loopBars || engine.last.comp.loopBars, loopPhase: p?.loopPhase || 0, chords: (p?.comp || engine.last.comp).chordOf, grid: playing ? engine.grid(4.6, 0.4, now) : null });
  for (const h of hits) { const x = heads.get(h.track); if (x) { x.b.classList.add("hit"); setTimeout(() => x.b.classList.remove("hit"), 90); } if (h.meta && engine.audible(h.track)) noteCard(h); }
  if (p) for (const x of heads.values()) x.ph.style.transform = `translateX(${((((p.rel % x.len) + x.len) % x.len) / x.len) * 100}%)`;
  $("chord").textContent = p?.chord || ""; $("pos").textContent = p ? `第 ${p.bar + 1} 小节，共 ${p.loopBars}` : "";
}
requestAnimationFrame(frame);

if (!GUEST) openCabinet(); // 先看看柜子里有哪些真乐器
window.__studio = { engine, stage, state, feed, commit, enqueue, applyEdit, midiName, measured }; // 自动测试用
