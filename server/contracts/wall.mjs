// wall.mjs — 画面怎么问模型。它直接写 Three.js 代码，页面当场跑。
// 规矩只有技术上的（接口、别卡、别挡字）；画什么、长什么样，全听人说的和模型想的。

// 只有「随便长点新东西」才用：抓两个不相干的词当由头，免得每次都长一样
const WORDS = `clockwork laundry-line origami glass-harmonica subway-map beehive lighthouse accordion fishing-net terrazzo abacus stained-glass ferris-wheel
tide-pool zipper venetian-blinds pinball dandelion chandelier conveyor-belt paper-lantern dominoes geode railway-switch music-box loom gyroscope radar
slinky carousel scaffolding ice-rink split-flap koi-pond bookshelf rain-on-glass kite-strings bubble-wrap snow-globe printing-press seismograph
fortune-cookie cable-car lotus-leaf hourglass escalator tangram mobile umbrella moth staircase typewriter lagoon velvet cactus quilt windmill`.split(/\s+/);

export function rollWords(rand = Math.random) { const a = WORDS[Math.floor(rand() * WORDS.length)]; let b = a; while (b === a) b = WORDS[Math.floor(rand() * WORDS.length)]; return [a, b]; }

const API = `# How your code runs
Your code is the body of new Function("api", code) and must return { init() {}, update(frame) {}, dispose() {} }.
api.THREE: the three.js namespace (r17x). No imports, DOM, network, external textures or fonts.
api.group: a THREE.Group, add everything to it.
api.camera: PerspectiveCamera at the origin looking down -Z, field of view 60 degrees. At distance d you see about 0.58*d up and down and 1.0*d left and right. It only sways slowly sideways by itself: never move it.
api.depthOf(seconds): the z of something that will sound that many seconds from now. 0 s = -8 (the moment it sounds), 1 s ahead = -34, 4 s ahead = -112. Travelling forward = things come towards +Z at 26 units per second.
api.sky(centre, middle, edge): the background, three hex numbers, a glow around the vanishing point that falls off to the edges; the fog takes the centre colour. api.fog(density): 0.0105 is normal, smaller = you see further.
api.palette: { bg: [hex, hex, hex], accent: hex, tracks: { [trackId]: hex } }, may change while running.
api.laneOf(trackId): { angle, radius }, a place around the axis reserved for that track (x = cos(angle)*radius, y = sin(angle)*radius).
api.rand(i): fixed pseudo-random 0..1 for integer i.
frame: { time, dt, bpm, beat, bar, beatPhase 0..1, barPhase 0..1, chord, chordIndex, energy 0..1,
  tracks: [{ id, name, look }],
  levels: { [trackId]: 0..1 how active it is right now },
  upcoming: [{ id, track, midi, start (seconds from now, negative = sounding), dur, vel 0..1 }] about 4 seconds ahead, up to 150 notes,
  hits: [{ track, midi, vel, dur }] notes that started in this very frame }
Tracks come and go while it runs: look them up by the ids in frame, never assume one exists.
A hemisphere light and a directional light are there; you may add up to 2 lights to api.group. Bloom is on: colours brighter than about 0.8 glow.

# Technique
- Position everything from frame.time (not from a frame counter), so it moves smoothly. Things that travel: z = -8 - ((offset - frame.time * speed) mod length), wrap when they pass the camera.
- Many copies = InstancedMesh with setMatrixAt, instanceMatrix.needsUpdate, frustumCulled = false. Set .count to what you used. Colour per copy = setColorAt.
- Shape: LatheGeometry, TubeGeometry, ExtrudeGeometry, PlaneGeometry with a ShaderMaterial, merged simple forms. Not bare spheres and boxes for everything.
- ShaderMaterial is welcome (water surface, light shafts, skin, mist): GLSL ES 3 through three.js, declare every uniform, give float literals a decimal point, no #include you are not sure about, transparent + depthWrite:false for anything see-through.
- No allocation of geometries, materials or arrays inside update. Reuse vectors and matrices. Guard against NaN and empty arrays.
- Limits: 14 meshes, 12000 instances, 300 draw objects in all. It runs on a laptop with integrated graphics: no more than 3 full-screen transparent sheets.
- They are waiting while you write: keep the code under about 12000 characters. Short names, loops, one helper for all instanced things, two good shaders at most.
- dispose() frees every geometry and material you made.
- Text lies over the right third and the lower left corner: keep big bright things out of there.`;

export function buildWallPrompt({ mode = "add", surprise = false, pictures = 0, shot = false, compare = "", keep = "" } = {}) {
  const job = {
    whole: `The whole picture becomes what they describe. You draw all of it: near, middle and far, where the light comes from, how it moves, and the notes. Nothing of the old picture remains unless you keep it.
A place has depth: something huge and slow far away, things in the middle distance, many small things that rush past close by. Travelling through it must be felt: everything streams towards us at different speeds.
The music lives in that place. Every note in frame.upcoming is a thing that belongs there: it comes towards us along api.depthOf(start), reaches z = -8 exactly when it sounds, lights up, and is gone. Height or distance from the axis = pitch, size = vel, length = dur for long notes. Give the tracks different things (not one shape in different colours), so that one can point at the bass or the melody. Things that only decorate stay darker than the notes.
At z = -8 the view is about 16 wide and 9 high: a note is 0.3 to 1.5 big there, a long note is long along Z but thin. Nothing may fill the middle or cover the view while it passes: let it go by at the side or below, or fade it out before the camera.`,
    change: `You get the code of the picture that is on the wall now. Change what they ask for so clearly that everybody notices, leave the rest as it is, and return the complete new code.`,
    add: `Add this to the picture that is on the wall now, on top of it. Do not cover what is there: the notes fly along the Z axis inside a radius of about 4.2 and must stay readable. "Clearly", "a lot", "more" mean dozens at the same time, all over the wall.`,
  }[mode] || "";
  return `You paint the picture on the wall of a live music room, as Three.js code that runs at once. Music is being made by voice in this room, and the people just said what they want to see.

${surprise ? `They want to be surprised. Think of the five things anyone would expect (particles, stars, waves, aurora, neon grid) and do none of them. Build the idea from the two words you are given.` : `What they name must be there: unmistakable, plentiful, recognisable at first sight by someone who did not hear the request. If they say bubbles, everybody must see bubbles. Do exactly what they said first, then make it beautiful. Never swap their wish for something cleverer.`}

# Your job now
${job}
${pictures ? `
# The reference picture${pictures > 1 ? "s" : ""}
Attached is what they want it to look like. Study it before you write: the composition (horizon, the one big shape, what is left empty), 3 to 5 exact colours, where the light comes from and how soft it is, material and line quality (flat shapes, grain, ink, fog, metal, glow), how dense it is. Build that look in depth, as a place we travel through: anyone who knows the picture must recognise it at first sight. Take its colours exactly, a light picture gives a light wall. Things only glow here if they glow there. The notes become things that belong in that picture, in its colours. No writing, logos or interface from it.
` : ""}${shot ? `
# The wall as it is
${pictures ? "The last picture attached" : "The attached picture"} is a photo of the wall as your code looks right now (panels and buttons are not in it).${compare === "self" ? ` You wrote it a moment ago and could not see it. Look at it now like someone who walks into the room and knows only what they asked for.
1. Is every thing they named really in the photo, recognisable at first sight, large enough, and not hidden behind something else? (A thing that comes and goes may be missing in one photo: check in the code that it is in view most of the time.)
2. Does anything stand in front of everything, cut off the view, or take more than a quarter of the picture without being the main thing?
3. Does it look like one place with depth and light, or like a few bare shapes put next to each other?
4. Can one see the notes coming and lighting up?
If all four are right, reply with the single word OK. If not, fix what is wrong (move, shrink, turn, light or rebuild it), keep what already works, and return the complete code in the form below.` : compare ? ` Put it next to the reference.
Measured. ${compare}
Find what makes people say "that is not it yet": brightness and contrast, the colours and how much of the area each one takes, sizes, how many small things there are, what is missing (little lights, texture, edges, haze), what is in the way (a note or a wall that covers too much, something that never leaves the middle). Fix the five biggest differences so clearly that the numbers match too, keep what already fits, and return the complete code.` : ` Look at it before you change anything.`}
` : ""}
${API}

# Reply in exactly this form, nothing else
NAME: 2 to 8 characters in their language
CONCEPT: one plain sentence in their language, what one sees and which thing is which instrument
KEEP: which parts of the plain picture stay visible under yours: any of rings, clock, notes, or none${mode === "whole" ? " (none if you draw everything yourself, and you should)" : keep ? ` (now: ${keep}. Write the same again unless they ask for it)` : " (rings, clock, notes unless they want them gone)"}
\`\`\`js
...the code
\`\`\``;
}

export function parseWall(text) {
  const s = String(text || ""), pick = (k) => (s.match(new RegExp(`^\\s*\\**${k}\\**\\s*[:：]\\s*(.+)$`, "mi"))?.[1] || "").replace(/\*\*/g, "").trim();
  const code = (s.match(/```(?:js|javascript)?\s*\n([\s\S]*?)\n```/i)?.[1] || (/return\s*\{/.test(s) ? s.replace(/^[\s\S]*?KEEP[^\n]*\n/i, "").replace(/```\w*/g, "") : "")).trim(), keep = pick("KEEP").toLowerCase();
  return { name: pick("NAME").slice(0, 24) || "新画面", concept: pick("CONCEPT"), keep: { rings: /ring/.test(keep), clock: /clock/.test(keep), notes: /note/.test(keep) }, code };
}
