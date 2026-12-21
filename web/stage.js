// stage.js — Three.js 舞台，照谱画。
//   时间 = 纵深：一个音在响之前 N 秒，就在 depthOf(N) 的位置，正好在响的那一刻飞到「现在」那一圈
//   音高 = 离轴心多远（按这一轨自己的音区缩放）；形状和颜色由模型在谱里写（look / color）
//   底色 = 谱里的 palette；换和弦时整体偏一点色相；一拍一个环，一小节一个更亮的环
// 镜头只做很慢的左右摆，不上下晃。
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { chordInfo, keyInfo } from "./score.js";

export const NOW_Z = -8;
export const SPEED = 26; // 每秒多少单位
export const depthOf = (s) => NOW_Z - SPEED * s;
const deg = (d) => (d * Math.PI) / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TWIST = 0.0035; // 越远的音绕轴转得越多 → 从中心螺旋着飞出来
const CLOCK_R = 4.15, FOG = 0.0105;

// ---------- 颜色 ----------
const hsl = (h, s, l) => new THREE.Color().setHSL(((h % 1) + 1) % 1, s, l, THREE.SRGBColorSpace);
const IDLE = { center: hsl(0.72, 0.55, 0.62), mid: hsl(0.72, 0.5, 0.3), edge: hsl(0.7, 0.6, 0.07) }; // 还没有歌时的天色
const hslOf = (c) => c.getHSL({}, THREE.SRGBColorSpace);
// 模型给的三个颜色：中心要亮、外圈要暗，不然音符看不清
export function baseFrom(palette) {
  const cs = (palette || []).map((h) => new THREE.Color(h));
  if (!cs.length) return IDLE;
  const [a, b, c] = [cs[0], cs[1] || cs[0], cs[2] || cs[1] || cs[0]].map(hslOf);
  return { center: hsl(a.h, Math.max(a.s, 0.35), clamp(a.l, 0.5, 0.74)), mid: hsl(b.h, Math.max(b.s, 0.35), clamp(b.l, 0.24, 0.46)), edge: hsl(c.h, c.s, clamp(c.l, 0.04, 0.12)) };
}
// 和弦离主音越远，色相偏得越多；小和弦再压暗一点
function tint(base, chord, key) {
  const c = chordInfo(chord), k = keyInfo(key);
  if (!c) return base;
  const d = ((c.root - (k ? k.tonic : 0) + 18) % 12) - 6, turn = d * 0.016, dim = c.minor ? 0.94 : 1.05;
  const f = (x) => { const o = hslOf(x); return hsl(o.h + turn, o.s, o.l * dim); };
  return { center: f(base.center), mid: f(base.mid), edge: f(base.edge) };
}
const SPARE = ["#ffd166", "#5ce1e6", "#ff7ac6", "#a0ff7a", "#c9b6ff", "#ff9a5c", "#7ab8ff", "#fff1b8"]; // 模型漏写颜色时按顺序补
export function trackColor(t, i) { const o = hslOf(new THREE.Color(t.color || SPARE[i % SPARE.length])); return hsl(o.h, o.s, clamp(o.l, 0.52, 0.86)); }

const BG_VERT = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`;
const BG_FRAG = `
uniform vec3 cCenter; uniform vec3 cMid; uniform vec3 cEdge;
uniform float uAspect; uniform float uPulse; uniform float uTime; uniform vec2 uShift;
varying vec2 vUv;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main(){
  vec2 p = vUv - 0.5 - uShift; p.x *= uAspect;
  float d = length(p) * 1.55;
  vec3 col = mix(cCenter, cMid, smoothstep(0.0, 0.6, d));
  col = mix(col, cEdge, smoothstep(0.45, 1.5, d));
  float a = atan(p.y, p.x);
  float rays = 0.5 + 0.5 * sin(a * 22.0 + uTime * 0.12) * sin(a * 7.0 - uTime * 0.07);
  col += cCenter * rays * 0.05 * (1.0 - smoothstep(0.05, 1.1, d));
  col *= 1.0 + uPulse * 0.28 * (1.0 - smoothstep(0.0, 1.0, d));
  col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) * 0.01;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;

// 实例颜色同时控制自发光：撞到「现在」那一圈的音会亮到触发泛光
function glowMaterial(params = {}, k = 0.5) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.36, metalness: 0.08, ...params });
  mat.emissive = new THREE.Color(k, k, k);
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "vec3 totalEmissiveRadiance = emissive;",
      "#if defined( USE_INSTANCING_COLOR ) || defined( USE_COLOR )\n vec3 totalEmissiveRadiance = emissive * vColor;\n#else\n vec3 totalEmissiveRadiance = emissive;\n#endif"
    );
  };
  return mat;
}

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _c = new THREE.Color();
const _e = new THREE.Euler(), _axis = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1);
const QI = new THREE.Quaternion();

function hitGlow(n) {
  if (n.start > 0) return Math.exp(-n.start * 2.5) * 0.18;
  return Math.max(Math.exp(n.start * 5), -n.start < n.dur ? 0.3 : 0);
}
// 长音：前端停在「现在」那一圈，像被这一圈一点点吃掉；整条都过去了就不画
const FRONT = NOW_Z + 0.6;
function clipLong(z0, len) {
  const front = Math.min(z0, FRONT), back = z0 - len;
  return back >= front - 0.05 ? null : [(front + back) / 2, front - back];
}
// 点状的音：过了「现在」那一圈以后很快缩没，不糊到镜头上
const nearFade = (z0) => (z0 <= NOW_Z ? 1 : Math.max(0, 1 - (z0 - NOW_Z) / 4));

// 每种样子喜欢待在哪个角度；同样的样子来第二个，就换下一个空位
const SEATS = { bars: [36, 150, 205, 335], ribbon: [90, 60, 120, 200], beads: [132, 48, 200, 340], petals: [186, 20, 110, 320], coins: [-12, 165, 60, 215], shards: [225, 45, 140, 320], tube: [90, 78, 102, 66], road: [270, 270, 270, 270], drums: [-40, 220, -60, 240] };
const TUBES = 3;
const R0 = { bars: 2.55, ribbon: 2.95, beads: 2.4, petals: 2.5, coins: 2.9, shards: 2.5 }; // 每种样子离轴心多远（中间那个音）

// 显卡现在给不给画：拿一块小画布试一下，试完马上还回去
const drawable = () => { try { const gl = document.createElement("canvas").getContext("webgl2"); gl?.getExtension("WEBGL_lose_context")?.loseContext(); return !!gl; } catch { return false; } };

// 分两半：场景一直都在；真正画出来的那一半（renderer、composer）要靠显卡。合盖睡一觉、插拔投影、别的网页把显卡弄崩，后一半都会断，
// 断了只是没有画面，歌照样放，隔几秒自己接一次。onView(false / true) = 断了 / 又接上了
export class Stage {
  constructor(canvas, { onLayerError, onView } = {}) {
    this.canvas = canvas; this.renderer = this.composer = this.bloom = null; this.tries = 0; this.openAt = 0;
    this.onLayerError = onLayerError || (() => {}); this.onView = onView || (() => {});
    // 加上去的层飞到镜头跟前就裁掉，不许糊住镜头
    this.layerClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), -2.5);

    const scene = (this.scene = new THREE.Scene());
    this.base = IDLE; this.key = ""; this.seats = new Map();
    this.pal = { center: IDLE.center.clone(), mid: IDLE.mid.clone(), edge: IDLE.edge.clone(), accent: new THREE.Color(1, 1, 1) };
    scene.fog = new THREE.FogExp2(this.pal.center.clone(), FOG);
    const camera = (this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 600));
    scene.add(camera);

    // 背景：屏幕空间的径向渐变（中心 = 雾色，远处的东西融进中心的光里）
    this.bgMat = new THREE.ShaderMaterial({
      vertexShader: BG_VERT, fragmentShader: BG_FRAG, depthTest: false, depthWrite: false,
      uniforms: { cCenter: { value: this.pal.center.clone() }, cMid: { value: this.pal.mid.clone() }, cEdge: { value: this.pal.edge.clone() }, uAspect: { value: 1 }, uPulse: { value: 0 }, uTime: { value: 0 }, uShift: { value: new THREE.Vector2() } },
    });
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.bgMat);
    bg.frustumCulled = false; bg.renderOrder = -10; scene.add(bg);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x330044, 1.6); scene.add(this.hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(0.6, 1, 0.9); scene.add(key);
    const rim = new THREE.DirectionalLight(0xfff0ff, 0.9); rim.position.set(-1, -0.4, -0.6); scene.add(rim);

    this._buildRings(); this._buildForms(); this._buildTubes(); this._buildClock(); this._buildShockwaves();
    this.layerRoot = new THREE.Group(); scene.add(this.layerRoot);
    this.layers = []; this.world = null; this.sky = null; this.showNotes = true;

    this.pulse = 0;
    this.res = 1; this.pace = []; this.easy = 0; this.slow = false; // 分辨率倍数：画不动就降，保流畅
    this._open();
    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize);
  }

  get live() { return !!this.renderer; }
  _open() {
    clearTimeout(this.timer); let renderer = null; const canvas = drawable() && this.canvas.cloneNode(); // 断过的画布接不回来，每次换一块新的
    if (canvas) try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" }); } catch { /* 还不行，过会儿再试 */ }
    if (!renderer) { if (!this.tries++) this.onView(false); this.timer = setTimeout(() => this._open(), Math.min(5000, 1000 * this.tries)); this.timer.unref?.(); return; }
    renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
    renderer.localClippingEnabled = true;
    canvas.addEventListener("webglcontextlost", () => { if (this.renderer === renderer) this._lost(); });
    this.canvas.replaceWith(canvas); this.canvas = canvas; this.renderer = renderer;
    this.composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.7, 0.55, 0.78);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.pace = []; this.resize(); this.openAt = performance.now(); if (this.tries) this.onView(true); this.tries = 0;
  }
  _lost() {
    const { renderer, composer, bloom } = this, now = performance.now(); this.renderer = this.composer = this.bloom = null;
    for (const x of [bloom, composer, renderer]) try { x.dispose(); } catch { /* 已经断了 */ }
    // 刚放上去（或者刚接回来）20 秒里就断，记一次；同一张画面记到两次，多半是它弄的：撤下来，不然接回来又断
    for (const e of [...this.layers, this.world]) if (e && now - Math.max(e.born, this.openAt) < 20000) { e.hurt = (e.hurt || 0) + 1; if (e.hurt > 1) { this.removeLayer(e); this.onLayerError(e.name, "gpu", e); } }
    this._open();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.bgMat.uniforms.uAspect.value = w / h;
    if (!this.live) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5) * this.res);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  // 谱换了：给每一轨安排座位、颜色、音高缩放。老的声部座位不动
  setScore(comp) {
    this.base = baseFrom(comp.palette); this.key = comp.key || "";
    const old = this.seats, seats = (this.seats = new Map()), used = {};
    const taken = (look, k) => (used[look] ||= new Set()).has(k);
    let tubes = 0;
    comp.tracks.forEach((t) => { const s = old.get(t.id); if (s && s.look0 === t.look) used[t.look] = (used[t.look] || new Set()).add(s.k); });
    comp.tracks.forEach((t, i) => {
      const s = old.get(t.id);
      let k = s && s.look0 === t.look ? s.k : 0;
      if (!(s && s.look0 === t.look)) { while (taken(t.look, k)) k++; used[t.look].add(k); }
      let look = t.look;
      if (look === "tube" && tubes++ >= TUBES) look = "beads";
      const list = SEATS[t.look] || SEATS.beads, span = Math.max(6, (t.hi ?? 0) - (t.lo ?? 0));
      const color = trackColor(t, i);
      seats.set(t.id, { id: t.id, name: t.name, look0: t.look, look, k, tube: tubes - 1, angle: deg(list[k % list.length] + (k >= list.length ? 17 : 0)), x: [0, -1.7, 1.7, 0][k % 4], mid: ((t.lo ?? 60) + (t.hi ?? 60)) / 2, scale: clamp(2.1 / span, 0.055, 0.17), color, lanes: (t.drums || []).map((d, j) => this._laneSeat(t, d, j, color)) });
    });
  }
  // 鼓：同一套里每一件的颜色在这一轨的颜色附近错开
  _laneSeat(t, d, j, color) {
    const o = hslOf(color), kind = t.laneKind[j], same = t.laneKind.slice(0, j).filter((x) => x === kind).length;
    return { kind, same, color: hsl(o.h + [0, 0.09, -0.09, 0.17, -0.16][j % 5], Math.max(0.45, o.s), clamp(o.l + (kind === "hat" ? 0.16 : 0), 0.5, 0.88)) };
  }

  _inst(geo, mat, cap) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.count = 0; m.frustumCulled = false; m.userData.cap = cap; m.userData.n = 0;
    this.scene.add(m);
    return m;
  }
  _put(mesh, color, k) {
    const i = mesh.userData.n;
    if (i >= mesh.userData.cap) return;
    mesh.setMatrixAt(i, _m); _c.copy(color).multiplyScalar(k); mesh.setColorAt(i, _c); mesh.userData.n = i + 1;
  }
  _commit(mesh) { mesh.count = mesh.userData.n; mesh.userData.n = 0; mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }

  _buildRings() {
    const basic = (o) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, ...o });
    this.beatRings = this._inst(new THREE.TorusGeometry(CLOCK_R, 0.018, 4, 160), basic({ opacity: 0.55, blending: THREE.AdditiveBlending }), 32);
    this.barRings = this._inst(new THREE.TorusGeometry(CLOCK_R + 0.1, 0.05, 6, 180), basic({ opacity: 0.9 }), 12);
    this.barTicks = this._inst(new THREE.BoxGeometry(1, 1, 1), basic({ opacity: 0.8 }), 12 * 16);
  }

  _buildForms() {
    const F = (this.forms = {});
    F.bars = this._inst(new RoundedBoxGeometry(1, 1, 1, 2, 0.14), glowMaterial({ roughness: 0.28 }, 0.42), 260);
    F.ribbon = this._inst(new THREE.BoxGeometry(1, 1, 1), glowMaterial({ transparent: true, opacity: 0.6, depthWrite: false }, 0.6), 160);
    F.beads = this._inst(new THREE.SphereGeometry(1, 14, 10), glowMaterial({}, 0.6), 420);
    F.petals = this._inst(new THREE.SphereGeometry(1, 18, 12), glowMaterial({ roughness: 0.5 }, 0.42), 320);
    F.road = this._inst(new RoundedBoxGeometry(1, 1, 1, 2, 0.08), glowMaterial({ roughness: 0.22, metalness: 0.2 }, 0.55), 200);
    const coin = new THREE.CylinderGeometry(1, 1, 0.16, 28); coin.rotateX(Math.PI / 2);
    F.coins = this._inst(coin, glowMaterial({ metalness: 0.85, roughness: 0.25 }, 0.35), 260);
    F.shards = this._inst(new THREE.TetrahedronGeometry(1, 0), glowMaterial({}, 0.6), 260);
    F.heads = this._inst(new THREE.SphereGeometry(1, 16, 12), glowMaterial({}, 0.9), 160);
    F.kick = this._inst(new THREE.CylinderGeometry(1, 1, 0.08, 40), glowMaterial({}, 0.6), 80);
    const cone = new THREE.ConeGeometry(0.16, 1, 6); cone.translate(0, 0.5, 0);
    F.snare = this._inst(cone, glowMaterial({}, 0.6), 220);
    F.hat = this._inst(new THREE.OctahedronGeometry(1, 0), glowMaterial({}, 0.7), 420);
    F.perc = this._inst(new RoundedBoxGeometry(1, 1, 1, 1, 0.2), glowMaterial({}, 0.6), 160);
    const light = { color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
    F.thread = this._inst(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ ...light, opacity: 0.55 }), 700);
    F.splash = this._inst(new THREE.TorusGeometry(1, 0.045, 5, 40), new THREE.MeshBasicMaterial({ ...light, opacity: 0.9, fog: false }), 90);
    this.splashes = [];
  }

  // 一根会随音高起伏的光管（唱进来的旋律默认长这样）
  _buildTubes() {
    const SEG = (this.seg = 220), RAD = (this.rad = 8), idx = [];
    for (let i = 0; i < SEG; i++) for (let j = 0; j < RAD; j++) { const a = i * RAD + j, b = i * RAD + ((j + 1) % RAD), c = a + RAD, d = b + RAD; idx.push(a, c, b, b, c, d); }
    this.tubes = Array.from({ length: TUBES }, () => {
      const pos = new Float32Array((SEG + 1) * RAD * 3), nor = new Float32Array((SEG + 1) * RAD * 3), g = new THREE.BufferGeometry();
      for (let i = 0; i <= SEG; i++) for (let j = 0; j < RAD; j++) { const th = (j / RAD) * Math.PI * 2, k = (i * RAD + j) * 3; nor[k] = Math.cos(th); nor[k + 1] = Math.sin(th); }
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); g.setIndex(idx);
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: new THREE.Color(1, 1, 1), emissiveIntensity: 1, roughness: 0.3 }));
      mesh.frustumCulled = false; mesh.visible = false; this.scene.add(mesh);
      return mesh;
    });
  }

  _buildClock() {
    // 「现在」那一圈：一圈 = 整个循环，刻度 = 十六分音符，色段 = 每小节的和弦，亮点 = 放到哪了
    const basic = (o) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, fog: false, ...o });
    const g = (this.clock = new THREE.Group()); g.position.z = NOW_Z;
    g.add(new THREE.Mesh(new THREE.TorusGeometry(CLOCK_R, 0.01, 4, 256), basic({ opacity: 0.45 })));
    this.clockTicks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), basic({ opacity: 0.65 }), 128);
    this.clockTicks.frustumCulled = false; g.add(this.clockTicks);
    this.clockArcs = []; this.clockKey = "";
    this.playhead = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }));
    g.add(this.playhead); this.scene.add(g);
    this._layoutClock([], 4, 16);
  }
  _layoutClock(chords, bars, barSteps) {
    const key = `${chords.join("|")}/${bars}/${barSteps}/${this.base.center.getHex()}`;
    if (key === this.clockKey) return;
    this.clockKey = key;
    const n = Math.min(128, bars * barSteps);
    for (let i = 0; i < 128; i++) {
      if (i >= n) { this.clockTicks.setMatrixAt(i, _m.makeScale(0, 0, 0)); continue; }
      const a = Math.PI / 2 - (i / n) * Math.PI * 2, bar = i % barSteps === 0, len = bar ? 0.36 : i % 4 === 0 ? 0.17 : 0.06, r = CLOCK_R - 0.02 - len / 2;
      _m.compose(_p.set(Math.cos(a) * r, Math.sin(a) * r, 0), _q.setFromAxisAngle(Z, a), _s.set(len, bar ? 0.03 : 0.014, 0.01));
      this.clockTicks.setMatrixAt(i, _m);
    }
    this.clockTicks.instanceMatrix.needsUpdate = true;
    this.clockArcs.forEach((a) => { this.clock.remove(a); a.geometry.dispose(); a.material.dispose(); });
    this.clockArcs = [];
    for (let i = 0; i < chords.length; ) {
      let j = i + 1; while (j < chords.length && chords[j] === chords[i]) j++;
      const N = chords.length, span = ((j - i) / N) * Math.PI * 2 - 0.05;
      const arc = new THREE.Mesh(new THREE.TorusGeometry(CLOCK_R + 0.17, 0.035, 4, 64, span), new THREE.MeshBasicMaterial({ color: tint(this.base, chords[i], this.key).center.clone().multiplyScalar(1.6), transparent: true, opacity: 0.95, fog: false }));
      arc.rotation.z = Math.PI / 2 - (j / N) * Math.PI * 2 + 0.025; // 圆弧从右边逆时针画，循环从 12 点顺时针走
      arc.userData = { from: i, to: j }; this.clock.add(arc); this.clockArcs.push(arc);
      i = j;
    }
  }

  _buildShockwaves() {
    this.waves = Array.from({ length: 8 }, () => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.02, 6, 140), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      m.visible = false; this.scene.add(m);
      return { mesh: m, age: 99, size: 1 };
    });
  }
  _wave(color, size = 1) { const w = this.waves.reduce((a, b) => (a.age > b.age ? a : b)); w.age = 0; w.size = size; w.mesh.material.color.copy(color); w.mesh.visible = true; }

  // 每 45 帧看一次中位数：低于每秒 26 帧降一档，画得很轻松再升回去
  _adapt(dt) {
    if (dt > 0.5) return; // 切到后台再回来的那一下不算
    this.pace.push(dt); if (this.pace.length < 45) return;
    const m = this.pace.sort((a, b) => a - b)[22]; this.pace = [];
    const next = m > 0.038 ? this.res * 0.78 : m < 0.018 && this.easy++ > 6 ? this.res * 1.15 : this.res;
    if (m >= 0.018) this.easy = 0;
    if (Math.abs(clamp(next, 0.4, 1) - this.res) > 0.01) { this.res = clamp(next, 0.4, 1); this.easy = 0; this.resize(); }
    this.slow = this.res <= 0.41 && m > 0.12;
  }

  // ---------- 每一帧 ----------
  frame(f) {
    if (!this.live) return;
    this._adapt(f.dt);
    const t = f.time, dt = Math.min(0.05, f.dt || 0.016);
    const tgt = this.sky || tint(this.base, f.chord, this.key), k = 1 - Math.exp(-dt * 2.2);
    for (const x of ["center", "mid", "edge"]) this.pal[x].lerp(tgt[x], k);
    const o = hslOf(this.pal.center); this.pal.accent.copy(hsl(o.h + 0.47, 0.95, 0.64));
    const U = this.bgMat.uniforms;
    U.cCenter.value.copy(this.pal.center); U.cMid.value.copy(this.pal.mid); U.cEdge.value.copy(this.pal.edge); U.uTime.value = t;
    this.scene.fog.color.copy(this.pal.center);
    this.hemi.color.copy(this.pal.center).lerp(_c.setRGB(1, 1, 1), 0.5); this.hemi.groundColor.copy(this.pal.edge);
    // 镜头：40 秒一个来回的左右摆，不上下
    const sway = Math.sin((t / 40) * Math.PI * 2) * 0.7;
    this.camera.position.set(sway, 0, 0); this.camera.lookAt(sway * 0.25, 0, -80); U.uShift.value.set(-sway * 0.004, 0);

    this._rings(f, t);
    const by = new Map();
    for (const n of f.upcoming || []) { if (!by.has(n.track)) by.set(n.track, []); by.get(n.track).push(n); }
    for (const tube of this.tubes) tube.visible = false;
    for (const [id, notes] of by) {
      const seat = this.seats.get(id);
      if (!seat || !this.showNotes || f.silent?.(id)) continue;
      const pitched = notes.filter((n) => n.midi != null), hits = notes.filter((n) => n.lane != null);
      if (pitched.length) this[`_${seat.look === "drums" ? "beads" : seat.look}`](pitched, seat, t);
      if (hits.length) this._drums(hits, seat, t);
    }
    this.splashes = this.splashes.filter((w) => (w.age += dt) < 0.5);
    for (const w of this.splashes) { const p = w.age / 0.5, r = (0.18 + p * 0.95) * w.size; _m.compose(_p.set(w.x, w.y, NOW_Z), QI, _s.set(r, r, r)); this._put(this.forms.splash, w.color, (1 - p) * (1 - p) * 1.6); }
    for (const x in this.forms) this._commit(this.forms[x]);

    // 命中：底鼓一圈冲击波、军鼓让背景闪一下
    for (const h of f.hits || []) {
      const seat = this.seats.get(h.track); if (!seat || f.silent?.(h.track)) continue;
      if (this.showNotes) this._splash(h, seat);
      if (h.kind === "kick") { if (this.showNotes) this._wave(this.pal.accent, 0.7 + 0.3 * h.vel); this.pulse = Math.max(this.pulse, 0.6 * h.vel); }
      else if (h.kind === "snare") this.pulse = Math.max(this.pulse, 0.45 * h.vel);
      else if (seat.look === "bars" || seat.look === "petals") this.pulse = Math.max(this.pulse, 0.3 * h.vel);
      else if (seat.look === "road" && this.showNotes) this._wave(seat.color, 0.5 * h.vel);
    }
    this.pulse *= Math.exp(-dt * 6);
    U.uPulse.value = this.pulse;
    this.bloom.strength = 0.62 + this.pulse * 0.5 + (f.energy || 0) * 0.15;
    for (const w of this.waves) {
      if (!w.mesh.visible) continue;
      w.age += dt; const p = w.age / 0.55;
      if (p >= 1) { w.mesh.visible = false; continue; }
      w.mesh.scale.setScalar(0.4 + p * 5.6 * w.size); w.mesh.position.set(0, 0, NOW_Z - 0.3); w.mesh.material.opacity = (1 - p) * 0.85;
    }

    this._layoutClock(f.chords || [], f.loopBars || 4, f.barSteps || 16);
    const a = Math.PI / 2 - (f.loopPhase || 0) * Math.PI * 2;
    this.playhead.position.set(Math.cos(a) * CLOCK_R, Math.sin(a) * CLOCK_R, 0.02);
    for (const arc of this.clockArcs) { const on = f.playing && f.bar >= arc.userData.from && f.bar < arc.userData.to; arc.material.opacity = on ? 1 : 0.45; arc.scale.setScalar(on ? 1.012 : 1); }
    if (this.layers.length || this.world) this._updateLayers(f);
    this.composer.render(dt);
    if (this._snaps?.length) for (const f of this._snaps.splice(0)) f(); // 画完这一帧、还没交给屏幕之前抓
  }

  _rings(f, t) {
    let grid = f.grid;
    if (!f.playing) { const spb = 0.8, k0 = Math.ceil((t - 0.4) / spb); grid = []; for (let k = k0; k * spb - t < 4.6; k++) grid.push({ t: k * spb - t, bar: k % 4 === 0 }); }
    for (const g of grid || []) {
      const z = depthOf(g.t); if (z > -0.5) continue;
      if (!g.bar) { _m.compose(_p.set(0, 0, z), QI, _s.set(1, 1, 1)); this._put(this.beatRings, _dirColor.setRGB(0.75, 0.72, 0.85), 1); continue; }
      // 换和弦的那条小节线用新和弦的颜色，提前飞过来
      const col = g.change ? tint(this.base, g.chord, this.key).center : _dirColor.setRGB(1.2, 1.15, 1.25), kk = g.change ? 2.2 : 1;
      _m.compose(_p.set(0, 0, z), QI, _s.set(1, 1, g.change ? 2.2 : 1)); this._put(this.barRings, col, kk);
      for (let j = 0; j < 16; j++) { const a = (j / 16) * Math.PI * 2; _m.compose(_p.set(Math.cos(a) * (CLOCK_R + 0.28), Math.sin(a) * (CLOCK_R + 0.28), z), _q.setFromAxisAngle(Z, a), _s.set(j % 4 === 0 ? 0.42 : 0.2, 0.035, 0.035)); this._put(this.barTicks, col, kk); }
    }
    this._commit(this.beatRings); this._commit(this.barRings); this._commit(this.barTicks);
  }

  // 圆上的一个位置：角度是这一轨的座位，半径是音高
  _at(seat, n, z0, r0 = 2.55, extra = 0) {
    const a = seat.angle + TWIST * (NOW_Z - z0) + extra, r = clamp(r0 + (n.midi - seat.mid) * seat.scale, 1.25, 3.85);
    _p.set(Math.cos(a) * r, Math.sin(a) * r, 0); return a;
  }
  // 相邻两个音之间拉一根细线：旋律怎么走，一眼看得出
  _thread(pts, color) {
    pts.sort((a, b) => b.z - a.z);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]; if (a.z - b.z > SPEED * 0.9 || a.z - b.z < 0.05) continue;
      _dir.set(b.x - a.x, b.y - a.y, b.z - a.z); const len = _dir.length();
      _m.compose(_p.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), _q.setFromUnitVectors(Z, _dir.normalize()), _s.set(0.028, 0.028, len)); this._put(this.forms.thread, color, 0.75);
    }
  }
  // 响的那一刻，在那个音的位置开一圈光
  _splash(h, seat) {
    let x, y, size = 0.5 + 0.7 * h.vel, color = seat.color; const L = h.lane != null ? seat.lanes[h.lane] : null, side = seat.k ? Math.PI : 0;
    if (L) {
      if (L.kind === "kick") return;
      const [a0, da, r] = { snare: [-40, -26, 3.1], hat: [54, 24, 3.85], perc: [238, -22, 2.9] }[L.kind], a = deg(a0 + L.same * da) + side;
      x = Math.cos(a) * r; y = Math.sin(a) * r; color = L.color; if (L.kind === "hat") size *= 0.45;
    } else if (seat.look === "road") { x = clamp((h.midi - seat.mid) * 0.2, -2.4, 2.4) + seat.x; y = -2.75; }
    else if (seat.look === "tube") { x = [0, -1.1, 1.1][seat.tube] || 0; y = this._tubeY(seat, h.midi); }
    else { this._at(seat, h, NOW_Z, R0[seat.look] || 2.5); x = _p.x; y = _p.y; }
    this.splashes.push({ x, y, size, color, age: 0 }); if (this.splashes.length > 90) this.splashes.shift();
  }
  _tubeY(seat, m) { return ([0.85, -0.7, 0.2][seat.tube] ?? 0.5) + clamp((m - seat.mid) * seat.scale * 1.15, -1.5, 1.5); }
  // 亮度：重音亮、轻音暗，响起来的时候最亮
  _lit(n, k = 2) { return 0.55 + 0.5 * Math.min(1, n.vel) + k * hitGlow(n); }

  _bars(notes, seat) {
    for (const n of notes) {
      const z0 = depthOf(n.start), cl = clipLong(z0, Math.max(0.5, n.dur * SPEED * 0.965)); if (!cl) continue;
      const a = this._at(seat, n, z0, R0.bars), s = 0.28 + 0.2 * n.vel; _p.z = cl[0];
      _m.compose(_p, _q.setFromAxisAngle(Z, a), _s.set(s, s, cl[1])); this._put(this.forms.bars, seat.color, this._lit(n, 1.7));
    }
  }
  _ribbon(notes, seat) {
    for (const n of notes) {
      const z0 = depthOf(n.start), cl = clipLong(z0, Math.max(0.5, n.dur * SPEED * 0.98)); if (!cl) continue;
      const a = this._at(seat, n, z0, R0.ribbon); _p.z = cl[0];
      _m.compose(_p, _q.setFromAxisAngle(Z, a - Math.PI / 2), _s.set(0.5 + 0.55 * n.vel, 0.05, cl[1])); this._put(this.forms.ribbon, seat.color, this._lit(n, 1.3));
    }
  }
  _beads(notes, seat) {
    const pts = [];
    for (const n of notes) {
      const z0 = depthOf(n.start), cl = clipLong(z0, Math.max(0.5, n.dur * SPEED * 0.75)); if (!cl) continue;
      this._at(seat, n, z0, R0.beads, ((n.midi % 12) - 6) * 0.018); if (n.start > 0) pts.push({ x: _p.x, y: _p.y, z: z0 }); _p.z = cl[0];
      const s = 0.09 + 0.09 * n.vel; _m.compose(_p, QI, _s.set(s, s, cl[1] / 2)); this._put(this.forms.beads, seat.color, this._lit(n, 2.2));
    }
    this._thread(pts, seat.color);
  }
  _petals(notes, seat, t) {
    const groups = {};
    for (const n of notes) (groups[n.step] ||= []).push(n);
    for (const step in groups) groups[step].sort((a, b) => a.midi - b.midi).forEach((n, k, g) => {
      const z0 = depthOf(n.start), nf = nearFade(z0); if (nf <= 0) return;
      const a = this._at(seat, n, z0, R0.petals, (k - (g.length - 1) / 2) * 0.24), s = (0.34 + 0.16 * n.vel) * nf; _p.z = z0;
      _m.compose(_p, _q.setFromEuler(_e.set(0, 0, a + t * 0.3)), _s.set(s * 1.3, s * 0.7, 0.09 * nf)); this._put(this.forms.petals, seat.color, this._lit(n, 1.8));
    });
  }
  // 最低的那一轨是一条路：音高 = 左右
  _road(notes, seat) {
    for (const n of notes) {
      const cl = clipLong(depthOf(n.start), Math.max(0.4, n.dur * SPEED * 0.9)); if (!cl) continue;
      _m.compose(_p.set(clamp((n.midi - seat.mid) * 0.2, -2.4, 2.4) + seat.x, -2.75 - (seat.k ? 0.25 : 0), cl[0]), QI, _s.set(0.5 + 0.5 * n.vel, 0.12, cl[1])); this._put(this.forms.road, seat.color, this._lit(n, 1.8));
    }
  }
  _coins(notes, seat, t) {
    const pts = [];
    for (const n of notes) {
      const z0 = depthOf(n.start), nf = nearFade(z0); if (nf <= 0) continue;
      const a = this._at(seat, n, z0, R0.coins), s = (0.16 + 0.17 * n.vel) * nf; _p.z = z0; if (n.start > 0) pts.push({ x: _p.x, y: _p.y, z: z0 });
      _m.compose(_p, _q.setFromAxisAngle(_axis.set(Math.cos(a), Math.sin(a), 0), t * 5 + n.step), _s.set(s, s, s)); this._put(this.forms.coins, seat.color, this._lit(n));
    }
    this._thread(pts, seat.color);
  }
  _shards(notes, seat, t) {
    const pts = [];
    for (const n of notes) {
      const z0 = depthOf(n.start), nf = nearFade(z0); if (nf <= 0) continue;
      this._at(seat, n, z0, R0.shards); _p.z = z0; if (n.start > 0) pts.push({ x: _p.x, y: _p.y, z: z0 }); const s = (0.17 + 0.16 * n.vel) * nf;
      _m.compose(_p, _q.setFromEuler(_e.set(t * 1.7 + n.step, t * 2.3, 0)), _s.set(s, s, s)); this._put(this.forms.shards, seat.color, this._lit(n, 2.2));
    }
    this._thread(pts, seat.color);
  }
  _tube(notes, seat, t) {
    // 单声部的线：和弦里只跟最高的那个音
    const line = []; notes.sort((a, b) => a.start - b.start || b.midi - a.midi);
    for (const n of notes) if (!line.length || n.start - line[line.length - 1].start > 0.004) line.push(n);
    const mesh = this.tubes[seat.tube] || this.tubes[0], pos = mesh.geometry.attributes.position.array, SEG = this.seg, RAD = this.rad, T0 = -0.03, T1 = 4.5;
    const X = [0, -1.1, 1.1][seat.tube] || 0, yOf = (m) => this._tubeY(seat, m);
    mesh.visible = true; mesh.material.color.copy(seat.color); mesh.material.emissive.copy(seat.color);
    let ni = 0, y = yOf(line[0].midi);
    for (let i = 0; i <= SEG; i++) {
      const ti = T0 + ((T1 - T0) * i) / SEG;
      while (ni < line.length - 1 && line[ni + 1].start <= ti) ni++;
      const n = line[ni]; let r = 0;
      if (ti >= n.start && ti <= n.start + n.dur) {
        const since = ti - n.start; y = yOf(n.glide && since < 0.07 ? n.glide + (n.midi - n.glide) * (since / 0.07) : n.midi);
        r = 0.05 + 0.07 * n.vel + 0.12 * n.vel * Math.exp(-since * 6);
      }
      const z = depthOf(ti);
      for (let j = 0; j < RAD; j++) { const th = (j / RAD) * Math.PI * 2, q = (i * RAD + j) * 3; pos[q] = X + Math.cos(th) * r; pos[q + 1] = y + Math.sin(th) * r; pos[q + 2] = z; }
    }
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.material.emissiveIntensity = line.some((n) => n.start <= 0 && n.start + n.dur > 0) ? 1.1 : 0.55;
    for (const n of line) {
      const z0 = depthOf(n.start), nf = nearFade(z0); if (nf <= 0) continue;
      const s = (0.12 + 0.07 * n.vel + hitGlow(n) * 0.08) * nf; _m.compose(_p.set(X, yOf(n.midi), z0), QI, _s.set(s, s, s)); this._put(this.forms.heads, seat.color, this._lit(n, 2.5));
    }
  }
  _drums(notes, seat, t) {
    const side = seat.k ? Math.PI : 0; // 第二套鼓放到对面
    for (const n of notes) {
      const z0 = depthOf(n.start), nf = nearFade(z0); if (nf <= 0) continue;
      const L = seat.lanes[n.lane]; if (!L) continue;
      const g = hitGlow(n), lit = this._lit(n, 2.1), tw = TWIST * (NOW_Z - z0);
      if (L.kind === "kick") { const s = (0.7 + 0.4 * n.vel + g * 0.4) * nf; _m.compose(_p.set(L.same * 1.5, -3.2, z0), QI, _s.set(s, nf, s)); this._put(this.forms.kick, L.color, lit); }
      else if (L.kind === "snare") {
        for (const off of n.vel < 0.5 ? [0] : [-0.17, 0, 0.17]) {
          const a = deg(-40 - L.same * 26) + side + tw + off; _dir.set(Math.cos(a), Math.sin(a), 0);
          _m.compose(_p.set(_dir.x * 3.1, _dir.y * 3.1, z0), _q.setFromUnitVectors(_up, _dir), _s.set(nf, (0.3 + 0.75 * n.vel) * (1 + g * 0.6) * nf, nf)); this._put(this.forms.snare, L.color, lit);
        }
      } else if (L.kind === "hat") {
        const a = deg(54 + L.same * 24) + side + tw + (((Math.round(n.step) * 13) % 7) - 3) * 0.03, r = 3.85, s = (0.05 + 0.06 * n.vel) * nf;
        _m.compose(_p.set(Math.cos(a) * r, Math.sin(a) * r, z0), _q.setFromEuler(_e.set(t * 2, t * 3, 0)), _s.set(s, s * 1.6, s)); this._put(this.forms.hat, L.color, lit);
      } else {
        const a = deg(238 - L.same * 22) + side + tw, s = (0.14 + 0.16 * n.vel) * nf;
        _m.compose(_p.set(Math.cos(a) * 2.9, Math.sin(a) * 2.9, z0), _q.setFromEuler(_e.set(t + n.step, t * 1.4, a)), _s.set(s, s, s)); this._put(this.forms.perc, L.color, lit);
      }
    }
  }

  // ---------- 模型现写的画面 ----------
  // 两种：layers = 加在现有画面上的一层；world = 整个画面都由它画，底下的圆环、钟、音符块默认收起来
  _api(group) {
    const self = this;
    return {
      THREE, group, camera: this.camera, depthOf,
      sky: (a, b, c) => { const f = (x, d) => new THREE.Color(Number.isFinite(x) || typeof x === "string" ? x : d); self.sky = { center: f(a, 0x4060a0), mid: f(b, 0x203060), edge: f(c, 0x050810) }; },
      fog: (d) => { if (Number.isFinite(d)) self.scene.fog.density = clamp(d, 0, 0.06); },
      laneOf: (id) => { const s = self.seats.get(id); return { angle: s?.angle ?? Math.PI / 2, radius: 2.6 }; },
      get palette() { return { bg: [self.pal.center.getHex(), self.pal.mid.getHex(), self.pal.edge.getHex()], accent: self.pal.accent.getHex(), tracks: Object.fromEntries([...self.seats].map(([id, s]) => [id, s.color.getHex()])) }; },
      rand: (i) => { const x = Math.sin((i | 0) * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); },
    };
  }
  _dryFrame(i) {
    const ids = [...this.seats.keys(), "t1", "t2", "t3"].slice(0, 6), upcoming = [];
    ids.forEach((id, k) => { for (let j = 0; j < 6; j++) upcoming.push({ id: `${id}:${j}`, track: id, midi: 50 + k * 5 + j, start: j * 0.25 - 0.2, dur: 0.2 + k * 0.1, vel: 0.8 }); });
    return { time: 1 + i / 60, dt: 1 / 60, bpm: 100, beat: i, bar: 0, beatPhase: i / 3, barPhase: i / 12, chord: "Am7", chordIndex: 0, energy: 0.8, tracks: ids.map((id) => ({ id, name: id, look: "beads" })), levels: Object.fromEntries(ids.map((x) => [x, 0.5])), upcoming: i === 2 ? [] : upcoming, hits: i ? [] : upcoming.slice(0, 2) };
  }
  _disposeGroup(group) {
    group.traverse((o) => { o.geometry?.dispose?.(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose?.()); });
    this.layerRoot.remove(group);
  }
  // 先在旁边试跑几帧，跑通了才放上去；跑不通就原样留着现在的画面
  _build(code) {
    const group = new THREE.Group(), sky = this.sky, dens = this.scene.fog.density;
    this.layerRoot.add(group);
    let layer = null;
    const errors = [], { renderer } = this, onError = renderer?.debug.onShaderError;
    try {
      // 不是真沙箱（同一个页面里跑），只是把最容易误用的全局变量遮住
      const fn = new Function("api", "window", "document", "fetch", "XMLHttpRequest", "WebSocket", "localStorage", "globalThis", "self", '"use strict";\n' + code);
      layer = fn(this._api(group));
      if (!layer || typeof layer.update !== "function") throw new Error("the code must return { init, update, dispose }");
      layer.init?.();
      for (let i = 0; i < 3; i++) layer.update(this._dryFrame(i));
      let bad = false, count = 0;
      group.traverse((o) => { count++; if (![o.position.x, o.position.y, o.position.z, o.scale.x].every(Number.isFinite)) bad = true; if (o.isInstancedMesh && !Number.isFinite(o.instanceMatrix.array[0])) bad = true; });
      if (bad) throw new Error("NaN in transforms after dry run");
      if (count > 400) throw new Error(`too many objects (${count}); use InstancedMesh`);
      if (!renderer) return { ok: true, layer, group }; // 画面断着：存过的画面先放好，接上了就能看见
      // 着色器写错只会在真画的时候报：先画一帧看看
      renderer.debug.onShaderError = (gl, program, vs, fs) => { errors.push((gl.getShaderInfoLog(vs) || "") + (gl.getShaderInfoLog(fs) || "")); };
      const W = 128, H = 72, rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType }), px = new Float32Array(W * H * 4);
      renderer.setRenderTarget(rt); renderer.render(this.scene, this.camera); renderer.readRenderTargetPixels(rt, 0, 0, W, H, px); renderer.setRenderTarget(null); rt.dispose();
      if (renderer.getContext().isContextLost()) return { ok: true, layer, group }; // 显卡正好这时候断：量不出什么，交给 _lost 处理
      if (errors.length) throw new Error(`shader does not compile: ${errors[0].replace(/\0/g, "").trim().slice(0, 400)}`);
      let sum = 0, nan = 0; for (let i = 0; i < px.length; i += 4) { const v = px[i] + px[i + 1] + px[i + 2]; if (Number.isFinite(v)) sum += Math.min(3, Math.max(0, v)); else nan++; }
      if (nan) throw new Error("the picture contains NaN or infinite colours (pow of a negative number, division by zero or normalize of a zero vector in a shader); this turns the whole screen black");
      if (sum / (W * H) < 0.012) throw new Error("the picture is completely black: something dark and opaque covers the camera, or nothing is lit");
    } catch (e) {
      try { layer?.dispose?.(); } catch { /* ignore */ }
      this._disposeGroup(group); this.sky = sky; this.scene.fog.density = dens; renderer?.setRenderTarget(null);
      return { ok: false, error: String(e?.message || e) };
    } finally { if (renderer) renderer.debug.onShaderError = onError; }
    return { ok: true, layer, group };
  }
  addLayer(code, { name = "", concept = "", keep = null } = {}) {
    const b = this._build(code); if (!b.ok) return b;
    const entry = { name, concept, code, keep, layer: b.layer, group: b.group, frames: 0, born: performance.now() };
    this._clipLayer(entry); this.layers.push(entry);
    while (this.layers.length > 3) this.removeLayer(this.layers[0]);
    this._keep();
    return { ok: true, name, entry };
  }
  setWorld(code, { name = "", concept = "", keep = {} } = {}) {
    const old = this.world, b = this._build(code); if (!b.ok) return b;
    this.world = { name, concept, code, keep, layer: b.layer, group: b.group, frames: 0, born: performance.now(), world: true };
    if (old) { try { old.layer.dispose?.(); } catch { /* ignore */ } this._disposeGroup(old.group); }
    this._keep();
    return { ok: true, name, entry: this.world };
  }
  // 抓一张现在的画面（给模型看自己画成什么样）。页面在后台、画面断着时抓不到，返回 null
  snapshot(width = 960) {
    return new Promise((ok) => {
      if (!this.live) return ok(null);
      const list = (this._snaps ||= []), timer = setTimeout(() => { const i = list.indexOf(shoot); if (i >= 0) list.splice(i, 1); ok(null); }, 3000), shoot = () => {
        clearTimeout(timer);
        const src = this.renderer.domElement, c = document.createElement("canvas"); c.width = width; c.height = Math.round((width * src.height) / src.width);
        c.getContext("2d").drawImage(src, 0, 0, c.width, c.height); const url = c.toDataURL("image/jpeg", 0.85); ok({ url, mimeType: "image/jpeg", base64: url.slice(url.indexOf(",") + 1) });
      };
      list.push(shoot);
    });
  }
  clearWorld() {
    if (!this.world) return;
    const w = this.world; this.world = null; this.sky = null; this.scene.fog.density = FOG;
    try { w.layer.dispose?.(); } catch { /* ignore */ }
    this._disposeGroup(w.group); this._keep();
  }
  // 底下的圆环、钟、音符块：上面每一份画面都说留，才留
  _keep() {
    const all = [this.world, ...this.layers].map((e) => e?.keep).filter(Boolean), k = {};
    for (const x of ["rings", "clock", "notes"]) k[x] = all.every((q) => q[x]);
    for (const m of [this.beatRings, this.barRings, this.barTicks]) m.visible = !!k.rings;
    this.clock.visible = !!k.clock; this.showNotes = !!k.notes;
    for (const x in this.forms) this.forms[x].visible = !!k.notes;
  }
  _clipLayer(entry) {
    if (entry.world) return;
    entry.group.traverse((o) => { for (const m of !o.material ? [] : Array.isArray(o.material) ? o.material : [o.material]) if (m.clippingPlanes?.[0] !== this.layerClip) { m.clippingPlanes = [this.layerClip]; m.needsUpdate = true; } });
  }
  removeLayer(entry) {
    if (entry === this.world) return this.clearWorld();
    const i = this.layers.indexOf(entry);
    if (i < 0) return;
    this.layers.splice(i, 1);
    try { entry.layer.dispose?.(); } catch { /* ignore */ }
    this._disposeGroup(entry.group); this._keep();
  }
  _updateLayers(f) {
    const b = f.beat || 0, per = (f.barSteps || 16) / 4;
    const frame = {
      time: f.time, dt: f.dt, bpm: f.bpm || 100, beat: Math.floor(b), bar: Math.floor(b / per), beatPhase: ((b % 1) + 1) % 1, barPhase: (((b % per) + per) % per) / per,
      chord: f.chord || "", chordIndex: f.bar || 0, energy: f.energy || 0, tracks: [...this.seats.values()].map((s) => ({ id: s.id, name: s.name, look: s.look })), levels: f.levels || {},
      upcoming: (f.upcoming || []).filter((n) => n.start < 4 && !f.silent?.(n.track)).map((n) => ({ id: n.id, track: n.track, midi: n.midi ?? 36 + n.lane * 6, start: n.start, dur: n.dur, vel: n.vel })),
      hits: (f.hits || []).filter((n) => !f.silent?.(n.track)).map((n) => ({ track: n.track, midi: n.midi ?? 36 + n.lane * 6, vel: n.vel, dur: n.dur })),
    };
    for (const entry of [...(this.world ? [this.world] : []), ...this.layers]) {
      if (++entry.frames % 30 === 0) this._clipLayer(entry); // 中途新建的材质也裁
      try { entry.layer.update(frame); } catch (e) { this.removeLayer(entry); this.onLayerError(entry.name, String(e?.message || e)); continue; }
      // 分辨率降到底还是低于每秒 8 帧：撤下来，别把声音也拖卡
      if (this.slow && entry.frames > 90) { this.slow = false; this.removeLayer(entry); this.onLayerError(entry.name, "slow"); }
    }
  }
}
const _dirColor = new THREE.Color();
