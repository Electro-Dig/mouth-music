// score.js — 谱。模型写它，引擎照它奏，画面照它画，信息流拿前后两份对比着讲。
// 这里只管「怎么读、怎么合并、哪里变了」，不替模型决定任何音乐内容：没有默认的调、速度、和弦、节奏型和音色名单。
// 浏览器和 Node 测试共用（纯函数，不碰 DOM）。
import { realId, realKind, realName } from "./real.js";
import { layPhrase, tunePlan } from "./sampler.js";

// score = { title, bpm, key, beats, swing, chords:[{name,bars}], tracks:[Track], palette:[hex] }
// Track = { id, name, look, color, sound, mix, dyn, bars:[一行一小节], drums:[{name,sound,level,bars}], notes?, from, sample?, real? }
// sample = 这一轨放的是录音本身，不是合成器：{ clip 哪段录音, tune, tight, pitch, body, harmony, reverse, every … }
// real = 用真乐器的录音来奏，不是合成器：{ id 哪一件, tune, length, soft }（见 real.js）；鼓的每一条也可以有
//   没写 bars：整句照唱；bars 里是音名：拿录音当乐器弹；bars 里是 #1 #2：切开了重排（见 sampler.js）
//
// 一小节一行，拍子之间用 | 隔开；一拍里写几格，就把这一拍平均分成几份（1 = 四分，2 = 八分，3 = 三连音，4 = 十六分）
//   有音高的：  Eb4 . G4 - | [C3+G3] - - - | . Bb4 | C5 D5 Eb5
//               音名+八度 起一个音，- 接着拖，. 空着；后面加 ! 是重，加 ? 是轻
//   鼓：        x..o|X.x.|...  x 打一下，X 重，o 轻，. 空着

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, a, b, d) => (v === null || v === undefined || v === "" || !Number.isFinite(+v) ? d : clamp(+v, a, b));
export const midiName = (m) => NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
export const EMPTY = Object.freeze({ title: "", bpm: null, key: "", beats: 4, swing: 0, chords: [], tracks: [], palette: [] });
export const LOOKS = ["bars", "ribbon", "beads", "petals", "road", "coins", "tube", "shards", "drums"];

export function noteToMidi(tok) {
  const m = /^([A-Ga-g])([#b]{0,2})(-?\d)?$/.exec(tok);
  if (!m) return null;
  let pc = PC[m[1].toUpperCase()];
  for (const c of m[2]) pc += c === "#" ? 1 : -1;
  const midi = 12 * ((m[3] === undefined ? 4 : +m[3]) + 1) + pc;
  return midi >= 16 && midi <= 112 ? midi : null;
}

// ---------- 和弦、调 ----------
const ROOTS = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, Fb: 4, "E#": 5, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11, Cb: 11, "B#": 0 };
export function chordInfo(sym) {
  const s = String(sym || "").trim().replace(/♭/g, "b").replace(/♯/g, "#");
  const m = /^([A-G](?:#|b)?)(.*)$/.exec(s);
  if (!m) return null;
  const root = ROOTS[m[1]] ?? 0, bass = /\/([A-G](?:#|b)?)$/.exec(m[2]);
  // 同一个和弦有好多写法：Maj7 maj7 M7 ma7 Δ、Min7 mi7 -7、(♭9)……先统一成一种
  const q = (bass ? m[2].slice(0, -bass[0].length) : m[2]).replace(/[\s(),]+/g, "").replace(/major|maj|ma(?=\d|$)/gi, "maj").replace(/minor|min|mi(?=\d|$)/gi, "m").replace(/^-/, "m").replace(/[Δ△](?=\d)/g, "maj").replace(/[Δ△]/g, "maj7").replace(/M(?=\d|$)/g, "maj");
  const minor = /^m(?!aj)/.test(q), dim = /^(dim|o|°)/.test(q), half = /ø|^m7b5/.test(q), aug = /aug|\+|#5/.test(q), power = /^5/.test(q);
  const sus2 = /sus2/.test(q), sus4 = /sus4?(?!2)/.test(q) && !sus2, alt = /alt/.test(q);
  const t = power ? [0, 7] : [0, sus2 ? 2 : sus4 ? 5 : minor || dim || half ? 3 : 4, dim || half || /b5/.test(q) ? 6 : aug || alt ? 8 : 7];
  if (/maj(7|9|11|13)/.test(q)) t.push(11); else if (/(dim|o|°)7/.test(q)) t.push(9); else if (/6/.test(q)) t.push(9); else if ((/7|ø|alt/.test(q) || /(?<![b#])(9|11|13)/.test(q)) && !/add/.test(q)) t.push(10);
  if (/9/.test(q) || alt) t.push(/b9/.test(q) || alt ? 13 : /#9/.test(q) ? 15 : 14);
  if (/11/.test(q)) t.push(/#11/.test(q) ? 18 : 17);
  if (/13/.test(q)) t.push(/b13/.test(q) ? 20 : 21);
  return { name: s, root, tones: t, minor: minor || dim || half, bass: bass ? ROOTS[bass[1]] : root, pcs: t.map((x) => (root + x) % 12) };
}
const MODES = {
  major: [0, 2, 4, 5, 7, 9, 11], ionian: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], aeolian: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10], locrian: [0, 1, 3, 5, 6, 8, 10],
  "harmonic minor": [0, 2, 3, 5, 7, 8, 11], "melodic minor": [0, 2, 3, 5, 7, 9, 11], "minor pentatonic": [0, 3, 5, 7, 10], "major pentatonic": [0, 2, 4, 7, 9], blues: [0, 3, 5, 6, 7, 10], "whole tone": [0, 2, 4, 6, 8, 10],
};
export function keyInfo(key) {
  const m = /^\s*([A-Ga-g])([#b♯♭]?)\s*(.*)$/.exec(String(key || ""));
  if (!m) return null;
  const tonic = ROOTS[m[1].toUpperCase() + m[2].replace("♯", "#").replace("♭", "b")] ?? 0;
  const w = m[3].toLowerCase().trim();
  const mode = Object.keys(MODES).sort((a, b) => b.length - a.length).find((k) => w.includes(k)) || (/^(m|min)\b/.test(w) || w === "m" ? "minor" : /pent/.test(w) ? "minor pentatonic" : "major");
  return { tonic, mode, pcs: MODES[mode].map((i) => (tonic + i) % 12), name: `${m[1].toUpperCase()}${m[2]} ${mode}` };
}

// 一串音最像哪个调（空歌里先哼一段时用：先听人唱的是什么调，而不是把人拉到某个默认调上）
export function guessKey(midis, weights = []) {
  const h = Array(12).fill(0);
  midis.forEach((m, i) => { h[((Math.round(m) % 12) + 12) % 12] += weights[i] || 1; });
  const last = midis.length ? ((Math.round(midis[midis.length - 1]) % 12) + 12) % 12 : 0, first = midis.length ? ((Math.round(midis[0]) % 12) + 12) % 12 : 0;
  let best = null;
  for (const mode of ["major", "minor"]) for (let t = 0; t < 12; t++) {
    let s = 0;
    for (let i = 0; i < 12; i++) s += MODES[mode].includes((i - t + 12) % 12) ? h[i] : -h[i] * 1.2;
    s += h[t] * 0.5 + h[(t + 7) % 12] * 0.25 + (last === t ? 0.8 : 0) + (first === t ? 0.3 : 0);
    if (!best || s > best.s) best = { s, name: `${NAMES[t]} ${mode}` };
  }
  return best?.name || "";
}

// ---------- 读一行 ----------
const tidy = (s) => String(s ?? "").replace(/[｜¦]/g, "|").replace(/♭/g, "b").replace(/♯/g, "#").replace(/[–—]/g, "-").trim();
function splitBeats(line, beats, cellsOf) {
  const parts = line.replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
  if (parts.length > 1) {
    // 一行里写了好几小节（拍数是整数倍）也认
    const out = [];
    for (let i = 0; i < parts.length; i += beats) out.push(parts.slice(i, i + beats).map(cellsOf));
    const tail = out[out.length - 1];
    if (out.length > 1 && tail.length < beats && tail.length <= beats / 2 && parts.length % beats !== 0) out.pop();
    else while (tail.length < beats) tail.push([]);
    return out;
  }
  // 没写竖线：按格子数平均切成几拍
  const cells = cellsOf(parts[0] || "");
  if (!cells.length) return [Array.from({ length: beats }, () => [])];
  if (cells.length % beats === 0) { const k = cells.length / beats; return [Array.from({ length: beats }, (_, i) => cells.slice(i * k, i * k + k))]; }
  if (cells.length > beats * 4 && cells.length <= beats * 4 + 3) return splitBeats(cells.slice(0, beats * 4).join(" "), beats, cellsOf);
  return [Array.from({ length: beats }, (_, i) => cells.slice(Math.floor((i * cells.length) / beats), Math.floor(((i + 1) * cells.length) / beats)))];
}
// 空拍、延长跟音名粘在一起（".A2"、"A2-"）也认，当成中间有空格
const loosen = (s) => s.replace(/([.\-_=~])(?=[A-Ga-g#.\-_=~])/g, "$1 ").replace(/([\d!?])(?=[.\-_=~])/g, "$1 ");
const pitchCells = (s) => loosen(s.replace(/[[(]([^\])]*)[\])]/g, (_, x) => x.trim().split(/[\s,+/]+/).join("+"))).split(/[\s,]+/).filter(Boolean);
const drumCells = (s) => [...s.replace(/\s+/g, "")];

// 有音高的声部 → [{ step, len, midi, vel }]（step、len 以十六分为 1）
export function readBars(lines, { beats = 4, swing = 0 } = {}) {
  const notes = [], bad = [];
  let hold = [], bar = 0;
  for (const raw of lines || []) {
    for (const bs of splitBeats(tidy(raw), beats, pitchCells)) {
      bs.forEach((cells, b) => {
        const n = cells.length || 1;
        for (let i = 0; i < n; i++) {
          const at = (bar * beats + b) * 4 + (i * 4) / n, len = 4 / n, tok = cells[i] || ".";
          if (tok === "-" || tok === "_" || tok === "=") { hold.forEach((x) => { x.len = at + len - x.at; }); continue; }
          hold = [];
          if (/^[.~rR0]$/.test(tok)) continue;
          const cutAt = /^#(\d+)([!?]*)$/.exec(tok);
          if (cutAt) { hold = [{ at, len, piece: +cutAt[1], vel: cutAt[2].includes("!") ? 1 : cutAt[2].includes("?") ? 0.48 : 0.78 }]; notes.push(...hold); continue; }
          const mk = /^(.*?)([!?]*)$/.exec(tok), vel = mk[2].includes("!") ? 1 : mk[2].includes("?") ? 0.48 : 0.78;
          const ms = mk[1].split("+").map(noteToMidi);
          if (ms.some((m) => m === null)) { bad.push(tok); if (ms.every((m) => m === null)) continue; }
          hold = [...new Set(ms.filter((m) => m !== null))].map((midi) => ({ at, len, midi, vel }));
          notes.push(...hold);
        }
      });
      bar++;
    }
  }
  return { bars: Math.max(1, bar), bad, notes: notes.map((n) => ({ step: swung(n.at, swing), len: Math.max(0.2, n.len), ...(n.piece ? { piece: n.piece } : { midi: n.midi }), vel: n.vel, grid: n.at })) };
}
export function readHits(lines, { beats = 4, swing = 0 } = {}) {
  const hits = [];
  let bar = 0;
  for (const raw of lines || []) {
    for (const bs of splitBeats(tidy(raw), beats, drumCells)) {
      bs.forEach((cells, b) => {
        const n = cells.length || 1;
        cells.forEach((c, i) => {
          const vel = c === "X" ? 1 : c === "x" ? 0.78 : /[oO]/.test(c) ? 0.42 : 0;
          if (!vel) return;
          const at = (bar * beats + b) * 4 + (i * 4) / n;
          hits.push({ step: swung(at, swing), grid: at, vel });
        });
      });
      bar++;
    }
  }
  return { bars: Math.max(1, bar), hits };
}
// 摇摆：后半拍的十六分往后拖（0.33 = 三连音那种）
const swung = (at, sw) => (sw && Math.abs((at % 2) - 1) < 1e-6 ? at + sw : at);

// 音符 → 一行一小节（哼出来的旋律也要写给模型看，它才接得下去）
export function notesToBars(notes, bars, beats = 4) {
  const cells = Array(bars * beats * 4).fill(".");
  for (const n of [...notes].sort((a, b) => a.step - b.step)) {
    const s = Math.round(n.step), L = Math.max(1, Math.round(n.len));
    if (s >= cells.length) continue;
    cells[s] = cells[s] === "." || cells[s] === "-" ? midiName(n.midi) : `${cells[s]}+${midiName(n.midi)}`;
    for (let k = 1; k < L && s + k < cells.length; k++) if (cells[s + k] === ".") cells[s + k] = "-";
  }
  return Array.from({ length: bars }, (_, b) => Array.from({ length: beats }, (_, q) => cells.slice((b * beats + q) * 4, (b * beats + q) * 4 + 4).map((c) => (c.includes("+") ? `[${c}]` : c)).join(" ")).join(" | "));
}

// ---------- 音色和混音：只夹范围，不给风格 ----------
const S = { detune: [0, 60], octave2: [-24, 24], mix2: [0, 1], unison: [1, 5], spread: [0, 1], fmRatio: [0.25, 14], fmAmount: [0, 12], fmDecay: [0.01, 6], noise: [0, 1], attack: [0.001, 3], decay: [0.01, 6], sustain: [0, 1], release: [0.01, 6], cutoff: [80, 16000], reso: [0, 1], envAmt: [-4, 5], envDecay: [0.01, 4], vibRate: [0, 12], vibDepth: [0, 120], glide: [0, 0.6], drive: [0, 1] };
const D = { attack: [0, 0.4], grain: [0, 1], pitch: [0, 8000], drop: [0.25, 8], toneDecay: [0.005, 2], tone: [0, 1], noise: [0, 1], noiseHz: [100, 14000], noiseQ: [0.2, 12], noiseDecay: [0.005, 2], click: [0, 1], metal: [0, 1], drive: [0, 1] };
const M = { level: [0, 1], pan: [-1, 1], bright: [0, 1], space: [0, 1], echo: [0, 1], chorus: [0, 1], phaser: [0, 1], trem: [0, 1], duck: [0, 1] };
const WAVES = ["sine", "triangle", "saw", "square", "pulse", "organ", "noise"];
const pick = (o, spec) => { const r = {}; for (const k in spec) { const v = num(o?.[k], ...spec[k], undefined); if (v !== undefined) r[k] = +v.toFixed(4); } return r; };
const wave = (w) => { const x = String(w || "").toLowerCase().replace("sawtooth", "saw"); return WAVES.includes(x) ? x : undefined; };
const def = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
export const readSound = (o) => def({ wave: wave(o?.wave), wave2: wave(o?.wave2), ...pick(o, S) });
export const readDrumSound = (o) => def({ ...pick(o, D), clap: o?.clap === true ? true : o?.clap === false ? false : undefined });
export const readMix = (o) => def({ ...pick(o, M), leslie: ["off", "slow", "fast"].includes(o?.leslie) ? o.leslie : undefined });
const P = { tune: [0, 1], tight: [0, 1], pitch: [-24, 24], body: [-1, 1], every: [1, 16], hit: [1, 64], clean: [0, 1], ring: [0, 3000], crush: [0, 1] };
const readVocoder = (o) => (o === undefined || o === null ? undefined : typeof o === "object" ? def({ mix: num(o.mix, 0, 1, o.notes ? undefined : 1), notes: o.notes ? (Array.isArray(o.notes) ? o.notes.join(" ") : String(o.notes)).replace(/\+/g, " ").slice(0, 40) : undefined }) : { mix: o === true ? 1 : num(o, 0, 1, 0) });
const readGate = (o) => (o === undefined || o === null ? undefined : (Array.isArray(o) ? o.join(" | ") : String(o)).replace(/\//g, "|").replace(/[^Xxo.\-| ]/g, "").slice(0, 300).trim());
export const readSample = (o) => def({ ...pick(o, P), vocoder: readVocoder(o?.vocoder), gate: readGate(o?.gate), fit: o?.fit === "chord" ? "chord" : o?.fit ? "key" : undefined, harmony: Array.isArray(o?.harmony) ? o.harmony.map((x) => num(x, -24, 24, null)).filter((x) => x !== null).slice(0, 5) : undefined, reverse: typeof o?.reverse === "boolean" ? o.reverse : undefined });
// 在原来的上面改：关掉的效果就从谱里拿掉
function blend(had, o) {
  const n = readSample(o), r = { ...had, ...n };
  if (n.vocoder) r.vocoder = { mix: 1, ...(had.vocoder || {}), ...n.vocoder };
  if (!(r.vocoder?.mix > 0.02)) delete r.vocoder;
  for (const k of ["clean", "ring", "crush"]) if (!(r[k] > 0.005)) delete r[k];
  if (!/[xXo]/.test(r.gate || "")) delete r.gate;
  if (r.fit !== "chord") delete r.fit;
  return r;
}
const R = { tune: [-24, 24], length: [0, 1], soft: [0, 1] };
// 用真录音。写成一个字符串也认；没写编号就是改手上这件；编号认不出来返回 null
const readReal = (o, kind, old) => { const q = typeof o === "string" ? { id: o } : o || {}, id = q.id ? realId(q.id, kind) : old?.id; return id ? { ...(old?.id === id ? old : {}), id, ...pick(q, R) } : null; };
const has = (o, keys) => keys.some((k) => o?.[k] !== undefined && o[k] !== null), KEEP = ["attack", "release", "cutoff", "drive"]; // 真乐器上还管用的几项
const isSynth = (o) => has(o, ["wave", "wave2", "octave2", "fmRatio", "fmAmount"]), isBuilt = (o) => has(o, ["pitch", "tone", "noise", "metal", "click", "clap"]);
// 录音本身的资料（多长、有几个声音、各唱的什么音），剪下来的时候量好，跟着谱走
const FACTS = ["clip", "secs", "at", "sps", "sounds", "notes", "key", "words"];
const facts = (o) => def(Object.fromEntries(FACTS.map((k) => [k, o?.[k] ?? undefined])));
const asSung = (L) => L.length === 1 && /^as\b|^whole|^原样|^整句/i.test(L[0]);
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || "").trim()) ? String(c).trim().toLowerCase() : undefined);
const lines = (b) => (Array.isArray(b) ? b : typeof b === "string" ? b.split(/\n/) : []).map((x) => String(x ?? "").trim()).filter(Boolean).slice(0, 16);

// ---------- 把模型交回来的改动合进谱里 ----------
// 只动它写了的字段；写坏的地方不悄悄换成别的，记进 warn，界面上照实说。
export function applyEdit(score, edit, { from = "model" } = {}) {
  const s = JSON.parse(JSON.stringify({ ...EMPTY, ...score })), warn = [], e = edit || {}, g = e.song || {};
  if (g.title) s.title = String(g.title).slice(0, 40);
  const bpm = num(g.bpm, 40, 200, undefined); if (bpm) s.bpm = Math.round(bpm);
  if (g.key && keyInfo(g.key)) s.key = keyInfo(g.key).name;
  const beats = num(g.beats, 2, 7, undefined); if (beats) s.beats = Math.round(beats);
  const swing = num(g.swing, 0, 0.5, undefined); if (swing !== undefined) s.swing = +swing.toFixed(3);
  if (Array.isArray(g.chords) && g.chords.length) {
    const ok = g.chords.map((c) => (typeof c === "object" && c ? c : { name: c })).map((c, i) => ({ name: String(c.name || "").trim(), bars: Math.round(num(c.bars ?? g.chordBars?.[i], 1, 8, 1)) })).filter((c) => { const good = chordInfo(c.name); if (!good) warn.push(`和弦「${c.name}」没认出来`); return good; });
    if (ok.length) s.chords = ok.slice(0, 16);
  }
  const pal = (e.scene?.palette || []).map(hex).filter(Boolean).slice(0, 3);
  if (pal.length) s.palette = pal;

  // 要用哪段录音：这次新剪的自带资料；说的是歌里已有的，就从那一轨抄过来
  const factsOf = (o) => (o?.sounds ? facts(o) : facts((() => { for (const x of s.tracks) { if (x.sample?.clip === o?.clip) return x.sample; if (x.voice?.clip === o?.clip) return x.voice; for (const d of x.drums || []) if (d.sample?.clip === o?.clip) return d.sample; } })()));
  for (const t of e.tracks || []) {
    const id = String(t?.id || t?.name || "").trim().slice(0, 24);
    if (!id) continue;
    let i = s.tracks.findIndex((x) => x.id === id);
    if (i < 0) i = s.tracks.findIndex((x) => x.name === id || (t.name && x.name === t.name));
    if (t.remove) { if (i >= 0) s.tracks.splice(i, 1); else warn.push(`想拿掉「${t.name || id}」，但歌里没有这一轨`); continue; }
    const old = i >= 0 ? s.tracks[i] : null;
    const n = old ? { ...old } : { id, name: id, sound: {}, mix: {}, from };
    if (t.name) n.name = String(t.name).slice(0, 16);
    if (LOOKS.includes(t.look)) n.look = t.look;
    if (hex(t.color)) n.color = hex(t.color);
    n.sound = { ...n.sound, ...readSound(t.sound) };
    n.mix = { ...n.mix, ...readMix(t.mix) };
    if (Array.isArray(t.dyn)) { const d = t.dyn.map((x) => num(x, 0, 1, null)).filter((x) => x !== null).slice(0, 32); if (d.length) n.dyn = d; }
    let L = lines(t.bars);
    if (t.voice) n.voice = facts(t.voice);
    if (t.sung) delete n.sample; // 改成旋律了：不再放原声
    else if (t.sample) {
      const had = n.sample, f = t.sample.clip && t.sample.clip !== had?.clip ? factsOf(t.sample) : facts(had);
      if (!f.clip) warn.push(`「${n.name}」要用的那段录音没找到`);
      else { n.sample = blend({ ...(had?.clip === f.clip ? had : {}), ...f }, t.sample); n.from = "voice"; if (had?.clip !== f.clip || !L.length) delete n.notes; if (had && had.clip !== f.clip && !L.length) delete n.bars; }
    }
    if (t.real && !t.drums?.length) {
      const r = readReal(t.real, "notes", n.real);
      if (!r) warn.push(`柜子里没有「${t.real.id || t.real}」这件乐器`);
      else { if (n.real?.id !== r.id) n.sound = readSound(t.sound); n.real = r; delete n.sample; } // 换了乐器：上一件的起音、明暗不带过来
    } else if (n.real && (t.sample || isSynth(t.sound))) { delete n.real; n.sound = readSound(t.sound); }
    if (n.sample && asSung(L)) { delete n.bars; delete n.notes; L = []; }
    if (L.length) {
      const r = readBars(L, s);
      if (r.notes.length) { n.bars = L; delete n.notes; delete n.lenBars; if (!n.sample) n.from = from; if (r.bad.length) warn.push(`「${n.name}」里有 ${r.bad.length} 个音没看懂：${[...new Set(r.bad)].slice(0, 4).join(" ")}`); }
      else warn.push(`「${n.name}」交回来的谱是空的，没用它`);
    }
    if (Array.isArray(t.notes) && t.notes.length) { n.notes = t.notes; n.lenBars = t.lenBars || 1; delete n.bars; n.from = t.from || "sung"; }
    if (Array.isArray(t.drums) && t.drums.length) {
      const lanes = old?.drums ? old.drums.map((x) => ({ ...x })) : [];
      for (const d of t.drums) {
        const name = String(d?.name || "").trim().slice(0, 12); if (!name) continue;
        const k = lanes.findIndex((x) => x.name === name);
        if (d.remove) { if (k >= 0) lanes.splice(k, 1); continue; }
        const lane = k >= 0 ? lanes[k] : { name, sound: {}, bars: [] };
        lane.sound = { ...lane.sound, ...readDrumSound(d.sound) };
        if (d.sample) { const f = d.sample.clip && d.sample.clip !== lane.sample?.clip ? factsOf(d.sample) : facts(lane.sample); if (f.clip) lane.sample = blend({ ...(lane.sample || {}), ...f }, d.sample); else warn.push(`「${name}」要用的那段录音没找到`); }
        else if (d.sound && lane.sample && !d.real) delete lane.sample; // 换回合成的鼓
        if (d.real) { const r = readReal(d.real, "hits", lane.real); if (r) { lane.real = r; delete lane.sample; } else warn.push(`柜子里没有「${d.real.id || d.real}」这件鼓`); }
        else if (lane.real && (d.sample || isBuilt(d.sound))) { delete lane.real; lane.sound = readDrumSound(d.sound); }
        const lv = num(d.level, 0, 1, undefined); if (lv !== undefined) lane.level = lv;
        const b = lines(d.bars);
        if (b.length && readHits(b, s).hits.length) lane.bars = b;
        if (k < 0) { if (lane.bars.length) lanes.push(lane); else warn.push(`「${n.name}」的${name}没写节奏`); }
      }
      if (lanes.length) { n.drums = lanes.slice(0, 10); n.look = "drums"; if (L.length === 0 && !n.notes) delete n.bars; }
    }
    if (!n.bars && !n.notes && !n.drums && !n.sample) { if (!t.sung) warn.push(`「${n.name}」没写音符`); if (!old && !t.sung) continue; if (!old) { n.pending = true; } }
    else delete n.pending;
    if (i >= 0) s.tracks[i] = n; else s.tracks.push(n);
  }
  if (s.tracks.length > 12) { warn.push("声部超过 12 个，最早的几个没放进来"); s.tracks = s.tracks.slice(-12); }
  return { score: s, warn };
}

// ---------- 边写边收 ----------
// 模型的回复是一段一段流过来的。把已经写完的字段拿出来；没写完的数组，拿出里面已经写完的几项。
export function partialTake(raw) {
  const s = String(raw || "").replace(/```(?:json)?/gi, ""), out = {};
  let i = s.indexOf("{") + 1;
  if (!i) return out;
  const skip = (re) => { while (i < s.length && re.test(s[i])) i++; };
  // 从 k 开始的一个值在哪里结束；还没写完返回 -1
  const endOf = (k) => {
    let depth = 0, q = false;
    for (let j = k; j < s.length; j++) {
      const c = s[j];
      if (q) { if (c === "\\") j++; else if (c === '"') { q = false; if (!depth) return j + 1; } continue; }
      if (c === '"') q = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { if (!depth) return j; if (--depth === 0) return j + 1; }
      else if (!depth && c === ",") return j;
    }
    return -1;
  };
  const read = (a, b) => { try { return JSON.parse(s.slice(a, b)); } catch { return undefined; } };
  while (i < s.length) {
    skip(/[\s,]/);
    if (s[i] === "}") { out.done = true; break; }
    if (s[i] !== '"') break;
    const ke = endOf(i); if (ke < 0) break;
    const key = read(i, ke); i = ke; skip(/[\s:]/);
    if (i >= s.length) break;
    const ve = endOf(i);
    if (ve >= 0) { const v = read(i, ve); if (v !== undefined) out[key] = v; i = ve; continue; }
    if (s[i] === "[") { const list = []; i++; for (;;) { skip(/[\s,]/); const e = i < s.length && s[i] !== "]" ? endOf(i) : -1; if (e < 0) break; const v = read(i, e); if (v !== undefined) list.push(v); i = e; } out[key] = list; out.writing = key; }
    break;
  }
  return out;
}

// ---------- 编译成引擎能直接奏的样子 ----------
export function compile(score) {
  const beats = score.beats || 4, barSteps = beats * 4, opt = { beats, swing: score.swing || 0 };
  const chordOf = [];
  for (const c of score.chords || []) for (let i = 0; i < c.bars; i++) chordOf.push(c.name);
  const make = (t, around) => {
    let pattern = [], bars = 1, lay = null;
    const whole = t.sample && !t.bars && !t.notes && !t.drums;
    if (whole) { // 整句照唱：每个音落在哪一格，跟着录音走
      lay = layPhrase(t.sample, { sps: 60 / (score.bpm || 96) / 4, barSteps, loopBars: around }); bars = lay.bars;
      const L = bars * barSteps, up = Math.round(t.sample.pitch || 0), list = t.sample.notes?.length ? t.sample.notes : (t.sample.sounds || []).map((q) => ({ ...q, midi: 60 }));
      pattern = list.map((q) => { const a = (((lay.start + lay.stepOf(q.t)) % L) + L) % L; return { step: a, len: Math.max(0.3, lay.stepOf(q.end) - lay.stepOf(q.t)), midi: Math.round(q.midi) + up, vel: 0.4 + 0.6 * (q.lv ?? 0.7), grid: Math.round(a * 4) / 4 }; });
    } else if (t.notes) { bars = t.lenBars || 1; pattern = t.notes.map((n) => ({ ...n, grid: n.step })); }
    else if (t.bars) { const r = readBars(t.bars, opt); bars = r.bars; pattern = r.notes; }
    if (t.drums) t.drums.forEach((d, lane) => {
      const r = readHits(d.bars, opt); bars = Math.max(bars, r.bars);
      const reps = Math.max(1, Math.round(bars / r.bars));
      for (let k = 0; k < reps; k++) r.hits.forEach((h) => pattern.push({ step: h.step + k * r.bars * barSteps, grid: h.grid + k * r.bars * barSteps, len: 1, lane, name: d.name, vel: h.vel * (d.level ?? 0.8) / 0.8, force: h.vel }));
    });
    if (t.sample) for (const n of pattern) if (n.piece) n.midi = pieceNote(t.sample, n.piece);
    const L = bars * barSteps, dyn = t.dyn?.length ? t.dyn : null;
    if (dyn) pattern = pattern.map((n) => { const k = 0.25 + 0.95 * curve(dyn, n.grid / L); return { ...n, vel: n.vel * k, ...(n.force ? { force: n.force * k } : {}) }; });
    pattern.sort((a, b) => a.step - b.step);
    const at = {}; for (const n of pattern) if (n.midi != null) at[n.grid] = (at[n.grid] || 0) + 1;
    for (const n of pattern) if (n.midi != null) n.poly = at[n.grid];
    // 前一个音正好接到这个音：滑过去（音色里开了 glide 才有）
    if (t.sound?.glide) for (let i = 1; i < pattern.length; i++) { const p = pattern[i - 1], n = pattern[i]; if (n.midi && p.midi && p.step !== n.step && Math.abs(p.grid + p.len - n.grid) < 0.02) n.glide = p.midi; }
    const ms = pattern.filter((n) => n.midi != null).map((n) => n.midi).sort((a, b) => a - b);
    const mid = ms.length ? ms[ms.length >> 1] : 60;
    return { ...t, pattern, ...(lay ? { lay } : {}), lenBars: bars, lenSteps: L, lo: ms[0] ?? null, hi: ms[ms.length - 1] ?? null, mid, look: t.look || guessLook(t, pattern, mid, L), laneKind: (t.drums || []).map(drumKind) };
  };
  // 整句照唱的要知道歌转一圈是几小节，所以等别的都算好再算它
  const list = score.tracks || [], isWhole = (t) => t.sample && !t.bars && !t.notes && !t.drums, rest = list.map((t) => (isWhole(t) ? null : make(t, 0))), around = chordOf.length || Math.max(0, ...rest.map((t) => t?.lenBars || 0));
  const tracks = list.map((t, i) => rest[i] || make(t, around));
  const longest = Math.max(1, ...tracks.map((t) => t.lenBars));
  return { ...score, beats, barSteps, chordOf, loopBars: chordOf.length || longest, tracks };
}
// 切开的一片画在什么高度：唱的按它的音高，没有音高的一片一个高度
function pieceNote(s, k) { const q = s.sounds?.[k - 1]; if (!q) return 60; const n = (s.notes || []).filter((x) => x.t >= q.t - 0.03 && x.t < q.end).sort((a, b) => b.end - b.t - (a.end - a.t))[0]; return Math.round(n ? n.midi + (s.pitch || 0) : 58 + ((k * 5) % 12)); }
// 一条鼓线算哪一类。先看它自己的声音参数，看不出来再看名字
export function drumKind(d) {
  const x = d.sound || {}, n = String(d.name || "").toLowerCase();
  if (d.real) return realKind(d.real.id);
  if (/kick|底鼓|bass ?drum|大鼓|咚/.test(n)) return "kick";
  if (/snare|clap|rim|军鼓|拍手|边击|响指|snap/.test(n)) return "snare";
  if (/hat|镲|shaker|沙锤|tamb|铃鼓|ride|cymbal/.test(n)) return "hat";
  if ((x.pitch || 0) > 25 && x.pitch < 95 && (x.tone ?? 0.8) > 0.4 && !x.clap) return "kick";
  if (x.clap || ((x.noise || 0) > 0.4 && (x.noiseHz || 3000) < 4500)) return "snare";
  if ((x.metal || 0) > 0.2 || ((x.noise || 0) > 0.3 && (x.noiseHz || 0) >= 4500)) return "hat";
  return "perc";
}
const curve = (d, x) => { if (d.length === 1) return d[0]; const p = clamp(x, 0, 0.9999) * (d.length - 1), i = Math.floor(p); return d[i] + (d[i + 1] - d[i]) * (p - i); };
// 模型没说长什么样：按音区和疏密配一个形状（只影响画面）
function guessLook(t, pattern, mid, L) {
  if (t.drums) return "drums";
  if (t.from === "sung" || (t.sample && !t.bars)) return "tube";
  if (mid < 50) return "road";
  const chordy = pattern.some((n, i) => pattern[i + 1]?.step === n.step), dense = pattern.length / Math.max(1, L / 16);
  if (chordy) return pattern.some((n) => n.len >= 6) ? "bars" : "petals";
  return dense > 6 ? "beads" : dense > 3 ? "shards" : "tube";
}

// ---------- 给模型看的谱（跟它交回来的写法一样） ----------
// 录音在歌里唱出来的是哪几个音、每个字落在哪一格。模型看着它配和弦、配节奏
export function voiceFacts(x, c, comp) {
  const s = x.sample, N = comp.chordOf.length, B = comp.barSteps, chordAt = (st) => (N ? chordInfo(comp.chordOf[((Math.floor(st / B) % N) + N) % N])?.pcs || [] : []), out = {};
  if (s.notes?.length) { const p = tunePlan(s, c?.lay, { scale: keyInfo(comp.key)?.pcs || null, chordAt }); out.sings = s.notes.map((n, i) => midiName(Math.round(n.midi + p.shifts[i] + (s.pitch || 0)))).slice(0, 40).join(" "); }
  if (c?.lay && c.lay.bars <= 8) { const cells = Array.from({ length: c.lay.bars }, () => Array(B).fill(".")); for (const o of s.sounds || []) { const st = ((Math.round(c.lay.start + c.lay.stepOf(o.t)) % c.lay.len) + c.lay.len) % c.lay.len; cells[Math.floor(st / B)][st % B] = "x"; } out.lands = cells.map((b) => Array.from({ length: B / 4 }, (_, k) => b.slice(k * 4, k * 4 + 4).join(" ")).join(" | ")).join(" / "); }
  return out;
}
export function scoreForModel(score) {
  const s = score || EMPTY;
  if (!s.tracks.length && !s.chords.length) return "(empty: nothing is playing and nothing has been decided yet)";
  const t = s.tracks.map((x) => {
    const alone = compile({ ...s, tracks: [x] }), c = alone.tracks[0];
    return def({ id: x.id, name: x.name, look: x.look, color: x.color, from: x.from === "sung" ? `sung by them${x.voice ? `, the recording itself is clip "${x.voice.clip}"` : ""}` : undefined,
      sample: x.sample ? def({ clip: x.sample.clip, secs: x.sample.secs, words: x.sample.words || undefined, pieces: x.sample.sounds?.length, ...(x.drums ? {} : voiceFacts(x, c, alone)), ...readSample(x.sample) }) : undefined, real: x.drums ? undefined : x.real, sound: ((q) => (Object.keys(q).length ? q : undefined))(x.real && !x.drums ? pick(x.sound, Object.fromEntries(KEEP.map((k) => [k, S[k]]))) : x.sound || {}), mix: Object.keys(x.mix || {}).length ? x.mix : undefined, dyn: x.dyn, bars: x.notes ? notesToBars(x.notes, c.lenBars, s.beats) : x.bars || (x.sample && !x.drums ? ["as sung"] : undefined), drums: x.drums?.map((d) => (d.real ? { ...d, sound: undefined } : d.sample ? { ...d, sound: undefined, sample: def({ clip: d.sample.clip, ...readSample(d.sample) }) } : d)) });
  });
  return JSON.stringify({ song: def({ title: s.title || undefined, bpm: s.bpm, key: s.key, beats: s.beats, swing: s.swing || undefined, chords: s.chords.map((c) => c.name), chordBars: s.chords.map((c) => c.bars) }), tracks: t, palette: s.palette.length ? s.palette : undefined });
}

// ---------- 前后两份谱差在哪 ----------
const keyOf = (n) => `${n.grid.toFixed(2)}:${n.piece ? `#${n.piece}` : n.midi ?? n.name}`;
export function diffTrack(a, b) {
  const L = Math.max(a?.lenSteps || 0, b?.lenSteps || 0), per = (t) => { if (!t) return []; const out = []; for (let k = 0; k * t.lenSteps < L; k++) t.pattern.forEach((n) => out.push({ ...n, grid: n.grid + k * t.lenSteps, step: n.step + k * t.lenSteps })); return out; };
  const A = per(a), B = per(b), ka = new Set(A.map(keyOf)), kb = new Set(B.map(keyOf));
  return { len: L, gone: A.filter((n) => !kb.has(keyOf(n))), added: B.filter((n) => !ka.has(keyOf(n))), kept: B.filter((n) => ka.has(keyOf(n))) };
}
export function diffScores(before, after) {
  const A = compile(before), B = compile(after), song = [], tracks = [];
  if ((A.bpm || null) !== (B.bpm || null) && B.bpm) song.push({ what: "速度", from: A.bpm ? `${A.bpm}` : "", to: `${B.bpm} BPM` });
  if (A.key !== B.key && B.key) song.push({ what: "调", from: A.key, to: B.key });
  if (A.beats !== B.beats) song.push({ what: "拍子", from: `${A.beats}/4`, to: `${B.beats}/4` });
  if ((A.swing || 0) !== (B.swing || 0)) song.push({ what: "摇摆", from: `${Math.round((A.swing || 0) * 100)}%`, to: `${Math.round((B.swing || 0) * 100)}%` });
  const ch = (s) => (s.chords || []).map((c) => (c.bars > 1 ? `${c.name}×${c.bars}` : c.name)).join(" → ");
  if (ch(A) !== ch(B) && ch(B)) song.push({ what: "和弦", from: ch(A), to: ch(B) });
  for (const t of B.tracks) {
    if (t.pending) continue;
    const old = A.tracks.find((x) => x.id === t.id && !x.pending);
    const d = diffTrack(old, t);
    if (!old) { tracks.push({ op: "add", id: t.id, name: t.name, color: t.color, now: t, ...d }); continue; }
    const words = [...soundWords(old, t), ...mixWords(old, t)].sort((p, q) => q.k - p.k).filter((x, i, a) => a.findIndex((y) => y.w === x.w) === i);
    const bars = [...new Set([...d.gone, ...d.added].map((n) => Math.floor(n.grid / B.barSteps) + 1))].sort((x, y) => x - y);
    if (d.gone.length || d.added.length || words.length) tracks.push({ op: "change", id: t.id, name: t.name, color: t.color, was: old, now: t, words, bars, ...d });
  }
  for (const t of A.tracks) if (!t.pending && !B.tracks.some((x) => x.id === t.id)) tracks.push({ op: "remove", id: t.id, name: t.name, color: t.color, was: t, len: t.lenSteps, gone: t.pattern, added: [], kept: [] });
  return { song, tracks, barSteps: B.barSteps };
}

const CN_WAVE = { sine: "正弦", triangle: "三角", saw: "锯齿", square: "方波", pulse: "窄脉冲", organ: "风琴", noise: "噪声" };
const pct = (v) => `${Math.round(v * 100)}%`, sec = (v) => (v < 1 ? `${Math.round(v * 1000)} 毫秒` : `${(+v).toFixed(1)} 秒`), hz = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`);
// 每一条：w 人话，v 具体数值，k 大概有多明显（排序用）
function soundWords(a, b) {
  const x = a.sound || {}, y = b.sound || {}, out = [];
  const rel = (k, d, up, down, fmt, min, weight) => { const p = x[k] ?? d, q = y[k] ?? d, r = Math.max(p, q) / Math.max(1e-6, Math.min(p, q)); if (p === q || r < min) return; out.push({ w: q > p ? up : down, v: `${fmt(p)} → ${fmt(q)}`, k: Math.min(2.5, Math.log2(r)) * weight }); };
  out.push(...realWords(a.real, b.real, "换成真的", "换回合成器"));
  if (!b.real && (x.wave || "") !== (y.wave || "") && y.wave) out.push({ w: `换成${CN_WAVE[y.wave]}波形`, v: x.wave ? `原来是${CN_WAVE[x.wave]}` : "", k: 1.6 });
  rel("cutoff", 6000, "更亮", "更暗", (v) => `${hz(v)} Hz`, 1.15, 1.2);
  rel("attack", 0.005, "起音更慢", "起音更快", sec, 1.4, 0.35);
  rel("release", 0.1, "尾巴更长", "尾巴更短", sec, 1.4, 0.4);
  rel("decay", 0.2, "衰减更慢", "衰减更快", sec, 1.4, 0.4);
  if (!b.real) rel("fmAmount", 0, "金属味更重", "金属味更轻", (v) => (+v).toFixed(1), 1.3, 0.5);
  rel("reso", 0.1, "共振更尖", "共振更平", pct, 1.4, 0.3);
  rel("drive", 0, "更脏", "更干净", pct, 1.3, 0.5);
  rel("vibDepth", 0, "颤音更明显", "颤音更小", (v) => `${Math.round(v)} 音分`, 1.4, 0.4);
  out.push(...sampleWords(a, b));
  for (const d of b.drums || []) { const o = (a.drums || []).find((q) => q.name === d.name); if (!o) out.push({ w: `多了${d.name}`, v: "", k: 3 }); else { const rw = realWords(o.real, d.real, "换成", "换回合成的"); out.push(...rw.map((q) => ({ ...q, w: `${d.name}${q.w}` }))); if (!rw.length && !d.real && JSON.stringify([o.sound, o.sample?.clip, o.sample && readSample(o.sample)]) !== JSON.stringify([d.sound, d.sample?.clip, d.sample && readSample(d.sample)])) out.push({ w: d.sample && !o.sample ? `${d.name}换成你录的声音` : `${d.name}换了声音`, v: "", k: 1.2 }); if ((o.level ?? 0.8) !== (d.level ?? 0.8)) out.push({ w: d.level === 0 ? `去掉${d.name}` : !o.level && o.level !== undefined ? `加回${d.name}` : `${d.name}${(d.level ?? 0.8) > (o.level ?? 0.8) ? "更响" : "更轻"}`, v: `${pct(o.level ?? 0.8)} → ${pct(d.level ?? 0.8)}`, k: 1 }); } }
  for (const o of a.drums || []) if (!(b.drums || []).some((q) => q.name === o.name)) out.push({ w: `去掉${o.name}`, v: "", k: 3 });
  return out;
}
// 真乐器换了哪件、怎么改的
function realWords(x, y, to, back) {
  if (!x && !y) return [];
  if (!y) return [{ w: back, v: "", k: 3 }];
  if (x?.id !== y.id) return [{ w: `${to}${realName(y.id)}`, v: "", k: 3 }];
  const d = (k, z, up, down, unit) => { const p = x[k] ?? z, q = y[k] ?? z; return p === q ? [] : [{ w: q > p ? up : down, v: `${unit(p)} → ${unit(q)}`, k: 1.3 }]; };
  return [...d("tune", 0, "调高了", "调低了", (v) => `${v} 个半音`), ...d("length", 1, "留得更长", "收得更短", pct), ...d("soft", 0, "更闷更柔", "更清脆", pct)];
}
// 采样怎么改的
function sampleWords(a, b) {
  const x = a.sample, y = b.sample, out = [], how = (t) => (t.bars || t.notes ? (/#\d/.test((t.bars || []).join(" ")) ? "切开重排" : "当乐器弹") : "整句照唱");
  if (!x && !y) return out;
  if (x && !y) return [{ w: "原声换成合成器", v: "", k: 3 }];
  if (!x) return [{ w: "换成你的原声", v: "", k: 3 }];
  if (x.clip !== y.clip) out.push({ w: "换成新录的", v: `${y.secs} 秒`, k: 3 });
  if (how(a) !== how(b)) out.push({ w: how(b), v: "", k: 2.5 });
  const d = (k, up, down, unit = (v) => pct(v), w = 2) => { const p = x[k] ?? 0, q = y[k] ?? 0; if (p !== q) out.push({ w: q > p ? up : down, v: `${unit(p)} → ${unit(q)}`, k: 1 + Math.abs(q - p) * (k === "pitch" ? 0.1 : 1) * w * 0.5 }); };
  d("tune", "音修得更准", "音更随意"); d("tight", "更贴拍子", "拍子更松"); d("pitch", "唱高了", "唱低了", (v) => `${v} 个半音`); d("body", "嗓子更细", "嗓子更粗"); d("every", "隔更久唱一遍", "转得更勤", (v) => (v ? `${v} 小节` : "自动"));
  const h = (s) => (s.harmony || []).join(" "); if (h(x) !== h(y)) out.push({ w: y.harmony?.length ? `叠了 ${y.harmony.length} 层和声` : "去掉和声", v: h(y), k: 2 });
  d("clean", "底噪去得更干净", "少去一点底噪"); d("crush", "数码破碎更多", "数码破碎更少");
  { const p = x.vocoder?.mix || 0, q = y.vocoder?.mix || 0; if (!p && q) out.push({ w: "变成机器人声", v: pct(q), k: 3 }); else if (p && !q) out.push({ w: "去掉机器人声", v: "", k: 3 }); else if (p !== q) out.push({ w: q > p ? "机器人声更重" : "机器人声更轻", v: `${pct(p)} → ${pct(q)}`, k: 2 }); else if (q && x.vocoder.notes !== y.vocoder.notes) out.push({ w: "机器人声换了几个音", v: y.vocoder.notes === "chord" ? "跟着和弦" : y.vocoder.notes || "跟着你唱的", k: 2 }); }
  if ((x.ring || 0) !== (y.ring || 0)) out.push({ w: y.ring ? "金属感" : "去掉金属感", v: y.ring ? `${Math.round(y.ring)} Hz` : "", k: 2 });
  if ((x.fit || "") !== (y.fit || "")) out.push({ w: y.fit ? "音跟着和弦走" : "音只跟着调", v: "", k: 3 });
  if ((x.gate || "") !== (y.gate || "")) out.push({ w: !y.gate ? "不切了，连着放" : x.gate ? "换了切法" : "原地切出间隙", v: "", k: 3 });
  if (!!x.reverse !== !!y.reverse) out.push({ w: y.reverse ? "倒着放" : "正着放", v: "", k: 2 });
  return out;
}
const MIX_CN = { level: ["音量更大", "音量更小", 6], bright: ["更亮", "更暗", 3], space: ["混响更多", "混响更少", 2.5], echo: ["回声更多", "回声更少", 3], chorus: ["合唱更多", "合唱更少", 1.5], phaser: ["移相更多", "移相更少", 2], trem: ["抖动更多", "抖动更少", 2], duck: ["跟着底鼓让得更多", "跟着底鼓让得更少", 1] };
const MIX_0 = { level: 0.7, bright: 0.5, space: 0.15, echo: 0, chorus: 0, phaser: 0, trem: 0, duck: 0 };
function mixWords(a, b) {
  const x = a.mix || {}, y = b.mix || {}, out = [];
  for (const k in MIX_CN) { const p = x[k] ?? MIX_0[k], q = y[k] ?? MIX_0[k]; if (Math.abs(p - q) >= 0.04) out.push({ w: MIX_CN[k][q > p ? 0 : 1], v: `${pct(p)} → ${pct(q)}`, k: Math.abs(p - q) * MIX_CN[k][2] }); }
  if ((x.leslie || "off") !== (y.leslie || "off")) out.push({ w: { off: "旋转喇叭关掉", slow: "旋转喇叭慢转", fast: "旋转喇叭快转" }[y.leslie || "off"], v: "", k: 1.6 });
  if (Math.abs((x.pan || 0) - (y.pan || 0)) >= 0.1) out.push({ w: `往${(y.pan || 0) > (x.pan || 0) ? "右" : "左"}挪`, v: "", k: Math.abs((x.pan || 0) - (y.pan || 0)) });
  if (JSON.stringify(a.dyn || []) !== JSON.stringify(b.dyn || []) && b.dyn?.length) out.push({ w: "音量起伏重画了", v: "", k: 0.9 });
  return out;
}
// 一轨是什么样子，用一句话说清（新加的声部用）
export function describeTrack(t, barSteps = 16) {
  if (t.drums) { const kits = [...new Set(t.drums.filter((d) => d.real && /\./.test(d.real.id) && !/^(shaker|clap)\./.test(d.real.id)).map((d) => realName(d.real.id)))]; return `${t.drums.map((d) => d.name).join("、")}${kits.length ? ` · ${kits.join(" + ")}` : ""} · ${t.lenBars} 小节一循环`; }
  if (t.sample) return `你录的声音 ${t.sample.secs} 秒${t.bars ? (t.pattern.some((n) => n.piece) ? "，切开重排" : "，当乐器弹") : ""} · ${t.lenBars} 小节一循环`;
  const n = new Set(t.pattern.map((x) => x.grid)).size, per = n / t.lenBars;
  const range = t.lo === null ? "" : t.lo === t.hi ? midiName(t.lo) : `${midiName(t.lo)} 到 ${midiName(t.hi)}`;
  return `${t.real ? `${realName(t.real.id)} · ` : ""}${t.lenBars} 小节一循环 · 每小节约 ${per < 1 ? per.toFixed(1) : Math.round(per)} 下 · ${range}`;
}
