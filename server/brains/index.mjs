// index.mjs — 走哪条路让模型听。每条路长得一样：
//   id / label        编号和名字
//   hears / sees      能不能直接听录音、看图（hears 是 null：还没接通，不知道）
//   pitch             哼的音高谁来定："model" 模型自己听 | "measure" 网页量好告诉它
//   status({warm})    能不能用、差什么、额度剩多少。不调模型；warm = 顺便接通，不带就只看装没装，很快
//   ready()           接通为止（没有这一步的不用写）
//   ask({system, text, audio, images, schema, level, temperature, onText})  问一次，回 { text, model, usage, latencyMs }
//   cost(usage)       这一次花了多少美元；走账号额度的是 0，不知道的是 null
// 想接别的模型，照着写一个类，加进下面这张表。
// 哪条路出错就报哪条路的错，不会悄悄换到另一条：换路可能要花钱，得人来点。
import path from "node:path";
import { WORK, env } from "../config.mjs";
import { AgentBrain } from "./agent.mjs";
import { AgyBrain } from "./agy.mjs";
import { GeminiBrain, OpenBrain } from "./api.mjs";
import { CodexBrain } from "./codex.mjs";

export class Brains {
  constructor(port) {
    this.all = [
      new CodexBrain({ cwd: path.join(WORK, "codex"), model: env.CODEX_MODEL || "" }),
      new AgyBrain({ cwd: path.join(WORK, "agy"), list: path.join(WORK, `agy-${port}.sessions.txt`) }),
      new GeminiBrain(env), new OpenBrain(env), new AgentBrain(),
    ];
  }
  get(id) { const b = this.all.find((x) => x.id === id); if (!b) throw new Error("没有这条路，刷新页面再试"); return b; }
  // 查一遍都能不能用。warm = 顺便把这条路先接通（第一句就不用等它起来）
  async status(warm = "") {
    return Promise.all(this.all.map(async (b) => {
      const s = await b.status({ warm: b.id === warm }).catch((e) => ({ ok: false, error: e.message }));
      return { id: b.id, label: b.label, set: b.set !== false, sees: !!b.sees, pitch: b.pitch, ...s, hears: b.hears ?? null };
    }));
  }
  stop() { for (const b of this.all) b.stop(); }
}
