import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { clientKey, readLimited, validBearer, validSignature } from "../src/webhook.ts";

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

test("webhook signature: GitHub's documented example, and everything else refused", async () => {
  const secret = "It's a Secret to Everybody";
  const header = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
  assert.equal(await validSignature(secret, bytes("Hello, World!"), header), true);
  assert.equal(await validSignature(secret, bytes("Hello, World?"), header), false);
  assert.equal(await validSignature("another", bytes("Hello, World!"), header), false);
  assert.equal(await validSignature(secret, bytes("Hello, World!"), header.slice(0, -1)), false);
  assert.equal(await validSignature(secret, bytes("Hello, World!"), undefined), false);
  assert.equal(await validSignature("", bytes("x"), `sha256=${createHmac("sha256", "").update("x").digest("hex")}`), false, "no secret, no access");
});

test("admin key", async () => {
  assert.equal(await validBearer("key", "Bearer key"), true);
  assert.equal(await validBearer("key", "Bearer kex"), false);
  assert.equal(await validBearer("key", "key"), false);
  assert.equal(await validBearer("key", undefined), false);
  assert.equal(await validBearer(undefined, "Bearer undefined"), false);
  assert.equal(await validBearer("", "Bearer "), false);
});

test("a body is refused as soon as it is too large, without reading the rest", async () => {
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(new Uint8Array(1000)); } });
  assert.equal(await readLimited(endless, 10_000), null);
  assert.ok(sent < 20);
  const body = await readLimited(new Response("Hello, World!").body, 13);
  assert.equal(new TextDecoder().decode(body!), "Hello, World!");
  assert.equal(await readLimited(new Response("Hello, World!").body, 12), null);
  assert.equal((await readLimited(null, 10))!.byteLength, 0);
});

test("limits count an IPv6 /64 as one viewer", () => {
  assert.equal(clientKey("192.0.2.7"), "192.0.2.7");
  assert.equal(clientKey("::ffff:192.0.2.7"), "192.0.2.7");
  assert.equal(clientKey("2001:db8:1:2:aaaa::1"), clientKey("2001:0DB8:1:2:bbbb:cccc:dddd:eeee"));
  assert.equal(clientKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.notEqual(clientKey("2001:db8:1:2::1"), clientKey("2001:db8:1:3::1"));
  assert.equal(clientKey(undefined), "unknown");
});
