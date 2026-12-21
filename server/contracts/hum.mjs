// hum.mjs — 记谱：他们说「把我哼的变成旋律」的时候，再单独听一遍，只写唱了哪几个音。歌里有什么就告诉它什么，没有的不编
export const MELODY_SCHEMA = {
  type: "OBJECT",
  properties: {
    notes: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          t: { type: "NUMBER" },
          dur: { type: "NUMBER" },
          hz: { type: "NUMBER" },
          note: { type: "STRING" },
          syllable: { type: "STRING" }
        },
        required: ["t", "dur", "hz", "note"]
      }
    },
    register: { type: "STRING" }
  },
  required: ["notes"]
};

export function buildMelodyPrompt({ from = 0, to = null, session = {}, hint = "", context = true, spoken = false } = {}) {
  const s = session || {};
  const heard = hint ? `\nA first quick listen heard the voice sing: "${String(hint).slice(0, 120)}". Follow that voice (its syllables and timing), not the instruments.` : "";
  const known = [s.bpm ? `${s.bpm} BPM` : "", s.key || "", s.progression?.length ? `chords ${s.progression.map((p) => p.chord).join(" ")}` : ""].filter(Boolean).join(", ");
  const win = to != null ? `between ${Number(from).toFixed(2)} s and ${Number(to).toFixed(2)} s` : `starting at about ${Number(from).toFixed(2)} s`;
  return `You are a careful music transcriber with perfect pitch. In this push-to-talk recording a person ${spoken ? "speaks" : "hums or sings a melody"} ${win}.${spoken ? " The tune of their speaking voice is wanted: the way it climbs and falls from syllable to syllable. Write one note per syllable, at the pitch the voice has in the middle of that syllable. Tones, questions and exclamations make real steps up and down: keep every one of them, never flatten them into one repeated note." : ""}
Music from the room speakers may also be audible${context && known ? ` (the current song: ${known})` : ""}. That music is NOT the melody: ignore its bass, chords and arpeggios and transcribe ONLY the human voice.${context ? "" : " Report the pitch the voice actually sings; do not move it toward any key."}
Listen to the whole ${spoken ? "sentence" : "sung phrase"} first. Then list every ${spoken ? "syllable" : "sung note"} in order: t = onset in seconds from the start of the recording, dur = how long it is held in seconds, hz = the fundamental frequency you hear, note = nearest equal-tempered note name with octave (A4 = 440 Hz), syllable = what was ${spoken ? "said" : `sung ("doo", "da", "mm")`}.
Pitch check: a hummed note has a bright upper harmonic series (2x, 3x, 4x the fundamental). Report the FUNDAMENTAL, the lowest member of that series; do not pick a pitch that only shares one harmonic with it (220 Hz and 293.7 Hz both have a component near 880 Hz). Untrained adult humming usually sits between 90 and 400 Hz.
Repeated syllables on the same pitch are separate notes. Do not add notes after the singing stops.${heard}`;
}
