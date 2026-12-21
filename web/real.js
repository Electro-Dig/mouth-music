// real.js — 真乐器的录音怎么响：取哪一段、放多高、多重、多久。用哪件、打什么节奏都是谱里写的：
//   鼓    {"real": {"id": "jazz.snare", "tune": -2, "length": 0.6, "soft": 0.3}}
//   乐器  {"real": {"id": "piano"}}
// 录音来自这台电脑上装的 FL Studio（可选，见 server/cabinet.mjs）；浏览器和 Node 都能 import，碰到 DOM 的只在函数里。
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- 叫什么 ----------
const KIT = { funk: "放克鼓组", jazz: "爵士鼓组", rock: "摇滚鼓组", groove: "干声鼓组", 808: "808 鼓机", 909: "909 鼓机", 707: "707 鼓机", linn: "LinnDrum" };
const NAME = { "shaker.silk": "丝绒沙锤", "shaker.egg": "沙蛋", "shaker.round": "圆润沙锤", "shaker.sand": "沙沙的沙锤", "shaker.breath": "带气声的沙锤", tamb: "铃鼓", jingle: "雪橇铃", "clap.hands": "一个人拍手", "clap.soft": "闷闷的拍手", "clap.studio": "几个人拍手", "clap.crowd": "一群人拍手", bongo: "邦戈鼓", conga: "康加鼓", cowbell: "牛铃", woodblock: "木鱼", clave: "响棒", triangle: "三角铁", guiro: "刮瓜", chimes: "风铃", bell: "玻璃铃",
  piano: "三角钢琴", "piano.bright": "明亮的三角钢琴", "piano.felt": "闷音立式钢琴", rhodes: "Rhodes 电钢琴", epiano: "电钢琴", "bass.upright": "低音提琴", "bass.electric": "电贝斯", "bass.deep": "深沉的电贝斯", "bass.soft": "柔和的电贝斯", "bass.slap": "击弦贝斯", "guitar.jazz": "爵士吉他", "guitar.clean": "清音电吉他", "guitar.steel": "钢弦吉他", "guitar.mute": "闷音吉他", strings: "弦乐组", "strings.warm": "近处的弦乐", brass: "铜管", woodwinds: "木管", "choir.ah": "人声合唱「啊」", "choir.oo": "人声合唱「呜」" };
const MACHINE = /^(808|909|707|linn)\./;
export const realName = (id) => NAME[id] || KIT[String(id).split(".")[0]] || String(id);
// 画面和「跟着底鼓让位」要知道它是哪类鼓
export function realKind(id) {
  const p = String(id).split(".").pop();
  return /^kick/.test(p) ? "kick" : /^(snare|rim|stick)/.test(p) || /^clap|\.clap$/.test(id) ? "snare" : /^(hat|half|open|pedal|crash|ride|splash|tamb)/.test(p) || /^(shaker|jingle|triangle|chimes)/.test(id) ? "hat" : "perc";
}

// ---------- 柜子里有什么 ----------
let index = null, asking = null;
export const openCabinet = () => (asking ||= fetch("/real/index.json").then((r) => (r.ok ? r.json() : null)).catch(() => null).then((x) => (index = x?.hits ? x : { hits: {}, notes: {} })));
const ALIAS = [[/^(closed|hihat|hi-hat|hh|ch|closedhat)$/, "hat"], [/^(openhat|hatopen|ohh|oh)$/, "open"], [/^(sidestick|crossstick|cross-stick|side)$/, "stick"], [/^rimshot$/, "rim"], [/^(bd|bassdrum|kick1)$/, "kick"], [/^(sd|snare1)$/, "snare"], [/^(tom|tomhigh|hightom)$/, "tom1"], [/^(floor|floortom|lowtom|tomlow)$/, "tom4"], [/^(tambourine)$/, "tamb"]];
// 模型写的编号 → 柜子里的编号；写错一点的能认就认，认不出来返回 null。柜子还没打开时照收
export function realId(want, kind) {
  const id = String(want || "").trim().toLowerCase(); if (!id) return null;
  if (!index) return id;
  const box = index[kind]; if (box[id]) return id;
  const [kit, ...rest] = id.split("."), p = rest.join(""), to = ALIAS.find(([re]) => re.test(p || kit))?.[1];
  for (const c of [to && p && `${kit}.${to}`, to, p, `${kit}.${p.replace(/\d+$/, "")}`]) if (c && box[c]) return c;
  return null;
}

// ---------- 取声音 ----------
const RATE = 48000, bufs = new Map(); let bytes = 0;
function grab(kind, id, k, z) {
  const key = `${kind}/${id}/${k}`, had = bufs.get(key);
  if (had) { bufs.delete(key); bufs.set(key, had); return had.p; }
  const e = { n: 0 };
  e.p = (async () => {
    const r = await fetch(`/real/${kind}/${encodeURIComponent(id)}/${k}`); if (!r.ok) throw new Error(`这段录音没取到：${key}`);
    const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await r.arrayBuffer()), len = Math.min(b.length, Math.ceil((z.loop ? Math.max(z.loop[1] + 0.02, z.secs) : z.secs) * RATE)), o = new AudioBuffer({ numberOfChannels: b.numberOfChannels, length: len, sampleRate: RATE }), fade = z.loop ? 0 : Math.min(len, RATE * 0.02);
    for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c).subarray(0, len), q = o.getChannelData(c); q.set(d); for (let i = 0; i < fade; i++) q[len - 1 - i] *= i / fade; }
    e.n = len * b.numberOfChannels * 4; bytes += e.n;
    for (const [q, v] of bufs) { if (bytes < 2.2e8) break; if (v !== e && v.n) { bufs.delete(q); bytes -= v.n; } }
    return o;
  })();
  bufs.set(key, e); e.p.catch(() => bufs.delete(key));
  return e.p;
}
// 一条鼓线：每种力度的录音都备好
export async function loadHit(r) {
  await openCabinet(); const m = index.hits[r.id]; if (!m) return null;
  const z = await Promise.all(m.z.map(async (q, k) => ({ ...q, buf: await grab("hits", r.id, k, q) })));
  return { ...r, z, live: !!m.live, turn: !!m.turn, still: MACHINE.test(r.id), ring: /\.(open|half)$/.test(r.id), shut: /\.(hat|pedal|open|half)$/.test(r.id), n: 0, last: -1 };
}
// 一件有音高的乐器：谱里用到哪几个音，就取离它们最近的几段
export async function loadTone(r, midis) {
  await openCabinet(); const m = index.notes[r.id]; if (!m) return null;
  const at = (q) => { let b = 0; m.z.forEach((z, i) => { if (Math.abs(z.midi - q) < Math.abs(m.z[b].midi - q)) b = i; }); return b; }, near = new Map(), use = new Map();
  for (const q of new Set(midis)) { const k = at(q); near.set(q, k); if (!use.has(k)) use.set(k, null); }
  await Promise.all([...use.keys()].map(async (k) => { const z = m.z[k]; use.set(k, { ...z, root: Math.abs(z.midi - Math.round(z.midi)) < 0.12 ? z.midi : Math.round(z.midi), buf: await grab("notes", r.id, k, z) }); }));
  return { ...r, rel: m.rel ?? 0.12, fade: m.fade || 0, of: (q) => use.get(near.get(q) ?? at(q)) || use.values().next().value };
}

// ---------- 响 ----------
const muffle = (ctx, hz, into) => { if (hz > 15000) return into; const f = ctx.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = hz; f.Q.value = 0.5; f.connect(into); return f; };
// 敲一下。重和轻是两段不同的录音（轻敲本来就更闷），连着打的两下也换着用，不会一模一样。force = 打得多重，vel = 再算上音量，gain 可以是每段录音各一个
export function playHit(ctx, out, h, { force = 0.78, vel = force, gain = 1 }, t) {
  const N = h.z.length, r = Math.random();
  let k = h.turn ? h.n % N : Math.round(clamp((force - 0.12) / 0.88, 0, 1) * (N - 1));
  if (h.live && N > 3) { if (r < 0.3) k--; else if (r > 0.7) k++; k = clamp(k, 0, N - 1); if (k === h.last) k = k ? k - 1 : 1; }
  h.n++; h.last = k;
  const z = h.z[k], src = ctx.createBufferSource(), g = ctx.createGain(), loose = h.still ? 0 : (Math.random() - 0.5) * (h.live ? 0.12 : 0.3), rate = 2 ** (((h.tune || 0) + loose) / 12), at = Math.max(ctx.currentTime, t - z.pre / rate);
  const peak = (0.1 / z.loud) * vel * Math.pow(force / 0.78, 0.3) * (h.still ? 1 : 1 + (Math.random() - 0.5) * 0.14) * (gain[k] ?? gain);
  src.buffer = z.buf; src.playbackRate.value = rate; g.gain.setValueAtTime(peak, at);
  const L = h.length ?? 1, hold = z.pre / rate + 0.012 + (z.secs / rate) * L * L * 0.45; let secs = z.secs / rate;
  if (L < 0.97) { g.gain.setTargetAtTime(0, at + hold, 0.008 + hold * 0.3); secs = Math.min(secs, hold * 2.8 + 0.06); }
  src.connect(g); g.connect(muffle(ctx, 18000 * 2 ** (-4.6 * (h.soft || 0)), out)); src.start(at); src.stop(at + secs + 0.01);
  return { stop: (when) => { const w = Math.max(ctx.currentTime, when); try { g.gain.cancelScheduledValues(w); g.gain.setTargetAtTime(0, w, 0.018); src.stop(w + 0.12); } catch { /* 已停 */ } } };
}
// 弹一个音。弹得轻，声音也闷一点
export function playNote(ctx, out, tone, s, n, t, dur, vel) {
  const z = tone.of(n.midi); if (!z) return;
  if (n.poly > 1) { t += Math.random() * 0.007; vel *= 1 + (Math.random() - 0.5) * 0.12; } // 人按和弦，几根手指不会完全同时、一样重
  const rate = 2 ** ((n.midi - z.root) / 12), src = ctx.createBufferSource(), g = ctx.createGain(), p = g.gain, at = Math.max(ctx.currentTime, t - z.pre / rate), off = t + dur, rel = s?.release ?? tone.rel, up = Math.min(Math.max(0.002, s?.attack || 0), Math.max(0.002, (off - at) * 0.8));
  const peak = (0.1 / z.loud) * vel * Math.pow(n.poly || 1, -0.35), L = tone.length ?? 1;
  src.buffer = z.buf; src.playbackRate.value = rate; p.setValueAtTime(0, at); p.linearRampToValueAtTime(peak, at + up);
  let end = off + rel * 1.4 + 0.04;
  if (z.loop) { src.loop = true; src.loopStart = z.loop[0]; src.loopEnd = Math.min(z.loop[1], z.buf.duration); } else end = Math.min(end, at + z.secs / rate);
  const from = at + (z.loop ? z.loop[0] : 9) / rate; // 循环的那一截是平的：真的琴会慢慢弱下去
  if (L < 0.97) p.setTargetAtTime(0, Math.max(at + up, t + 0.03 + L * L), 0.03 + L * 0.5); else if (tone.fade && from < off) p.setTargetAtTime(0, Math.max(at + up, from), tone.fade);
  p.setTargetAtTime(0, off, Math.max(0.006, rel / 3.5));
  src.connect(g); g.connect(muffle(ctx, Math.min(s?.cutoff ?? 20000, 3500 + 14500 * Math.pow(clamp(vel, 0, 1), 1.6)) * 2 ** (-3.5 * (tone.soft || 0)), out)); src.start(at); src.stop(end);
}
