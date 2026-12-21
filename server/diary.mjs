// diary.mjs — 每说一句存一格，以后可以逐句回放、核对。
// 一格 = data/logs/takes/<编号>/：take.json（听成了什么、怎么改的、改动前后的整首歌）、voice.*（录音）、pic-*.jpg（参考图）、wall0/wall1.jpg（画面前后）
// 剪进歌里的录音另外放在 data/logs/clips/，歌回放时要用。全部只在本机，data/ 不进仓库。
import fs from "node:fs";
import path from "node:path";

const ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/, CLIP = /^[a-z0-9]{4,24}$/, FILE = /^(voice\.(webm|wav|mp4|ogg)|pic-\d\.(jpg|png|webp)|wall[01]\.jpg)$/;
const EXT = { "audio/webm": "webm", "audio/wav": "wav", "audio/mp4": "mp4", "audio/ogg": "ogg", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const DIARY_MIME = { webm: "audio/webm", wav: "audio/wav", mp4: "audio/mp4", ogg: "audio/ogg", jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

export class Diary {
  constructor(dir) { this.dir = path.join(dir, "takes"); this.clips = path.join(dir, "clips"); this.cache = new Map(); }
  ok(id) { return ID.test(id || ""); }
  json(id) { return path.join(this.dir, id, "take.json"); }
  read(id) { try { return JSON.parse(fs.readFileSync(this.json(id), "utf8")); } catch { return null; } }
  // 往一格里添东西：先写临时文件再换上，断电也不会留半截
  add(id, patch) {
    if (!this.ok(id)) return null;
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    const now = { ...(this.read(id) || { id, ts: new Date().toISOString() }), ...patch, id }, f = this.json(id);
    fs.writeFileSync(`${f}.new`, JSON.stringify(now)); fs.renameSync(`${f}.new`, f);
    return now;
  }
  file(id, name, base64) { if (!this.ok(id) || !FILE.test(name) || !base64) return; fs.mkdirSync(path.join(this.dir, id), { recursive: true }); fs.writeFileSync(path.join(this.dir, id, name), Buffer.from(base64, "base64")); }
  // 一句话刚到：先把录音和图存下来，后面就算出错、关页面，这一句也还在
  begin(id, { audioBase64, mimeType, images = [], ...meta }) {
    if (!this.ok(id)) return;
    try {
      const voice = audioBase64 ? `voice.${EXT[(mimeType || "audio/webm").split(";")[0]] || "webm"}` : undefined, pics = images.map((p, i) => `pic-${i + 1}.${EXT[p.mimeType] || "jpg"}`);
      if (voice) this.file(id, voice, audioBase64);
      images.forEach((p, i) => this.file(id, pics[i], p.data || p.base64));
      this.add(id, { ...meta, voice, pics: pics.length ? pics : undefined, state: "running" });
    } catch (e) { console.warn("这一句没存下来：", e.message); }
  }
  // 从页面补上结果
  finish(id, { shots, ...patch }) {
    if (!this.ok(id)) return null;
    for (const [k, name] of [["before", "wall0.jpg"], ["after", "wall1.jpg"]]) if (shots?.[k]) this.file(id, name, shots[k]);
    return this.add(id, patch);
  }
  path(id, name) { const f = path.join(this.dir, id, name); return this.ok(id) && FILE.test(name) && fs.existsSync(f) ? f : null; }

  // 列表只要每格的概要；take.json 没变就用上次读的
  list(max = 400) {
    let ids = []; try { ids = fs.readdirSync(this.dir).filter((x) => ID.test(x)).sort().reverse().slice(0, max); } catch { /* 还没有 */ }
    const out = [];
    for (const id of ids) {
      let m; try { m = fs.statSync(this.json(id)).mtimeMs; } catch { continue; }
      let c = this.cache.get(id);
      if (c?.m !== m) { const t = this.read(id); if (!t) continue; c = { m, brief: brief(t) }; this.cache.set(id, c); }
      out.push(c.brief);
    }
    return out;
  }
  putClip(c) { if (!CLIP.test(c?.id || "")) return false; fs.mkdirSync(this.clips, { recursive: true }); const f = path.join(this.clips, `${c.id}.json`); if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(c)); return true; }
  clip(id) { const f = path.join(this.clips, `${id}.json`); return CLIP.test(id || "") && fs.existsSync(f) ? f : null; }
}
const brief = (t) => ({ id: t.id, ts: t.ts, source: t.source, label: t.label, ear: t.ear, secs: t.secs, ms: t.ms, heard: (t.heard || []).map(({ kind, use, text }) => ({ kind, use, text })), text: t.text, reply: t.reply, state: t.state, error: t.error, undone: t.undone, verdict: t.verdict, note: t.note, voice: !!t.voice, pics: t.pics?.length || 0, lines: t.lines, title: t.after?.title || t.before?.title, bpm: t.after?.bpm || t.before?.bpm, wall: t.wall ? { name: t.wall.name, op: t.wall.op } : undefined });
