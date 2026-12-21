// engine.js — 照谱奏。谱从哪来、写了什么它不管（见 score.js）。
//   - 谱换了一份：从下一条小节线起生效，别的声部不断
//   - 画面用 peek() 提前拿到未来几秒要响的音，跟声音读的是同一份谱
// 分三层：Rig 调音台（通道、混响、回声、总线）→ measure 离线量响度 → SongEngine 走带。
import { chordInfo, compile, EMPTY, keyInfo } from "./score.js";
import { realKind, loadHit, loadTone, playHit, playNote } from "./real.js";
import { clipsIn, fetchClips, renderHit, renderKey, renderPhrase, renderPiece, shelf } from "./sampler.js";
import { makeKit, playTone, playDrum, slow } from "./voices.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const VOL = (lv) => Math.pow((lv ?? 0.7) / 0.7, 1.3); // 0.7 = 正常；0.35 约小 8 dB

// ---------- 调音台 ----------
export class Rig {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.kit = makeKit(ctx);
    this.mix = ctx.createGain(); this.mix.gain.value = 0.9;
    const glue = ctx.createDynamicsCompressor(), lim = ctx.createDynamicsCompressor();
    glue.threshold.value = -14; glue.knee.value = 10; glue.ratio.value = 2.5; glue.attack.value = 0.012; glue.release.value = 0.2;
    lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.1;
    this.master = ctx.createGain(); this.master.gain.value = 0.85;
    this.mix.connect(glue); glue.connect(lim); lim.connect(this.master); this.master.connect(out);
    this.glue = glue;
    this.ir = this._ir(2.8);
    this.sps = 0.15;
    this.resetSends();
  }

  _ir(sec) {
    const { ctx } = this, sr = ctx.sampleRate, len = Math.floor(sr * sec), pre = Math.floor(sr * 0.016), b = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); let lp = 0; for (let i = pre; i < len; i++) { const x = (i - pre) / (len - pre); lp += (Math.random() * 2 - 1 - lp) * (0.6 - 0.5 * x); d[i] = lp * Math.pow(1 - x, 2.6); } }
    return b;
  }

  // 混响和回声整套重建：停下再开始时，不会漏出上一次的尾巴
  resetSends() {
    const { ctx } = this;
    this.sendsOut?.disconnect();
    const o = (this.sendsOut = ctx.createGain()); o.connect(this.glue);
    const rev = ctx.createConvolver(), hp = ctx.createBiquadFilter(), rg = ctx.createGain();
    rev.buffer = this.ir; hp.type = "highpass"; hp.frequency.value = 190; rg.gain.value = 0.55;
    this.revIn = ctx.createGain(); this.revIn.connect(hp); hp.connect(rev); rev.connect(rg); rg.connect(o);
    // 左右来回的回声，附点八分
    const L = ctx.createDelay(3), R = ctx.createDelay(3), fb = ctx.createGain(), tone = ctx.createBiquadFilter(), low = ctx.createBiquadFilter(), m = ctx.createChannelMerger(2), eg = ctx.createGain();
    fb.gain.value = 0.38; tone.type = "lowpass"; tone.frequency.value = 3400; low.type = "highpass"; low.frequency.value = 220; eg.gain.value = 0.55;
    this.echoIn = ctx.createGain(); this.echoIn.connect(low); low.connect(L); L.connect(tone); tone.connect(R); R.connect(fb); fb.connect(L);
    L.connect(m, 0, 0); R.connect(m, 0, 1); m.connect(eg); eg.connect(o);
    this.echoTimes = [L.delayTime, R.delayTime];
    this.setTempo(this.sps, 0);
  }

  setTempo(sps, t) { this.sps = sps; for (const p of this.echoTimes) { p.cancelScheduledValues(t); p.setValueAtTime(clamp(sps * 3, 0.02, 2.9), t); } }

  // 一条通道：失真 → 明暗 → 合唱 → 移相 → 抖动 → 旋转喇叭 → 声像 → 音量 → 给底鼓让位 → 静音
  channel(track) {
    const { ctx } = this, x = track.mix || {}, c = { id: track.id, lfos: [], duck: x.duck || 0 }, gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const lfo = (hz, depth, param) => { const o = ctx.createOscillator(), g = gain(depth); o.frequency.value = hz; o.connect(g); g.connect(param); o.start(); c.lfos.push(o); return g; };
    c.in = gain();
    let n = c.in;
    const to = (node) => { n.connect(node); n = node; };
    if (track.sound?.drive > 0.03) { const w = ctx.createWaveShaper(); w.curve = this.kit.curve(track.sound.drive); to(gain(3)); to(w); to(gain(0.4)); }
    to(gain(track.trim || 1));
    const tilt = ((x.bright ?? 0.5) - 0.5) * 18;
    if (Math.abs(tilt) > 0.5) { const s = ctx.createBiquadFilter(); s.type = "highshelf"; s.frequency.value = 2200; s.gain.value = tilt; to(s); }
    if (x.chorus > 0.02) {
      const sum = gain(); n.connect(sum);
      [[-0.8, 0.013, 0.55], [0.8, 0.018, 0.71]].forEach(([p, dl, hz]) => { const d = ctx.createDelay(0.05), pn = ctx.createStereoPanner(), g = gain(0.65 * x.chorus); d.delayTime.value = dl; pn.pan.value = p; lfo(hz, 0.0035 * x.chorus + 0.0008, d.delayTime); n.connect(d); d.connect(g); g.connect(pn); pn.connect(sum); });
      n = sum;
    }
    if (x.phaser > 0.02) {
      const sum = gain(), dry = gain(1 - 0.35 * x.phaser), wet = gain(0.75 * x.phaser), l = ctx.createOscillator(), dep = gain(2400 * x.phaser);
      l.frequency.value = 0.32; l.connect(dep); l.start(); c.lfos.push(l);
      n.connect(dry); dry.connect(sum);
      let q = n; for (let i = 0; i < 6; i++) { const ap = ctx.createBiquadFilter(); ap.type = "allpass"; ap.frequency.value = 600 + i * 380; ap.Q.value = 0.7; slow(ap.detune); dep.connect(ap.detune); q.connect(ap); q = ap; }
      q.connect(wet); wet.connect(sum); n = sum;
    }
    if (x.trem > 0.02) { const g = gain(1 - 0.45 * x.trem); lfo(1 / (this.sps * 2), 0.45 * x.trem, g.gain); to(g); }
    if (x.leslie === "slow" || x.leslie === "fast") {
      const hz = x.leslie === "fast" ? 6.6 : 0.85, d = ctx.createDelay(0.05), am = gain(), pn = ctx.createStereoPanner();
      d.delayTime.value = 0.006; lfo(hz, 0.0009, d.delayTime); lfo(hz, 0.22, am.gain); lfo(hz, 0.5, pn.pan); to(d); to(am); to(pn);
    }
    if (Math.abs(x.pan || 0) > 0.02) { const pn = ctx.createStereoPanner(); pn.pan.value = x.pan; to(pn); }
    to(gain(VOL(x.level)));
    c.duckGain = gain(); to(c.duckGain);
    c.gate = gain(); to(c.gate);
    c.gate.connect(this.mix);
    const sp = x.space ?? 0.15, ec = x.echo || 0;
    if (sp > 0.02) { const g = gain(Math.pow(sp, 1.4)); c.gate.connect(g); g.connect(this.revIn); }
    if (ec > 0.02) { const g = gain(Math.pow(ec, 1.3) * 0.9); c.gate.connect(g); g.connect(this.echoIn); }
    c.dispose = () => { for (const o of c.lfos) { try { o.stop(); } catch { /* 已停 */ } } try { c.in.disconnect(); c.gate.disconnect(); } catch { /* ignore */ } };
    return c;
  }

  play(chan, track, n, t, sps) {
    const lane = n.lane != null ? track.drums[n.lane] : null;
    if (lane?.real) { // 真鼓
      const h = lane.hit; if (!h) return;
      if (h.shut) { chan.open?.stop(t); chan.open = null; } // 踩镲一合上，开着的那声就断
      const v = playHit(this.ctx, chan.in, h, { force: n.force, vel: n.vel, gain: track.laneTrim?.[n.lane] || 1 }, t); if (h.ring) chan.open = v;
      return;
    }
    if (track.real && !track.sample) { if (track.tone) playNote(this.ctx, chan.in, track.tone, track.sound, n, t, Math.max(0.03, n.len * sps * 0.97), n.vel); return; }
    if (lane?.buf) return this.playBuf(chan.in, lane.buf, t, { gain: n.vel * (track.laneTrim?.[n.lane] || 1) });
    if (n.piece) { const b = track.pieces?.get(n.cut ?? n.piece); if (b) { chan.piece?.stop(t); chan.piece = this.playBuf(chan.in, b, t, { gain: n.vel / 0.78 }); } return; } // 下一片一响，上一片就收
    if (track.keys) { const b = track.keys.get(keyId(n)); if (b) this.playBuf(chan.in, b, t, { gain: n.vel / 0.78 * Math.pow(n.poly || 1, -0.35), up: track.sound?.attack }); return; }
    if (lane) playDrum(this.ctx, this.kit, chan.in, track.drums[n.lane].sound || {}, n.vel * (track.laneTrim?.[n.lane] || 1), t);
    else playTone(this.ctx, this.kit, chan.in, track.sound || {}, n, t, Math.max(0.03, n.len * sps * 0.97), n.vel);
  }

  // 放一段录音。skip = 从中间接着放（谱换了一版，唱到一半的那句不能从头来）
  playBuf(out, b, t, { gain = 1, skip = 0, up = 0 } = {}) {
    const { ctx } = this, src = ctx.createBufferSource(), g = ctx.createGain(), p = g.gain, at = Math.max(ctx.currentTime, t - (skip ? 0 : b.pre)), rise = Math.max(up || 0, skip ? 0.02 : 0);
    src.buffer = b.buf; if (rise) { p.setValueAtTime(0, at); p.linearRampToValueAtTime(gain, at + rise); } else p.setValueAtTime(gain, at);
    src.connect(g); g.connect(out); src.start(at, skip ? Math.min(skip + b.pre, b.secs) : 0);
    return { src, until: at + b.secs - skip, stop: (when) => { const w = Math.max(ctx.currentTime, when); try { p.cancelScheduledValues(w); p.setTargetAtTime(0, w, 0.012); src.stop(w + 0.08); } catch { /* 已停 */ } } };
  }

  // 底鼓响的那一下，开了「让位」的通道往下压一点再回来
  duck(chans, t) { for (const c of chans) if (c.duck > 0.02) { const p = c.duckGain.gain; p.setTargetAtTime(1 - 0.85 * c.duck, t, 0.007); p.setTargetAtTime(1, t + 0.055, 0.1); } }
}

// ---------- 量响度 ----------
// 音色是模型现搭的，同样写 level 0.7，有的天生响、有的天生轻。先离线奏一遍量一下，让 0.7 在谁身上都差不多响。
// 只量音色和音区，不管强弱起伏（不然「弱一点」会被它又拉回来）。
// ---------- 采样 ----------
// 谱里用到录音的声部：把要放的声音先算好（对拍、修音、变调都在这一步），引擎只管放。算过的留着，没变就不重算
const cooked = new Map(), keyId = (n) => `${n.midi}:${n.len.toFixed(2)}`;
function cook(key, make) {
  if (cooked.has(key)) { const v = cooked.get(key); cooked.delete(key); cooked.set(key, v); return v; }
  const r = make(); let v = null;
  if (r) { const buf = new AudioBuffer({ numberOfChannels: r.ch.length, length: Math.max(1, r.ch[0].length), sampleRate: r.sr }); r.ch.forEach((d, i) => buf.copyToChannel(d, i)); v = { buf, pre: r.pre, secs: r.secs, rms: loudest(r.ch[0], r.sr, 0.1), top: loudest(r.ch[0], r.sr, 0.06, "peak") }; }
  cooked.set(key, v); if (cooked.size > 160) cooked.delete(cooked.keys().next().value);
  return v;
}
// 算录音很费劲，一口气算完会把正在响的歌卡断：每算一会儿就让一让
let rested = 0; const breathe = async () => { if (performance.now() - rested > 40) { await new Promise((r) => setTimeout(r)); rested = performance.now(); } };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
async function voices(t, comp) {
  const s = t.sample, c = s && shelf.get(s.clip), scale = keyInfo(comp.key)?.pcs || null, N = comp.chordOf.length, sps = comp.sps;
  const chordAt = (step) => (N ? chordInfo(comp.chordOf[((Math.floor(step / comp.barSteps) % N) + N) % N])?.pcs || [] : []);
  const how = (x) => [x.clip, x.tune, x.tight, x.pitch, x.body, x.harmony, x.reverse, x.hit, x.clean, x.vocoder, x.ring, x.crush, x.gate, x.fit], all = (list) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
  if (t.drums) t.drums = t.drums.map((d) => ({ ...d })); // 别往谱里写缓冲
  for (const d of t.drums || []) if (d.sample && shelf.get(d.sample.clip)) d.buf = cook(JSON.stringify(["hit", how(d.sample)]), () => renderHit(shelf.get(d.sample.clip), d.sample));
  if (!s || t.drums) return;
  if (!c) { t.lost = true; t.pattern = []; return; }
  // 跟着和弦唱（机器人声，或者修音修到和弦里）：一句唱完和弦还没转回来，下一圈碰上的和弦就不一样，每圈各算一份
  const chordal = ((s.vocoder?.mix > 0.02 && s.vocoder.notes === "chord") || (s.fit === "chord" && s.notes?.length)) && N, turns = (bars) => (chordal ? Math.min(8, N / gcd(N, bars)) : 1);
  rested = performance.now();
  if (t.lay) {
    t.wholes = []; for (let r = 0; r < turns(t.lay.bars); r++) { t.wholes.push(cook(JSON.stringify(["whole", how(s), t.lay.map, sps, scale, comp.chordOf, r]), () => renderPhrase(c, s, t.lay, { sps, scale, chordAt, turn: r }))); await breathe(); }
    t.whole = t.wholes[0];
    t.trim = 0.13 / Math.max(1e-4, t.whole.rms);
  } else if (t.pattern.some((n) => n.piece)) {
    const R = turns(Math.round(t.lenSteps / comp.barSteps)), L = t.lenSteps; if (R > 1) { t.pattern = Array.from({ length: R }, (_, r) => t.pattern.map((n) => ({ ...n, step: n.step + r * L }))).flat(); t.lenSteps = L * R; }
    t.pieces = new Map(); for (const n of t.pattern) if (n.piece) { await breathe(); const pcs = chordal ? chordAt(n.step) : null; n.cut = pcs ? `${n.piece}:${pcs}` : n.piece; if (t.pieces.has(n.cut)) continue; const v = cook(JSON.stringify(["piece", how(s), n.cut, scale, s.gate ? sps : 0]), () => renderPiece(c, s, n.piece - 1, { scale, pcs, sps })); if (v) t.pieces.set(n.cut, v); }
    t.trim = 0.13 / Math.max(1e-4, all([...t.pieces.values()].map((v) => v.rms)));
  } else {
    t.keys = new Map(); for (const n of t.pattern) { await breathe(); const k = keyId(n); if (!t.keys.has(k)) t.keys.set(k, cook(JSON.stringify(["key", how(s), k, sps, t.sound?.release]), () => renderKey(c, s, n.midi, Math.min(12, n.len * sps + Math.min(1.5, t.sound?.release ?? 0.12)), { sps }))); }
    t.trim = 0.085 / Math.max(1e-4, all([...t.keys.values()].filter(Boolean).map((v) => v.rms)));
  }
  t.trim = clamp(t.trim, 0.05, 12);
}

// 用到真乐器的声部：把要用的几段录音取来
async function reals(t) {
  if (t.drums) await Promise.all(t.drums.map(async (d) => { if (d.real) d.hit = await loadHit(d.real); }));
  else if (t.real && !t.sample) t.tone = await loadTone(t.real, t.pattern.map((n) => n.midi));
}

const trims = new Map();
function loudest(data, sr, win, mode) {
  const w = Math.floor(sr * win), e = [];
  for (let i = 0; i + w <= data.length; i += w) { let s = 0; for (let k = i; k < i + w; k++) s += data[k] * data[k]; e.push(s / w); }
  const top = Math.max(1e-9, ...e);
  if (mode === "peak") return Math.sqrt(top);
  const on = e.filter((x) => x > top * 0.02);
  return Math.sqrt(on.reduce((a, b) => a + b, 0) / Math.max(1, on.length));
}
// 真鼓的录音余音长短差很多，只看最响的那一下会把沙锤、踩镲量轻了。按耳朵的反应（约 0.1 秒）积分，每类鼓各有一个该有的响度；敲得最重时也别顶破
// 一件鼓有好几段录音（不同力度、轮换着用），每段单独量
const EVEN = { kick: 0.2, snare: 0.13, hat: 0.1, perc: 0.135 }, GAP = 0.75;
function evenHit(d, x, sr) {
  const a = Math.exp(-1 / (sr * 0.1)), want = EVEN[realKind(d.real.id)];
  return d.hit.z.map((_, k) => {
    let s = 0, top = 1e-9, pk = 1e-6; const to = Math.min(x.length, Math.floor((k + 1) * GAP * sr));
    for (let i = Math.floor(k * GAP * sr); i < to; i++) { s = s * a + x[i] * x[i] * (1 - a); if (s > top) top = s; const v = Math.abs(x[i]); if (v > pk) pk = v; }
    return clamp(Math.min(want / Math.sqrt(top), 1.1 / pk), 0.05, 10);
  });
}
async function measure(track, sps) {
  if (track.sample && !track.drums) return {}; // 录音在算的时候已经量过
  const drums = !!track.drums?.length && track.pattern.some((n) => n.lane != null);
  const key = JSON.stringify([track.sound, drums ? track.drums.map((d) => d.real || (d.buf ? d.sample : d.sound)) : track.real || 0, drums ? 0 : track.pattern.map((n) => [n.midi, +n.len.toFixed(2)]), drums ? 0 : +sps.toFixed(3)]);
  if (trims.has(key)) return trims.get(key);
  const sr = 32000, lanes = drums ? track.drums.length : 1, secs = drums ? Math.max(0.7, ...track.drums.map((d) => (d.hit ? d.hit.z.length * GAP : 0))) : Math.min(track.lenSteps * sps, 5) + 0.4;
  const Off = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext, oc = new Off(lanes, Math.ceil(sr * secs), sr), kit = makeKit(oc), merge = oc.createChannelMerger(lanes);
  merge.connect(oc.destination);
  const ear = (ch) => { const s = oc.createBiquadFilter(), h = oc.createBiquadFilter(); s.type = "highshelf"; s.frequency.value = 1500; s.gain.value = 4; h.type = "highpass"; h.frequency.value = 40; s.connect(h); h.connect(merge, 0, ch); return s; };
  if (drums) track.drums.forEach((d, i) => (d.hit ? d.hit.z.forEach(((e) => (_, k) => playHit(oc, e, { ...d.hit, live: false, turn: true, n: k, length: Math.min(d.hit.length ?? 1, 0.9) }, {}, k * GAP + 0.08))(ear(i))) : d.buf || playDrum(oc, kit, ear(i), d.sound || {}, 0.78, 0.01)));
  else {
    let e = ear(0); const drive = track.sound?.drive || 0;
    if (drive > 0.03) { const a = oc.createGain(), w = oc.createWaveShaper(), z = oc.createGain(); a.gain.value = 3; w.curve = kit.curve(drive); z.gain.value = 0.4; a.connect(w); w.connect(z); z.connect(e); e = a; } // 失真会把声音顶大好几倍：跟通道里一样过一遍再量
    for (const n of track.pattern) { const at = n.step * sps; if (at < secs - 0.4) track.tone ? playNote(oc, e, track.tone, track.sound, n, at + 0.15, Math.max(0.03, n.len * sps * 0.97), 0.78) : playTone(oc, kit, e, track.sound || {}, n, at + 0.005, Math.max(0.03, n.len * sps * 0.97), 0.78); }
  }
  const buf = await oc.startRendering();
  const out = drums
    ? { trim: 1, laneTrim: track.drums.map((d, i) => d.hit ? evenHit(d, buf.getChannelData(i), sr) : clamp(0.2 / (d.buf ? d.buf.top * 0.78 : loudest(buf.getChannelData(i), sr, 0.06, "peak")), 0.08, 10)) }
    : { trim: clamp(0.085 / loudest(buf.getChannelData(0), sr, 0.1), 0.05, 10) };
  trims.set(key, out);
  if (trims.size > 200) trims.delete(trims.keys().next().value);
  return out;
}

// 谱 → 能直接奏的样子（按格子分好桶、量好响度）
export async function prepare(score) {
  const comp = compile(score), sps = 60 / (comp.bpm || 96) / 4;
  comp.sps = sps;
  comp.missing = await fetchClips(clipsIn(score)); // 刷新以后：录音从浏览器里取回来
  for (const t of comp.tracks) { try { await voices(t, comp); } catch (e) { console.warn("这段录音没处理成", t.name, e); t.pattern = []; } }
  await Promise.all(comp.tracks.map((t) => reals(t).catch((e) => console.warn("真乐器的录音没取到", t.name, e))));
  comp.tracks = comp.tracks.filter((t) => t.pattern.length);
  await Promise.all(comp.tracks.map(async (t) => {
    t.buckets = Array.from({ length: t.lenSteps }, () => null);
    for (const n of t.pattern) { const i = Math.floor(n.step + 1e-6) % t.lenSteps; (t.buckets[i] ||= []).push(n); }
    try { Object.assign(t, await measure(t, sps)); } catch (e) { console.warn("量响度失败，按原样放", t.name, e); }
    t.chanKey = JSON.stringify([t.id, t.mix, t.whole ? 1 : 0, t.sound?.drive || 0, +(t.trim || 1).toFixed(2), sps.toFixed(4)]);
  }));
  return comp;
}

// 整首离线奏成一段音频（检查混音、以后导出用）
// enter = { 声部 id: 第几格才进来 }，until = 第几秒以后不再有新的音（留着尾巴）
export async function renderOffline(score, seconds = 16, only = null, { enter = {}, until = Infinity, tick = null } = {}) {
  const comp = await prepare(score), sr = 44100, oc = new OfflineAudioContext(2, Math.ceil(sr * seconds), sr), rig = new Rig(oc, oc.destination);
  rig.setTempo(comp.sps, 0);
  const list = comp.tracks.filter((t) => !only || t.id === only).map((t) => ({ t, c: rig.channel(t) }));
  const one = (step) => { for (const { t, c } of list) if (step < (enter[t.id] || 0)) continue; else if (t.whole) { const k = Math.floor(t.lay.start + 1e-6); if (step % t.lenSteps === k % t.lenSteps) rig.playBuf(c.in, t.wholes[Math.floor(step / t.lenSteps) % t.wholes.length], 0.05 + (step + t.lay.start - k) * comp.sps); } else for (const n of t.buckets[step % t.lenSteps] || []) {
    const at = 0.05 + (step + n.step - Math.floor(n.step + 1e-6)) * comp.sps;
    rig.play(c, t, n, at, comp.sps);
    if (n.lane != null && t.laneKind[n.lane] === "kick") rig.duck(list.map((x) => x.c), at);
  } };
  // 走到哪排到哪。整首一次排上去是几万个节点，要算上好几分钟
  let step = 0; const upTo = (T) => { for (; step * comp.sps < Math.min(T, seconds - 0.05, until - 0.01); step++) one(step); };
  for (let T = 1; T < seconds; T++) oc.suspend(T).then(() => { tick?.(T / seconds); upTo(T + 1.7); oc.resume(); });
  upTo(1.7);
  return oc.startRendering();
}

// ---------- 走带 ----------
const AHEAD = 0.36; // 提前多少秒把音排好：画面卡一下、机器忙一下，声音不断
const structural = (a, b) => a.bpm !== b.bpm || a.key !== b.key || a.beats !== b.beats || JSON.stringify(a.chords) !== JSON.stringify(b.chords);

export class SongEngine {
  constructor({ muted = false } = {}) {
    this.muted = muted; // ?mute=1：照常跑（电平、画面都有），只是不接扬声器，自动测试用
    this.ctx = null; this.rig = null;
    this.playing = false;
    this.mutes = new Set(); this.solo = null;
    this.chans = new Map(); // chanKey -> 通道
    this.levels = {};       // 声部 id -> 0..1，画面和左侧列表用
    this.listeners = {};
    this.nextStep = 0; this.timer = null;
    this.queue = Promise.resolve();
    this.sung = [];         // 正在唱的整句录音
    const comp = { ...compile(EMPTY), sps: 60 / 96 / 4 };
    // 一条时间线，几个版本接力：from 起生效，origin 是循环第 1 小节的位置，t0 是 from 那一格的时间
    this.vers = [{ from: 0, origin: 0, t0: 0, score: JSON.parse(JSON.stringify(EMPTY)), comp }];
  }

  on(evt, fn) { (this.listeners[evt] ||= []).push(fn); }
  _emit(evt, p) { for (const fn of this.listeners[evt] || []) { try { fn(p); } catch (e) { console.warn(e); } } }

  init() {
    if (this.ctx) return;
    this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 0.09 });
    this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 1024;
    this.rig = new Rig(this.ctx, this.analyser);
    this.spk = this.ctx.createGain(); this.spk.gain.value = this.muted ? 0 : 1;
    this.analyser.connect(this.spk); this.spk.connect(this.ctx.destination);
  }
  setMuted(on) { this.muted = on; if (this.ctx) this.spk.gain.setTargetAtTime(on ? 0 : 1, this.ctx.currentTime, 0.02); }

  // ---------- 时间 ----------
  _ver(step) { let v = this.vers[0]; for (const x of this.vers) if (x.from <= step) v = x; return v; }
  timeOfStep(step) { const v = this._ver(step); return v.t0 + (step - v.from) * v.comp.sps; }
  stepAt(time) { let v = this.vers[0]; for (const x of this.vers) if (x.t0 <= time) v = x; return v.from + (time - v.t0) / v.comp.sps; }
  nowStep(time = this.ctx?.currentTime) { return this.playing ? this.stepAt(time) : 0; }
  get last() { return this.vers[this.vers.length - 1]; }
  get score() { return this.last.score; }
  get tracks() { return this.last.comp.tracks; }

  _nextBar() {
    const s = Math.max(this.nextStep, Math.ceil(this.nowStep() + 0.25)), v = this._ver(s), b = v.comp.barSteps;
    return v.origin + Math.ceil((s - v.origin) / b) * b;
  }

  position(time = this.ctx?.currentTime) {
    const s = this.nowStep(time), v = this._ver(Math.floor(s)), c = v.comp, loop = c.loopBars * c.barSteps, rel = s - v.origin, inLoop = ((rel % loop) + loop) % loop;
    return { step: s, rel, inLoop, bar: Math.floor(inLoop / c.barSteps), beat: (inLoop % c.barSteps) / 4, loopBars: c.loopBars, barSteps: c.barSteps, loopPhase: inLoop / loop, chord: c.chordOf[Math.floor(inLoop / c.barSteps)] || "", comp: c };
  }

  // ---------- 换谱 ----------
  // 按先后顺序一份一份来；返回 { from, at }：从第几小节起生效，几秒以后
  setScore(score) {
    const job = this.queue.then(async () => { const comp = await prepare(score); return this._commit(score, comp); });
    this.queue = job.catch(() => {});
    return job;
  }
  _commit(score, comp) {
    const cur = this.last, doc = JSON.parse(JSON.stringify(score));
    let wait = 0;
    if (!this.playing) { this.vers = [{ from: 0, origin: 0, t0: 0, score: doc, comp }]; this.nextStep = 0; }
    else {
      const from = this._nextBar(), t0 = this.timeOfStep(from);
      // 换了速度、调、和弦或拍子：从第 1 小节重新开始；否则接着原来的循环走，新声部正好落在对的位置
      const origin = structural(cur.score, doc) || !cur.comp.tracks.length ? from : cur.origin;
      this.vers = this.vers.filter((v) => v.from < from).slice(-4);
      this.vers.push({ from, origin, t0, score: doc, comp });
      this._openChannels(comp);
      this.rig.setTempo(comp.sps, Math.max(t0, this.ctx.currentTime));
      wait = Math.max(0, t0 - this.ctx.currentTime);
      setTimeout(() => this._sweep(), (wait + 9) * 1000);
    }
    for (const id of [...this.mutes]) if (!comp.tracks.some((t) => t.id === id)) this.mutes.delete(id);
    if (this.solo && !comp.tracks.some((t) => t.id === this.solo)) this.solo = null;
    this._gates();
    this._emit("score", { score: doc, comp, wait });
    return { wait };
  }

  _openChannels(comp) { for (const t of comp.tracks) if (!this.chans.has(t.chanKey)) { this.rig.sps = comp.sps; this.chans.set(t.chanKey, this.rig.channel(t)); } this._gates(); }
  // 已经没有哪个版本在用的通道，等尾巴放完再拆
  _sweep() { const use = new Set(this.vers.slice(-2).flatMap((v) => v.comp.tracks.map((t) => t.chanKey))); for (const [k, c] of this.chans) if (!use.has(k)) { c.dispose(); this.chans.delete(k); } }

  audible(id) { return this.solo ? this.solo === id : !this.mutes.has(id); }
  _gates() { if (this.ctx) for (const c of this.chans.values()) c.gate.gain.setTargetAtTime(this.audible(c.id) ? 1 : 0, this.ctx.currentTime, 0.012); }
  toggleMute(id) { this.solo = null; if (!this.mutes.delete(id)) this.mutes.add(id); this._gates(); this._emit("gates"); }
  toggleSolo(id) { this.solo = this.solo === id ? null : id; this._gates(); this._emit("gates"); }

  // ---------- 播放 ----------
  start() {
    this.init();
    if (this.ctx.state === "suspended") this.ctx.resume();
    if (this.playing) return;
    const t = this.ctx.currentTime, v = this.last, m = this.rig.master.gain;
    this.rig.resetSends(); this.rig.setTempo(v.comp.sps, t);
    this.vers = [{ ...v, from: 0, origin: 0, t0: t + 0.1 }]; this.nextStep = 0;
    this._openChannels(v.comp);
    m.cancelScheduledValues(t); m.setValueAtTime(0, t); m.linearRampToValueAtTime(0.85, t + 0.06);
    this.playing = true;
    this.timer = setInterval(() => this._schedule(), 25);
    this._schedule();
    this._emit("play", true);
  }
  // 停 = 真的没声音：总音量拉到 0，还在响的长音、混响、回声一起切断
  stop() {
    if (!this.playing) return;
    clearInterval(this.timer); this.timer = null; this.playing = false;
    const t = this.ctx.currentTime, m = this.rig.master.gain, old = [...this.chans.values()], sends = this.rig.sendsOut;
    m.cancelScheduledValues(t); m.setValueAtTime(m.value, t); m.linearRampToValueAtTime(0, t + 0.07);
    this.chans.clear(); this.sung.forEach((x) => x.stop(t + 0.07)); this.sung = [];
    setTimeout(() => { old.forEach((c) => c.dispose()); if (sends === this.rig.sendsOut) sends.disconnect(); }, 110);
    this.vers = [{ ...this.last, from: 0, origin: 0, t0: 0 }]; this.nextStep = 0;
    this._emit("play", false);
  }

  _schedule() {
    const now = this.ctx.currentTime;
    // 标签页被切到后台、定时器被拖慢时，别把错过的音一口气补出来
    if (this.timeOfStep(this.nextStep) < now - 0.1) this.nextStep = Math.ceil(this.stepAt(now));
    while (this.timeOfStep(this.nextStep) < now + AHEAD) { this._playStep(this.nextStep, this.timeOfStep(this.nextStep)); this.nextStep++; }
    for (const k in this.levels) this.levels[k] *= 0.94;
  }
  // 整句录音：到点了唱；谱刚换的那一格，看哪句该接着唱、哪句该停、哪句要从半中间接进来
  _phrases(v, step, time) {
    const { sps } = v.comp, rel = step - v.origin, list = v.comp.tracks.filter((t) => t.whole), sig = (t) => `${t.chanKey}|${t.lay.start.toFixed(2)}|${t.lay.bars}`, fresh = step === v.from;
    this.sung = this.sung.filter((x) => x.until > time);
    if (fresh) this.sung = this.sung.filter((x) => { const t = list.find((q) => q.whole === x.whole && sig(q) === x.sig); if (!t) x.stop(time); return !!t; });
    for (const t of list) {
      const chan = this.chans.get(t.chanKey), L = t.lenSteps, k = Math.floor(t.lay.start + 1e-6), at = ((rel % L) + L) % L; if (!chan) continue;
      const sing = (when, skip) => { const x = this.rig.playBuf(chan.in, t.wholes[(((Math.floor((rel - (at < k % L ? L : 0)) / L)) % t.wholes.length) + t.wholes.length) % t.wholes.length], when, { skip }); // 第几圈就放第几份
        this.sung.push(Object.assign(x, { whole: t.whole, sig: sig(t) })); };
      if (at === k % L) sing(time + (t.lay.start - k) * sps, 0);
      else if (fresh && rel >= t.lay.start && !this.sung.some((x) => x.whole === t.whole && x.sig === sig(t))) {
        // 从下一个字接进来，不从一个字的半中间冒出来
        const gone = ((((rel - t.lay.start) % L) + L) % L) * sps, next = (t.sample.sounds || []).map((q) => t.lay.stepOf(q.t) * sps).find((q) => q >= gone - 0.02);
        if (next !== undefined && !t.sample.reverse) sing(time + Math.max(0, next - gone), Math.max(gone, next));
      }
    }
  }
  _playStep(step, time) {
    const v = this._ver(step), rel = step - v.origin;
    if (!this.muted) this._phrases(v, step, time);
    for (const t of v.comp.tracks) {
      const L = t.lenSteps, notes = t.buckets[((rel % L) + L) % L];
      if (!notes) continue;
      const chan = this.chans.get(t.chanKey);
      if (!chan) continue;
      for (const n of notes) {
        if (this.muted || t.whole) break;
        const at = Math.max(this.ctx.currentTime, time + (n.step - Math.floor(n.step + 1e-6)) * v.comp.sps);
        this.rig.play(chan, t, n, at, v.comp.sps);
        if (n.lane != null && t.laneKind[n.lane] === "kick" && this.audible(t.id)) this.rig.duck(this.chans.values(), at);
      }
      this.levels[t.id] = Math.min(1, (this.levels[t.id] || 0) + 0.5 * notes[0].vel);
    }
  }

  // 你在说、在录的时候把音乐压低：听得清，录进来的也干净
  soften(on) { if (this.ctx) this.rig.mix.gain.setTargetAtTime(on ? 0.36 : 0.9, this.ctx.currentTime, on ? 0.05 : 0.15); }

  // ---------- 给画面 ----------
  // 未来 horizon 秒内要响的音，加上正在响的
  peek(horizon = 4.7, back = 0.6, now = this.ctx?.currentTime) {
    const out = [];
    if (!this.ctx || !this.playing) return out;
    const s1 = Math.ceil(this.stepAt(now + horizon)), s0 = Math.floor(this.stepAt(now - back));
    this.vers.forEach((v, vi) => {
      const end = Math.min(s1, this.vers[vi + 1]?.from ?? Infinity), { sps } = v.comp;
      for (const t of v.comp.tracks) {
        const L = t.lenSteps, a = Math.max(v.from, s0 - L); // 往回多看一圈：长音开始得早，现在还在响
        if (a >= end) continue;
        for (let c = Math.floor((a - v.origin) / L); v.origin + c * L < end; c++) for (const n of t.pattern) {
          const abs = v.origin + c * L + n.step;
          if (abs < a || abs >= end) continue;
          const start = v.t0 + (abs - v.from) * sps - now, dur = n.len * sps;
          if (start > horizon || start + dur < -back) continue;
          out.push({ id: `${t.id}:${abs.toFixed(2)}:${n.midi ?? "L" + n.lane}`, track: t.id, t, midi: n.midi, lane: n.lane, kind: n.lane != null ? t.laneKind[n.lane] : null, start, dur, vel: n.vel, step: abs, poly: n.poly || 1, glide: n.glide, meta: n.meta });
        }
      }
    });
    return out;
  }
  // 拍线、小节线，以及每条小节线上是什么和弦
  grid(horizon = 4.6, back = 0.4, now = this.ctx?.currentTime) {
    const out = [];
    if (!this.ctx || !this.playing) return out;
    const s0 = Math.floor(this.stepAt(now - back)), s1 = Math.ceil(this.stepAt(now + horizon));
    this.vers.forEach((v, vi) => {
      const end = Math.min(s1, this.vers[vi + 1]?.from ?? Infinity), c = v.comp, N = c.chordOf.length;
      for (let s = Math.max(v.from, s0); s < end; s++) {
        const rel = s - v.origin; if (((rel % 4) + 4) % 4) continue;
        const bar = ((rel % c.barSteps) + c.barSteps) % c.barSteps === 0, i = Math.floor(rel / c.barSteps), at = (k) => (N ? c.chordOf[((k % N) + N) % N] : "");
        out.push({ t: v.t0 + (s - v.from) * c.sps - now, bar, chord: at(i), change: bar && N > 0 && at(i) !== at(i - 1) });
      }
    });
    return out;
  }
}
