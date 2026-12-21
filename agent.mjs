// agent.mjs — 给 AI Agent 用：不用 key，由你（正在读这行的 Agent）来听懂一句话、写成谱或画面。完整用法见 AGENTS.md。
//   node agent.mjs start              接上，等第一句话。打印这句话和全套写法。上一句弄丢了、忘了写法，重新 start，没交的会再给一次
//   node agent.mjs answer 编号 文件    交回写好的内容，接着等下一句（写法你已经看过，只打印这一句和现在的歌）。文件写 - 就从标准输入读
//   node agent.mjs next               刚才没人说话，接着等
// --wait 秒数：最多等多久，默认 100。能在后台等的（比如 Claude Code 的 run_in_background）用 --wait 1800，有人说话才叫醒你
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DATA, PORT, looseJson } from "./server/config.mjs";

const args = process.argv.slice(2), at = args.indexOf("--wait"), waitS = at >= 0 ? Math.max(1, +args.splice(at, 2)[1] || 100) : 100, [what = "", id = "", from = ""] = args, file = path.relative(process.cwd(), path.join(DATA, "answer.txt")).replaceAll("\\", "/");
const call = (url, body) => new Promise((ok, no) => {
  const q = http.request({ host: "127.0.0.1", port: PORT, path: url, method: body ? "POST" : "GET", agent: false, headers: { Host: `localhost:${PORT}`, ...(body ? { "Content-Type": "application/json" } : {}) } }, (r) => { let t = ""; r.setEncoding("utf8"); r.on("data", (d) => (t += d)); r.on("end", () => { try { ok(JSON.parse(t)); } catch { no(new Error(`看不懂服务回的内容：${t.slice(0, 200)}`)); } }); });
  q.on("error", () => no(new Error(`连不上 http://localhost:${PORT}。先在另一个终端（或者后台）跑 npm start，再来一次`))); q.end(body && JSON.stringify(body));
});

async function main() {
  if (!["start", "next", "answer"].includes(what)) throw new Error("用法：node agent.mjs start | next | answer 编号 文件。写法见 AGENTS.md");
  fs.mkdirSync(DATA, { recursive: true });
  if (what === "answer") {
    if (!id || !from) throw new Error("还差编号或文件：node agent.mjs answer 编号 文件");
    let text; try { text = fs.readFileSync(from === "-" ? 0 : from, "utf8"); } catch (e) { throw new Error(`读不到 ${from}：${e.message}`); }
    // 先在这边查一遍，写坏了就不交，原地改
    if (!/```/.test(text) || /^\s*(```json)?\s*\{/.test(text)) { try { const o = looseJson(text); if (!("heard" in o) && !("reply" in o) && !("tracks" in o)) throw new Error("里面没有 heard、reply、tracks"); } catch (e) { throw new Error(`没交上去，这个 JSON 有问题：${e.message}\n改好以后用同一个编号再交一次：node agent.mjs answer ${id} ${from}`); } }
    console.log((await call("/api/agent/answer", { id, text })).ok ? "交上了，已经换进歌里。" : "这句话已经过期（等太久，或者交过了），没换进去。");
  }
  let job = null, again = what === "start"; for (const end = Date.now() + waitS * 1000; !job && Date.now() < end; again = false) { const j = await call(`/api/agent/next?wait=${Math.round(Math.min(50000, end - Date.now()))}${again ? "&again=1" : ""}`); if (j.id) job = j; }
  if (!job) return console.log(`${waitS} 秒里没有人说话。接着等：node agent.mjs next`);
  console.log(what === "start" || !job.brief ? job.full : job.brief);
  console.log(`\n======== 以上是这一句 ========\n说话的人正在等：直接写，不用解释，不用列计划。\n${job.kind === "picture" ? "按上面的格式写（NAME、CONCEPT、KEEP 和一个 js 代码块）" : "只写一个 JSON 对象"}，存成文件，比如 ${file}，然后运行：\nnode agent.mjs answer ${job.id} ${file}`);
}
main().catch((e) => { console.error(e.message); process.exitCode = 1; });
