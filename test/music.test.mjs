// music.test.mjs — 只在本机算的检查：和弦写法、修音、嘴打节奏的格子。不问模型，不花额度。
import { chordInfo, keyInfo, readBars } from "../web/score.js"; import { pulses, tunePlan } from "../web/sampler.js";
const N = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"], nm = (m) => N[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); let bad = 0, n = 0;
const same = (what, got, want) => { n++; if (got !== want) { bad++; console.log(`✗ ${what}\n   得到 ${got}\n   应该 ${want}`); } };
for (const [c, w] of Object.entries({ EbMaj7: "Eb G Bb D", Ebmaj7: "Eb G Bb D", EbM7: "Eb G Bb D", Ebma7: "Eb G Bb D", "EbΔ7": "Eb G Bb D", "Eb△": "Eb G Bb D", Eb: "Eb G Bb", Eb7: "Eb G Bb C#", EbMin7: "Eb F# Bb C#", "Eb-7": "Eb F# Bb C#", EbMaj9: "Eb G Bb D F", "Eb6/9": "Eb G Bb C F", F6: "F A C D", Fm6: "F Ab C D", Cm9: "C Eb G Bb D", "Cm(maj7)": "C Eb G B", Dsus: "D G A", G7sus4: "G C D F", Dsus2: "D E A", "F#m7b5": "F# A C E", "F#ø7": "F# A C E", Bdim: "B D F", "B°7": "B D F Ab", "C+": "C E Ab", "C7#5": "C E Ab Bb", Cadd9: "C E G D", "Am7/G": "A C E G", D5: "D A", "G7(b9)": "G B D F Ab", "G7#9": "G B D F Bb", G13: "G B D F E", "Fmaj7#11": "F A C E B", Dm11: "D F A C G", "Bb/C": "Bb D F" })) same(`和弦 ${c}`, chordInfo(c)?.pcs.map((p) => N[p]).join(" "), w);
// 修音：唱得准的别动，整句偏了的整句挪，挪完要跟和弦合得来
const tune = (key, chords, midis, { live = false, off = 0, fit } = {}) => { const ch = chords.map((c) => chordInfo(c).pcs), lay = { start: 0, len: 32, stepOf: (t) => t * 8 }; return tunePlan({ notes: midis.map((m, i) => ({ t: i * 0.5, end: i * 0.5 + 0.45, lv: 0.8, midi: m + off })), tune: 1, fit, ...(live ? { at: 0, sps: 0.125 } : {}) }, lay, { scale: keyInfo(key).pcs, chordAt: (s) => (ch.length ? ch[Math.floor(s / 16) % ch.length] : []) }).targets.map(nm).join(" "); };
same("跟着唱，音都在调里", tune("A minor", ["Am", "F", "C", "G"], [69, 72, 71, 69, 65, 69, 67, 64], { live: true, off: 0.2 }), "A4 C5 B4 A4 F4 A4 G4 E4");
same("清唱，整句高了半音", tune("A minor", ["Am", "F", "C", "G"], [70, 73, 72, 70, 66, 70, 68, 65]), "A4 C5 B4 A4 F4 A4 G4 E4");
same("导音要留住", tune("D major", ["D", "A7"], [62, 66, 69, 66, 64, 61, 64, 61], { live: true, off: 0.1 }), "D4 F#4 A4 F#4 E4 C#4 E4 C#4");
same("经过音要留住", tune("D major", ["D", "G"], [66, 67, 69, 67, 67, 66, 67, 71], { live: true, off: -0.15 }), "F#4 G4 A4 G4 G4 F#4 G4 B4");
same("一个音唱到底，别挪到差半音的地方", tune("D major", ["D", "Bm7", "Gmaj7", "A7"], [50, 50, 50, 50, 50, 50, 50, 50], { off: 0.1 }), "D3 D3 D3 D3 D3 D3 D3 D3");
{ const got = tune("G minor", ["Gm7", "EbMaj7"], [50, 50, 50, 51, 50, 50, 51, 50], { fit: "chord" }).split(" "); same("跟着和弦走：每个音都在和弦里", String(got.every((q, i) => chordInfo(i < 4 ? "Gm7" : "EbMaj7").pcs.includes(N.indexOf(q.slice(0, -1))))), "true"); }
// 嘴打节奏：给准确的时间点（加一点人手的误差），格子要读对
const beat = (bpm, cells, jig = 0.012) => pulses(cells.map((c, i) => ({ t: 1 + c * 15 / bpm + jig * Math.sin(i * 7.3), end: 1 + c * 15 / bpm + 0.09, lv: 0.8 })))[0]?.cells.join();
for (const [what, bpm, cells] of [["四四拍八分", 100, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]], ["切分", 118, [0, 3, 4, 6, 7, 10, 12, 14, 16, 18, 20, 23, 26, 28, 30, 31]], ["疏一点", 122, [0, 4, 6, 10, 18, 24, 28]]]) same(`嘴打 ${what}`, beat(bpm, cells), cells.join());
// 空格写漏了也要读成一样的
const cells = (...bars) => JSON.stringify(readBars(bars));
same("空拍跟音名粘在一起", cells("A2 A3|.A2|A3 .|G2 A2"), cells("A2 A3|. A2|A3 .|G2 A2")); same("延长跟音名粘在一起", cells("C4- | E4!. | [A3 C#4]- | #2-"), cells("C4 - | E4! . | [A3 C#4] - | #2 -"));
console.log(bad ? `${n} 项里 ${bad} 项不对` : `${n} 项全对`); process.exit(bad ? 1 : 0);
