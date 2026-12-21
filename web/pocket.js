// pocket.js — 课堂里的人的歌库。歌只存在他们自己的浏览器里，不传到开课的那台电脑。
// 用法跟服务端的 /api/songs 一样，library.js 两边都能用。
const MAX = 40;
const open = () => new Promise((ok, no) => { const r = indexedDB.open("mouth.songs", 1); r.onupgradeneeded = () => r.result.createObjectStore("songs", { keyPath: "id" }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async (mode, fn) => { const d = await open(); try { return await new Promise((ok, no) => { const r = fn(d.transaction("songs", mode).objectStore("songs")); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } finally { d.close(); } };
const all = async () => (await run("readonly", (s) => s.getAll())).sort((a, b) => (a.ts < b.ts ? 1 : -1)), put = (s) => run("readwrite", (t) => t.put(s)).then(() => s);
const sumOf = (s) => JSON.stringify([s.bpm, s.key, s.beats, s.swing || 0, s.chords, s.tracks]);
export async function pocket(url, method = "GET", body = {}) {
  const id = url.split("/")[3], L = await all();
  if (!id && method === "GET") return { songs: L.map((s) => ({ id: s.id, ts: s.ts, title: s.title, auto: !!s.auto, bpm: s.score.bpm, key: s.score.key, tracks: s.score.tracks.map((t) => ({ name: t.name, color: s.colors?.[t.id] || t.color })), secs: s.secs, full: s.full, wall: s.wall?.world?.name, cover: s.cover })) };
  if (!id) {
    if (!body.score?.tracks?.length) throw new Error("还没有音乐，没存");
    const sum = sumOf(body.score), same = L.find((s) => s.sum === sum), draft = body.auto && L.find((s) => s.id === body.id && s.auto), ts = new Date().toISOString(), cover = body.cover && `data:image/jpeg;base64,${body.cover}`;
    const base = String(body.score.title || "").trim().slice(0, 40) || "没起名的歌", used = new Set(L.filter((s) => s !== draft).map((s) => s.title)); let title = base, n = 2; while (used.has(title)) title = `${base} ${n++}`;
    const s = same ? { ...same, ...(body.auto ? {} : { auto: false, ts }), wall: body.wall || same.wall, colors: body.colors || same.colors, cover: cover || same.cover } : { id: draft?.id || `s${Date.now().toString(36)}`, ts, auto: !!body.auto, sum, score: body.score, wall: body.wall || null, colors: body.colors, secs: body.secs, full: body.full, cover: cover || draft?.cover, title: draft?.titled ? draft.title : title, titled: draft?.titled };
    await put(s); for (const old of L.filter((x) => x.auto && x.id !== s.id).slice(MAX)) await run("readwrite", (t) => t.delete(old.id));
    return { id: s.id, title: s.title, same: !!same, auto: !!s.auto, lost: [] };
  }
  const s = L.find((x) => x.id === id); if (!s) throw new Error("没有这首歌");
  if (method === "DELETE") { await run("readwrite", (t) => t.delete(id)); return { ok: true }; }
  if (method === "POST") { if (String(body.title || "").trim()) { s.title = String(body.title).trim().slice(0, 40); s.titled = true; } return put(s); }
  return s;
}
