// stage.test.mjs — 画面靠显卡，显卡随时会断（合盖、插拔投影、别的网页弄崩）。查一件事：没有显卡，页面别的都照常。
import assert from "node:assert/strict"; import { test } from "node:test";
globalThis.window = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, addEventListener() {} }; globalThis.document = { documentElement: { classList: { contains: () => false } }, createElement: () => ({ getContext: () => null }) };
const { Stage } = await import("../web/stage.js"), { compile } = await import("../web/score.js");
test("没有显卡：换谱、放回存过的画面、逐帧、截图都不出错", async () => {
  const said = [], s = new Stage({ clientWidth: 800, clientHeight: 600 }, { onView: (on) => said.push(on) }); assert.equal(s.live, false); assert.deepEqual(said, [false]);
  s.setScore(compile({ bpm: 120, key: "C major", beats: 4, chords: [], tracks: [{ id: "a", name: "贝斯", voice: "bass", color: "#ff9e5e", bars: ["C2 . . . | . . . . | C2 . . . | . . . ."] }] })); assert.equal(`#${s.seats.get("a").color.getHexString()}`.length, 7);
  const r = s.setWorld("const m = new api.THREE.Mesh(new api.THREE.BoxGeometry(), new api.THREE.MeshBasicMaterial()); api.group.add(m); return { update() {}, dispose() {} };", { name: "一个盒子", keep: {} }); assert.ok(r.ok, r.error); assert.equal(s.world.name, "一个盒子");
  assert.equal(s.setWorld("return {};", { name: "坏的" }).ok, false); assert.equal(s.world.name, "一个盒子");
  s.frame({ time: 1, dt: 0.016, playing: true }); s.resize(); assert.equal(await s.snapshot(), null); s.clearWorld(); assert.equal(s.world, null);
});
