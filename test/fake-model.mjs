// fake-model.mjs — 假的模型服务（OpenAI 格式），测试用，不花额度。记下每次收到什么，照着回一段固定的谱或画面。
import http from "node:http";
const TAKE = { heard: [{ t: 0, end: 1, kind: "speech", use: "talk", text: "来一段" }], reply: "好了。", play: "play", song: { title: "测试", bpm: 120, key: "A minor", beats: 4, chords: ["Am7", "Fmaj7"], chordBars: [1, 1] }, tracks: [
  { id: "kick", name: "底鼓", what: "四四拍", color: "#ff5a7a", drums: [{ name: "底鼓", sound: { pitch: 50, drop: 4, tone: 1, toneDecay: 0.2 }, level: 0.8, bars: ["x | x | x | x"] }] },
  { id: "bass", name: "贝斯", what: "切分低音", color: "#6fd0ff", look: "ribbon", sound: { wave: "saw", cutoff: 600, decay: 0.2, sustain: 0.4 }, bars: ["A1! - | . A1 | . E2 | G2 .", "F1! - | . F1 | . C2 | E2 ."] }] };
const NOTES = { notes: [{ t: 0.2, dur: 0.4, hz: 261.6, note: "C4", syllable: "du" }] };
const WALL = "NAME: 测试画面\nCONCEPT: 一排方块\nKEEP: rings, notes\n```js\nconst T = api.THREE, g = new T.BoxGeometry(1, 1, 1), m = new T.MeshStandardMaterial({ color: 0x66aaff }), b = new T.Mesh(g, m);\nreturn { init() { b.position.set(-3, 1, -14); api.group.add(b); }, update(f) { b.rotation.y = f.time; }, dispose() { g.dispose(); m.dispose(); } };\n```";
export function fakeModel({ slow = 0, say = null } = {}) {
  const got = [];
  const s = http.createServer((q, r) => { let t = ""; q.on("data", (c) => (t += c)); q.on("end", async () => {
    const b = JSON.parse(t); got.push({ auth: q.headers.authorization, ...b });
    if (say) { const x = say(b, got.length); if (x) { r.writeHead(x.status, { "Content-Type": "application/json" }); return r.end(JSON.stringify({ error: { message: x.error } })); } }
    await new Promise((ok) => setTimeout(ok, slow)); const text = /You paint the picture/.test(b.messages[0].content) ? WALL : /transcribe|melody/i.test(b.messages[0].content.slice(0, 400)) ? JSON.stringify(NOTES) : JSON.stringify(TAKE);
    r.writeHead(200, { "Content-Type": "text/event-stream" }); for (let i = 0; i < text.length; i += 60) r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 60) } }] })}\n\n`);
    r.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5000, completion_tokens: 300, total_tokens: 5300 } })}\n\n`); r.end("data: [DONE]\n\n");
  }); });
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${s.address().port}/v1`, got, close: () => { s.closeAllConnections(); s.close(); } })));
}
