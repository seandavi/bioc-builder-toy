import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { NoSuchRepository, isPackageName, parseBranchHeads, parseFeed, parseManifest, parseVersions } from "../src/sources.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

test("feed: package, commit, date and first message line, newest first", () => {
  const items = parseFeed(fixture("gitlog.xml").toString());
  assert.equal(items.length, 12);
  assert.deepEqual(items[0], {
    package: "SynExtend",
    sha: "e4cbd10118fbca89ddb9a8f0abca5ad8af7df6e8",
    committedAt: Date.UTC(2026, 11, 21, 21, 50, 14), // 15:50:14 -0600
    subject: "fix .Rbuildignore mistake, sync devel versioning",
  });
  assert.equal(items[1]!.subject, "Merge remote-tracking branch 'upstream/devel' into devel");
});

test("feed: bad items are dropped, entities decoded once, other documents refused", () => {
  const item = (title: string, guid: string, text = "x") =>
    `<item><title>${title}</title><description>${text}</description><pubDate>never</pubDate><guid>${guid}</guid></item>`;
  const sha = "a".repeat(40);
  const items = parseFeed(`<rss>${item("../evil", sha)}${item("limma", "HEAD")}${item("limma", sha, "&lt;b&gt; &amp;lt; &#233;")}</rss>`);
  assert.deepEqual(items, [{ package: "limma", sha, committedAt: null, subject: "<b> &lt; é" }]);
  assert.throws(() => parseFeed("<html>503</html>"), /not an RSS feed/);
});

test("git: branch heads of a real ref advertisement", () => {
  const heads = parseBranchHeads(fixture("info-refs.bin"));
  assert.equal(heads.get("devel"), "1b8adafbc2f445cb7d968848b11e46533e584dae");
  assert.equal(heads.get("RELEASE_3_24"), "9d6b4715f4d5bf2bffc776e18d31101eacca5c17");
  assert.equal(heads.has("HEAD"), false);
});

const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line;
const service = `${pkt("# service=git-upload-pack\n")}0000`;

test("git: a truncated answer throws instead of hiding branches", () => {
  const whole = fixture("info-refs.bin");
  assert.throws(() => parseBranchHeads(whole.subarray(0, whole.length - 30)), /truncated/);
  assert.throws(() => parseBranchHeads(whole.subarray(0, whole.length - 4)), /truncated/);
  assert.throws(() => parseBranchHeads(Buffer.concat([whole, whole])), /truncated/);
});

test("git: only a real advertisement counts", () => {
  const ref = pkt(`${"a".repeat(40)} refs/heads/devel\0caps\n`);
  assert.equal(parseBranchHeads(Buffer.from(`${service}${ref}0000`)).get("devel"), "a".repeat(40));
  assert.throws(() => parseBranchHeads(Buffer.from("<html>502</html>")), /malformed/);
  assert.throws(() => parseBranchHeads(Buffer.from("00000000")), /not a ref advertisement/, "two flushes and nothing else");
  assert.throws(() => parseBranchHeads(Buffer.from("")), /not a ref advertisement/);
  assert.throws(() => parseBranchHeads(Buffer.from(`${service}0000`)), /truncated|not a ref/);
  assert.throws(() => parseBranchHeads(Buffer.from(`${pkt("# service=git-receive-pack\n")}0000${ref}0000`)), /not a ref advertisement/);
  assert.throws(() => parseBranchHeads(Buffer.from(`${service}${ref}${pkt("rubbish")}0000`)), /malformed ref/);
  assert.equal(parseBranchHeads(Buffer.from(`${service}${pkt(`${"0".repeat(40)} capabilities^{}\0caps\n`)}0000`)).size, 0, "an empty repository");
});

test("git: an unknown repository is told from an error of the server", () => {
  // What git.bioconductor.org sends for a name it does not know.
  const absent = `${service}${pkt("ERR FATAL: R any packages/nosuchpkg nobody DENIED by fallthru\n(or you mis-spelled the reponame)\n\n")}`;
  assert.throws(() => parseBranchHeads(Buffer.from(absent)), NoSuchRepository);
  const fault = () => parseBranchHeads(Buffer.from(`${service}${pkt("ERR upload-pack: out of memory\n")}`));
  assert.throws(fault, (e) => e instanceof Error && !(e instanceof NoSuchRepository) && /out of memory/.test(e.message));
});

test("manifest and versions", () => {
  assert.deepEqual(parseManifest("## Blank lines\nPackage: Biobase\n\nPackage: DynDoc\n\nPackage: a/b\nPackage: Biobase\n"), ["Biobase", "DynDoc"]);
  assert.deepEqual(parseVersions('release_version: "3.24"\nr_version_associated_with_release: "4.6.0"\ndevel_version: "3.25"\n'), { release: "3.24", devel: "3.25" });
  assert.equal(parseVersions("release_version:"), null);
  assert.equal(isPackageName("S4Vectors") && !isPackageName("a b") && !isPackageName("") && !isPackageName(3), true);
});
