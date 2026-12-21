// cabinet.mjs — 一柜子真乐器的录音（可选）。装了 FL Studio 的人跑一次 tools/make-cabinet.py，就能用它自带的鼓和钢琴录音。
// 录音不复制、不上传、不给课堂里的人：data/cabinet.json 只记文件位置和量好的数，用到哪段现读哪段。
// 没有这个文件，柜子就是空的，给模型的说明里也不提它，它照旧自己合成声音。
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// 给模型看的说明：只讲听起来怎样，用不用、用哪件由它定
const KITS = [
  ["groove", "short, very dry; kick a soft woody thump that small speakers can carry, snare fat and warm (snare2 crisper, snare3 looser with a tail), chunky hats: sits well under electronic music"],
  ["funk", "tight studio kit: deep round kick (little of it survives on laptop speakers), clear snare, crisp hats"],
  ["jazz", "open and natural: boomy kick that carries, lively snare in a room, long ringing cymbals"],
  ["rock", "fat and punchy, dry deep kick, thick snare, loud bright cymbals"],
];
const PIECE = "rim = rimshot, stick = cross-stick, hat = closed, half and open = hi-hat half and fully open, pedal = foot, tom1 is the highest";
const MACHINES = [["808", "deep long kick (hardly audible on laptop speakers), snappy thin snare"], ["909", "punchy house and techno machine"], ["707", "clean early house, crisp kick"], ["linn", "eighties pop and synthwave"]];
const SMALL = [["shaker.silk", "the softest: silky, sandy, behind the music"], ["shaker.egg", "small, warm, breathy"], ["shaker.round", "rounded, a little fuller"], ["shaker.sand", "brushed, long"], ["shaker.breath", "louder, airy"], ["tamb", "tambourine"], ["jingle", "sleigh bells"], ["clap.hands", "one person, warm"], ["clap.soft", "cupped palms"], ["clap.studio", "a few people, crisp"], ["clap.crowd", "a group in a room"], ["bongo"], ["conga"], ["cowbell"], ["woodblock"], ["clave"], ["triangle"], ["guiro"], ["chimes", "wind chimes"], ["bell", "small glass bell"]];
const TONES = [["piano", "grand, warm and full"], ["piano.bright", "grand, close and clear: house chords, pop"], ["piano.felt", "upright, muted, intimate"], ["rhodes", "soft bell-like electric piano"], ["epiano", "glassier electric piano"], ["bass.upright", "plucked double bass"], ["bass.electric", "picked, round, with some punch"], ["bass.deep", "dark and smooth"], ["bass.soft", "gentle, muted"], ["bass.slap", "bright and twangy"], ["guitar.jazz", "warm, clean"], ["guitar.clean", "electric, mellow"], ["guitar.steel", "steel strings, sparkling"], ["guitar.mute", "palm-muted, very short: funk"], ["strings", "a string section, slow to speak"], ["strings.warm", "strings with vibrato, closer"], ["brass"], ["woodwinds"], ["choir.ah"], ["choir.oo"]];

// FL 有时在 Ogg 里夹带第二条流（它自己的数据），浏览器解到那里会报错或者漏掉一截。只留声音那条流的页
function onlySound(d) {
  const keep = [], me = d.readUInt32LE(14);
  for (let i = 0; i + 27 <= d.length && d.toString("latin1", i, i + 4) === "OggS";) {
    const n = d[i + 26]; let len = 27 + n; for (let k = 0; k < n; k++) len += d[i + 27 + k];
    if (d.readUInt32LE(i + 14) === me) keep.push(d.subarray(i, i + len));
    i += len;
  }
  return Buffer.concat(keep);
}

export class Cabinet {
  constructor(file) {
    this.hits = {}; this.notes = {}; this.root = ""; this.why = "";
    try {
      const c = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!fs.existsSync(c.root)) throw new Error(`录音文件夹不在：${c.root}`);
      Object.assign(this, { hits: c.hits, notes: c.notes, root: c.root });
    } catch (e) { this.why = String(e.message || e); }
    this.unpacked = new Map(); // .wv 要解一次压，留在内存里
  }
  get size() { return Object.keys(this.hits).length + Object.keys(this.notes).length; }

  // 给浏览器：每件有几段、量好的起音、响度、音高。不带文件路径
  index() {
    const strip = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, z: v.z.map(({ f, ...z }) => z) }]));
    return { hits: strip(this.hits), notes: strip(this.notes) };
  }

  // 第 k 段的声音。FL 的 .wav 多数是 Ogg 套了个 wav 的壳，把壳剥掉浏览器就能解
  async sound(kind, id, k) {
    const z = this[kind === "notes" ? "notes" : "hits"][id]?.z?.[k]; if (!z) return null;
    const file = path.join(this.root, z.f); if (!fs.existsSync(file)) return null;
    if (file.endsWith(".wv")) {
      if (!this.unpacked.has(file)) this.unpacked.set(file, new Promise((ok, no) => execFile("ffmpeg", ["-v", "error", "-i", file, "-f", "wav", "-acodec", "pcm_s16le", "-"], { encoding: "buffer", maxBuffer: 64e6, windowsHide: true }, (e, out) => (e ? no(e) : ok(out)))));
      return { type: "audio/wav", body: await this.unpacked.get(file) };
    }
    const b = await fs.promises.readFile(file);
    for (let i = 12; i + 8 <= b.length;) { const n = b.readUInt32LE(i + 4); if (b.toString("latin1", i, i + 4) === "data") { const d = b.subarray(i + 8, i + 8 + n); if (d.toString("latin1", 0, 4) === "OggS") return { type: "audio/ogg", body: onlySound(d) }; break; } i += 8 + n + (n & 1); }
    return { type: "audio/wav", body: b };
  }

  // 写进提示词的那一段
  catalogue() {
    if (!this.size) return "";
    const say = (list, of) => list.filter(([k]) => of[k]).map(([k, d]) => (d ? `${k} (${d})` : k)).join(", "), pieces = (kit) => Object.keys(this.hits).filter((x) => x.startsWith(`${kit}.`)).map((x) => x.slice(kit.length + 1)).join(" ");
    return `Drum kits played by a person, up to 15 strengths of every drum, so o, x and X are really different strokes. Id = kit.piece (${PIECE}):
${KITS.filter(([k]) => pieces(k)).map(([k, d]) => `- ${k}: ${d}. Pieces: ${pieces(k)}`).join("\n")}
Drum machines, one recording per sound: ${MACHINES.filter(([k]) => pieces(k)).map(([k, d]) => `${k} (${d}: ${pieces(k)})`).join("; ")}.
Small percussion: ${say(SMALL, this.hits)}.
Pitched instruments: ${say(TONES, this.notes)}.`;
  }
}
