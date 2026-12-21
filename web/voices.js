// voices.js — 发声。一个通用合成器 + 一个通用打击乐，声音长什么样全看模型给的参数。
// 这里没有「钢琴」「贝斯」「迪斯科鼓组」这类做好的音色。实时播放和离线量响度用的是同一份代码。

export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// 几种波形天生响度差很多，先大致拉平（整轨多响另外离线量，见 engine.js 的 measure）
const WAVE_GAIN = { sine: 1, triangle: 0.95, saw: 0.5, square: 0.45, pulse: 0.5, organ: 0.6, noise: 2.4 };

export function makeKit(ctx) {
  const sr = ctx.sampleRate, noise = ctx.createBuffer(1, Math.floor(sr * 1.7), sr), d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const N = 48, re = new Float32Array(N), im = new Float32Array(N);
  for (let k = 1; k < N; k++) { const a = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * 0.22); re[k] = a * Math.cos(k * Math.PI * 0.22); im[k] = a * Math.sin(k * Math.PI * 0.22); }
  const org = new Float32Array(18); // 拉杆风琴：以低八度为基频，第 2 个分音才是音高本身
  [[1, 0.55], [2, 1], [3, 0.5], [4, 0.65], [6, 0.35], [8, 0.28], [10, 0.08], [12, 0.1], [16, 0.1]].forEach(([k, g]) => { org[k] = g; });
  // 一颗一颗的沙粒：稀疏的小脉冲，跟白噪声一样响。三档疏密
  const grains = [1800, 650, 200].map((perSec) => {
    const b = ctx.createBuffer(1, d.length, sr), g = b.getChannelData(0), p = perSec / sr; let e = 0;
    for (let i = 0; i < g.length; i++) if (Math.random() < p) { g[i] = (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.65); e += g[i] * g[i]; }
    const k = 0.577 / Math.sqrt(Math.max(1e-9, e / g.length)); for (let i = 0; i < g.length; i++) g[i] *= k;
    return b;
  });
  const curves = new Map();
  return {
    noise, grains,
    pulse: ctx.createPeriodicWave(re, im),
    organ: ctx.createPeriodicWave(new Float32Array(18), org),
    curve(amount) {
      const key = Math.round(clamp(amount, 0, 1) * 20);
      if (!curves.has(key)) { const c = new Float32Array(1025), k = 1 + key * 0.9; for (let i = 0; i < 1025; i++) { const x = (i / 512) - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); } curves.set(key, c); }
      return curves.get(key);
    },
  };
}

// 滤波器的系数每 128 个样本算一次就够（耳朵听不出差别），逐个样本算是最吃机器的一项
export const slow = (param) => { try { param.automationRate = "k-rate"; } catch { /* 不支持就照旧 */ } };

// 一个声源。noise = 跟着音高走的窄带噪声，像吹气、口哨
function source(ctx, kit, wave, f, t, end, from, glide) {
  const move = (param, k) => { if (from) { param.setValueAtTime(from * k, t); param.exponentialRampToValueAtTime(f * k, t + glide); } else param.setValueAtTime(f * k, t); };
  if (wave === "noise") {
    const n = ctx.createBufferSource(), bp = ctx.createBiquadFilter();
    slow(bp.frequency); slow(bp.detune);
    n.buffer = kit.noise; n.loop = true; bp.type = "bandpass"; bp.Q.value = 22; move(bp.frequency, 1);
    n.connect(bp); n.start(t, Math.random() * 1.2); n.stop(end);
    return { out: bp, detune: bp.detune, fm: null };
  }
  const o = ctx.createOscillator();
  if (wave === "pulse") o.setPeriodicWave(kit.pulse); else if (wave === "organ") o.setPeriodicWave(kit.organ); else o.type = wave === "saw" ? "sawtooth" : wave;
  move(o.frequency, wave === "organ" ? 0.5 : 1);
  o.start(t); o.stop(end);
  return { out: o, detune: o.detune, fm: o.frequency };
}

// s = 音色参数（score.js 的 readSound 夹过范围），n = 一个音 { midi, poly, glide }，t、dur 是秒
export function playTone(ctx, kit, out, s, n, t, dur, vel) {
  const f = mtof(n.midi), poly = n.poly || 1, glide = Math.min(s.glide || 0, dur), from = n.glide && glide > 0.003 ? mtof(n.glide) : 0;
  // 包络。起音不会比音本身还长，短音也能响到顶
  const a = Math.min(s.attack ?? 0.008, Math.max(0.002, dur * 0.9)), d = s.decay ?? 0.25, sus = s.sustain ?? 0.6, r = s.release ?? 0.15;
  const off = t + Math.max(dur, a + 0.004);
  let end = off + r * 1.3 + 0.03;
  if (sus < 0.01) end = Math.min(end, t + a + d * 2.4 + 0.03);
  const env = ctx.createGain(), p = env.gain, peak = 0.22 * vel * Math.pow(poly, -0.35);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + a);
  p.setTargetAtTime(peak * sus, t + a, Math.max(0.003, d / 3));
  if (off < end) p.setTargetAtTime(0, off, Math.max(0.003, r / 4));
  env.connect(out);

  // 滤波：24 dB 低通，每个音自己开合；高音跟着放开一点，不然高处的音会被闷掉
  let into = env;
  const cut = s.cutoff ?? 14000, amt = s.envAmt || 0;
  if (cut < 12000 || amt) {
    const base = clamp(cut * Math.pow(2, ((n.midi - 60) / 12) * 0.4 + (vel - 0.75) * 0.8), 70, 18000), top = clamp(base * Math.pow(2, amt), 60, 19000);
    const f1 = ctx.createBiquadFilter(), f2 = ctx.createBiquadFilter();
    slow(f1.frequency); slow(f2.frequency);
    f1.type = f2.type = "lowpass"; f1.Q.value = -3 + (s.reso || 0) * 22; f2.Q.value = -3;
    for (const q of [f1.frequency, f2.frequency]) {
      if (!amt) { q.setValueAtTime(base, t); continue; }
      if (a > 0.03) { q.setValueAtTime(base, t); q.exponentialRampToValueAtTime(top, t + a); } else q.setValueAtTime(top, t);
      q.setTargetAtTime(base, t + (a > 0.03 ? a : 0.002), Math.max(0.004, (s.envDecay ?? 0.2) / 3));
    }
    f1.connect(f2); f2.connect(env); into = f1;
  }

  // 声源层：主波形可以叠几份（失谐、左右拉开），再加第二层
  const det = s.detune || 0, uni = clamp(Math.round(s.unison ?? (det > 1 ? 2 : 1)), 1, poly > 2 ? 3 : 5), mix2 = s.wave2 ? s.mix2 ?? 0.4 : 0, layers = [];
  for (let i = 0; i < uni; i++) { const x = uni === 1 ? 0 : (i / (uni - 1)) * 2 - 1; layers.push({ wave: s.wave || "triangle", cents: x * det, pan: x * (s.spread || 0), gain: (1 - mix2 * 0.4) / Math.sqrt(uni) }); }
  if (mix2 > 0.01) layers.push({ wave: s.wave2, cents: (s.octave2 || 0) * 100 + (uni === 1 ? det : 0), pan: 0, gain: mix2 });
  const made = layers.map((l) => {
    const v = source(ctx, kit, l.wave, f, t, end, from, glide), g = ctx.createGain();
    v.detune.setValueAtTime(l.cents, t);
    g.gain.value = l.gain * (WAVE_GAIN[l.wave] || 0.6);
    v.out.connect(g);
    if (Math.abs(l.pan) > 0.02 && ctx.createStereoPanner) { const pn = ctx.createStereoPanner(); pn.pan.value = l.pan * 0.85; g.connect(pn); pn.connect(into); } else g.connect(into);
    return v;
  });

  // 调频：钟、电钢琴、木头、金属
  if (s.fmAmount > 0.01) {
    const ratio = s.fmRatio ?? 2, m = ctx.createOscillator(), mg = ctx.createGain(), dev = s.fmAmount * f * ratio * (0.35 + 0.65 * vel);
    m.frequency.value = f * ratio;
    mg.gain.setValueAtTime(dev, t);
    if (s.fmDecay) mg.gain.setTargetAtTime(dev * 0.06, t + 0.002, s.fmDecay / 2.5);
    m.connect(mg); made.forEach((v) => { if (v.fm) mg.connect(v.fm); });
    m.start(t); m.stop(end);
  }
  // 颤音：长音过一会儿才开始颤
  if (s.vibDepth > 0.5 && (s.vibRate ?? 5) > 0.05) {
    const l = ctx.createOscillator(), lg = ctx.createGain(), wait = Math.min(0.22, dur * 0.35);
    l.frequency.value = s.vibRate ?? 5; lg.gain.setValueAtTime(0, t); lg.gain.setValueAtTime(0, t + wait); lg.gain.linearRampToValueAtTime(s.vibDepth, t + wait + 0.25);
    l.connect(lg); made.forEach((v) => lg.connect(v.detune)); l.start(t); l.stop(end);
  }
  // 气声
  if (s.noise > 0.01) {
    const b = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    b.buffer = kit.noise; b.loop = true; bp.type = "bandpass"; bp.frequency.value = clamp(f * 3, 900, 6500); bp.Q.value = 0.9; g.gain.value = s.noise * 0.5;
    b.connect(bp); bp.connect(g); g.connect(into); b.start(t, Math.random()); b.stop(end);
  }
  return end;
}

// d = 鼓的参数：有音高的那一下（往下掉）+ 噪声 + 金属 + 咔哒
export function playDrum(ctx, kit, out, d, vel, t) {
  const pitch = d.pitch || 0, tone = d.tone ?? (pitch > 15 ? 0.8 : 0), noise = d.noise ?? (pitch > 15 || d.metal ? 0 : 0.7);
  let dest = out;
  if (d.drive > 0.03) { dest = ctx.createWaveShaper(); dest.curve = kit.curve(d.drive); dest.connect(out); }
  // up：多久才到最响。0 = 一下就到（敲的）；0.02 以上 = 「唰」地起来（摇的、刷的、吹的）
  const up = clamp(d.attack || 0, 0, 0.4), t0 = Math.max(ctx.currentTime, t - up * 0.6);
  const hit = (node, peak, decay, slow = 0) => {
    const g = ctx.createGain(), p = g.gain, a = slow > 0.003 ? t0 : t;
    p.setValueAtTime(0.0001, a);
    if (slow > 0.003) { p.linearRampToValueAtTime(peak * 0.35, a + slow * 0.6); p.linearRampToValueAtTime(peak, a + slow); p.exponentialRampToValueAtTime(0.0001, a + slow + decay); }
    else { p.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.0015); p.exponentialRampToValueAtTime(0.0001, t + 0.002 + decay); }
    node.connect(g); g.connect(dest);
    return p;
  };
  if (tone > 0.01 && pitch > 15) {
    const o = ctx.createOscillator(), dec = (d.toneDecay ?? 0.2) * 1.5, drop = d.drop ?? 1;
    o.type = pitch < 260 ? "sine" : "triangle";
    o.frequency.setValueAtTime(clamp(pitch * drop, 20, 14000), t);
    if (Math.abs(drop - 1) > 0.02) o.frequency.exponentialRampToValueAtTime(clamp(pitch, 20, 14000), t + clamp(dec * 0.25, 0.008, 0.11));
    hit(o, 0.9 * tone * vel, dec); o.start(t); o.stop(t + dec + 0.03);
  }
  const nd = (d.noiseDecay ?? 0.1) * 1.5;
  if (noise > 0.01) {
    const b = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), hz = d.noiseHz ?? 3000, q = d.noiseQ ?? 0.8;
    const gr = clamp(d.grain || 0, 0, 1);
    b.buffer = gr > 0.05 ? kit.grains[gr < 0.4 ? 0 : gr < 0.75 ? 1 : 2] : kit.noise; b.loop = true; bp.type = "bandpass"; bp.frequency.value = Math.min(hz, ctx.sampleRate * 0.45); bp.Q.value = q;
    b.connect(bp);
    const p = hit(bp, 0.6 * noise * vel * clamp(Math.sqrt((5000 * q) / hz), 0.7, 3), nd, d.clap ? 0 : up);
    if (d.clap) { const k = 0.6 * noise * vel; p.cancelScheduledValues(t); p.setValueAtTime(0.0001, t); [0, 0.011, 0.023].forEach((x) => { p.linearRampToValueAtTime(k, t + x + 0.001); p.exponentialRampToValueAtTime(k * 0.12, t + x + 0.0095); }); p.linearRampToValueAtTime(k * 0.8, t + 0.035); p.exponentialRampToValueAtTime(0.0001, t + 0.036 + nd); }
    b.start(up > 0.003 ? t0 : t, Math.random()); b.stop(t + up + nd + 0.07);
  }
  if (d.metal > 0.01) {
    const bus = ctx.createGain(), hp = ctx.createBiquadFilter(), k = pitch > 300 ? pitch / 540 : 1.9;
    bus.gain.value = 0.2; hp.type = "highpass"; hp.frequency.value = clamp(pitch > 300 ? pitch * 0.9 : 7000, 300, 9000);
    [205.3, 304.4, 369.6, 522.7, 540, 800].forEach((fr) => { const o = ctx.createOscillator(); o.type = "square"; o.frequency.value = fr * k; o.connect(bus); o.start(up > 0.003 ? t0 : t); o.stop(t + up + nd + 0.03); });
    bus.connect(hp); hit(hp, 0.8 * d.metal * vel, nd, up);
  }
  if (d.click > 0.01) {
    const b = ctx.createBufferSource(), hp = ctx.createBiquadFilter();
    b.buffer = kit.noise; hp.type = "highpass"; hp.frequency.value = 2200; b.connect(hp);
    hit(hp, 0.5 * d.click * vel, 0.012); b.start(t, Math.random()); b.stop(t + 0.03);
  }
}
