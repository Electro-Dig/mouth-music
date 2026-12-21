// index.mjs — 本机服务。只听 127.0.0.1，别的电脑连不进来；要给同一个 WiFi 的人用，在页面设置里打开「课堂」（见 room.mjs）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Brains } from "./brains/index.mjs";
import { Cabinet } from "./cabinet.mjs";
import { DATA, PORT } from "./config.mjs";
import { DIARY_MIME, Diary } from "./diary.mjs";
import { body, file, json, lines } from "./http.mjs";
import { Room } from "./room.mjs";
import { Songs } from "./songs.mjs";
import { Studio } from "./studio.mjs";

const LOGS = path.join(DATA, "logs"), diary = new Diary(LOGS), songs = new Songs(path.join(DATA, "songs"), (id) => diary.clip(id)), cabinet = new Cabinet(path.join(DATA, "cabinet.json")), brains = new Brains(PORT);
const log = (o) => { try { fs.mkdirSync(LOGS, { recursive: true }); fs.appendFileSync(path.join(LOGS, "sessions.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...o }) + "\n"); } catch (e) { console.warn("没记下来：", e.message); } };
const studio = new Studio({ cabinet, diary, log }), room = new Room({ studio, brains });
const none = (what) => Object.assign(new Error(what), { status: 404 }), pipe = (res, f, type, cache = "no-store") => { res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": cache }); fs.createReadStream(f).pipe(res); };

// 别的网站不能借你的浏览器来调这个服务：只认本机地址，只认这个页面自己发的请求
const HOME = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
function outsider(req) { const { host = "", origin } = req.headers, site = req.headers["sec-fetch-site"]; if (!HOME.test(host)) return true; if (origin && origin !== `http://${host}`) return true; return req.method !== "GET" && !!site && !["same-origin", "none"].includes(site); }

async function serve(req, res) {
  const url = (req.url || "/").split("?")[0], q = new URL(req.url, "http://x").searchParams, get = req.method === "GET" || req.method === "HEAD", post = req.method === "POST";
  // ---------- 问模型 ----------
  if (post && (url === "/api/take" || url === "/api/wall")) {
    const b = await body(req); if (!b.page) throw Object.assign(new Error("页面有新版本，刷新一下再说。歌还在：刷新后点「接着上次那首」"), { status: 409 });
    const brain = brains.get(b.ear), send = lines(res); await studio[url === "/api/take" ? "take" : "wall"](b, brain, send); return res.end();
  }
  if (post && url === "/api/notes") { const b = await body(req); return json(res, 200, await studio.notes(b, brains.get(b.ear))); }
  if (get && url === "/api/ears") return json(res, 200, { brains: await brains.status(q.get("warm") || "") });
  // ---------- 课堂 ----------
  if (url === "/api/room") { if (post) { const b = await body(req); if (b.on === false) room.close(); else if (b.on) await room.open(b); else room.set(b); } return json(res, 200, room.info()); }
  // ---------- 我的 AI Agent 来取活、交活（agent.mjs） ----------
  if (get && url === "/api/agent/next") { const j = await brains.get("agent").next(Math.min(300000, +q.get("wait") || 60000), { again: q.get("again") === "1", gone: (f) => res.on("close", () => { if (!res.writableFinished) f(); }) }); return json(res, 200, j || {}); }
  if (post && url === "/api/agent/answer") { const b = await body(req); return json(res, 200, { ok: brains.get("agent").answer(b.id, b.text) }); }
  // ---------- 歌库 ----------
  if (url === "/api/songs") { if (get) return json(res, 200, { songs: songs.list() }); if (post) return json(res, 200, songs.save(await body(req))); }
  if (url.startsWith("/api/songs/")) {
    const [id, name] = url.slice(11).split("/"); if (name === "cover.jpg") { const f = songs.cover(id); if (!f) throw none("没有封面"); return pipe(res, f, "image/jpeg", "private, max-age=31536000"); }
    if (req.method === "DELETE") return json(res, songs.remove(id) ? 200 : 404, { ok: true });
    const s = post ? songs.patch(id, await body(req)) : songs.read(id); if (!s) throw none("没有这首歌"); return json(res, 200, s);
  }
  // ---------- 逐句记录（log.html） ----------
  if (url === "/api/log") { if (get) return json(res, 200, { takes: diary.list() }); if (post) { const { id, ...patch } = await body(req); return json(res, diary.finish(id, patch) ? 200 : 400, { ok: true }); } }
  if (get && url.startsWith("/api/log/")) {
    const [, , , id, name] = url.split("/"); if (!name) { const t = diary.ok(id) && diary.read(id); if (!t) throw none("没有这一句"); return json(res, 200, t); }
    const f = diary.path(id, name); if (!f) throw none("没有这个文件"); return pipe(res, f, DIARY_MIME[path.extname(f).slice(1)] || "application/octet-stream");
  }
  // ---------- 剪下来的录音、真乐器的录音 ----------
  if (post && url === "/api/clip") return json(res, 200, { ok: diary.putClip(await body(req)) });
  if (get && url.startsWith("/api/clip/")) { const id = url.slice(10), f = diary.clip(id) || songs.clip(id); if (!f) throw none("没有这段录音"); return pipe(res, f, "application/json; charset=utf-8"); }
  if (get && url === "/real/index.json") return json(res, 200, cabinet.index());
  if (get && url.startsWith("/real/")) { const [, , kind, name, k] = url.split("/").map(decodeURIComponent), s = await cabinet.sound(kind, name, +k); if (!s) throw none("没有这段录音"); res.writeHead(200, { "Content-Type": s.type, "Content-Length": s.body.length, "Cache-Control": "private, max-age=86400" }); return res.end(s.body); }
  if (get && file(res, url)) return;
  throw none("没有这个地址");
}

const answer = (req, res) => {
  if (outsider(req)) return json(res, 403, { error: "只能从这台电脑上的页面用" });
  serve(req, res).catch((e) => { if (res.headersSent) return res.destroy(); json(res, e.status || 500, { error: String(e.message || e) }); });
}, server = http.createServer(answer);
let closing = false;
function shut() { if (closing) return; closing = true; room.close(); brains.stop(); Promise.race([brains.get("agy").sweep(), new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(0)); }
for (const s of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(s, shut);
process.on("exit", () => brains.stop());

const open = process.argv.includes("--open") && (() => { const u = `http://localhost:${PORT}/`, [c, a] = process.platform === "win32" ? ["cmd", ["/c", "start", "", u]] : [process.platform === "darwin" ? "open" : "xdg-open", [u]]; spawn(c, a, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref(); });
server.on("error", (e) => { if (e.code === "EADDRINUSE") { console.log(`端口 ${PORT} 上已经有一个在跑了：http://localhost:${PORT}/`); if (open) open(); setTimeout(() => process.exit(0), 300); } else throw e; });
server.listen(PORT, "127.0.0.1", () => {
  http.createServer(answer).on("error", () => {}).listen(PORT, "::1"); // 浏览器连 localhost 先试 ::1，不通才换 127.0.0.1，每次白等四分之一秒。没开 IPv6 的电脑就算了
  console.log(`用嘴做歌：http://localhost:${PORT}/\n关掉这个窗口就停。`); if (open) open(); brains.get("chatgpt").find().catch(() => {}); // 先把 Codex 在哪找好，页面一打开就能列出几条路
});
