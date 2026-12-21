// hc.mjs — 后台无界面 Chrome：开页面、跑脚本、截图、收控制台报错。手动检查页面时用。
//   const c = await open("http://localhost:9841/?mute=1", { mic: "a.wav" }); await c.run("return 1+1"); await c.shot("a.jpg"); await c.close();
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const EXE = process.env.CHROME || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((f) => fs.existsSync(f));
export async function open(url, { mic = null, width = 1440, height = 860, scale = 1, touch = false, gpu = true, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mouth-hc-")), win = process.platform === "win32";
  const p = spawn(EXE, ["--headless=new", `--user-data-dir=${dir}`, "--remote-debugging-port=0", `--window-size=${width},${height}`, "--no-first-run", "--no-default-browser-check", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--disable-extensions", "--ignore-certificate-errors",
    ...(gpu && win ? ["--use-angle=d3d11", "--enable-gpu"] : []), ...(mic ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${path.resolve(mic)}%noloop`] : []), ...args, "about:blank"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  const ws = await new Promise((ok, no) => { let b = ""; const t = setTimeout(() => no(new Error("Chrome 没起来")), 20000); p.stderr.on("data", (d) => { b += d; const m = b.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(t); ok(m[1]); } }); });
  const s = new WebSocket(ws); await new Promise((ok, no) => { s.onopen = ok; s.onerror = no; });
  let id = 0, session = null; const wait = new Map(), logs = [], errors = [];
  const send = (method, params = {}, top = false) => new Promise((ok, no) => { const i = ++id; wait.set(i, { ok, no }); s.send(JSON.stringify({ id: i, method, params, ...(session && !top ? { sessionId: session } : {}) })); });
  s.onmessage = (e) => {
    const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w?.no(new Error(m.error.message)) : w?.ok(m.result); return; }
    if (m.method === "Runtime.consoleAPICalled") { const t = m.params.args.map((a) => a.value ?? a.description ?? "").join(" "); logs.push(`${m.params.type}: ${t}`); if (["error", "warning"].includes(m.params.type)) errors.push(t); }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(`${m.params.entry.text} ${m.params.entry.url || ""}`);
  };
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }); session = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable"); await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: touch }); if (touch) { await send("Emulation.setTouchEmulationEnabled", { enabled: true }); await send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }); }
  const run = async (code) => { const r = await send("Runtime.evaluate", { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const go = async (u) => { await send("Page.navigate", { url: u }); await new Promise((r) => setTimeout(r, 300)); for (let i = 0; i < 80; i++) { if (await run("return document.readyState==='complete'").catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); } };
  const shot = async (file) => { const r = await send("Page.captureScreenshot", { format: "jpeg", quality: 84 }); fs.writeFileSync(file, Buffer.from(r.data, "base64")); return file; };
  const key = (type, k = " ", code = "Space", vk = 32) => send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, ...(type === "keyDown" && k.length === 1 ? { text: k } : {}) });
  const close = async () => { try { await Promise.race([send("Browser.close", {}, true), new Promise((r) => setTimeout(r, 1500))]); } catch { /* 已关 */ } try { s.close(); } catch { /* 已关 */ } await new Promise((r) => { if (p.exitCode !== null) return r(); p.once("exit", r); setTimeout(() => { p.kill(); r(); }, 3000); }); for (let i = 0; i < 5; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 400)); } } };
  if (url) await go(url); return { run, go, shot, key, send, close, logs, errors, pid: p.pid };
}
