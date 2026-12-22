import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { validBearer, validSignature } from "../src/webhook.ts";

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
