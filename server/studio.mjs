// studio.mjs — 三件要问模型的事：听一句话改谱（take）、写一段画面（wall）、把哼的记成音符（notes）。
// 本机页面和课堂里的手机都走这里；区别只是课堂的不留录音、不给看本机的东西。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scoreForModel } from "../web/score.js";
import { looseJson } from "./config.mjs";

// 给模型的说明在 contracts/ 里。改完存盘，下一句话就用新的，不用重启
const here = path.dirname(fileURLToPath(import.meta.url)), hot = new Map();
async function contract(file) { const m = fs.statSync(path.join(here, "contracts", file)).mtimeMs, c = hot.get(file); if (c?.m === m) return c.mod; const mod = await import(`./contracts/${file}?v=${m}`); hot.set(file, { m, mod }); return mod; }
const pictures = (list) => (Array.isArray(list) ? list : []).filter((p) => p?.base64 && /^image\/(png|jpeg|webp)$/.test(p.mimeType)).slice(0, 3);
const level = (v) => (["low", "medium", "high"].includes(v) ? v : "low"), why = (e) => String(e?.message || e);

export class Studio {
  constructor({ cabinet, diary, log }) { Object.assign(this, { cabinet, diary, log }); }

  // send({d}) 边写边送；最后 send({done, …}) 或 send({error})
  async take(b, brain, send, { guest = false } = {}) {
    const { id, meta, text, score, recent, used, playing, at, wall, ruler, notes, words, want, file } = b, refs = pictures(b.images), audio = b.audioBase64 ? { base64: b.audioBase64, mimeType: b.mimeType || "audio/webm" } : null;
    const { TAKE_SCHEMA, buildTakePrompt, rollSpark } = await contract("take.mjs"), spark = rollSpark(), book = guest ? null : this.diary;
    book?.begin(id, { ...meta, ear: brain.id, text: text || undefined, words: words || undefined, file: file || undefined, want: want || undefined, before: score, ruler: ruler || undefined, audioBase64: b.audioBase64, mimeType: b.mimeType, images: refs });
    try {
      await brain.ready?.(); // 接通了才知道它能不能听
      const now = { score: scoreForModel(score), recent: recent || [], used: used || [], playing: !!playing, at: at || "", wall: wall || "", ruler: ruler || "", want: want || null, pictures: brain.sees ? refs.length : 0, file: file || "", cabinet: guest ? "" : this.cabinet.catalogue(), spark, notes: brain.pitch === "measure" ? notes || "" : "", words: words || "", deaf: !!(audio || words) && !brain.hears };
      const typed = text ? `Typed instead of spoken: ${text}` : "";
      const r = await brain.ask({ system: buildTakePrompt(now), brief: buildTakePrompt({ ...now, brief: true }), text: typed, audio: brain.hears ? audio : null, images: brain.sees ? refs : [], schema: TAKE_SCHEMA, level: level(b.level), onText: (d) => send({ d }) });
      const head = { ear: brain.id, model: r.model, latencyMs: r.latencyMs, usage: r.usage, cost: brain.cost(r.usage) };
      send({ done: true, ...head });
      book?.add(id, { model: head.model, ms: head.latencyMs, usage: head.usage, spark, raw: r.text });
      this.log({ what: "take", guest: guest || undefined, id: guest ? undefined : id, ...head, ...(guest ? {} : { said: text || "", spark, reply: r.text }) });
    } catch (e) {
      send({ error: why(e) }); book?.add(id, { state: "failed", error: why(e) });
      this.log({ what: "take", guest: guest || undefined, ear: brain.id, error: why(e) });
    }
  }

  // mode: whole 整个画面换掉 | change 在现在的画面上改 | add 加一层
  async wall(b, brain, send, { guest = false } = {}) {
    const { id, want, mode, current, layers, music, previousError, previousCode, surprise, compare, keep } = b, refs = brain.sees ? pictures(b.images) : [], now = brain.sees ? pictures([b.shot]) : [];
    const { buildWallPrompt, parseWall, rollWords } = await contract("wall.mjs"), words = surprise ? rollWords() : null;
    const system = buildWallPrompt({ mode, surprise, pictures: refs.length, shot: now.length > 0, compare: compare || "", keep: keep || "" }), text = [
      `They said: ${want || "surprise us"}`,
      words ? `Your two words: "${words[0]}" and "${words[1]}"` : "",
      `Music right now: ${JSON.stringify(music || {})}`,
      layers?.length ? `Already on the wall: ${layers.join("; ")}` : "",
      current ? `The code on the wall now:\n\`\`\`js\n${current}\n\`\`\`` : "",
      previousError ? `Your last attempt failed: ${previousError}\nFix it and return the complete code again. It was:\n\`\`\`js\n${previousCode || ""}\n\`\`\`` : "",
    ].filter(Boolean).join("\n\n");
    try {
      const r = await brain.ask({ kind: "picture", system, text, images: [...refs, ...now], level: level(b.level), temperature: 0.8, timeoutMs: 240000, onText: (d) => send({ d }) }), head = { ear: brain.id, model: r.model, latencyMs: r.latencyMs, usage: r.usage, cost: brain.cost(r.usage) }, out = parseWall(r.text);
      send({ done: true, ...head, ...out });
      this.log({ what: "wall", guest: guest || undefined, ...head, ...(guest ? {} : { id, want, mode, words, ...out, previousError }) });
    } catch (e) { send({ error: why(e) }); this.log({ what: "wall", guest: guest || undefined, ear: brain.id, error: why(e) }); }
  }

  // 只记谱。只有自己听得准音高的模型（Helium）才用得上；别的路由网页量好音高，不来这里。
  // 听一遍偶尔会差半音，所以同时听几遍（votes），都交回去，网页取大家都同意的
  async notes(b, brain, { guest = false } = {}) {
    const { MELODY_SCHEMA, buildMelodyPrompt } = await contract("hum.mjs"), system = buildMelodyPrompt({ from: b.from, to: b.to, session: b.session, hint: b.hint, spoken: !!b.spoken }), n = Math.max(1, Math.min(5, Math.round(+b.votes) || 1));
    const all = await Promise.allSettled(Array.from({ length: n }, () => brain.ask({ system, audio: { base64: b.audioBase64, mimeType: b.mimeType || "audio/webm" }, schema: MELODY_SCHEMA, spell: true, level: level(b.thinking), temperature: 0, timeoutMs: 60000 }).then((r) => { const { notes } = looseJson(r.text); return { ...r, notes: Array.isArray(notes) ? notes : [] }; })));
    const good = all.filter((x) => x.status === "fulfilled").map((x) => x.value); if (!good.length) throw all[0].reason;
    const usage = {}; for (const r of good) for (const [k, v] of Object.entries(r.usage || {})) usage[k] = (usage[k] || 0) + v;
    const head = { ear: brain.id, model: good[0].model, latencyMs: Math.max(...good.map((r) => r.latencyMs)), usage, cost: brain.cost(usage) }, runs = good.map((r) => r.notes);
    this.log({ what: "notes", guest: guest || undefined, ...head, ...(guest ? {} : { from: b.from, to: b.to, runs }) });
    return { ...head, runs };
  }
}
