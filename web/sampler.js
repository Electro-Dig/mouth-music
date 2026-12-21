// sampler.js — 采样：录进来的声音本身（人声、敲杯子、随便什么）直接进歌里，不经过合成器。
// 听和决定归模型：要哪一段、怎么用、放在哪。这里只做它做不准的事：精确下刀、去底噪、对拍子、修音准、变调不变脸。
// 上半部分是纯计算（Node 也能跑测试），下半部分是存取，和给引擎用的缓冲。

import { chop, denoise, double, machine, noiseOf, parseNotes, spread } from "./voicefx.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const db = (p) => 10 * Math.log10(p + 1e-12), median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const toMidi = (hz) => 69 + 12 * Math.log2(hz / 440), mod = (v, n) => ((v % n) + n) % n;
export const HOP = 0.01; // 分析都按 10 毫秒一帧

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = i; k < i + h; k++) { const xr = re[k + h] * cr - im[k + h] * ci, xi = re[k + h] * ci + im[k + h] * cr; re[k + h] = re[k] - xr; im[k + h] = im[k] - xi; re[k] += xr; im[k] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
}

// ---------- 尺子：这段录音里有几个声音，各自从哪到哪 ----------
// 只看响度和音色的突变，不猜是什么声音（那是模型的事）。返回 [{ t, end, lv }]，秒；lv = 相对最响的 0..1
export function ruler(x, sr) {
  const N = sr > 30000 ? 1024 : 512, hop = Math.round(sr * HOP), T = Math.floor((x.length - N) / hop) + 1, B = 12;
  if (T < 6) return [];
  const win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))), top = Math.min(9000, sr * 0.45), edge = [];
  for (let b = 0; b <= B; b++) edge.push(Math.max(1 + b, Math.round((90 * Math.pow(top / 90, b / B) * N) / sr)));
  const band = Array.from({ length: B }, () => new Float32Array(T)), lev = new Float32Array(T), re = new Float32Array(N), im = new Float32Array(N);
  for (let t = 0; t < T; t++) {
    const o = t * hop; for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let all = 0; for (let b = 0; b < B; b++) { let e = 0; for (let k = edge[b]; k < Math.max(edge[b] + 1, edge[b + 1]); k++) e += re[k] * re[k] + im[k] * im[k]; e /= N * N; band[b][t] = db(e); all += e; }
    lev[t] = db(all);
  }
  const at = (a, p) => { const s = Float32Array.from(a).sort(); return s[Math.min(T - 1, Math.floor(p * T))]; }, floor = at(lev, 0.1), peak = at(lev, 0.995), low = band.map((b) => at(b, 0.1) + 3);
  const on = Math.min(Math.max(floor + 10, peak - 34), peak - 12), off = on - 5;
  // 突变有多大：每个频段比 20 毫秒前涨了多少
  const flux = new Float32Array(T);
  for (let t = 3; t < T; t++) { let s = 0; for (let b = 0; b < B; b++) s += clamp(band[b][t] - Math.max(band[b][t - 2], band[b][t - 3], low[b]), 0, 24); flux[t] = s / B; }
  const isOnset = (t) => { for (let k = -4; k <= 4; k++) if (flux[t + k] > flux[t]) return false; let m = 0, c = 0; for (let k = Math.max(0, t - 20); k <= Math.min(T - 1, t + 20); k++) { m += flux[k]; c++; } return flux[t] > 1.8 + 1.5 * (m / c); };
  const out = [], sec = (t) => (t * hop + N / 2) / sr;
  const push = (a, b) => {
    if (b - a < 3) return;
    let pk = -200; for (let t = a; t < b; t++) pk = Math.max(pk, lev[t]);
    const s = attack(x, sr, sec(a)); out.push({ t: +s.toFixed(3), end: +Math.max(s + 0.03, sec(b)).toFixed(3), lv: +clamp(Math.pow(10, (pk - peak) / 20), 0.02, 1).toFixed(2) });
  };
  for (let t = 0; t < T; t++) {
    if (lev[t] < on) continue;
    let a = t; while (a > 0 && lev[a - 1] > off && lev[a - 1] < lev[a]) a--;
    let b = t; while (b < T && lev[b] > off) b++;
    let s = a;
    for (let k = a + 7; k < b - 5; k++) if (isOnset(k)) { let c = k; for (let j = k - 1; j >= Math.max(s + 5, k - 5); j--) if (lev[j] < lev[c]) c = j; if (c - s >= 7) { push(s, c); s = c; } }
    push(s, b); t = b;
  }
  for (let i = 0; i + 1 < out.length; i++) out[i].end = Math.min(out[i].end, out[i + 1].t);
  return out;
}
// ---------- 拍子：嘴打、手敲的一串，落在哪些格子上 ----------
// 模型听得出哪一下是「咚」哪一下是「次」，可是每一下早晚几十毫秒它听不准。所以这里把一串声音量成格子，给它照着写。
// 返回 { from, to, bpm, per（一拍几格）, cells, live（跟着在放的歌打的）, fit }；不像拍子就返回 null
const spin = (T, p, w) => { let c = 0, s = 0, n = 0; T.forEach((t, i) => { const a = (2 * Math.PI * t) / p; c += w[i] * Math.cos(a); s += w[i] * Math.sin(a); n += w[i]; }); return { R: Math.hypot(c, s) / Math.max(1e-9, n), at: (Math.atan2(s, c) / (2 * Math.PI)) * p }; };
const WEIGHT = { 4: [1, 0.2, 0.62, 0.24], 3: [1, 0.25, 0.42] };
function gridOf(S, pos) {
  const T = S.map((x) => x.t), w = S.map((x) => Math.min(1, 0.35 + x.lv)), W = w.reduce((a, b) => a + b, 0); let best = null, plain = null; // plain：不当三连音听，最像的是哪一种
  const lay = (p, per, at, live, extra) => { const raw = T.map((t) => Math.round((t - at) / p)), o = live ? 0 : raw[0], cells = raw.map((c) => c - o), acc = cells.reduce((s, c, i) => s + w[i] * WEIGHT[per][mod(c, per)], 0) / W; return { p, per, at, cells, live, acc, extra }; };
  const offer = (g, R) => { const same = g.cells.length - new Set(g.cells).size, score = R + 0.2 * g.acc + g.extra - 0.5 * (same / g.cells.length); if (!best || score > best.score) best = { ...g, R, score }; if (g.per === 4 && (!plain || score > plain.score)) plain = { ...g, R, score }; };
  if (pos) for (const per of [4, 3]) { // 跟着歌打：格子就是歌的格子。声音从喇叭出来再传回话筒，整体会晚一点点，先扣掉
    const p = (pos.comp.sps * 4) / per, U = T.map((t) => t + pos.rel * pos.comp.sps), c = spin(U, p, w); let off = c.at; if (off < -0.3 * p) off += p;
    offer(lay(p, per, off - pos.rel * pos.comp.sps, true, (per === 3 ? -0.06 : 0) + 0.1), c.R);
  }
  for (const per of [4, 3]) for (let bpm = 58; bpm <= 168; bpm *= 1.004) { const p = 60 / bpm / per, c = spin(T, p, w); if (c.R > 0.6) offer(lay(p, per, c.at, false, -0.11 * Math.abs(Math.log2(bpm / 104)) - (per === 3 ? 0.05 : 0)), c.R); }
  if (best?.per === 3 && !best.live && plain && plain.R > 0.7) best.plain = plain; // 三连音和十六分常常分不清，两种都写给模型看
  return best;
}
export function pulses(sounds, pos = null) {
  const L = (sounds || []).filter((s) => s.lv >= 0.1); if (L.length < 4) return [];
  const S = [], E = []; L.forEach((s, i) => { const gap = i ? s.t - L[i - 1].end : 9; if (gap > 0.2) S.push([i, gap]); if (i === L.length - 1 || L[i + 1].t - s.end > 0.28) E.push(i); });
  // 前面在说话、后面又说两句，都不是拍子。从每个停顿往后，找最长又最齐的一段；声音太少的时候，随便几下也能凑出一个速度，不算
  const all = []; for (const [a, gap] of S.slice(-14)) { let best = null; for (const b of E.slice(-10)) { if (b - a < 3) continue; const g = gridOf(L.slice(a, b + 1), pos); if (!g) continue; const n = b - a + 1, v = n * (g.R - 0.62); if (n * g.R * g.R > (g.live ? 3 : 5.2) && v > 0 && (!best || v > best.v)) best = { ...g, a, b, v, gap }; } if (best) all.push(best); }
  const top = all.reduce((m, g) => (!m || g.v > m.v ? g : m), null); if (!top) return [];
  // 最像的那段；再加上「停了一下才开始」、而且明显更齐的那段（前面多半是在说话）。到底哪段是拍子，听得懂话的模型来定
  const keep = [top, ...all.filter((g) => g !== top && g.a > top.a && g.gap > 0.4 && g.R > top.R + 0.03 && g.b === top.b).slice(0, 1)];
  return keep.flatMap((g) => (g.plain ? [{ ...g, ...g.plain, twin: true }, g] : [g])).map((g) => {
    if (!g.live && g.per === 4 && g.p > 60 / 72 / 4) g = { ...g, p: g.p / 2, cells: g.cells.map((c) => c * 2) }; // 61 拍的十六分就是 122 拍的八分：写成平常的速度
    const last = Math.max(...g.cells), bar = (g.live ? pos.comp.barSteps / 4 : 4) * g.per, loop = g.live ? pos.comp.loopBars * bar : 0;
    return { from: L[g.a].t, to: L[g.b].end, bpm: 60 / g.p / g.per, per: g.per, bar, live: g.live, cells: g.live ? g.cells.map((c) => mod(c, loop)) : g.cells, bars: g.live ? pos.comp.loopBars : Math.ceil((last + 1) / bar), at: L.slice(g.a, g.b + 1).map((s) => s.t), soft: L.slice(g.a, g.b + 1).map((s) => s.lv < 0.35), fit: g.R, twin: !!g.twin, three: !!g.plain };
  });
}
// 写给模型看的尺子
export function rulerLine(sounds, pos = null) {
  const L = (sounds || []).slice(0, 90); if (!L.length) return "";
  const spot = (t) => { const c = pos.comp, loop = c.loopBars * c.barSteps, s = mod(pos.rel + t / c.sps, loop); return ` @${Math.floor(s / c.barSteps) + 1}|${((s % c.barSteps) / 4 + 1).toFixed(2)}`; };
  const G = pulses(L, pos).map((g) => {
    const rows = new Map(); g.cells.forEach((c, i) => { const b = Math.floor(c / g.bar); if (!rows.has(b)) rows.set(b, Array(g.bar).fill(".")); rows.get(b)[c % g.bar] = g.soft[i] ? "o" : "x"; });
    const text = [...rows].sort((a, b) => a[0] - b[0]).map(([b, r]) => `bar ${b + 1} [${Array.from({ length: g.bar / g.per }, (_, k) => r.slice(k * g.per, k * g.per + g.per).join(" ")).join(" | ")}]`).join("  ");
    return `Grid: from ${g.from.toFixed(2)} on, ${g.cells.length} sounds in a steady rhythm,${g.twin ? " read straight," : g.three ? " the same sounds read in threes," : ""} ${g.live ? "in time with the running loop" : `${Math.round(g.bpm)} bpm, the first one put on beat 1`}: ${text}`;
  });
  return [L.map((s) => `${s.t.toFixed(2)}-${s.end.toFixed(2)}${pos ? spot(s.t) : ""}${s.lv < 0.25 ? " soft" : ""}`).join("; "), ...G].join("\n");
}
// 起音精确到毫秒：往前后找一点，看包络从哪一刻开始真的起来
function attack(x, sr, t) {
  const w = Math.max(1, Math.round(sr * 0.001)), a = Math.max(0, Math.round((t - 0.03) * sr)), n = Math.floor((0.075 * sr) / w), e = [];
  for (let i = 0; i < n; i++) { let m = 0; for (let k = 0; k < w; k++) m = Math.max(m, Math.abs(x[a + i * w + k] || 0)); e.push(m); }
  const top = Math.max(...e), base = Math.min(...e.slice(0, 12)), th = base + (top - base) * 0.22;
  let i = e.findIndex((v) => v > th); if (i < 0) return Math.max(0, t);
  return Math.max(0, (a + Math.max(0, i - 3) * w) / sr);
}

// ---------- 音高曲线（YIN） ----------
// 每 10 毫秒一个 Hz，0 = 没有音高（气声、敲击、停顿）
export function pitchTrack(raw, sr, { lo = 80, hi = 1000 } = {}) {
  const x = Float32Array.from(raw); highpass(x, sr, 130); highpass(x, sr, 130); // 漏进来的贝斯先滤掉，不然音高会跟着贝斯走
  const D = Math.max(1, Math.round(sr / 12000)), r = sr / D, n = Math.floor(x.length / D), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < D; k++) s += x[i * D + k]; y[i] = s / D; }
  const W = Math.round(r * 0.036), t0 = Math.floor(r / hi), t1 = Math.ceil(r / lo), hop = r * HOP, F = Math.max(0, Math.floor((n - W - t1 - 2) / hop) + 1), f0 = new Float32Array(Math.ceil(x.length / sr / HOP) + 1), d = new Float32Array(t1 + 2);
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(y[i]));
  for (let f = 0; f < F; f++) {
    const o = Math.round(f * hop); let e = 0; for (let j = 0; j < W; j++) e += y[o + j] * y[o + j];
    if (Math.sqrt(e / W) < peak * 0.012) continue;
    let run = 0, best = -1;
    d[0] = 1;
    for (let tau = 1; tau <= t1 + 1; tau++) { let s = 0; for (let j = 0; j < W; j++) { const q = y[o + j] - y[o + j + tau]; s += q * q; } run += s; d[tau] = run > 0 ? (s * tau) / run : 1; }
    for (let tau = t0; tau <= t1; tau++) if (d[tau] < 0.15) { while (tau < t1 && d[tau + 1] < d[tau]) tau++; best = tau; break; }
    if (best < 0) { let m = t0; for (let tau = t0; tau <= t1; tau++) if (d[tau] < d[m]) m = tau; if (d[m] < 0.28) best = m; }
    if (best < 2) continue;
    const a = d[best - 1], b = d[best], c = d[best + 1], q = a - 2 * b + c, tau = best + (q > 1e-9 ? clamp((0.5 * (a - c)) / q, -0.5, 0.5) : 0), i = Math.round((f * HOP + W / 2 / r) / HOP);
    if (i < f0.length) f0[i] = r / tau;
  }
  // 中值滤一遍；落单的一两帧不算；突然跳一个八度又跳回来的拉平
  const g = Float32Array.from(f0);
  for (let i = 0; i < f0.length; i++) { const v = []; for (let k = -3; k <= 3; k++) if (f0[i + k] > 0) v.push(f0[i + k]); if (!f0[i] && v.length < 5) g[i] = 0; else g[i] = v.length >= 3 ? median(v) : 0; }
  return g;
}
// 音高稳住一段就算一个音：[{ t, end, midi, lv }]
export function steadyNotes(f0, sounds) {
  const out = [];
  for (const s of sounds) {
    const a = Math.max(0, Math.round(s.t / HOP)), b = Math.min(f0.length, Math.round(s.end / HOP)), m = []; for (let i = a; i < b; i++) m.push(f0[i] > 0 ? toMidi(f0[i]) : null);
    const mean = (i, j) => { const v = m.slice(Math.max(0, i), Math.max(0, j)).filter((q) => q !== null); return v.length >= 2 ? v.reduce((p, q) => p + q, 0) / v.length : null; };
    const jump = m.map((_, i) => { const p = mean(i - 6, i), q = mean(i, i + 6); return p === null || q === null ? 0 : Math.abs(p - q); }), cuts = [0];
    for (let i = 5; i < m.length - 5; i++) if (jump[i] > 0.8 && jump.slice(Math.max(0, i - 6), i + 7).every((v) => v <= jump[i]) && i - cuts[cuts.length - 1] >= 7) cuts.push(i);
    cuts.push(m.length);
    const got = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const v = m.slice(cuts[k], cuts[k + 1]).filter((q) => q !== null); if (v.length < 5) continue;
      const mid = median(v.slice(Math.floor(v.length * 0.2))), p = got[got.length - 1];
      if (p && Math.abs(p.midi - mid) < 0.45) { p.end = (a + cuts[k + 1]) * HOP; continue; }
      got.push({ t: (a + cuts[k]) * HOP, end: (a + cuts[k + 1]) * HOP, midi: +mid.toFixed(2), lv: s.lv });
    }
    if (got[0]) got[0].t = s.t;
    out.push(...got.map((n) => ({ ...n, t: +n.t.toFixed(3), end: +n.end.toFixed(3) })));
  }
  return out;
}
// 敲的东西也有音高（杯子、铁盒）：看最响那一小段里最突出的一个频率
function ringPitch(x, sr, s) {
  const N = 8192, a = Math.round((s.t + 0.008) * sr), re = new Float32Array(N), im = new Float32Array(N), L = Math.min(N, Math.round((s.end - s.t) * sr), x.length - a);
  if (L < 512) return null;
  for (let i = 0; i < L; i++) re[i] = x[a + i] * (0.5 + 0.5 * Math.cos((Math.PI * i) / L));
  fft(re, im);
  const p = [], k0 = Math.round((90 * N) / sr), k1 = Math.round((Math.min(5000, sr * 0.45) * N) / sr); let k = k0, all = 0;
  for (let i = k0; i < k1; i++) { p[i] = re[i] * re[i] + im[i] * im[i]; all += p[i]; if (p[i] > p[k]) k = i; }
  let near = 0; for (let i = k - 3; i <= k + 3; i++) near += p[i] || 0;
  if (near / all < 0.14) return null; // 没有突出的音：沙沙声、拍手
  const l = Math.log(p[k - 1] || 1e-12), c = Math.log(p[k]), r = Math.log(p[k + 1] || 1e-12);
  return +toMidi(((k + (0.5 * (l - r)) / (l - 2 * c + r)) * sr) / N).toFixed(2);
}

// ---------- 剪下来 ----------
// 模型给的起止差个两三成秒很正常：贴到最近的一个声音的头和尾
export function snapRange(sounds, from, to) {
  if (!sounds.length) return [from, to];
  const near = (v, get, max) => { let b = null; for (const s of sounds) { const d = Math.abs(get(s) - v); if (d <= max && (!b || d < b.d)) b = { d, v: get(s) }; } return b?.v ?? v; };
  const a = near(from, (s) => s.t, 0.4), b = near(to, (s) => s.end, 0.5);
  return b - a > 0.03 ? [a, b] : [from, to];
}
export function cut(x, sr, from, to, all = ruler(x, sr), mic = true) {
  const [a, b] = snapRange(all, clamp(from, 0, x.length / sr), clamp(to, 0, x.length / sr)), pre = Math.min(0.02, a), i0 = Math.round((a - pre) * sr), i1 = Math.min(x.length, Math.round((b + 0.18) * sr)), t0 = i0 / sr, pcm = mic ? denoise(x.slice(i0, i1), 0.55, noiseOf(x)) : x.slice(i0, i1); // 话筒录的都带一层底噪；放进来的文件不动
  let sounds = all.filter((s) => s.t >= a - 0.02 && s.t < b - 0.02).map((s) => ({ t: +(s.t - t0).toFixed(3), end: +(Math.min(s.end, b) - t0).toFixed(3), lv: s.lv }));
  if (!sounds.length) sounds = [{ t: +pre.toFixed(3), end: +(b - t0).toFixed(3), lv: 1 }];
  highpass(pcm, sr, 75);
  const f0 = pitchTrack(pcm, sr), notes = steadyNotes(f0, sounds), sung = notes.reduce((q, n) => q + n.end - n.t, 0) / Math.max(0.05, sounds.reduce((q, s) => q + s.end - s.t, 0));
  gate(pcm, sr, sounds);
  if (sung > 0.3) level(pcm, sr, sounds);
  let pk = 1e-4; for (let i = 0; i < pcm.length; i++) pk = Math.max(pk, Math.abs(pcm[i])); for (let i = 0; i < pcm.length; i++) pcm[i] *= 0.9 / pk;
  // 当乐器弹的时候用哪一个声音：唱的挑最稳最长的一个音，敲的挑最响的一下
  const n = [...notes].sort((p, q) => (q.end - q.t) * (0.4 + q.lv) - (p.end - p.t) * (0.4 + p.lv))[0], h = [...sounds].sort((p, q) => q.lv - p.lv)[0], held = n && n.end - n.t >= 0.09 && sung > 0.3;
  const key = held ? { t: n.t, end: n.end, root: n.midi, held: true } : { t: h.t, end: h.end, root: ringPitch(pcm, sr, h) ?? 60, held: false };
  return { sr, pcm, secs: +(pcm.length / sr).toFixed(3), at: t0, sounds, notes: sung > 0.3 ? notes : [], key, f0 };
}
function highpass(x, sr, hz) {
  const w = (2 * Math.PI * hz) / sr, c = Math.cos(w), al = Math.sin(w) / 1.414, a0 = 1 + al, b0 = (1 + c) / 2 / a0, b1 = -(1 + c) / a0, a1 = (-2 * c) / a0, a2 = (1 - al) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = x[i], y = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; }
}
// 声音和声音之间全关掉：漏进来的伴奏和底噪不跟着进歌
function gate(x, sr, sounds) {
  const g = new Float32Array(x.length), up = Math.round(sr * 0.006), dn = Math.round(sr * 0.09);
  for (const s of sounds) { const a = Math.round(s.t * sr), b = Math.round(s.end * sr); for (let i = Math.max(0, a - up); i < Math.min(x.length, b + dn); i++) g[i] = Math.max(g[i], i < a ? (i - a + up) / up : i <= b ? 1 : Math.pow(1 - (i - b) / dn, 2)); }
  for (let i = 0; i < x.length; i++) x[i] *= g[i];
}
// 忽大忽小的往中间收一点（收三成多），不然响的字冲出来、轻的字听不见
function level(x, sr, sounds) {
  const h = Math.round(sr * 0.02), n = Math.ceil(x.length / h), e = new Float32Array(n), g = new Float32Array(n);
  for (let k = 0; k < n; k++) { let s = 0; const a = k * h, b = Math.min(x.length, a + h); for (let i = a; i < b; i++) s += x[i] * x[i]; e[k] = Math.sqrt(s / Math.max(1, b - a)); }
  const act = [...e].filter((v) => v > 1e-4).sort((a, b) => a - b), ref = act[Math.floor(act.length * 0.75)] || 0.1; let v = ref;
  for (let k = 0; k < n; k++) { const p = Math.max(e[k], e[k - 1] || 0, e[k + 1] || 0); v += (p - v) * (p > v ? 0.6 : 0.18); g[k] = Math.pow(ref / Math.max(v, ref * 0.12), 0.38); }
  for (let i = 0; i < x.length; i++) { const q = i / h - 0.5, k = Math.floor(q), f = q - k; x[i] *= (g[clamp(k, 0, n - 1)] || 1) * (1 - f) + (g[clamp(k + 1, 0, n - 1)] || 1) * f; }
}

// ---------- 对拍子 ----------
// 一整句放进歌里：几秒 → 第几格。sample.at / sps = 录音开头那一刻歌正走到第几格、当时一格几秒（歌没在放就没有）
// 返回 { start 从循环第几格开始, bars 几小节一圈, map [[录音里的秒, 从 start 算起第几格]…], stepOf(秒) }
const snapTo = (s) => { const e = Math.round(s / 2) * 2; return Math.abs(s - e) <= 0.42 ? e : Math.round(s); };
export function layPhrase(s, { sps, barSteps = 16, loopBars = 0 }) {
  const on = s.sounds?.length ? s.sounds : [{ t: 0, end: s.secs, lv: 1 }], live = s.at != null && s.sps > 0, tight = clamp(s.tight ?? 0.5, 0, 1), w = on.map((x, i) => x.lv * (i && x.t - on[i - 1].end < 0.05 ? 0.7 : 1.2));
  // 歌没在放的时候唱的：人自己有个速度，在现在的速度附近找最合拍的那个比例
  let unit = live ? s.sps : sps;
  const fit = (u, off) => { let v = 0, a = 0; on.forEach((x, i) => { const p = (x.t - on[0].t) / u - off, d2 = p - Math.round(p / 2) * 2, d4 = p - Math.round(p / 4) * 4; v += w[i] * (Math.exp(-((d2 / 0.4) ** 2)) + 0.5 * Math.exp(-((d4 / 0.5) ** 2)) + 0.25 * Math.exp(-(((p - Math.round(p)) / 0.25) ** 2))); a += w[i]; }); return v / a; };
  if (!live && on.length > 2) { let b = -9; for (let r = 0.78; r <= 1.28; r += 0.01) { const v = fit(sps * r, 0) - 2.2 * Math.abs(Math.log(r)); if (v > b) { b = v; unit = sps * r; } } }
  // 整句早了或晚了一点（麦克风有延迟、人会抢拍拖拍）：整句挪回来，最多一格多
  const lead = live ? s.at + on[0].t / unit : 0, late = live ? 0.05 / unit : 0; let off = 0, best = -9;
  for (let d = -1.2; d <= 1.6; d += 0.05) { let v = 0, a = 0; on.forEach((x, i) => { const p = lead + (x.t - on[0].t) / unit - d, q = p - Math.round(p / 2) * 2, k = p - Math.round(p / 4) * 4; v += w[i] * (Math.exp(-((q / 0.4) ** 2)) + 0.4 * Math.exp(-((k / 0.5) ** 2))); a += w[i]; }); v = v / a - 0.22 * ((d - late) / 0.7) ** 2; if (v > best) { best = v; off = d; } }
  if (!live) off = 0;
  const pos = on.map((x) => lead + (x.t - on[0].t) / unit - off), dst = [];
  pos.forEach((p, i) => { let q = p + tight * (snapTo(p) - p); if (i) { const gap = p - pos[i - 1]; q = clamp(q, dst[i - 1] + gap * 0.6, dst[i - 1] + gap * 1.6 + 0.01); } dst.push(q); });
  const last = on[on.length - 1], end = dst[dst.length - 1] + (last.end - last.t) / unit, span = end - dst[0];
  // 几小节一圈：跟着歌唱的，转一圈和弦回来才再唱一遍；清唱的，能装下就行
  let bars = s.every ? Math.round(clamp(s.every, 1, 16)) : 0;
  if (!bars) { const need = (span - 1.5) / barSteps, L = loopBars || 0; bars = live && L ? L * Math.max(1, Math.ceil(need / L - 1e-6)) : [1, 2, 4, 8, 16].find((b) => b >= need && (!L || L % b === 0 || b % L === 0)) || Math.max(1, Math.ceil(need)); bars = Math.min(bars, 32); }
  const Ls = bars * barSteps, start = mod(dst[0], Ls), map = [[0, (0 - on[0].t) / unit], ...on.map((x, i) => [x.t, dst[i] - dst[0]]), [Math.max(s.secs, last.end + 0.01), dst[dst.length - 1] - dst[0] + (Math.max(s.secs, last.end + 0.01) - last.t) / unit]];
  const stepOf = (t) => along(map, t, 0, 1);
  return { start: Math.abs(start - Ls) < 0.01 ? 0 : start, bars, len: Ls, map, stepOf, span };
}
// 折线上取值；a → b 两列随便哪个当自变量
function along(map, v, a, b) { let i = 0; while (i < map.length - 2 && v > map[i + 1][a]) i++; const p = map[i], q = map[i + 1], d = q[a] - p[a]; return p[b] + (d > 1e-9 ? ((v - p[a]) / d) * (q[b] - p[b]) : 0); }

// ---------- 修音准 ----------
// 每个音往最近的调内音（或当时的和弦音）上靠。tune 0 = 照唱，1 = 完全贴住。没听着歌唱的，先把整句挪到最合这个调的地方
export function tunePlan(s, lay, { scale = null, chordAt = null, turn = 0 } = {}) {
  const tune = clamp(s.tune ?? 0, 0, 1), notes = s.notes || [], n = notes.length;
  if (!n || !scale?.length) return { shifts: notes.map(() => 0), targets: notes.map((x) => Math.round(x.midi)), off: 0 };
  // 这个音唱的时候，底下是哪几个和弦（一句会在歌里转好几圈，每圈碰上的和弦不一样）
  const strict = s.fit === "chord", turns = lay && chordAt ? (strict ? 1 : 4) : 0, under = notes.map((x) => { const set = new Map(); for (let r = strict ? turn : 0, e = r + turns; r < e; r++) { const p = chordAt(lay.start + lay.stepOf((x.t + x.end) / 2) + r * (lay.len || 16)); if (p.length) set.set(p.join(), p); } return [...set.values()]; });
  const HOME = [0, 0.5, 0.14, 0.05, 0.05, 0.14, 0.4, 0.02, 0.3, 0.14, 0.2, 0.4];
  const rub = (i, m) => { const pc = mod(m, 12); const v = (scale.includes(pc) ? 0 : 0.25) + HOME[mod(pc - scale[0], 12)] * (under[i].length ? 0.7 : 1); if (!under[i].length) return v; let c = 0; for (const p of under[i]) c += p.includes(pc) ? 0 : p.some((q) => mod(pc - q, 12) === 1) ? 0.5 : mod(pc - p[0], 12) === 11 ? 0.35 : 0.14; return v + 0.6 * (c / under[i].length); };
  const memo = notes.map(() => new Map()), rubs = (i, m) => { if (!memo[i].has(m)) memo[i].set(m, rub(i, m)); return memo[i].get(m); }, len = notes.map((x) => Math.max(0.05, x.end - x.t) * (0.4 + x.lv)), all = len.reduce((p, q) => p + q, 0);
  // fit = chord 的：每个音只能落在当时的和弦里
  // 整句先挪 g，再给每个音挑一个落脚的：离唱的近、跟和弦不打架、前后的起伏别丢
  // 分量偏向和弦：挪一两个半音听不出是修过的，跟和弦打架一耳朵就听出来
  const solve = (g) => {
    let prev = null; const back = [];
    for (let i = 0; i < n; i++) {
      const m = notes[i].midi + g, now = []; for (let k = Math.round(m) - (strict ? 3 : 2); k <= Math.round(m) + (strict ? 3 : 2); k++) { const pc = mod(k, 12); if (strict && under[i].length ? !under[i][0].includes(pc) : !scale.includes(pc) && !under[i].some((p) => p.includes(pc))) continue; const r = rubs(i, k); const own = len[i] * (0.6 * (k - m) ** 2 + 1.3 * r); let best = prev ? 1e9 : 0, from = -1; prev?.forEach((p, j) => { const v = p.v + 0.22 * Math.min(len[i], len[i - 1]) * (k - p.k - (notes[i].midi - notes[i - 1].midi)) ** 2; if (v < best) { best = v; from = j; } }); now.push({ k, v: best + own, from }); }
      if (!now.length) now.push({ k: Math.round(m), v: (prev ? Math.min(...prev.map((p) => p.v)) : 0) + len[i], from: prev ? 0 : -1 });
      back.push(now); prev = now;
    }
    let j = prev.reduce((q, p, i) => (p.v < prev[q].v ? i : q), 0); const cost = prev[j].v / all, targets = []; for (let i = n - 1; i >= 0; i--) { targets[i] = back[i][j].k; j = back[i][j].from; }
    return { cost, targets };
  };
  const live = s.at != null, R = live ? 0.6 : strict ? 2.6 : 5.9; let best = null; // 跟着歌唱的，本来就在调上，只差一点点；清唱的可以整句挪远一些，但能不挪就不挪
  for (let g = -R; g <= R + 0.001; g += 0.1) { const r = solve(g), v = r.cost + (strict ? 0.2 : 0.03) * Math.abs(g) + (Math.abs(g) > 1.25 ? 0.1 : 0); if (!best || v < best.v) best = { ...r, g, v }; }
  // 整句对准标准音高这一步总要做满，不然跟任何乐器都不合；一个一个音修多少才听 tune 的
  return { chords: strict ? under.map((u) => u[0]) : null, shifts: notes.map((x, i) => best.g + tune * (best.targets[i] - x.midi - best.g)), targets: best.targets, off: best.g };
}

// ---------- 变速、变调、变嗓子（TD-PSOLA） ----------
// 顺着声带的每一次振动切成小片，重新排开：片距决定音高，片子本身的伸缩决定嗓子大小，走多快决定长短，三样互不牵连
function marksOf(x, sr, f0) {
  const out = [], n = x.length, gap = Math.round(sr * 0.008), P = (i) => { const f = f0[clamp(Math.round(i / sr / HOP), 0, f0.length - 1)]; return f > 0 ? sr / f : 0; };
  const lp = new Float32Array(n); { const k = 1 - Math.exp((-2 * Math.PI * 900) / sr); let a = 0, b = 0; for (let i = 0; i < n; i++) { a += (x[i] - a) * k; b += (a - b) * k; lp[i] = b; } }
  let i = 0;
  while (i < n) {
    const p = P(i);
    if (!p) { out.push({ i, p: gap, v: false }); i += gap; continue; }
    // 一段有音高的：先找第一个周期里的峰，再一个周期一个周期往后对
    let e = i; while (e < n && P(e)) e += Math.round(p / 2) || 1;
    let pk = i, sgn = 1, m = 0; for (let k = i; k < Math.min(n, i + p); k++) if (Math.abs(lp[k]) > m) { m = Math.abs(lp[k]); pk = k; sgn = Math.sign(lp[k]) || 1; }
    let c = pk; out.push({ i: c, p, v: true });
    for (;;) {
      const q = P(c) || p, a = Math.round(c + q * 0.8), b = Math.round(c + q * 1.2); if (b >= e || b >= n) break;
      let t = a, v = -1e9; const h = Math.round(q * 0.35);
      for (let k = a; k <= b; k++) { let s = 0; for (let j = -h; j <= h; j += 3) s += (lp[c + j] || 0) * (lp[k + j] || 0); s += Math.max(0, sgn * lp[k]) * m * 0.5; if (s > v) { v = s; t = k; } }
      out.push({ i: t, p: t - c, v: true }); c = t;
    }
    i = Math.max(e, c + 1);
  }
  return out;
}
// len 输出几秒；srcOf(输出的秒) → 取录音的哪一秒；semis(录音的秒) → 升降几个半音；body：-1 大嗓子（巨人）… 1 小嗓子（小孩）
export function psola(x, sr, f0, { len, srcOf, semis = () => 0, body = 0, marks = marksOf(x, sr, f0), seed = 1 }) {
  const N = Math.max(1, Math.round(len * sr)), y = new Float32Array(N), w = new Float32Array(N), B = Math.pow(2, (clamp(body, -1, 1) * 5) / 12);
  let tau = 0, k = 0, rnd = seed;
  const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
  if (!marks.length) return y;
  while (tau < N) {
    const u = srcOf(tau / sr) * sr; while (k + 1 < marks.length && Math.abs(marks[k + 1].i - u) <= Math.abs(marks[k].i - u)) k++; while (k > 0 && Math.abs(marks[k - 1].i - u) < Math.abs(marks[k].i - u)) k--;
    let m = marks[k];
    if (!m.v && k > 1 && k + 2 < marks.length) { const j = marks[k + Math.round(rand() * 2 - 1)]; if (!j.v) m = j; } // 气声、辅音：错开着取，免得反复同一片听出音来
    const r = m.v ? Math.pow(2, clamp(semis(m.i / sr), -24, 24) / 12) : 1, step = m.p / r, b = m.v ? B : 1, half = Math.max(m.p / b, m.v ? step * 0.5 : m.p), a = Math.max(0, Math.ceil(tau - half)), e = Math.min(N - 1, Math.floor(tau + half));
    for (let i = a; i <= e; i++) { const o = i - tau, s = m.i + o * b, j = Math.floor(s), f = s - j; if (j < 0 || j + 1 >= x.length) continue; const g = 0.5 + 0.5 * Math.cos((Math.PI * o) / half); y[i] += g * (x[j] * (1 - f) + x[j + 1] * f); w[i] += g; }
    tau += Math.max(8, step);
  }
  for (let i = 0; i < N; i++) y[i] /= Math.max(w[i], 0.6);
  return y;
}

// ---------- 把一轨的采样算成能放的声音 ----------
const smooth = (list, at) => (t) => { let i = 0; while (i < list.length - 1 && t > list[i + 1][0]) i++; const a = list[i], b = list[i + 1]; if (!a) return 0; if (!b || t <= a[0]) return a[1]; const f = clamp((t - (b[0] - at)) / at, 0, 1); return a[1] + (b[1] - a[1]) * f * f * (3 - 2 * f); };
const wash = (c, s) => { const a = clamp(s.clean || 0, 0, 1); if (a < 0.03) return c.pcm; const k = a.toFixed(2); c.washed ||= new Map(); if (!c.washed.has(k)) c.washed.set(k, denoise(c.pcm, a)); return c.washed.get(k); }; // 再洗一遍底噪
const dressed = (s) => s.vocoder?.mix > 0.02 || s.ring || s.crush > 0.02 || s.gate;
// 机器人声、金属、破碎、原地切：都在音高和节奏弄好以后再做。srcOf(输出的秒) → 录音的秒；pcsAt(输出的秒) → 这会儿的和弦；stepAt(输出的秒) → 走到第几格
function dress(ch, c, s, { srcOf, plan, pcsAt, stepAt, midi, scale }) {
  if (!dressed(s)) return ch;
  const fixed = parseNotes(s.vocoder?.notes), base = clamp(s.pitch || 0, -24, 24), sung = (t) => { const u = srcOf(t); let i = -1; s.notes?.forEach((n, k) => { if (n.t <= u + 0.03) i = k; }); return i < 0 ? 45 + mod((scale?.[0] ?? 9) - 9, 12) : Math.round(plan.targets[i] + base); };
  const notesAt = midi != null ? () => double(midi) : fixed.length ? () => fixed : s.vocoder?.notes === "chord" ? (t) => { const p = pcsAt?.(t); return spread(p?.length ? p : scale ? [scale[0], scale[2], scale[4]] : null); } : (t) => double(sung(t));
  let out = machine(ch, c.sr, s, { notesAt, voiced: (t) => c.f0[Math.round(srcOf(t) / HOP)] > 0 });
  if (s.gate) out = chop(out, c.sr, s.gate, stepAt);
  return out;
}
function mixVoices(parts) { // [{ y, pan, gain, late }] → 左右两轨
  const n = Math.max(...parts.map((p) => p.y.length + p.late)), L = new Float32Array(n), R = new Float32Array(n);
  for (const p of parts) { const a = ((p.pan + 1) * Math.PI) / 4, gl = Math.cos(a) * 1.414 * p.gain, gr = Math.sin(a) * 1.414 * p.gain; for (let i = 0; i < p.y.length; i++) { L[i + p.late] += p.y[i] * gl; R[i + p.late] += p.y[i] * gr; } }
  return [L, R];
}
// 整句：按 lay 的时间走，按 plan 的音高修，和声一起叠好。返回 [左, 右] 或 [单声道]，从 start 往前 pre 秒开始
export function renderPhrase(c, s, lay, { sps, scale = null, chordAt = null, turn = 0 }) {
  const x = wash(c, s), plan = tunePlan(s, lay, { scale, chordAt, turn }), base = clamp(s.pitch || 0, -24, 24), body = clamp(s.body || 0, -1, 1), map = lay.map.map(([a, b]) => [a, b * sps]), pre = Math.min(0.05, Math.max(0, -map[0][1])), len = map[map.length - 1][1] + pre;
  const srcOf = (t) => clamp(along(map, t - pre, 1, 0), 0, c.secs), stretch = map.slice(1).some((m, i) => { const d = m[0] - map[i][0]; return d > 0.02 && Math.abs((m[1] - map[i][1]) / d - 1) > 0.004; });
  const flat = clamp(((s.tune ?? 0) - 0.7) / 0.3, 0, 1) * 0.85, list = (extra) => s.notes.map((n, i) => { let to = plan.targets[i] + 0; if (extra) { const pcs = plan.chords?.[i] || scale || []; to = plan.targets[i] + extra; if (pcs.length && Math.abs(extra) % 12) { for (let k = 0; k < 4; k++) { if (pcs.includes(mod(to - k, 12))) { to -= k; break; } if (pcs.includes(mod(to + k, 12))) { to += k; break; } } } return [n.t, to - n.midi, n.midi]; } return [n.t, plan.shifts[i], n.midi]; });
  const voice = (extra, seed) => {
    const L = list(extra), move = smooth(L.map((q) => [q[0], q[1]]), 0.04), mid = smooth(L.map((q) => [q[0], q[2]]), 0.03);
    const semis = (t) => { let v = (L.length ? move(t) : extra) + base; if (flat && L.length) { const f = c.f0[Math.round(t / HOP)]; if (f > 0) v += flat * clamp(mid(t) - toMidi(f), -2, 2); } return v; };
    if (!stretch && !body && !extra && !base && !plan.shifts.some((v) => Math.abs(v) > 0.02) && !flat) { const y = new Float32Array(Math.round(len * c.sr)), o = Math.round((srcOf(0)) * c.sr); y.set(x.subarray(o, Math.min(x.length, o + y.length))); return y; } // 什么都不用动：原样放，一点不损失
    return psola(x, c.sr, c.f0, { len, srcOf, semis, body, marks: (c.marks ||= marksOf(c.pcm, c.sr, c.f0)), seed });
  };
  let main = voice(0, 1);
  const more = (s.harmony || []).slice(0, 5).map((h, i) => ({ y: voice(h || 0.08, 7 + i * 13), pan: (i % 2 ? 1 : -1) * (0.35 + 0.15 * i), gain: 0.5, late: Math.round(c.sr * (0.009 + 0.007 * i)) }));
  let out = more.length ? mixVoices([{ y: main, pan: 0, gain: 0.9, late: 0 }, ...more]) : [main];
  if (dressed(s)) out = dress(out, c, s, { srcOf, scale, plan: s.vocoder ? tunePlan({ ...s, tune: 1 }, lay, { scale, chordAt, turn }) : plan, pcsAt: (t) => chordAt?.(turn * (lay.len || 16) + lay.start + (t - pre) / sps), stepAt: (t) => lay.start + (t - pre) / sps });
  if (s.reverse) out = out.map((y) => y.slice().reverse());
  return { ch: out, sr: c.sr, pre: s.reverse ? 0 : pre, secs: out[0].length / c.sr };
}
// 切开的一小片（#3）
export function renderPiece(c, s, k, { scale = null, pcs = null, sps = 0.125 } = {}) {
  const p = (s.sounds || c.sounds)[k]; if (!p) return null;
  const x = wash(c, s), a = Math.max(0, p.t - 0.006), next = c.sounds[k + 1]?.t ?? Infinity, b = Math.min(c.secs, p.end + Math.min(0.09, Math.max(0.012, next - p.end))), len = b - a, base = clamp(s.pitch || 0, -24, 24), body = clamp(s.body || 0, -1, 1);
  const mine = s.notes.map((n, i) => [n, i]).filter(([n]) => n.t >= p.t - 0.03 && n.t < p.end), one = s.fit === "chord" && pcs ? { start: 0, len: 16, stepOf: () => 0 } : null, under = () => pcs, plan = tunePlan({ ...s, at: 0 }, one, { scale, chordAt: under }), L = mine.map(([n, i]) => [n.t, plan.shifts[i]]), move = smooth(L, 0.03);
  let y = base || body || L.some((q) => Math.abs(q[1]) > 0.02) ? (s.notes.length ? psola(x, c.sr, c.f0, { len, srcOf: (t) => a + t, semis: (t) => (L.length ? move(t) : 0) + base, body, marks: (c.marks ||= marksOf(c.pcm, c.sr, c.f0)) }) : resample(x.subarray(Math.round(a * c.sr), Math.round(b * c.sr)), Math.pow(2, base / 12))) : x.slice(Math.round(a * c.sr), Math.round(b * c.sr));
  const ch = dress([y], c, s, { srcOf: (t) => a + t, scale, plan: s.vocoder ? tunePlan({ ...s, at: 0, tune: 1 }, one, { scale, chordAt: under }) : plan, pcsAt: () => pcs, stepAt: (t) => t / sps });
  for (const q of ch) { edges(q, c.sr); if (s.reverse) q.reverse(); }
  return { ch, sr: c.sr, pre: s.reverse ? 0 : 0.006, secs: y.length / c.sr };
}
// 当乐器弹的一个音：唱的声音按目标音高重排，嗓子不变形，要多长有多长；敲的声音直接变速放
export function renderKey(c, s, midi, secs, { sps = 0.125 } = {}) {
  const x = wash(c, s), k = c.key, base = clamp(s.pitch || 0, -24, 24), body = clamp(s.body || 0, -1, 1), a = Math.max(0, k.t - 0.012);
  let y;
  if (k.held) {
    const src = k.end - a - 0.02, hold = clamp(src * 0.3, 0.05, 0.16), len = secs, tail = Math.max(0.03, src * 0.12), body0 = src - hold - tail, want = len - hold - tail;
    // 开头照原样，中间拉长或缩短，结尾照原样
    const map = want > 0.02 && body0 > 0.02 ? [[0, 0], [hold, hold], [len - tail, src - tail], [len, src]] : [[0, 0], [len, Math.min(src, len)]];
    const mid = k.root, srcOf = (t) => a + along(map, t, 0, 1), semis = (t) => { const f = c.f0[Math.round(t / HOP)], m = f > 0 ? toMidi(f) : mid; return midi + base - mid + 0.65 * clamp(mid - m, -3, 3); };
    y = psola(x, c.sr, c.f0, { len, srcOf, semis, body, marks: (c.marks ||= marksOf(c.pcm, c.sr, c.f0)) });
  } else y = resample(x.subarray(Math.round(a * c.sr), Math.min(x.length, Math.round((k.end + 0.1) * c.sr))), Math.pow(2, (midi + base - k.root) / 12));
  const ch = dress([y], c, s, { srcOf: () => k.t + 0.05, midi: midi + base, stepAt: (t) => t / sps });
  for (const q of ch) { edges(q, c.sr); if (s.reverse) q.reverse(); }
  return { ch, sr: c.sr, pre: 0, secs: y.length / c.sr };
}
// 一下：敲、拍、一个字
export function renderHit(c, s) {
  const h = s.hit != null && c.sounds[s.hit - 1] ? c.sounds[s.hit - 1] : [...c.sounds].sort((p, q) => q.lv - p.lv)[0], a = Math.max(0, h.t - 0.003), b = Math.min(c.secs, h.end + 0.12), part = wash(c, s).subarray(Math.round(a * c.sr), Math.round(b * c.sr));
  let y = s.pitch || s.body ? resample(part, Math.pow(2, (clamp(s.pitch || 0, -24, 24) + (s.body || 0) * 5) / 12)) : part.slice();
  if (s.ring || s.crush > 0.02) [y] = machine([y], c.sr, { ring: s.ring, crush: s.crush });
  edges(y, c.sr); if (s.reverse) y.reverse();
  return { ch: [y], sr: c.sr, pre: s.reverse ? 0 : 0.003, secs: y.length / c.sr };
}
function resample(x, r) { const n = Math.max(2, Math.floor(x.length / r)), y = new Float32Array(n); for (let i = 0; i < n; i++) { const s = i * r, j = Math.floor(s), f = s - j; y[i] = (x[j] || 0) * (1 - f) + (x[j + 1] || 0) * f; } return y; }
function edges(y, sr) { const a = Math.min(y.length >> 2, Math.round(sr * 0.002)), b = Math.min(y.length >> 2, Math.round(sr * 0.02)); for (let i = 0; i < a; i++) y[i] *= i / a; for (let i = 0; i < b; i++) y[y.length - 1 - i] *= i / b; }

// ---------- 存取 ----------
// 剪下来的录音放在这个架子上，谱里只记编号。也存进浏览器的 IndexedDB，刷新以后「接着上次那首」还在
export const shelf = new Map();
let seq = 0;
export function put(clip, id = `v${Date.now().toString(36)}${(seq++).toString(36)}`) { clip.id = id; shelf.set(id, clip); keep(clip); return id; }
const openDb = () => new Promise((ok, no) => { if (!globalThis.indexedDB) return no(new Error("没有 IndexedDB")); const r = indexedDB.open("disco.samples", 1); r.onupgradeneeded = () => r.result.createObjectStore("clips", { keyPath: "id" }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const GUEST = !!globalThis.document?.documentElement.classList.contains("guest"), KEEP = GUEST ? 300 : 40; // 课堂里的人没有本地服务可存，只存自己浏览器里
async function keep(c) {
  upload(c);
  try {
    const d = await openDb(), t = d.transaction("clips", "readwrite"), st = t.objectStore("clips"), pcm = Int16Array.from(c.pcm, (v) => clamp(v, -1, 1) * 32767);
    st.put({ id: c.id, when: Date.now(), sr: c.sr, secs: c.secs, at: c.at, sounds: c.sounds, notes: c.notes, key: c.key, f0: c.f0, pcm });
    const all = st.getAllKeys(); all.onsuccess = () => all.result.sort().slice(0, -KEEP).forEach((k) => st.delete(k));
    t.oncomplete = () => d.close();
  } catch (e) { console.info("采样没存进浏览器，刷新以后就没了：", e?.message || e); }
}
// 本地服务也留一份：浏览器里只留最近几十段，记录页要能放更早的歌
const pack = (pcm) => { const b = new Uint8Array(Int16Array.from(pcm, (v) => clamp(v, -1, 1) * 32767).buffer); let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const unpackPcm = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return Float32Array.from(new Int16Array(u.buffer), (v) => v / 32767); };
const sent = new Map();
function upload(c) {
  if (typeof location === "undefined" || GUEST) return Promise.resolve();
  if (!sent.has(c.id)) sent.set(c.id, fetch("/api/clip", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: c.id, sr: c.sr, secs: c.secs, at: c.at, sounds: c.sounds, notes: c.notes, key: c.key, f0: c.f0 && Array.from(c.f0, (v) => +(+v).toFixed(2)), pcm: pack(c.pcm) }) }).catch(() => { sent.delete(c.id); /* 没存上就只在浏览器里 */ }));
  return sent.get(c.id);
}
export const sendClip = (id) => (shelf.has(id) ? upload(shelf.get(id)) : Promise.resolve()); // 存歌之前：确认歌里用到的录音本机也有
// 把谱里用到、但架子上没有的录音取回来：先看浏览器，没有再问本地服务。返回还缺哪些
export async function fetchClips(ids) {
  const need = [...new Set(ids)].filter((id) => !shelf.has(id)); if (!need.length) return [];
  try {
    const d = await openDb(), st = d.transaction("clips").objectStore("clips");
    await Promise.all(need.map((id) => new Promise((ok) => { const r = st.get(id); r.onsuccess = () => { const c = r.result; if (c) shelf.set(id, { ...c, pcm: Float32Array.from(c.pcm, (v) => v / 32767) }); ok(); }; r.onerror = ok; })));
    d.close();
  } catch { /* 没有就算了 */ }
  if (!GUEST) await Promise.all(need.filter((id) => !shelf.has(id)).map(async (id) => { try { const r = await fetch(`/api/clip/${id}`); if (r.ok) { const c = await r.json(); shelf.set(id, { ...c, pcm: unpackPcm(c.pcm) }); } } catch { /* 也没有 */ } }));
  return need.filter((id) => !shelf.has(id));
}
export const clipsIn = (score) => (score?.tracks || []).flatMap((t) => [t.sample?.clip, ...(t.drums || []).map((d) => d.sample?.clip)]).filter(Boolean);
// 从一次录音里剪一段放上架。同一次录音、同一段只剪一次（边写边响的时候会问好几遍）
export function clipFrom(take, from, to) {
  take.cuts ||= new Map();
  const [a, b] = snapRange(take.sounds, from, to), k = `${a.toFixed(2)}-${b.toFixed(2)}`;
  if (!take.cuts.has(k)) { const c = cut(take.pcm, take.sr, a, b, take.sounds, take.source === "mic"); put(c); take.cuts.set(k, c.id); }
  return shelf.get(take.cuts.get(k));
}
// 画波形用：这一轨转一圈，从左到右每一小格有多响（0..1）。当乐器弹的还是画音符，返回 null
export function waveOf(t, n = 240) {
  const c = t.sample && !t.drums ? shelf.get(t.sample.clip) : null; if (!c || (!t.lay && !t.pattern.some((q) => q.piece))) return null;
  const w = new Float32Array(n), per = t.lenSteps / n, loud = (a, b) => { let m = 0; for (let i = Math.max(0, Math.round(a * c.sr)); i < Math.min(c.pcm.length, b * c.sr); i += 8) m = Math.max(m, Math.abs(c.pcm[i])); return m; };
  const lay = (from, stepLen, src) => { for (let k = 0; k * per < stepLen; k++) { const i = Math.floor(mod(from + k * per, t.lenSteps) / per); w[i] = Math.max(w[i], loud(src(k * per), src((k + 1) * per))); } };
  if (t.lay) lay(t.lay.start, t.lay.span, (s) => along(t.lay.map, s, 1, 0));
  else t.pattern.forEach((q, i) => { const p = c.sounds[q.piece - 1]; if (!p) return; const sps = t.sample.sps || 0.15, next = t.pattern[i + 1]?.step ?? t.lenSteps, L = Math.min((p.end - p.t) / sps, next - q.step); lay(q.step, L, (s) => p.t + s * sps); });
  const top = Math.max(...w) || 1; return w.map((v) => v / top);
}
export function wavOf(c) {
  const b = new ArrayBuffer(44 + c.pcm.length * 2), v = new DataView(b), put4 = (o, s) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  put4(0, "RIFF"); v.setUint32(4, 36 + c.pcm.length * 2, true); put4(8, "WAVE"); put4(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, c.sr, true); v.setUint32(28, c.sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put4(36, "data"); v.setUint32(40, c.pcm.length * 2, true);
  for (let i = 0; i < c.pcm.length; i++) v.setInt16(44 + i * 2, clamp(c.pcm[i], -1, 1) * 32767, true);
  return b;
}
