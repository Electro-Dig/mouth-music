// config.mjs — 设置从哪来，自己的东西放在哪。
// 代码和「这台电脑上自己的东西」分开：录音、歌、证书都在数据文件夹里，不进仓库。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = path.resolve(process.env.MOUTH_MUSIC_DATA || path.join(ROOT, "data")); // 想放别处就设 MOUTH_MUSIC_DATA
export const WORK = path.join(os.tmpdir(), "mouth-music"); // 给 Codex、agy 当工作目录的空文件夹：里面什么都没有，它们也就看不见 .env

function read(file) {
  const out = {}; let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch { return out; }
  for (const line of text.split(/\r?\n/)) { const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i); if (m && m[2]) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2"); }
  return out;
}
export const env = { ...read(path.join(ROOT, ".env")), ...read(path.join(DATA, ".env")), ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v)) };
export const PORT = /^\d{4,5}$/.test(process.argv[2]) ? +process.argv[2] : +env.PORT || 9841; // node server/start.mjs 9850

// 模型的回复是普通文字：去掉可能的代码围栏，取第一个 { 到最后一个 }
export function looseJson(text) {
  const s = String(text || "").replace(/```(?:json)?/gi, ""), a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error(`没回 JSON：${s.trim().slice(0, 160) || "（空）"}`);
  return JSON.parse(s.slice(a, b + 1));
}
// "1.5/7.5" = 每百万 token 输入 / 输出多少美元。没填就不算钱
export const priceOf = (text) => { const m = String(text || "").match(/([\d.]+)\s*\/\s*([\d.]+)/); return m ? (u) => ((u.inputTokens || 0) * +m[1] + ((u.outputTokens || 0) + (u.thinkingTokens || 0)) * +m[2]) / 1e6 : () => null; };
