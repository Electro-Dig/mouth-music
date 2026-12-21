// server.test.mjs — 起一个真的服务，接上假模型，查三件事：说一句话能改谱；key 和自己的东西漏不出去；课堂的次数、排队、白名单管用。
import assert from "node:assert/strict"; import { spawn } from "node:child_process"; import fs from "node:fs"; import http from "node:http"; import https from "node:https"; import os from "node:os"; import path from "node:path"; import { after, before, test } from "node:test"; import { fileURLToPath } from "node:url";
import { fakeModel } from "./fake-model.mjs";
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), KEY = "sk-canary-do-not-leak-7731", PORT = 20000 + (process.pid % 9000), dir = fs.mkdtempSync(path.join(os.tmpdir(), "mouth-test-")), seen = []; let model, srv;
// 什么都收下来，最后一起查有没有 key
const ask = (url, { method = "GET", body, headers = {}, raw = false } = {}) => new Promise((ok, no) => { const u = new URL(url), q = (u.protocol === "https:" ? https : http).request(u, { method, rejectUnauthorized: false, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers } }, (r) => { let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => { seen.push(t, JSON.stringify(r.headers)); let j; try { j = JSON.parse(t); } catch { /* 不是 JSON */ } ok({ status: r.statusCode, text: t, json: j, lines: raw ? t.trim().split("\n").map((l) => JSON.parse(l)) : null }); }); }); q.on("error", no); q.end(body && JSON.stringify(body)); });
const home = (p, o) => ask(`http://localhost:${PORT}${p}`, o), room = (p, o) => ask(`https://127.0.0.1:${PORT + 1}${p}`, o), EMPTY = { bpm: 0, key: "", beats: 4, swing: 0, chords: [], tracks: [], title: "" };
const take = (extra = {}) => ({ method: "POST", raw: true, body: { page: 2, ear: "other", id: "20260101-000000-abcd", text: "来一段", score: EMPTY, ...extra } });
before(async () => {
  model = await fakeModel({ slow: 150 }); fs.writeFileSync(path.join(dir, ".env"), `API_BASE_URL=${model.url}\nAPI_KEY=${KEY}\nAPI_MODEL=fake\nAPI_PRICE=1/2\n`);
  srv = spawn(process.execPath, ["server/index.mjs", String(PORT)], { cwd: ROOT, env: { ...process.env, MOUTH_MUSIC_DATA: dir, ROOM_PORT: "", GEMINI_API_KEY: "", API_KEY: "", API_BASE_URL: "", API_MODEL: "" }, stdio: "pipe" });
  await new Promise((ok, no) => { srv.stdout.on("data", ok); srv.stderr.on("data", (d) => no(new Error(String(d)))); srv.on("exit", (c) => no(new Error(`服务没起来 ${c}`))); });
});
after(() => { srv.kill(); model.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("说一句话，拿回改好的谱", async () => {
  const r = await home("/api/take", take()), end = r.lines.at(-1); assert.ok(end.done, r.text.slice(0, 300)); assert.equal(end.ear, "other"); assert.ok(Math.abs(end.cost - (5000 + 600) / 1e6) < 1e-9);
  assert.equal(JSON.parse(r.lines.filter((x) => x.d).map((x) => x.d).join("")).song.bpm, 120); assert.equal(model.got.at(-1).auth, `Bearer ${KEY}`);
});
test("听不见的模型：不送录音，送转好的文字和量好的音高", async () => {
  await home("/api/take", take({ text: "", audioBase64: "AAAA", mimeType: "audio/wav", words: "贝斯跟着我哼的走", notes: "0.30-0.80 C4", ruler: "0.30-0.80" })); const m = JSON.stringify(model.got.at(-1).messages);
  assert.ok(!m.includes("input_audio") && m.includes("贝斯跟着我哼的走") && m.includes("0.30-0.80 C4") && m.includes("You did not hear this take"));
});
test("接口不认的可选项会自动去掉", async () => {
  const f = await fakeModel({ say: (b) => (b.reasoning_effort ? { status: 400, error: "Unknown parameter: reasoning_effort" } : null) }), { OpenBrain } = await import("../server/brains/api.mjs"), b = new OpenBrain({ API_BASE_URL: f.url, API_MODEL: "x" });
  const r = await b.ask({ system: "s", text: "t", level: "low" }); assert.ok(r.text.includes("底鼓")); assert.equal(f.got.length, 2); await b.ask({ system: "s", text: "t" }); assert.equal(f.got.length, 3); f.close();
});
test("自己的文件要不到", async () => {
  for (const p of ["/.env", "/data/.env", "/../.env", "/%2e%2e/.env", "/..%5c.env", "/logs/sessions.jsonl", "/server/index.mjs", "/package.json", "/node_modules/three/package.json", "/node_modules/three/../../.env", "/cert/key.pem"]) assert.equal((await home(p)).status, 404, p);
});
test("别的网站借不到这个服务", async () => {
  assert.equal((await home("/api/songs", { headers: { Host: "evil.example" } })).status, 403); assert.equal((await home("/api/take", { ...take(), headers: { Origin: "https://evil.example" } })).status, 403); assert.equal((await home("/api/room", { method: "POST", body: { on: true }, headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
});
test("课堂：开了才有，客人只碰得到该碰的", async () => {
  await assert.rejects(room("/")); const r = await home("/api/room", { method: "POST", body: { on: true, ear: "other", each: 6, total: 9 } }); assert.ok(r.json.on && r.json.qr.startsWith("<svg"), r.text.slice(0, 200));
  assert.ok((await ask(`http://127.0.0.1:${PORT + 1}/`)).text.includes("用嘴做歌")); // 没带 https 的先到说明页
  const page = await room("/"); assert.ok(page.text.includes('<html class="guest"')); assert.equal((await room("/main.js")).status, 200); assert.equal((await room("/node_modules/three/build/three.module.js")).status, 200);
  for (const p of ["/api/songs", "/api/log", "/api/room", "/api/clip/abcd", "/real/index.json", "/api/agent/next", "/log.html", "/log.js", "/.env", "/cert/key.pem", "/server/room.mjs", "/%2e%2e/.env"]) assert.equal((await room(p)).status, 404, p);
  for (const p of ["/api/songs", "/api/log", "/api/room", "/api/clip", "/api/agent/answer"]) assert.equal((await room(p, { method: "POST", body: { on: false, total: 999 } })).status, 404, p);
  const ears = await room("/api/ears"); assert.deepEqual(Object.keys(ears.json).sort(), ["brains", "guest", "left"]); assert.ok(!/fake|other|127\.0\.0\.1|token|\$/.test(ears.text), ears.text);
  const t = await room("/api/take", take({ ear: "agent", level: "high" })), end = t.lines.at(-1); assert.deepEqual(Object.keys(end).sort(), ["done", "latencyMs"]); assert.ok(!t.text.includes("fake"));
});
test("课堂：次数到了就停，不留客人说的话", async () => {
  const many = await Promise.all(Array.from({ length: 8 }, () => room("/api/take", take({ text: "客人说的悄悄话" })))), done = many.filter((r) => r.lines.at(-1).done).length, no = many.filter((r) => r.lines.at(-1).error); assert.equal(done, 3, many.map((r) => r.text.slice(-120)).join("\n")); assert.ok(no.every((r) => /还没弄完/.test(r.text))); // 一个人同时最多三件事
  for (let i = 0; i < 2; i++) await room("/api/take", take()); assert.match((await room("/api/take", take())).text, /用完了/); assert.ok(!fs.readFileSync(path.join(dir, "logs", "sessions.jsonl"), "utf8").includes("悄悄话"));
  assert.equal((await home("/api/room", { method: "POST", body: { on: false } })).json.on, false); await assert.rejects(room("/"));
});
test("哼旋律：听几遍都交回来；课堂里按老师定的遍数听，只算一次", async () => {
  const hum = { method: "POST", body: { ear: "other", votes: 3, audioBase64: "AAAA", mimeType: "audio/wav", from: 0, to: 2 } }, calls = () => model.got.length; let n = calls();
  const mine = await home("/api/notes", hum); assert.equal(mine.json.runs.length, 3, mine.text.slice(0, 200)); assert.equal(calls() - n, 3); assert.equal(mine.json.runs[0][0].note, "C4");
  await home("/api/room", { method: "POST", body: { on: true, ear: "other", each: 6, total: 9, votes: 2 } }); n = calls();
  const guest = await room("/api/notes", { ...hum, body: { ...hum.body, votes: 5, ear: "agent" } }); assert.deepEqual(Object.keys(guest.json), ["runs"]); assert.equal(guest.json.runs.length, 2); assert.equal(calls() - n, 2);
  const seenBy = (await home("/api/room")).json; assert.deepEqual([seenBy.used, seenBy.people], [1, 1]); await home("/api/room", { method: "POST", body: { on: false } });
});
test("画画面的再多，也给说话的人留一个位子", async () => {
  const { Room } = await import("../server/room.mjs"), r = new Room({ studio: {}, brains: {} }), did = [], ip = (n) => { const k = `10.0.0.${n}`; r.people.set(k, { from: Date.now(), n: 0, busy: 0 }); return k; }; Object.assign(r, { each: 9, total: 99, parallel: 3 });
  const a = await r.turn(ip(1), true), b = await r.turn(ip(2), true); let c; const waiting = r.turn(ip(3), true, (n) => did.push(n)).then((back) => { c = back; }); await new Promise((ok) => setTimeout(ok, 5)); assert.equal(c, undefined); assert.deepEqual(did, [1]);
  const say = await r.turn(ip(4)); say(); assert.equal(c, undefined); a(); await waiting; assert.ok(c); b(); c(); assert.deepEqual(r.now, { all: 0, big: 0 }); assert.equal(r.people.get("10.0.0.1").busy, 0);
});
test("课堂里出错，细节不给客人看", async () => {
  const { Room } = await import("../server/room.mjs"), r = new Room({ studio: {}, brains: {} }); assert.ok(!r.soft(new Error("quota used up for someone@example.com")).includes("@")); assert.match(r.trouble.why, /quota/);
});
test("我的 AI Agent：取活、交活", async () => {
  const got = home("/api/agent/next?wait=5000"), mine = home("/api/take", take({ ear: "agent" })), job = (await got).json; assert.ok(job.id && job.full.includes("What to return") && job.brief.length < job.full.length / 3);
  await home("/api/agent/answer", { method: "POST", body: { id: job.id, text: '{"heard":[],"reply":"好","play":"keep"}' } }); assert.ok((await mine).lines.at(-1).done);
});
test("我的 AI Agent：命令被打断，那句话不会丢", async () => {
  // 正等着活的那头断了：下一句不能交给它
  await new Promise((ok) => { const q = http.request({ host: "127.0.0.1", port: PORT, path: "/api/agent/next?wait=5000", headers: { Host: `localhost:${PORT}` }, agent: false }); q.on("error", ok); q.end(); setTimeout(() => q.destroy(new Error("断了")), 150); }); await new Promise((ok) => setTimeout(ok, 100));
  const mine = home("/api/take", take({ ear: "agent", text: "别丢了我" })), first = (await home("/api/agent/next?wait=3000")).json; assert.ok(first.id && first.full.includes("别丢了我"));
  // 拿到了却没看见（比如输出丢了）：接着等不会重复给，重新 start 才再给一次
  assert.deepEqual((await home("/api/agent/next?wait=200")).json, {}); const again = (await home("/api/agent/next?wait=3000&again=1")).json; assert.equal(again.id, first.id);
  await home("/api/agent/answer", { method: "POST", body: { id: first.id, text: '{"heard":[],"reply":"好","play":"keep"}' } }); assert.ok((await mine).lines.at(-1).done);
});
test("agent.mjs：接上、写坏了不交、交上去", async () => {
  const cli = (...a) => new Promise((ok) => { const p = spawn(process.execPath, ["agent.mjs", ...a], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), MOUTH_MUSIC_DATA: dir } }); let t = ""; p.stdout.on("data", (d) => (t += d)); p.stderr.on("data", (d) => (t += d)); p.on("exit", (code) => ok({ code, t })); }), f = path.join(dir, "answer.txt");
  const first = cli("start", "--wait", "9"), mine = home("/api/take", take({ ear: "agent", text: "慢一点" })), got = await first; assert.equal(got.code, 0); assert.ok(got.t.includes("慢一点") && got.t.includes("What to return")); const id = got.t.match(/answer ([0-9a-f]{6}) /)[1];
  fs.writeFileSync(f, '{"reply": "坏的", '); const bad = await cli("answer", id, f, "--wait", "1"); assert.equal(bad.code, 1); assert.match(bad.t, /没交上去/);
  fs.writeFileSync(f, '{"heard":[],"reply":"慢下来了","play":"keep","song":{"bpm":80}}'); const good = await cli("answer", id, f, "--wait", "1"); assert.equal(good.code, 0); assert.match(good.t, /交上了/); assert.ok((await mine).lines.at(-1).done); assert.match((await cli("answer", id, f, "--wait", "1")).t, /过期/);
});
test("额度查不出来也不让人等：先回上次的数", async () => {
  const { CodexBrain } = await import("../server/brains/codex.mjs"), b = new CodexBrain({ cwd: dir }); Object.assign(b, { proc: {}, booting: Promise.resolve(), found: { v: "x" }, models: [{ model: "m", displayName: "M" }], quota: { primary: { usedPercent: 30 } }, _call: () => new Promise(() => {}) });
  const t = Date.now(), r = await b.status(); assert.ok(Date.now() - t < 300); assert.equal(r.fiveHour, 70); assert.equal(r.ok, true);
});
test("start.cmd 只有英文字符：中文 Windows 会把别的读乱，双击就起不来", () => assert.ok(!/[^\x00-\x7f]/.test(fs.readFileSync(path.join(ROOT, "start.cmd"), "utf8"))));
test("从头到尾，key 没有出现过一次", () => { for (const t of seen) assert.ok(!t.includes(KEY)); const all = fs.readdirSync(dir, { recursive: true }).filter((f) => !f.endsWith(".env") && fs.statSync(path.join(dir, f)).isFile()); for (const f of all) assert.ok(!fs.readFileSync(path.join(dir, f), "utf8").includes(KEY), f); });
