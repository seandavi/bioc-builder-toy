// Parsers for what the scheduler reads: the commit feeds, the software manifest, config.yaml,
// and a git repository's ref advertisement. Pure functions; everything they return is validated.

const PACKAGE = /^[A-Za-z][A-Za-z0-9.]*$/;
const SHA = /^[0-9a-f]{40}$/;

export const isPackageName = (s: unknown): s is string => typeof s === "string" && s.length <= 100 && PACKAGE.test(s);

export interface FeedItem {
  package: string;
  sha: string;
  /** Commit date, not push date: ms since the epoch, or null if unreadable. */
  committedAt: number | null;
  /** First line of the commit message. Untrusted text. */
  subject: string;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** gitlog.xml items in feed order (newest commit date first). Malformed items are dropped. */
export function parseFeed(xml: string): FeedItem[] {
  if (!xml.includes("<rss")) throw new Error("not an RSS feed");
  const items: FeedItem[] = [];
  for (const [, body] of xml.matchAll(/<item>(.*?)<\/item>/gs)) {
    const field = (name: string) => body!.match(new RegExp(`<${name}>(.*?)</${name}>`, "s"))?.[1]?.trim() ?? "";
    const pkg = field("title");
    const sha = field("guid");
    if (!isPackageName(pkg) || !SHA.test(sha)) continue;
    // "2026-12-21 15:50:14 -0600" -> "2026-12-21T15:50:14-06:00"
    const date = Date.parse(field("pubDate").replace(/^(\S+) (\S+) ([+-]\d\d)(\d\d)$/, "$1T$2$3:$4"));
    const subject = decodeEntities(field("description")).trim().split("\n", 1)[0]!.slice(0, 160);
    items.push({ package: pkg, sha, committedAt: Number.isNaN(date) ? null : date, subject });
  }
  return items;
}

/** Package names in a Bioconductor software.txt. */
export function parseManifest(text: string): string[] {
  const names = [...text.matchAll(/^Package:[ \t]*(\S+)[ \t]*$/gm)].map((m) => m[1]!).filter(isPackageName);
  return [...new Set(names)];
}

/** Release and devel versions from bioconductor.org/config.yaml. */
export function parseVersions(yaml: string): { release: string; devel: string } | null {
  const read = (key: string) => yaml.match(new RegExp(`^${key}:\\s*"?(\\d+\\.\\d+)"?\\s*$`, "m"))?.[1];
  const release = read("release_version");
  const devel = read("devel_version");
  return release && devel ? { release, devel } : null;
}

/** The git server answered, and said it has no such repository. */
export class NoSuchRepository extends Error {}

/**
 * Branch heads from GET <repo>/info/refs?service=git-upload-pack (protocol v0 pkt-lines).
 * git.bioconductor.org ignores Git-Protocol: version=2, so there is no ref-prefix to ask with and
 * every branch comes back (about 1.6 KB per package). A truncated answer throws: a missing branch
 * must mean that the package has no such branch.
 */
export function parseBranchHeads(body: ArrayBuffer | Uint8Array): Map<string, string> {
  // latin1: one character per byte, because pkt-line lengths count bytes.
  const text = new TextDecoder("latin1").decode(body);
  const heads = new Map<string, string>();
  let at = 0;
  let flushes = 0;
  while (at < text.length) {
    const hex = text.slice(at, at + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("malformed pkt-line");
    const length = parseInt(hex, 16);
    if (length === 0) {
      flushes++;
      at += 4;
      continue;
    }
    if (length < 4 || at + length > text.length) throw new Error("truncated ref advertisement");
    const line = text.slice(at + 4, at + length);
    if (line.startsWith("ERR ")) throw new NoSuchRepository(line.slice(4, 200).trim());
    const ref = line.match(/^([0-9a-f]{40}) refs\/heads\/([^\0\n]+)/);
    if (ref) heads.set(ref[2]!, ref[1]!);
    at += length;
  }
  // One flush after "# service=...", one after the last ref.
  if (flushes < 2) throw new Error("truncated ref advertisement");
  return heads;
}
