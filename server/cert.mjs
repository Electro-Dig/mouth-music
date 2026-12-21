// cert.mjs — 给课堂入口现签一张证书。手机浏览器只在 https 页面里给用麦克风，所以同一个 WiFi 也得走 https。
// 证书是这台电脑自己签的，第一次打开浏览器会提醒「不安全」，点「高级 → 继续」就行。有自己域名的正式证书，用 TLS_CERT / TLS_KEY 换掉。
import { X509Certificate, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const tlv = (tag, ...body) => { const b = Buffer.concat(body), n = b.length, len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]; return Buffer.concat([Buffer.from([tag, ...len]), b]); };
const seq = (...x) => tlv(0x30, ...x), oid = (hex) => tlv(0x06, Buffer.from(hex, "hex")), bits = (b) => tlv(0x03, Buffer.from([0]), b), octet = (b) => tlv(0x04, b), text = (s) => tlv(0x0c, Buffer.from(s));
const when = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/^..(..)-(..)-(..)T(..):(..):(..).*/, "$1$2$3$4$5$6Z")));
export function selfSign(hosts, days = 365) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), alg = seq(oid("2a8648ce3d040302")), name = seq(tlv(0x31, seq(oid("550403"), text("mouth-music")))), t = Date.now(), serial = randomBytes(12); serial[0] = 0x4a;
  const alt = seq(...hosts.map((h) => (net.isIPv4(h) ? tlv(0x87, Buffer.from(h.split(".").map(Number))) : tlv(0x82, Buffer.from(h))))), ext = (id, body, critical) => seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([255]))] : []), octet(body));
  const body = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), alg, name, seq(when(new Date(t - 864e5)), when(new Date(t + days * 864e5))), name, publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(ext("551d13", seq(), true), ext("551d0f", tlv(0x03, Buffer.from([7, 0x80])), true), ext("551d25", seq(oid("2b06010505070301"))), ext("551d11", alt))));
  const der = seq(body, alg, bits(sign("sha256", body, privateKey)));
  return { cert: `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}
// 地址没变就用上次那张（点过「继续」的手机不用再点一次）；换了 WiFi、快过期，就重签
export function certFor(hosts, dir, env = {}) {
  if (env.TLS_CERT && env.TLS_KEY) return { cert: fs.readFileSync(env.TLS_CERT, "utf8"), key: fs.readFileSync(env.TLS_KEY, "utf8"), own: true };
  const c = path.join(dir, "cert.pem"), k = path.join(dir, "key.pem");
  try { const cert = fs.readFileSync(c, "utf8"), key = fs.readFileSync(k, "utf8"), x = new X509Certificate(cert); if (hosts.every((h) => (net.isIPv4(h) ? x.checkIP(h) : x.checkHost(h))) && Date.parse(x.validTo) > Date.now() + 7 * 864e5 && x.checkPrivateKey(createPrivateKey(key))) return { cert, key }; } catch { /* 还没有，或者坏了 */ }
  const made = selfSign(hosts); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(c, made.cert); fs.writeFileSync(k, made.key, { mode: 0o600 }); return made;
}
