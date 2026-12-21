// voicefx.js — 录下来的声音怎么加工。纯计算，浏览器和 Node 都能跑。
//   denoise 降噪：先认出底噪长什么样，再从声音里减掉
//   chop    原地切：谱里写哪一格放行、哪一格关上，声音本身不挪窝
//   vocode  声码器：合成器的音色顶替嗓子，嘴里的字还在（Kraftwerk、Daft Punk 那种）
//   crush   数码破碎：位数和采样率往下砍（老游戏机、坏掉的电话）
//   ring    环形调制：乘上一个固定的频率，金属、外星人
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rmsOf = (y) => { let s = 0; for (let i = 0; i < y.length; i++) s += y[i] * y[i]; return Math.sqrt(s / Math.max(1, y.length)); };

function fft(re, im, tw) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) { const h = len >> 1, st = n / len; for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) { const c = tw.c[k * st], s = tw.s[k * st], a = i + k, b = a + h, xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c; re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; } }
}
const tables = (n) => ({ c: Float32Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n)), s: Float32Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n)) });

// y 人声；notesAt(秒) → 这一刻合成器按着哪几个音（midi）；voiced(秒) → 这一刻是不是有音高（没有就换成噪声，「次」「嘶」才听得清）
export function vocode(y, sr, { notesAt, voiced = () => true, seed = 5 }) {
  const N = sr > 30000 ? 1024 : 512, H = N >> 2, B = 28, len = y.length, tw = tables(N), win = Float32Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
  // 载波：每个音两个略微错开的锯齿波，左右分开摆
  const L = new Float32Array(len + N), R = new Float32Array(len + N), osc = new Map(); let rnd = seed; const noise = () => { rnd = (rnd * 16807) % 2147483647; return (rnd / 2147483647) * 2 - 1; };
  const saw = (p, d) => { let v = 2 * p - 1; if (p < d) { const x = p / d; v -= x + x - x * x - 1; } else if (p > 1 - d) { const x = (p - 1) / d; v -= x * x + x + x + 1; } return v; };
  for (let o = 0; o < len + N; o += H) {
    const t = Math.min(o, len) / sr, ns = notesAt(t), v = voiced(t), nz = v ? 0.05 : 0.9, sg = v ? 1 : 0.25, e = Math.min(len + N, o + H);
    ns.forEach((m, k) => { if (!osc.has(k)) osc.set(k, [noise() * 0.5 + 0.5, noise() * 0.5 + 0.5]); const ph = osc.get(k), f = hz(m), g = sg / Math.sqrt(ns.length); [[0.9958, k % 2 ? 0.35 : 0.65], [1.0042, k % 2 ? 0.65 : 0.35]].forEach(([dt, pan], q) => { const d = (f * dt) / sr; let p = ph[q]; for (let i = o; i < e; i++) { const s = saw(p, d) * g; L[i] += s * (1 - pan); R[i] += s * pan; p += d; if (p >= 1) p -= 1; } ph[q] = p; }); });
    for (let i = o; i < e; i++) { L[i] += noise() * nz * 0.5; R[i] += noise() * nz * 0.5; }
  }
  // 频段：人声每一段有多强，就把载波那一段推到多强
  const mel = (f) => 2595 * Math.log10(1 + f / 700), lo = mel(80), hi = mel(Math.min(11000, sr * 0.46)), half = N >> 1, at = new Int16Array(half + 1), fr = new Float32Array(half + 1);
  for (let k = 0; k <= half; k++) { const x = clamp(((mel((k * sr) / N) - lo) / (hi - lo)) * (B - 1), 0, B - 1.001); at[k] = Math.floor(x); fr[k] = x - at[k]; }
  const outL = new Float32Array(len + N), outR = new Float32Array(len + N), re = new Float32Array(N), im = new Float32Array(N), cr = new Float32Array(N), ci = new Float32Array(N), ev = new Float32Array(B), ec = new Float32Array(B), gn = new Float32Array(B);
  for (let o = -N + H; o < len; o += H) {
    for (let i = 0; i < N; i++) { const j = o + i, w = win[i]; re[i] = j >= 0 && j < len ? y[j] * w : 0; im[i] = 0; cr[i] = j >= 0 ? L[j] * w : 0; ci[i] = j >= 0 ? R[j] * w : 0; }
    fft(re, im, tw); fft(cr, ci, tw); ev.fill(1e-12); ec.fill(1e-9);
    for (let k = 1; k < half; k++) { const a = re[k] * re[k] + im[k] * im[k], q = N - k, b = cr[k] * cr[k] + ci[k] * ci[k] + cr[q] * cr[q] + ci[q] * ci[q], i = at[k], f = fr[k]; ev[i] += a * (1 - f); ev[i + 1] += a * f; ec[i] += b * (1 - f); ec[i + 1] += b * f; }
    for (let b = 0; b < B; b++) { const g = Math.min(60, Math.sqrt(ev[b] / ec[b])); gn[b] += (g - gn[b]) * (g > gn[b] ? 0.95 : 0.6); }
    for (let k = 0; k <= half; k++) { const g = k ? gn[at[k]] * (1 - fr[k]) + gn[at[k] + 1] * fr[k] : 0; cr[k] *= g; ci[k] *= g; if (k && k < half) { cr[N - k] *= g; ci[N - k] *= g; } }
    for (let i = 0; i < N; i++) ci[i] = -ci[i]; fft(cr, ci, tw); // 逆变换
    for (let i = 0; i < N; i++) { const j = o + i; if (j < 0) continue; const w = win[i] / (N * 2); outL[j] += cr[i] * w; outR[j] -= ci[i] * w; }
  }
  const a = outL.subarray(0, len), b = outR.subarray(0, len), g = (rmsOf(y) * 1.414) / Math.max(1e-6, Math.hypot(rmsOf(a), rmsOf(b)));
  return [a.map((v) => v * g), b.map((v) => v * g)];
}
export function crush(y, sr, amt) {
  const a = clamp(amt, 0, 1), top = Math.max(1e-5, y.reduce((m, v) => Math.max(m, Math.abs(v)), 0)), q = Math.pow(2, 9 - 6.5 * a), hold = Math.max(1, (sr / 26000) * Math.pow(2, 3.4 * a)), out = new Float32Array(y.length); let next = 0, v = 0;
  for (let i = 0; i < y.length; i++) { if (i >= next) { v = (Math.round((y[i] / top) * q) / q) * top; next += hold; } out[i] = v; }
  return out;
}
export function ring(y, sr, f) { const w = (2 * Math.PI * clamp(f, 15, 3000)) / sr; return y.map((v, i) => v * Math.sin(w * i) * 1.4); }

// 一次做完：ch = [单声道] 或 [左, 右]。opt = { vocoder: { mix, notes }, ring, crush }
export function machine(ch, sr, opt, { notesAt, voiced } = {}) {
  let out = ch;
  if (opt.vocoder?.mix > 0.02 && notesAt) { const v = vocode(ch.length > 1 ? ch[0].map((x, i) => (x + ch[1][i]) / 2) : ch[0], sr, { notesAt, voiced }), m = clamp(opt.vocoder.mix, 0, 1), d = Math.cos((m * Math.PI) / 2), w = Math.sin((m * Math.PI) / 2); out = [0, 1].map((c) => { const y = ch[Math.min(c, ch.length - 1)]; return v[c].map((x, i) => x * w + y[i] * d); }); }
  if (opt.ring) out = out.map((y) => ring(y, sr, opt.ring));
  if (opt.crush > 0.02) out = out.map((y) => crush(y, sr, opt.crush));
  return out;
}

// ---------- 降噪 ----------
// 底噪的样子：从整段录音里没人出声的地方量（x = 整段，返回每个频点的能量）
const NF = 2048, NH = 512;
const hann = Float32Array.from({ length: NF }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NF));
const smear = (p, r) => p.map((_, k) => { let s = 0, n = 0; for (let j = Math.max(1, k - r); j <= Math.min(p.length - 1, k + r); j++) { s += p[j]; n++; } return s / Math.max(1, n); });
function spectra(x, step = NH) { const tw = tables(NF), out = []; for (let o = 0; o + NF <= x.length; o += step) { const re = new Float32Array(NF), im = new Float32Array(NF); for (let i = 0; i < NF; i++) re[i] = x[o + i] * hann[i]; fft(re, im, tw); const p = new Float32Array(NF / 2 + 1); for (let k = 0; k < p.length; k++) p[k] = re[k] * re[k] + im[k] * im[k]; out.push(p); } return out; }
export function noiseOf(x) {
  const S = spectra(x, 1024).map((p) => ({ p, e: p.reduce((a, v, k) => (k > 6 ? a + v : a), 0) })).filter((s) => s.e > 1e-7).sort((a, b) => a.e - b.e); // 话筒刚开那一下是全静的，不算
  if (S.length < 8) return null;
  const q = S.slice(Math.floor(S.length * 0.03), Math.max(4, Math.ceil(S.length * 0.15))), n = new Float32Array(NF / 2 + 1); for (const s of q) for (let k = 0; k < n.length; k++) n[k] += s.p[k] / q.length;
  return smear(n, 3);
}
// 没有空白的地方可量（以前剪好的录音）：看每个频点最低的时候剩多少，再避开泛音，取谷底
function floorOf(x) {
  const S = spectra(x).filter((p) => p.reduce((a, v) => a + v, 0) > 1e-3); if (S.length < 6) return null;
  const low = new Float32Array(NF / 2 + 1); for (let k = 0; k < low.length; k++) { const c = S.map((p) => p[k]).sort((a, b) => a - b); low[k] = c[Math.floor(c.length * 0.2)]; }
  return smear(low.map((_, k) => { const c = []; for (let j = Math.max(1, k - 9); j <= Math.min(low.length - 1, k + 9); j++) c.push(low[j]); c.sort((a, b) => a - b); return c[Math.floor(c.length * 0.25)] * 1.6; }), 4);
}
// amount 0..1：减得多狠。音乐噪声（一闪一闪的「水声」）靠前后帧一起估来压住
export function denoise(x, amount = 0.6, noise = null) {
  const pn = noise || floorOf(x); if (!pn || amount < 0.02) return x;
  const n = x.length, tw = tables(NF), out = new Float32Array(n + NF), sum = new Float32Array(n + NF), re = new Float32Array(NF), im = new Float32Array(NF), half = NF / 2, over = 1 + 2.2 * amount, low = Math.pow(10, -(8 + 22 * amount) / 20), g0 = new Float32Array(half + 1).fill(low), y0 = new Float32Array(half + 1).fill(1), g = new Float32Array(half + 1);
  for (let o = -NF + NH; o < n; o += NH) {
    for (let i = 0; i < NF; i++) { const j = o + i; re[i] = j >= 0 && j < n ? x[j] * hann[i] : 0; im[i] = 0; }
    fft(re, im, tw);
    for (let k = 0; k <= half; k++) { const post = (re[k] * re[k] + im[k] * im[k]) / (pn[k] * over + 1e-12), prio = 0.93 * g0[k] * g0[k] * y0[k] + 0.07 * Math.max(post - 1, 0) + (post > 12 ? 0.5 * (post - 1) : 0); g[k] = Math.max(low, prio / (1 + prio)); y0[k] = post; g0[k] = g[k]; }
    for (let k = 0; k <= half; k++) { const v = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(half, k + 1)]) / 4; re[k] *= v; im[k] *= v; if (k && k < half) { re[NF - k] *= v; im[NF - k] *= v; } }
    for (let i = 0; i < NF; i++) im[i] = -im[i]; fft(re, im, tw);
    for (let i = 0; i < NF; i++) { const j = o + i; if (j >= 0) { out[j] += (re[i] / NF) * hann[i]; sum[j] += hann[i] * hann[i]; } }
  }
  return out.subarray(0, n).map((v, i) => v / Math.max(0.3, sum[i]));
}

// ---------- 原地切 ----------
// gate = 一格一个字符：X 一直开到下一格，x 开大半格留一条缝，o 轻一点，. 关上。| 和空格不算。stepAt(秒) → 现在走到第几格（从小节头数），per = 一格占谱里的几格
export function chop(ch, sr, gate, stepAt) {
  const cells = [...String(gate)].filter((c) => "Xxo.-".includes(c)); if (!cells.length) return ch;
  const per = 16 / ([4, 6, 8, 12, 16, 24, 32].find((n) => cells.length % n === 0 && cells.length / n <= 8) || 16), n = ch[0].length, k = 1 - Math.exp(-1 / (sr * 0.0022)); let g = 0; const env = new Float32Array(n);
  for (let i = 0; i < n; i++) { const s = stepAt(i / sr) / per + 1e-4, c = Math.floor(s), f = s - c, z = cells[((c % cells.length) + cells.length) % cells.length], want = z === "X" || z === "-" ? 1 : z === "x" ? (f < 0.7 ? 1 : 0) : z === "o" ? (f < 0.55 ? 0.5 : 0) : 0; g += (want - g) * k; env[i] = g; }
  return ch.map((y) => y.map((v, i) => v * env[i]));
}

// ---------- 声码器按哪几个音 ----------
const PCS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const parseNotes = (s) => [...String(s || "").matchAll(/([A-G])([#b]?)(\d)/g)].map((m) => 12 * (+m[3] + 1) + PCS[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0)).filter((m) => m >= 24 && m <= 96).slice(0, 6);
export const spread = (pcs) => (pcs?.length ? [36 + (pcs[0] % 12), ...pcs.slice(0, 5).map((p) => 52 + ((p - 52) % 12 + 12) % 12)] : [45, 57]); // 低处一个根音，上面摊开和弦
export const double = (m) => (m - 12 >= 33 ? [m - 12, m] : [m, m + 12]);
