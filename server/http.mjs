// http.mjs — 收发的小工具，和「哪些文件能发给浏览器」。
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

export function json(res, status, obj) { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); }
export function body(req, max = 40e6) {
  return new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on("data", (c) => { n += c.length; if (n > max) { no(Object.assign(new Error("太大了，录短一点再试"), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { ok(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}")); } catch { no(Object.assign(new Error("看不懂这个请求"), { status: 400 })); } }); req.on("error", no);
  });
}
// 一行一个 JSON，边写边送
export function lines(res) { res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" }); return (o) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(o) + "\n"); }; }

// 画面是模型现写的代码，直接在网页里跑。这一行让网页只能跟自己的服务说话：代码写了什么，都送不出去
const SAFE = { "Content-Security-Policy": "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", "Referrer-Policy": "no-referrer" };
// 只发这两个地方的这几种文件，别的一律当没有：.env、录音、歌、服务端代码都不在里面
const PLACES = [["/node_modules/three/", path.join(ROOT, "node_modules", "three")], ["/", path.join(ROOT, "web")]];
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
export function file(res, url, { edit = null, only = null } = {}) {
  let p; try { p = decodeURIComponent(url); } catch { return false; } if (p === "/") p = "/index.html"; if (only && !only(p)) return false;
  const [from, dir] = PLACES.find(([a]) => p.startsWith(a)) || [], f = from && path.resolve(dir, p.slice(from.length)), type = TYPES[path.extname(p)];
  if (!f || !type || !f.startsWith(dir + path.sep) || p.split("/").some((s) => s.startsWith("."))) return false;
  let st; try { st = fs.statSync(f); } catch { return false; } if (!st.isFile()) return false;
  res.writeHead(200, { ...(type.startsWith("text/html") ? SAFE : {}), "X-Content-Type-Options": "nosniff", "Content-Type": type, "Cache-Control": from === "/" ? "no-cache" : "max-age=86400" });
  if (edit) res.end(edit(fs.readFileSync(f, "utf8"))); else fs.createReadStream(f).pipe(res); return true;
}
