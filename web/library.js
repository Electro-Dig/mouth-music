// library.js — 歌库。存下来的歌排成一列，点一下就在现在这张画面上放起来，也能接着改；可以改名、删掉、导出声音文件。
import { renderOffline } from "./engine.js";
import { el } from "./feed.js";
import { compile } from "./score.js";
import { pocket } from "./pocket.js";
import { clipsIn, fetchClips, sendClip } from "./sampler.js";

const svg = (d, fill = "none") => `<svg viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = { play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg>', down: svg('<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14"/>'), pen: svg('<path d="M4 20l1-4L16.5 4.5l3 3L8 19z"/>'), bin: svg('<path d="M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13"/>') };
const btn = (cls, text, title, fn) => { const b = el("button", cls, text); b.type = "button"; if (title) { b.title = title; b.setAttribute("aria-label", title); } b.onclick = (e) => { e.stopPropagation(); fn(e); }; return b; };
const icon = (name, title, fn) => { const b = btn("ib", "", title, fn); b.innerHTML = ICON[name]; return b; };
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const when = (ts) => { const d = new Date(ts), n = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), k = Math.round((day(n) - day(d)) / 864e5); return `${k === 0 ? "今天" : k === 1 ? "昨天" : `${d.getMonth() + 1} 月 ${d.getDate()} 日`} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

// ---------- 导出 ----------
// 整首：按你加进来的先后一层一层进，全齐了再转几圈，最后让尾巴自己散掉。先后、每圈多长都从这首歌里来
export function planOf(score) {
  const c = compile(score), sps = 60 / (c.bpm || 96) / 4, turn = c.loopBars * Math.max(1, Math.ceil(4 / c.loopBars)) * c.barSteps, ids = c.tracks.filter((t) => t.pattern.length).map((t) => t.id), group = Math.max(1, Math.ceil(ids.length / 6)), steps = Math.ceil(ids.length / group), enter = {};
  ids.forEach((id, i) => { enter[id] = Math.floor(i / group) * turn; });
  return { enter, turn, loop: turn * sps, full: (steps + 3) * turn * sps };
}
function wav(buf, a = 0, b = buf.length) {
  const n = b - a, L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L, v = new DataView(new ArrayBuffer(44 + n * 4)), s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, buf.sampleRate, true); v.setUint32(28, buf.sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) { v.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[a + i])) * 32767, true); v.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[a + i])) * 32767, true); }
  return new Blob([v.buffer], { type: "audio/wav" });
}
export async function bounce(score, whole, tick = null) {
  const p = planOf(score), T0 = 0.05;
  if (whole) { const b = await renderOffline(score, T0 + p.full + 4, null, { enter: p.enter, until: p.full, tick }); return { blob: wav(b), secs: b.duration }; }
  const k = p.loop < 4 ? 2 : 1, b = await renderOffline(score, T0 + p.loop * (k + 1), null, { tick }), a = Math.round((T0 + p.loop * k) * b.sampleRate); // 取第二圈：上一圈的尾巴正好叠在开头，接起来没有缝
  return { blob: wav(b, a, Math.min(b.length, a + Math.round(p.loop * b.sampleRate))), secs: p.loop };
}

// ---------- 歌库 ----------
export class Library {
  // now() = 现在这首 { score, wall, colors, said }；shot() = 现在的画面；open(song)、fresh() = 换歌；say(话)
  constructor(box, { now, shot, open, fresh, say, count }) {
    Object.assign(this, { box, now, shot, openSong: open, say, count, songs: [], at: null });
    const h = el("header"); h.append(el("b", "", "歌库"), btn("act", "＋ 新歌", "从空的开始。现在这首会先留在歌库里", () => { fresh(); this.toggle(false); }), btn("ib x", "×", "关上", () => this.toggle(false)));
    this.list = el("div", "songs"); box.append(h, this.list); this.load();
  }
  toggle(on = this.box.classList.contains("hidden")) { this.box.classList.toggle("hidden", !on); if (on) this.load(); }
  async api(url, method = "GET", body) { if (document.documentElement.classList.contains("guest")) return pocket(url, method, body); const r = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; }
  async load() { try { this.songs = (await this.api("/api/songs")).songs; } catch { return; } this.paint(); }

  // auto = 替你留的底稿（换歌之前、每改好一句）；不是 auto 就是你点了「存下来」
  async save({ auto = false, id = null, ...song } = {}) {
    const s = { ...this.now(), ...song }; if (!s.score?.tracks?.length) return null;
    await fetchClips(clipsIn(s.score)); await Promise.all(clipsIn(s.score).map((c) => sendClip(c)));
    const p = planOf(s.score), pic = song.cover === false ? null : await this.shot().catch(() => null);
    const r = await this.api("/api/songs", "POST", { ...s, id, auto, cover: pic || undefined, secs: p.loop, full: p.full + 4 });
    await this.load(); return r;
  }
  mark(id) { this.at = id; this.paint(); }

  paint() {
    this.count?.(this.songs.length); this.list.textContent = "";
    if (!this.songs.length) { this.list.append(el("p", "empty", "还没有存过歌。做到喜欢的地方，点一下「存下来」")); return; }
    for (const s of this.songs) this.list.append(this.card(s));
  }
  card(s) {
    const c = el("article", `song1${s.id === this.at ? " on" : ""}`), pic = btn("pic", "", `放「${s.title}」`, () => this.play(s)), info = el("div", "info"), name = el("h3", "", s.title), row = el("div", "tk"), tools = el("div", "tools1");
    pic.innerHTML = ICON.play; if (s.cover) pic.style.backgroundImage = `url(${String(s.cover).startsWith("data:") ? s.cover : `/api/songs/${s.id}/cover.jpg?${s.cover}`})`;
    else { const cs = s.tracks.map((t) => t.color).filter(Boolean); pic.style.backgroundImage = cs.length ? `linear-gradient(120deg, ${cs.concat(cs).slice(0, 4).map((x) => `${x}aa`).join(", ")})` : ""; }
    for (const t of s.tracks) { const q = el("span", "", t.name); q.style.setProperty("--c", t.color || "#fff"); row.append(q); }
    info.append(name, el("p", "", [s.bpm && `${s.bpm} BPM`, s.key, when(s.ts), s.auto ? "自动留的" : ""].filter(Boolean).join(" · ")), row);
    tools.append(icon("down", "导出声音文件", () => this.menu(c, s)), icon("pen", "改名", () => this.rename(name, s)), icon("bin", "删掉", () => this.ask(c, s)));
    c.append(pic, info, tools); c.onclick = () => this.play(s); return c;
  }
  async play(s) { this.at = s.id; this.paint(); try { await this.openSong(await this.api(`/api/songs/${s.id}`)); } catch (e) { this.say(`这首打不开：${e.message}`); } }
  rename(h, s) {
    const i = el("input"); i.value = s.title; i.maxLength = 40; h.textContent = ""; h.append(i); i.focus(); i.select(); let done = false;
    const end = async (ok) => { if (done) return; done = true; const t = i.value.trim(); if (ok && t && t !== s.title) await this.api(`/api/songs/${s.id}`, "POST", { title: t }).catch((e) => this.say(e.message)); this.load(); };
    i.onclick = (e) => e.stopPropagation(); i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") end(true); if (e.key === "Escape") end(false); }; i.onblur = () => end(true);
  }
  bar(c, ...kids) { const had = c.querySelector(".more"); had?.remove(); if (had?.dataset.k === kids[0].textContent) return; const m = el("div", "more"); m.dataset.k = kids[0].textContent; m.onclick = (e) => e.stopPropagation(); m.append(...kids); c.append(m); }
  ask(c, s) { this.bar(c, el("span", "", `删掉「${s.title}」？`), btn("act", "删掉", "", async () => { await this.api(`/api/songs/${s.id}`, "DELETE").catch((e) => this.say(e.message)); this.load(); }), btn("act", "留着", "", () => c.querySelector(".more").remove())); }
  menu(c, s) {
    const go = (whole) => async (e) => {
      const b = e.currentTarget, word = b.textContent; b.disabled = true; b.textContent = "在算";
      try { const song = await this.api(`/api/songs/${s.id}`), lost = await fetchClips(clipsIn(song.score)), { blob } = await bounce(song.score, whole, (x) => { b.textContent = `在算 ${Math.round(x * 100)}%`; }), a = el("a"); a.href = URL.createObjectURL(blob); a.download = `${s.title} ${whole ? "整首" : "循环"} ${s.bpm || ""}BPM.wav`.replace(/[\\/:*?"<>|]/g, " "); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); this.say(lost.length ? "导出了，但有几段录音没找到" : "导出好了，在浏览器的下载里"); }
      catch (err) { this.say(`没导出来：${err.message}`); }
      b.disabled = false; b.textContent = word;
    };
    this.bar(c, btn("act", `整首 ${mmss(s.full || 60)}`, "按你加进来的先后一层一层进，最后自然收尾", go(true)), btn("act", `循环一圈 ${mmss(s.secs || 8)}`, "首尾接得上，放进编曲软件可以直接循环", go(false)));
  }
}
