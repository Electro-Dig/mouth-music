// api.mjs — 用自己的 API key，按量计费。两种：
//   GeminiBrain  Google 自己的接口（GEMINI_API_KEY）。Helium 能直接听懂说话、哼唱、嘴打节奏
//   OpenBrain    任何「OpenAI 格式」的接口：DeepSeek、Kimi、通义、Anthropic……（API_BASE_URL + API_KEY + API_MODEL）
// key 只留在这个文件里往外发请求，不进网页、不进记录、不出现在报错里。
import { priceOf } from "../config.mjs";

const hide = (text, key) => String(text || "").split(key || "\0").join("***").slice(0, 300);
// 一行一行读 SSE（data: {...}）
async function* events(res) {
  const dec = new TextDecoder(); let buf = "";
  for await (const chunk of res.body) { buf += dec.decode(chunk, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith("data:") || l === "data: [DONE]") continue; try { yield JSON.parse(l.slice(5)); } catch { /* 半截的不要 */ } } }
}
async function send(url, headers, body, timeoutMs, key) {
  try { return await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { const why = e?.cause?.code || e?.cause?.message || e.message; throw new Error(e.name === "TimeoutError" ? `API ${Math.round(timeoutMs / 1000)} 秒没回，先放弃这一次` : `连不上 API（${hide(why, key)}）。要走代理的话，看 .env.example 里的说明`); }
}
const reason = async (res, key) => { const t = await res.text().catch(() => ""); let j; try { j = JSON.parse(t); } catch { /* 不是 JSON */ } return `API 报错 ${res.status}：${hide(j?.error?.message || j?.message || t || res.statusText, key)}`; };

export class GeminiBrain {
  id = "api"; label = "Gemini API"; hears = true; sees = true;
  constructor(env) { this.key = env.GEMINI_API_KEY || ""; this.model = env.GEMINI_MODEL || "gemini-helium"; this.cost = priceOf(env.GEMINI_PRICE || (/helium/.test(this.model) ? "1.5/7.5" : "")); this.pitch = /helium/.test(this.model) ? "model" : "measure"; }
  get set() { return !!this.key; }
  async status() { return { ok: this.set, error: this.set ? "" : "还没填 key：把 .env.example 复制成 .env，照里面写的填一组，再重新打开", model: this.model }; }
  async ask({ system, text = "", audio = null, images = [], schema = null, level = "low", temperature = 1, timeoutMs = 120000, onText = null }) {
    const t0 = Date.now(), parts = images.map((p) => ({ inline_data: { mime_type: p.mimeType, data: p.base64 } }));
    if (audio) parts.push({ inline_data: { mime_type: audio.mimeType || "audio/webm", data: audio.base64 } }); if (text) parts.push({ text });
    const res = await send(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`, { "x-goog-api-key": this.key }, {
      system_instruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }],
      generationConfig: { temperature, thinkingConfig: { thinkingLevel: level }, ...(schema ? { responseMimeType: "application/json", responseSchema: schema } : {}) },
    }, timeoutMs, this.key);
    if (!res.ok) throw new Error(await reason(res, this.key));
    let out = "", u = {};
    for await (const j of events(res)) { if (j.error) throw new Error(hide(j.error.message, this.key)); if (j.usageMetadata) u = j.usageMetadata; const d = (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join(""); if (d) { out += d; onText?.(d); } }
    return { text: out, model: this.model, latencyMs: Date.now() - t0, usage: { inputTokens: u.promptTokenCount || 0, cachedTokens: u.cachedContentTokenCount || 0, outputTokens: u.candidatesTokenCount || 0, thinkingTokens: u.thoughtsTokenCount || 0, totalTokens: u.totalTokenCount || 0 } };
  }
  stop() {}
}

// 各家对「想多深」的写法不一样。没列在这里的按 OpenAI 的 reasoning_effort 发，对方不认就自动去掉
const THINK = {
  "api.deepseek.com": (level) => (level === "low" ? { thinking: { type: "disabled" } } : { thinking: { type: "enabled" }, reasoning_effort: level === "medium" ? "low" : "high" }),
};
const NAME = [[/deepseek/, "DeepSeek"], [/moonshot|kimi/, "Kimi"], [/dashscope|aliyun/, "通义千问"], [/bigmodel|zhipu/, "智谱"], [/anthropic/, "Claude API"], [/openai\.com/, "OpenAI API"], [/openrouter/, "OpenRouter"], [/siliconflow/, "硅基流动"], [/localhost|127\.0\.0\.1/, "本机模型"]];

export class OpenBrain {
  id = "other"; pitch = "measure";
  constructor(env) {
    this.key = env.API_KEY || ""; this.base = (env.API_BASE_URL || "").replace(/\/+$/, "").replace(/\/chat\/completions$/, ""); this.model = env.API_MODEL || "";
    this.hears = env.API_HEARS === "1"; this.sees = env.API_SEES === "1"; this.cost = priceOf(env.API_PRICE); this.refused = new Set();
    let host = ""; try { host = new URL(this.base).hostname; } catch { /* 没填 */ } this.host = host; this.label = env.API_NAME || NAME.find(([re]) => re.test(host))?.[1] || host || "自己的 API";
  }
  get set() { return !!(this.base && this.model); }
  async status() { const miss = [!this.base && "API_BASE_URL", !this.model && "API_MODEL", this.base && !this.key && !/localhost|127\.0\.0\.1/.test(this.host) && "API_KEY"].filter(Boolean); return { ok: !miss.length, error: miss.length ? `.env 里还没填 ${miss.join("、")}` : "", model: this.model }; }
  async ask({ system, text = "", audio = null, images = [], schema = null, level = "low", timeoutMs = 120000, onText = null }) {
    const t0 = Date.now(), rich = [...(this.sees ? images : []).map((p) => ({ type: "image_url", image_url: { url: `data:${p.mimeType};base64,${p.base64}` } })), ...(audio && this.hears ? [{ type: "input_audio", input_audio: { data: audio.base64, format: (audio.mimeType || "audio/wav").split("/")[1].split(";")[0] } }] : [])], say = text || "Here is the take.";
    const must = { model: this.model, stream: true, messages: [{ role: "system", content: system }, { role: "user", content: rich.length ? [{ type: "text", text: say }, ...rich] : say }] };
    const extra = { stream_options: { include_usage: true }, ...(schema ? { response_format: { type: "json_object" } } : {}), ...(THINK[this.host] || ((l) => ({ reasoning_effort: l })))(level) };
    let res; for (;;) { // 有的接口不认其中几个可选项：它说不认哪个就去掉哪个，以后也不再发
      const opt = Object.fromEntries(Object.entries(extra).filter(([k]) => !this.refused.has(k)));
      res = await send(`${this.base}/chat/completions`, this.key ? { Authorization: `Bearer ${this.key}` } : {}, { ...must, ...opt }, timeoutMs, this.key);
      if (res.ok) break; const why = await reason(res, this.key), drop = [400, 422].includes(res.status) && (Object.keys(opt).find((k) => why.includes(k)) || (/json/i.test(why) && opt.response_format && "response_format")); if (!drop) throw new Error(why); this.refused.add(drop);
    }
    let out = "", u = {};
    for await (const j of events(res)) { if (j.error) throw new Error(hide(j.error.message || JSON.stringify(j.error), this.key)); if (j.usage) u = j.usage; const d = j.choices?.[0]?.delta?.content || ""; if (d) { out += d; onText?.(d); } }
    const think = u.completion_tokens_details?.reasoning_tokens || 0;
    return { text: out, model: this.model, latencyMs: Date.now() - t0, usage: { inputTokens: u.prompt_tokens || 0, cachedTokens: u.prompt_tokens_details?.cached_tokens || u.prompt_cache_hit_tokens || 0, outputTokens: Math.max(0, (u.completion_tokens || 0) - think), thinkingTokens: think, totalTokens: u.total_tokens || 0 } };
  }
  stop() {}
}
