// start.mjs — 入口。先看 Node 够不够新、组件装了没有，再起服务。
// .env 里写了代理（HTTPS_PROXY）的话，带着它把服务起起来：Node 只在进程刚启动的时候认代理设置。Codex 和 agy 也会跟着用同一个代理。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { env } from "./config.mjs";

const [major, minor] = process.versions.node.split(".").map(Number), at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
if (major < 22 || (major === 22 && minor < 9)) { console.log(`这台电脑上的 Node.js 是 ${process.version}，太旧了。到 https://nodejs.org 装最新的 LTS，再来一次。`); process.exit(1); }
if (!["three", "qrcode-generator"].every((d) => fs.existsSync(at(`node_modules/${d}/package.json`)))) {
  console.log("第一次打开，先装两个小组件……");
  if (spawnSync("npm install --omit=dev --no-fund --no-audit", { cwd: at(""), shell: true, stdio: "inherit" }).status !== 0) { console.log("没装上。看看网络，再来一次。"); process.exit(1); }
}

const FLAG = "--use-env-proxy", proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy, can = process.allowedNodeEnvironmentFlags.has(FLAG);
if (proxy && !can) console.log(`这个 Node（${process.version}）不认代理设置，装最新的 LTS`);
if (!proxy || !can || process.execArgv.includes(FLAG) || process.env.NODE_USE_ENV_PROXY === "1") await import("./index.mjs");
else {
  const p = spawn(process.execPath, [FLAG, fileURLToPath(new URL("./index.mjs", import.meta.url)), ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, HTTPS_PROXY: proxy, HTTP_PROXY: env.HTTP_PROXY || proxy, NO_PROXY: env.NO_PROXY || "localhost,127.0.0.1,::1" } });
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => p.kill(s));
  p.on("exit", (c) => process.exit(c ?? 0));
}
