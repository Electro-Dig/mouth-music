// songs.mjs — 歌库。一首歌一个文件夹：data/songs/<编号>/song.json（整份谱 + 画面的代码）、cover.jpg；歌里用到的录音放在 data/songs/clips/。
// 只在本机，不进仓库。删掉的先挪到 data/songs/trash/，不是真删。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ID = /^\d{8}-\d{6}-[a-z0-9]{4}$/, CLIP = /^[a-z0-9]{4,24}$/;
const clipsIn = (s) => [...new Set((s?.tracks || []).flatMap((t) => [t.sample?.clip, t.voice?.clip, ...(t.drums || []).map((d) => d.sample?.clip)]).filter((x) => CLIP.test(x || "")))];
const music = (s) => crypto.createHash("sha1").update(JSON.stringify([s.bpm, s.key, s.beats, s.swing || 0, s.chords, s.tracks])).digest("hex").slice(0, 16); // 同一份音乐只存一首；改标题、换画面不算
const newId = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(3).toString("hex").slice(0, 4)}`; };

export class Songs {
  // borrow(id) = 录音原来放在哪（逐句存档那边），存歌的时候抄一份过来，清记录也不影响歌
  constructor(dir, borrow) { this.dir = dir; this.clips = path.join(dir, "clips"); this.trash = path.join(dir, "trash"); this.borrow = borrow; }
  file(id) { return path.join(this.dir, id, "song.json"); }
  read(id) { if (!ID.test(id || "")) return null; try { return JSON.parse(fs.readFileSync(this.file(id), "utf8")); } catch { return null; } }
  write(s) { fs.mkdirSync(path.join(this.dir, s.id), { recursive: true }); const f = this.file(s.id); fs.writeFileSync(`${f}.new`, JSON.stringify(s)); fs.renameSync(`${f}.new`, f); return s; }
  all() { let ids = []; try { ids = fs.readdirSync(this.dir).filter((x) => ID.test(x)); } catch { /* 还没有 */ } return ids.map((id) => this.read(id)).filter(Boolean).sort((a, b) => (a.ts < b.ts ? 1 : -1)); }
  list() {
    return this.all().map((s) => ({ id: s.id, ts: s.ts, title: s.title, auto: !!s.auto, note: s.note, bpm: s.score.bpm, key: s.score.key, tracks: s.score.tracks.map((t) => ({ name: t.name, color: s.colors?.[t.id] || t.color })), secs: s.secs, full: s.full, wall: s.wall?.world?.name, cover: this.cover(s.id) ? Math.round(fs.statSync(this.cover(s.id)).mtimeMs) : 0 }));
  }
  // auto = 页面替你留的底稿：同一首歌一直做下去，只更新这一份；你自己点「存下来」的不会被它盖掉
  save({ id, title, score, wall, colors, secs, full, auto = false, cover, said }) {
    if (!score?.tracks?.length) throw new Error("还没有音乐，没存");
    const sum = music(score), all = this.all(), same = all.find((s) => s.sum === sum), ts = new Date().toISOString();
    let s;
    if (same) { s = { ...same, ...(auto ? {} : { auto: false, ts }), wall: wall || same.wall, colors: colors || same.colors }; }
    else { const old = auto && ID.test(id || "") ? all.find((q) => q.id === id && q.auto) : null; s = { ...(old || { id: newId() }), ts, auto, sum, score, wall: wall || null, colors, secs, full, said, title: old && old.titled ? old.title : this.name(title || score.title, all, old?.id) }; }
    this.write(s);
    if (cover) fs.writeFileSync(path.join(this.dir, s.id, "cover.jpg"), Buffer.from(cover, "base64"));
    for (const c of clipsIn(score)) { const to = path.join(this.clips, `${c}.json`), from = this.borrow?.(c); if (!fs.existsSync(to) && from) { fs.mkdirSync(this.clips, { recursive: true }); fs.copyFileSync(from, to); } }
    const lost = clipsIn(score).filter((c) => !this.clip(c));
    return { id: s.id, title: s.title, same: !!same, auto: !!s.auto, lost };
  }
  name(want, all, me) { const base = String(want || "").trim().slice(0, 40) || `没起名的歌`, used = new Set(all.filter((s) => s.id !== me).map((s) => s.title)); if (!used.has(base)) return base; let n = 2; while (used.has(`${base} ${n}`)) n++; return `${base} ${n}`; }
  patch(id, { title, note, cover }) {
    const s = this.read(id); if (!s) return null;
    if (title !== undefined && String(title).trim()) { s.title = String(title).trim().slice(0, 40); s.titled = true; } if (note !== undefined) s.note = String(note).slice(0, 400);
    if (cover) fs.writeFileSync(path.join(this.dir, id, "cover.jpg"), Buffer.from(cover, "base64"));
    return this.write(s);
  }
  remove(id) { if (!this.read(id)) return false; fs.mkdirSync(this.trash, { recursive: true }); fs.renameSync(path.join(this.dir, id), path.join(this.trash, `${id}-${Date.now().toString(36)}`)); return true; }
  cover(id) { const f = path.join(this.dir, id, "cover.jpg"); return ID.test(id || "") && fs.existsSync(f) ? f : null; }
  clip(id) { const f = path.join(this.clips, `${id}.json`); return CLIP.test(id || "") && fs.existsSync(f) ? f : null; }
}
