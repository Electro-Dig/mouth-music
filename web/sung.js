// sung.js — 模型听出来的「秒 + Hz」→ 谱上的「格 + 音高」
// 模型擅长听（从哪开始、唱了几个音、大概多高），但它不知道此刻歌放到第几拍。对拍子、贴调、移八度这些确定的规则在本地算。
// 浏览器和 Node 测试共用（纯函数，不碰 DOM）。

export const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
export const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const noteName = (m) => {
  const r = Math.round(m);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
};

// 以 16 分音符为 1 格
const LABELS = [
  [0.5, "1/32"], [1, "1/16"], [1.5, "1/16."], [2, "1/8"], [3, "1/8."], [4, "1/4"], [6, "1/4."], [8, "1/2"], [12, "1/2."], [16, "1"], [24, "1."], [32, "2"],
];
export function beatLabel(steps) {
  let best = LABELS[0];
  for (const l of LABELS) if (Math.abs(l[0] - steps) < Math.abs(best[0] - steps)) best = l;
  return best[1];
}
const DUR_GRID = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
function snapDur(d) {
  let best = DUR_GRID[0];
  for (const g of DUR_GRID) if (Math.abs(Math.log(g / d)) < Math.abs(Math.log(best / d))) best = g;
  return best;
}

// 起音位置：先试八分，再试十六分，都不贴才落到三十二分（"duh duh" 里的附点十六分）
function snapOnset(s) {
  const e8 = Math.round(s / 2) * 2;
  if (Math.abs(s - e8) <= 0.4) return e8;
  const e16 = Math.round(s);
  if (Math.abs(s - e16) <= 0.3) return e16;
  return Math.round(s * 2) / 2;
}

// 所有起音的小数部分取圆周平均：整个人唱得早一点 / 晚一点，就整体挪回来（不超过半格）
function phaseOf(steps) {
  let x = 0, y = 0;
  for (const s of steps) { const f = s - Math.floor(s); x += Math.cos(2 * Math.PI * f); y += Math.sin(2 * Math.PI * f); }
  if (!x && !y) return 0;
  return Math.atan2(y, x) / (2 * Math.PI);
}

function loopBarsFor(span, maxBars, barSteps) {
  for (const L of [1, 2, 3, 4, 6, 8]) if (maxBars % L === 0 && L * barSteps >= span - 0.75) return L;
  return maxBars;
}

/**
 * 唱的音 → 音符表
 * @param raw  模型给的 [{ t, dur, hz, note, syllable }]（t、dur 都是秒，从录音开头算）
 * @param o.bpm
 * @param o.scale  调里的音级 [pc...]；没有就不贴，唱什么是什么
 * @param o.center 这一轨大概待在哪个音（MIDI）；没有就用中音区
 * @param o.barSteps 一小节几格（4/4 = 16）
 * @param o.align  "transport"：跟着正在放的歌对齐（clipStartStep = 录音开始那一刻是第几格）
 *                 "first-note"：第一个音放在小节头（歌没在放，或者是放进来的声音文件，跟这首歌的拍子没关系）
 * @param o.chordAt(step) → 那一格的和弦音级 [pc...]（贴音时和弦音优先）
 */
export function processMelody(raw, o = {}) {
  const sec = 60 / (o.bpm || 100) / 4, barSteps = o.barSteps || 16, scale = o.scale || null;
  const center = o.center ?? 69, lo = center - 9, hi = center + 9, maxBars = o.maxLoopBars || 4;
  let pts = (raw || [])
    .filter((n) => n && Number.isFinite(+n.t) && Number.isFinite(+n.dur) && +n.hz > 40 && +n.hz < 2000)
    .map((n) => ({ t: +n.t, dur: Math.max(0.04, +n.dur), hz: +n.hz, m: hzToMidi(+n.hz), heard: n.note || noteName(hzToMidi(+n.hz)), syl: n.syllable || "" }))
    .sort((a, b) => a.t - b.t);
  if (!pts.length) return { notes: [], loopBars: 1, shift: 0, rows: [], align: o.align };

  // 1) 秒 → 格（浮点）
  const transport = o.align === "transport" && Number.isFinite(o.clipStartStep);
  pts.forEach((p) => { p.s = transport ? o.clipStartStep + p.t / sec : (p.t - pts[0].t) / sec; });
  const delta = phaseOf(pts.map((p) => p.s));
  pts.forEach((p) => { p.q = snapOnset(p.s - delta); });
  if (!transport) { const q0 = pts[0].q; pts.forEach((p) => { p.q -= q0; }); }

  // 2) 同一格撞车：留长的那个
  pts = pts.filter((p, i) => !pts.some((o2, j) => j !== i && o2.q === p.q && (o2.dur > p.dur || (o2.dur === p.dur && j < i))));

  // 3) 时值：贴到常见时值；单声部，不跟下一个音重叠；空隙小于一格就连起来（legato）
  pts.forEach((p, i) => {
    let d = snapDur(p.dur / sec);
    const next = pts[i + 1];
    if (next) {
      const room = next.q - p.q;
      if (d > room) d = room;
      if (room - d <= 1 && room - d > 0) d = room;
    }
    p.d = Math.max(0.5, d);
  });

  // 4) 循环长度：一句唱了多长，就是 1 / 2 / 4 小节
  const first = pts[0].q;
  const span = pts[pts.length - 1].q + pts[pts.length - 1].d - first;
  const L = loopBarsFor(span, maxBars, barSteps);
  const Ls = L * barSteps;
  pts = pts.filter((p) => p.q - first < Ls); // 唱太长的截掉
  const last = pts[pts.length - 1];
  if (last.q - first + last.d > Ls) last.d = Math.max(0.5, Ls - (last.q - first));

  // 5) 音高：贴到调式音（加上当时那个和弦的音，比如 G 和弦里的 B 还原），和弦音优先
  pts.forEach((p) => {
    const chordPcs = o.chordAt ? o.chordAt(p.q) || [] : [];
    const r = Math.round(p.m);
    let best = r, bestCost = 99;
    for (let c = r - 2; c <= r + 2; c++) {
      const pc = ((c % 12) + 12) % 12;
      const inChord = chordPcs.includes(pc), inScale = !scale || scale.includes(pc);
      if (!inChord && !inScale) continue;
      const cost = Math.abs(c - p.m) - (inChord ? 0.12 : 0);
      if (cost < bestCost) { bestCost = cost; best = c; }
    }
    p.snap = best;
    p.cents = Math.round((p.m - best) * 100);
  });

  // 6) 八度：整句一起挪，让中位数落进这一轨的音区（只移整八度，旋律形状不变）
  const sorted = pts.map((p) => p.snap).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let shift = Math.round((center - median) / 12) * 12;
  const maxN = sorted[sorted.length - 1] + shift, minN = sorted[0] + shift;
  if (maxN > hi + 3) shift -= 12;
  else if (minN < lo - 3) shift += 12;

  // 7) 放进循环
  const notes = pts.map((p, i) => {
    const midi = p.snap + shift;
    const step = transport ? ((p.q % Ls) + Ls) % Ls : p.q;
    const prev = pts[i - 1];
    const legato = prev && Math.abs(prev.q + prev.d - p.q) < 0.01;
    const glide = legato && Math.abs(prev.snap - p.snap) <= 7 ? prev.snap + shift : null;
    const vel = p.d >= 4 ? 0.95 : p.d < 1 ? 0.7 : 0.85;
    return {
      step, len: p.d * 0.98, midi, vel, glide,
      meta: { name: noteName(midi), hz: +midiToHz(midi).toFixed(1), heard: p.heard, heardHz: +p.hz.toFixed(1), cents: p.cents, beat: beatLabel(p.d), ms: Math.round(p.dur * 1000), syl: p.syl },
    };
  });
  const rows = notes.map((n) => ({ note: n.meta.name, hz: n.meta.hz, beat: n.meta.beat, step: n.step, heard: `${n.meta.heard} ${n.meta.heardHz}Hz`, cents: n.meta.cents }));
  return { notes, loopBars: L, shift, rows, align: transport ? "transport" : "first-note" };
}

// ---------- 多次记谱取共识 ----------
// 同一段哼唱让模型记 3 次（并行），选「跟另外几次最像」的那一次。
// 背景里有音乐时，模型偶尔会抓到伴奏的和弦音；坏的几次通常各坏各的，好的几次彼此相像。
function similarity(a, b) {
  const K = Math.min(8, Math.max(a.length, b.length));
  if (!K) return 0;
  let s = 0;
  for (let i = 0; i < K; i++) {
    const x = a[i], y = b[i];
    if (!x || !y) continue;
    const d = Math.abs(x.midi - y.midi);
    s += d === 0 ? 1 : d % 12 === 0 ? 0.6 : d <= 2 ? 0.3 : 0;
    s += Math.abs(x.step - y.step) <= 1 ? 0.4 : 0;
  }
  return s / (1.4 * K);
}
export function pickConsensus(results) {
  const ok = results.map((r, i) => ({ r, i })).filter((x) => x.r && x.r.notes && x.r.notes.length);
  if (!ok.length) return { index: -1, scores: [] };
  if (ok.length === 1) return { index: ok[0].i, scores: [1] };
  const scores = results.map((r, i) => (r?.notes?.length ? ok.filter((o) => o.i !== i).reduce((acc, o) => acc + similarity(r.notes, o.r.notes), 0) / (ok.length - 1) : -1));
  let best = ok[0].i;
  for (const o of ok) if (scores[o.i] > scores[best]) best = o.i;
  return { index: best, scores: scores.map((x) => +x.toFixed(2)) };
}

// 几次记谱分成几种「听法」：彼此很像的算一种。人数最多的排第一，其余留着，人可以一键换。
// 「同一种听法」= 第一个音一样，开头 4 个音里最多差 1 个（A3 和 D4 这种混淆就出在开头）
function sameHead(a, b, K = 4) {
  if (!a.length || !b.length || a[0].midi !== b[0].midi) return false;
  const n = Math.min(K, Math.max(a.length, b.length));
  let eq = 0;
  for (let i = 0; i < n; i++) if (a[i] && b[i] && a[i].midi === b[i].midi) eq++;
  return eq >= n - 1;
}
export function groupReadings(results) {
  const idx = results.map((r, i) => i).filter((i) => results[i]?.notes?.length);
  const groups = [];
  for (const i of idx) {
    const g = groups.find((gr) => sameHead(results[gr[0]].notes, results[i].notes));
    if (g) g.push(i); else groups.push([i]);
  }
  return groups.sort((a, b) => b.length - a.length);
}
