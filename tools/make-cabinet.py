# make-cabinet.py — 可选。装了 FL Studio 的人跑一次，从它自带的录音里挑一柜子真乐器，量好每段的起音、响度、音高，写进 data/cabinet.json。
# 那个文件里只有位置和数字，没有声音本身。声音留在 FL Studio 的文件夹里，用的时候由本地服务现读，不要拿去分发。
# 用法：pip install numpy soundfile scipy，再跑 python tools/make-cabinet.py "C:/Program Files/Image-Line/FL Studio 2026/Data/Patches/Packs"
import io, os, re, sys, glob, json, struct, subprocess, numpy as np, soundfile as sf
from concurrent.futures import ThreadPoolExecutor
if len(sys.argv) < 2: sys.exit("把 FL Studio 的 Data/Patches/Packs 文件夹写在后面")
ROOT = sys.argv[1].replace("\\", "/").rstrip("/") + "/"
OUT = os.path.join(os.environ.get("MOUTH_MUSIC_DATA") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data"), "cabinet.json")

def read(p):
    if p.endswith(".wv"):
        b = subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-f", "wav", "-acodec", "pcm_f32le", "-"], capture_output=True).stdout
        i, h = b.find(b"data"), b.find(b"fmt "); ch, sr = struct.unpack("<HI", b[h + 10:h + 16]); n = (len(b) - i - 8) // (4 * ch) * 4 * ch
        return np.frombuffer(b[i + 8:i + 8 + n], "<f4").reshape(-1, ch).astype(float), sr, None
    b, i, loop, data = open(p, "rb").read(), 12, None, None
    while i + 8 <= len(b):
        k, n = b[i:i + 4], struct.unpack("<I", b[i + 4:i + 8])[0]
        if k == b"data": data = b[i + 8:i + 8 + n]
        if k == b"smpl" and n >= 60 and struct.unpack("<I", b[i + 36:i + 40])[0]: loop = struct.unpack("<2I", b[i + 52:i + 60])
        i += 8 + n + (n & 1)
    try: x, sr = sf.read(io.BytesIO(data), always_2d=True)   # 多数是 Ogg 套了个 wav 的壳
    except Exception: x, sr = sf.read(p, always_2d=True)
    return x, sr, loop
def biquad(x, b0, b1, b2, a1, a2):
    try:
        from scipy.signal import lfilter; return lfilter([b0, b1, b2], [1, a1, a2], x)
    except ImportError:
        y = np.zeros_like(x); x1 = x2 = y1 = y2 = 0.0
        for i, v in enumerate(x): w = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2, x1, y2, y1 = x1, v, y1, w; y[i] = w
        return y
def shelf(x, sr, f=1500, g=4.0):
    A, w = 10 ** (g / 40), 2 * np.pi * f / sr; c, s = np.cos(w), np.sin(w) / 2 * np.sqrt(2); q = 2 * np.sqrt(A) * s; a0 = (A + 1) - (A - 1) * c + q
    return biquad(x, A * ((A + 1) + (A - 1) * c + q) / a0, -2 * A * ((A - 1) + (A + 1) * c) / a0, A * ((A + 1) + (A - 1) * c - q) / a0, 2 * ((A - 1) - (A + 1) * c) / a0, ((A + 1) - (A - 1) * c - q) / a0)
def high(x, sr, f):
    w = 2 * np.pi * f / sr; c, s = np.cos(w), np.sin(w) / (2 * 0.707); a0 = 1 + s
    return biquad(x, (1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - s) / a0)
def env(x, sr, ms): w = max(1, int(sr * ms / 1000)); return np.sqrt(np.convolve(x ** 2, np.ones(w) / w, "same"))
def pitch(m, sr):
    on, out = int(np.argmax(np.abs(m) > np.abs(m).max() * .2)), []
    for off in (.06, .1, .15, .22, .3):
        W, a = int(sr * .06), on + int(off * sr); x = m[a:a + 2 * W + int(sr / 28)]
        if len(x) < 2 * W + 50: continue
        T = min(int(sr / 28), len(x) - W - 1); c = np.cumsum(np.r_[0, x ** 2]); t = np.arange(T); n = 1 << int(np.ceil(np.log2(len(x) + W)))
        r = np.fft.irfft(np.fft.rfft(x, n) * np.conj(np.fft.rfft(x[:W], n)), n)[:T]; d = c[W] + c[t + W] - c[t] - 2 * r; d[0] = 0
        cm = d * np.arange(T) / np.maximum(np.cumsum(d), 1e-9); cm[0] = 1; lo = int(sr / 2200); k = np.where(cm[lo:] < .15)[0]; k = (k[0] if len(k) else int(np.argmin(cm[lo:]))) + lo
        while k + 1 < T and cm[k + 1] < cm[k]: k += 1
        q = (cm[k - 1] - cm[k + 1]) / (2 * (cm[k - 1] - 2 * cm[k] + cm[k + 1]) + 1e-12) if 0 < k < T - 1 else 0; out.append(sr / (k + q))
    return 69 + 12 * np.log2(np.median(out) / 440)
def measure(p, keys=False, slow=False, longest=4.0):
    x, sr, loop = read(p); m = x.mean(1); ear = high(shelf(m, sr), sr, 40)
    e = env(high(m, sr, 150), sr, 3); head = e[:int(sr * (.12 if not keys else .2))]; pre = int(np.argmax(head > head.max() * (.6 if slow else .35))) / sr  # 听起来「到了」的那一刻：看清脆的那一下，不看低频慢慢鼓起来
    w = int(sr * .06); blocks = [np.sqrt((ear[i:i + w] ** 2).mean()) for i in range(0, max(1, len(ear) - w), w // 2)]; top = max(blocks)
    if keys: a = int(pre * sr); loud = float(np.sqrt((ear[a:a + int(.4 * sr)] ** 2).mean()))
    else: loud = float(top)
    b = env(m, sr, 20); live = np.where(b > b.max() * (10 ** (-50 / 20)))[0]; secs = min(longest, (live[-1] + 1) / sr + .02)
    r = {"f": os.path.relpath(p, ROOT).replace("\\", "/"), "pre": round(pre, 4), "loud": round(loud, 4), "secs": round(secs, 2)}
    if keys:
        r["midi"] = round(float(pitch(m, sr)), 2)
        if loop: r["loop"] = [round(loop[0] / sr, 5), round(loop[1] / sr, 5)]; r["secs"] = round(min(len(m) / sr, 8), 2)
    return r
num = lambda p: [int(q) if q.isdigit() else q for q in re.split(r"(\d+)", os.path.basename(p))]
def find(g):
    L = sorted(glob.glob(ROOT + g.replace("[", "[[]")), key=num)
    if not L: print("没找到", g)
    return L

hits, notes = {}, {}
KIND = {"kick": "kick", "kick2": "kick", "snare": "snare", "snare2": "snare", "snare3": "snare", "rim": "snare", "stick": "snare"}
PIECES = {"kick": "Kick 1", "kick2": "Kick 2", "snare": "Snare Hit", "rim": "Snare Rim", "stick": "Snare Side", "hat": "HH Closed", "half": "HH Half", "open": "HH Open", "pedal": "HH Pedal", "crash": "Crash", "ride": "Ride", "splash": "Splash", "tom1": "Tom 1", "tom2": "Tom 2", "tom3": "Tom 3", "tom4": "Tom 4"}
for kit in ("Funk", "Jazz", "Rock"):
    for k, v in PIECES.items(): hits[f"{kit.lower()}.{k}"] = {"g": f"Drums/Kits/HQ {kit} Kit/{v} HQ {kit} #*.wav", "live": 1}
for k, v in {"kick": "kick 1", "snare": "snare 4", "snare2": "snare 3", "snare3": "snare 5", "rim": "snare 1 rim", "hat": "hihat 3", "pedal": "pedal hh 3", "crash": "crash 1", "ride": "ride 1", "ride2": "ride 2", "tom1": "high tom 3", "tom2": "med tom 3", "tom3": "floor tom 3"}.items(): hits[f"groove.{k}"] = {"g": f"Drums/Kits/Groove Bias/{v} v*.wav", "live": 1}
one = lambda *f: {"files": [ROOT + x for x in f]}
D = "Drums/"
for m, tag in (("808", "808"), ("909", "909"), ("707", "707"), ("linn", "Linn")):
    for k, (d, v) in {"kick": ("Kicks", "Kick"), "snare": ("Snares", "Snare"), "rim": ("Snares", "Rim"), "hat": ("Hats", "CH"), "open": ("Hats", "OH"), "tom": ("Toms", "Tom"), "crash": ("Cymbals", "Crash"), "ride": ("Cymbals", "Ride"), "clap": ("Percussion", "Clap"), "tamb": ("Percussion", "Tamb"), "cowbell": ("Percussion", "Cowbell"), "conga": ("Percussion", "Conga"), "clave": ("Percussion", "Clav")}.items():
        f = f"{D}{d}/{tag} {v}.wav"; f = f if os.path.exists(ROOT + f) else f"{D}{d}/{tag} {v} 1.wav"
        if os.path.exists(ROOT + f): hits[f"{m}.{k}"] = one(f)
P, M = D + "Percussion/", "Drums (ModeAudio)/"
hits.update({
    "shaker.silk": {**one(P + "GM Cabasa.wav"), "slow": 1}, "shaker.egg": {**one(P + "FPC Egg 1.wav", P + "FPC Egg 2.wav"), "slow": 1, "turn": 1}, "shaker.round": {**one(M + "Shakers/Attack Shaker 10.wv"), "slow": 1}, "shaker.sand": {**one(M + "Shakers/Hyper GoldenDays Shaker.wv"), "slow": 1}, "shaker.breath": {**one(M + "Shakers/HouseGen Shaker 08.wv", M + "Shakers/HouseGen Shaker 07.wv"), "slow": 1, "turn": 1},
    "tamb": one(P + "FPC Tamb.wav", P + "RD Tamb 1.wav"), "jingle": {**one(P + "RD Sleigh.wav"), "slow": 1},
    "clap.crowd": one(P + "Pap Clap.wav"), "clap.studio": one(M + "Claps/HouseGen Clap 01.wv"), "clap.hands": one(M + "Claps/Volt CleanClap 09.wv"), "clap.soft": one(P + "Grv Clap 02.wav"),
    "conga": one(P + "Linn Conga.wav"), "bongo": one(P + "Industrial Bongo.wav"), "cowbell": one(P + "Grv Cowbell.wav"), "woodblock": one(P + "RD Woodblock.wav"), "clave": one(P + "Grv Clav 01.wav"), "triangle": one(P + "FPC Triangle.wav"), "guiro": one(P + "FPC Guiro.wav"), "chimes": {**one(P + "FPC Wind Chimes.wav"), "slow": 1}, "bell": one(P + "FPC Glass Bell.wav"),
})
I = "Instruments/"
grand = lambda n: [ROOT + f"{I}Keyboard/{n}/{n} {k}.wav" for k in range(6, 86, 4)]
for k, v in {
    "piano": (grand("Stage Grand"), {"rel": .16}), "piano.bright": (grand("Close Grand"), {"rel": .12}), "piano.felt": (I + "Keyboard/Grand/FL Piano (*.wav", {"rel": .2}),
    "rhodes": (I + "Keyboard/Rhodes/*.wav", {"rel": .14, "fade": 1.7}), "epiano": (I + "Keyboard/Electric/*.wav", {"rel": .14, "fade": 1.6}),
    "bass.upright": (I + "Bass/Acoustic/*.wav", {"rel": .07}), "bass.electric": (I + "Bass/Classic 80/*.wav", {"rel": .06}), "bass.deep": (I + "Bass/Ibanez/*.wav", {"rel": .07}), "bass.slap": (I + "Bass/Slap/*.wav", {"rel": .05}), "bass.soft": (I + "Bass/Temptated/*.wav", {"rel": .07}),
    "guitar.jazz": (I + "Guitar/Jazz/*.wav", {"rel": .1}), "guitar.clean": (I + "Guitar/Strat Pos A/*.wav", {"rel": .1}), "guitar.steel": (I + "Guitar/Classical Acoustic/*.wav", {"rel": .15}), "guitar.mute": (I + "Guitar/Strat Mute/*.wav", {"rel": .04}),
    "strings": (I + "Orchestral/Strings Section/*.wav", {"rel": .35, "slow": 1}), "strings.warm": (I + "Orchestral/Strings Solo/*.wav", {"rel": .3, "slow": 1}), "brass": (I + "Orchestral/Brass Section/*.wav", {"rel": .12}), "woodwinds": (I + "Orchestral/Woodwind Section/*.wav", {"rel": .15}), "choir.ah": (I + "Orchestral/Choir Ahh/*.wav", {"rel": .35, "slow": 1}), "choir.oo": (I + "Orchestral/Choir Ooh/*.wav", {"rel": .35, "slow": 1}),
}.items(): notes[k] = {"L": v[0] if isinstance(v[0], list) else find(v[0]), **v[1]}

with ThreadPoolExecutor(8) as ex:
    H = {}
    for k, v in hits.items():
        L = v["files"] if "files" in v else find(v["g"]); piece = k.split(".")[-1]
        H[k] = {**{q: v[q] for q in ("live", "turn") if q in v}, "z": [ex.submit(measure, p, False, bool(v.get("slow"))) for p in L if os.path.exists(p)]}
    N = {k: {**{q: v[q] for q in ("rel", "fade") if q in v}, "z": [ex.submit(measure, p, True, bool(v.get("slow")), 6.0) for p in v["L"] if os.path.exists(p)]} for k, v in notes.items()}
    for d in (H, N):
        for k, v in d.items(): v["z"] = [f.result() for f in v["z"]]
for k, v in N.items(): v["z"].sort(key=lambda z: z["midi"]); print(k.ljust(14), len(v["z"]), "段，音高", v["z"][0]["midi"], "到", v["z"][-1]["midi"], "，最大跨度", round(max((b["midi"] - a["midi"] for a, b in zip(v["z"], v["z"][1:])), default=0), 1), "，起音", [z["pre"] for z in v["z"]][:6])
for k in ("funk.kick", "jazz.kick", "groove.kick", "funk.snare", "groove.snare", "funk.hat", "shaker.silk", "shaker.egg", "shaker.sand", "tamb", "clap.crowd", "909.kick"): print(k.ljust(14), [(z["pre"], z["loud"], z["secs"]) for z in H[k]["z"]][:4])
json.dump({"root": ROOT, "hits": H, "notes": N}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(len(H), "件敲的，", len(N), "件有音高的，cabinet.json", os.path.getsize(OUT) // 1024, "KB")
