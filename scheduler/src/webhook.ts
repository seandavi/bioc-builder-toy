// Checking who is calling: GitHub's webhook signature, the admin key, and a viewer's address.

const encoder = new TextEncoder();

/** X-Hub-Signature-256 over the raw body. subtle.verify compares in constant time. */
export async function validSignature(secret: string, body: ArrayBuffer, header: string | null | undefined): Promise<boolean> {
  const hex = header?.match(/^sha256=([0-9a-f]{64})$/)?.[1];
  if (!secret || !hex) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));
  return crypto.subtle.verify("HMAC", key, signature, body);
}

/** Bearer token check. Comparing digests keeps the time independent of the key and its length. */
export async function validBearer(secret: string | undefined, header: string | null | undefined): Promise<boolean> {
  const given = header?.match(/^Bearer (.+)$/)?.[1];
  if (!secret || !given) return false;
  const [a, b] = await Promise.all([secret, given].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s)))));
  let difference = 0;
  for (let i = 0; i < a!.length; i++) difference |= a![i]! ^ b![i]!;
  return difference === 0;
}

/** A request body, or null as soon as it exceeds `max` bytes, whatever Content-Length says. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<ArrayBuffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.byteLength;
    if (size > max) {
      await reader!.cancel().catch(() => {});
      return null;
    }
    chunks.push(part.value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole.buffer;
}

/** Who a viewer is, for limits: the IPv4 address, or an IPv6 /64, which is what one customer gets. */
export function clientKey(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  if (!ip.includes(":") || /^::ffff:\d+\./i.test(ip)) return ip.replace(/^.*:/, "");
  const [before, after] = ip.toLowerCase().split("::");
  const groups = (part: string | undefined) => (part ? part.split(":") : []);
  const head = groups(before);
  const tail = groups(after);
  const all = after === undefined ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
  return `${all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
