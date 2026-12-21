// words.js — 给听不见录音的模型用：按住说话的同时，让浏览器把话转成文字。能直接听的模型用不到这里。
// 用的是浏览器自带的语音识别：Chrome 送去 Google，Edge 送去微软，Safari 用苹果的。连不上就只剩量出来的音高和节奏，或者打字。
const Listen = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const canListen = !!Listen;
export function listenWords(track, lang = /^zh/i.test(navigator.language) ? "zh-CN" : navigator.language || "zh-CN") {
  if (!Listen) return { error: "none", stop: async () => "" };
  const r = new Listen(), done = []; let rest = "", over, out = { error: "" }; const end = new Promise((ok) => { over = ok; });
  Object.assign(r, { lang, continuous: true, interimResults: true });
  r.onresult = (e) => { rest = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript.trim(); if (e.results[i].isFinal) done.push(t); else rest += t; } };
  r.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") out.error = e.error; };
  r.onend = over;
  try { try { r.start(track); } catch { r.start(); } } catch (e) { out.error = e.message; over(); } // 新的 Chrome 能直接听这一路麦克风，不用再开一路
  out.stop = async () => { try { r.stop(); } catch { over(); } await Promise.race([end, new Promise((ok) => setTimeout(ok, 1800))]); return [...done, rest].filter(Boolean).join("，").trim(); };
  return out;
}
