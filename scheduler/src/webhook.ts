// Checking who is calling: GitHub's webhook signature, and the admin key.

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
