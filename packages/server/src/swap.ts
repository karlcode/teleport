// Swaps: a file the app loads is answered with another one, or has text replaced as it passes through
// teleport. Nothing runs on the device for this, and it works whatever built the app, because it acts on
// the requests the device makes. Rules live in memory and end with teleport. A trial can set its own
// rules for each variant (`swap` in a variant): they stand in for the person's while it runs, and every
// file they name is then served fresh, so neither side of the comparison loads from the device's cache.
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { typeOf } from './app.js';

export interface SwapRule {
  /** Part of the request's path, such as `player` or `/assets/player.js`. */
  file: string;
  /** What answers instead: a file on this machine (read on every request, so an edit shows on reload) or a URL (fetched once). */
  with?: string;
  /** Text to replace, everywhere it occurs in the file, and what replaces it. */
  from?: string;
  to?: string;
  /** Requests answered with the other file. */
  served: number;
  /** Occurrences replaced so far, and files that matched but did not hold the text. */
  replaced: number;
  missed: number;
}

/** What the caller asks for; `with` is already an absolute path or a URL. */
export interface SwapAsk {
  file?: string;
  with?: string;
  from?: string;
  to?: string;
  off?: boolean;
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);
/** `name@1.2.3` or `@scope/name@1.2.3/dist/file.js`: a published package, read from jsDelivr. */
const PACKAGE = /^(@[\w.-]+\/)?[\w.-]+@[\w.^~*-]+(\/.*)?$/;
export const packageUrl = (spec: string) => (PACKAGE.test(spec) ? `https://cdn.jsdelivr.net/npm/${spec}` : null);

const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0]!;
const occurrences = (text: string, part: string) => (part ? text.split(part).length - 1 : 0);
const describe = (r: Pick<SwapRule, 'file' | 'with' | 'from' | 'to'>) => (r.with !== undefined ? `${r.file} → ${r.with}` : `${r.file}: ${JSON.stringify(r.from)} → ${JSON.stringify(r.to ?? '')}`);
export { describe as describeSwap };

/** Checks one rule as asked, and reads what it needs: throws, saying why, when the other file can't be read. */
async function ruleOf(a: SwapAsk, fetched: Map<SwapRule, Buffer>): Promise<SwapRule> {
  const file = a.file ?? '';
  if (!file) throw new Error('swap needs the file to swap: part of its path, such as player or /assets/vendor.js');
  const patch = a.from !== undefined;
  if (patch === (a.with !== undefined)) throw new Error('swap needs either another file, or --from text and --to text');
  if (patch && !a.from) throw new Error('--from is the text to replace, and it is empty');
  const rule: SwapRule = patch ? { file, from: a.from, to: a.to ?? '', served: 0, replaced: 0, missed: 0 } : { file, with: a.with, served: 0, replaced: 0, missed: 0 };
  if (rule.with && isUrl(rule.with)) {
    const r = await fetch(rule.with).catch((e: Error) => e);
    if (r instanceof Error) throw new Error(`${rule.with}: ${r.message}`);
    if (!r.ok) throw new Error(`${rule.with}: ${r.status} ${r.statusText}`);
    fetched.set(rule, Buffer.from(await r.arrayBuffer()));
  } else if (rule.with) {
    await readFile(rule.with).catch((e: Error) => Promise.reject(new Error(`${rule.with}: ${e.message}`)));
  }
  return rule;
}

export class Swaps {
  /** The person's rules. */
  readonly rules: SwapRule[] = [];
  /** A trial's rules for the variant running now, in place of the person's; null when no trial is. */
  private trial: SwapRule[] | null = null;
  /** While a trial runs: every file any of its variants names, served fresh on both sides. */
  private fresh: string[] = [];
  private fetched = new Map<SwapRule, Buffer>();

  private get active(): SwapRule[] {
    return this.trial ?? this.rules;
  }

  /** Adds, replaces or removes the person's rules. */
  async ask(a: SwapAsk): Promise<SwapRule[]> {
    const file = a.file ?? '';
    if (a.off) {
      const gone: SwapRule[] = [];
      for (let i = this.rules.length - 1; i >= 0; i--) if (!file || this.rules[i]!.file === file) gone.push(...this.rules.splice(i, 1));
      for (const r of gone) this.fetched.delete(r);
      return gone;
    }
    const rule = await ruleOf(a, this.fetched);
    // One whole-file rule a path, and one rule a text: asking again replaces it.
    const same = this.rules.findIndex((r) => r.file === rule.file && (rule.from !== undefined ? r.from === rule.from : r.with !== undefined));
    if (same >= 0) this.fetched.delete(this.rules.splice(same, 1)[0]!);
    this.rules.push(rule);
    return [rule];
  }

  /**
   * A trial's rules, one list per variant, checked and read before the first run. Throws as ask does.
   * `use(i)` puts variant i's in place; `end()` gives the person's back.
   */
  async forTrial(variants: SwapAsk[][]): Promise<{ use(i: number): void; end(): void }> {
    const sets = await Promise.all(variants.map((asks) => Promise.all(asks.map((a) => ruleOf(a, this.fetched)))));
    this.fresh = [...new Set(sets.flat().map((r) => r.file))];
    this.trial = [];
    return {
      use: (i) => void (this.trial = sets[i] ?? []),
      end: () => {
        for (const r of sets.flat()) this.fetched.delete(r);
        this.trial = null;
        this.fresh = [];
      },
    };
  }

  /** The rule that answers this request with another file. */
  whole(url: string): SwapRule | undefined {
    const path = pathOf(url);
    return this.active.find((r) => r.with !== undefined && path.includes(r.file));
  }

  /** Whether text is to be replaced in this file: the proxy then asks the app for the whole file, not "has it changed". */
  edits(url: string): boolean {
    const path = pathOf(url);
    return this.active.some((r) => r.from !== undefined && path.includes(r.file));
  }

  /** Whether this file must not come from the device's cache: a trial is comparing it both ways. */
  uncached(url: string): boolean {
    const path = pathOf(url);
    return this.fresh.some((f) => path.includes(f)) || this.edits(url);
  }

  /** `text` with every rule for this file applied. `encoding` is how the caller decoded the bytes. */
  edit(url: string, text: string, encoding: 'utf8' | 'latin1' = 'utf8'): string {
    const path = pathOf(url);
    const as = (s: string) => (encoding === 'latin1' ? Buffer.from(s, 'utf8').toString('latin1') : s);
    for (const r of this.active) {
      if (r.from === undefined || !path.includes(r.file)) continue;
      const from = as(r.from);
      const n = occurrences(text, from);
      if (!n) r.missed++;
      else {
        r.replaced += n;
        text = text.split(from).join(as(r.to ?? ''));
      }
    }
    return text;
  }

  /** Answers the request with the rule's file, typed as the file it stands in for. */
  async send(rule: SwapRule, url: string, res: ServerResponse): Promise<void> {
    let body: Buffer;
    try {
      body = this.fetched.get(rule) ?? (await readFile(rule.with!));
    } catch (e) {
      return void res.writeHead(502, { 'content-type': 'text/plain' }).end(`teleport: swap for ${rule.file} can't read ${rule.with} (${(e as Error).message})`);
    }
    rule.served++;
    const known = typeOf(pathOf(url));
    const type = known === 'application/octet-stream' ? typeOf(pathOf(rule.with!)) : known;
    if (this.edits(url) && /^(text\/|application\/(javascript|json))/.test(type)) body = Buffer.from(this.edit(url, body.toString('utf8')));
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'content-length': String(body.length) }).end(body);
  }
}

// ---- find: which loaded file holds a library, and whether it can be swapped alone -------------------

/** One loaded file that holds the text, for `find`. */
export interface Found {
  url: string;
  type: string;
  bytes: number;
  /** Occurrences in the body, and whether the URL itself holds the text. */
  hits: number;
  inUrl: boolean;
  /** Versions written near the text, such as a banner or a `version:` field. */
  versions: string[];
  /** From the file's source map: how much of the built file comes from sources under node_modules/<text>/. */
  bundled: { sources: number; ofThem: number; share: number; examples: string[] } | null;
  /** What a swap can do with it, in a few words. */
  verdict: 'own file' | 'bundled' | 'probably bundled' | 'mentions it';
}

const SEMVER = /\bv?(\d+\.\d+\.\d+(?:-[\w.]+)?)\b/;

/** Version strings near each occurrence of `text`: a `version` field or the text followed by a version. */
export function versionsNear(body: string, text: string): string[] {
  const out = new Set<string>();
  const esc = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const m of body.matchAll(new RegExp(`${esc}[\\s@"'/:_-]{0,12}v?(\\d+\\.\\d+\\.\\d+(?:-[\\w.]+)?)`, 'gi'))) out.add(m[1]!);
  let at = body.indexOf(text);
  for (let n = 0; at >= 0 && n < 50; n++, at = body.indexOf(text, at + text.length)) {
    const near = body.slice(Math.max(0, at - 600), at + 600);
    for (const m of near.matchAll(/["']?version["']?\s*[:=]\s*["']v?(\d+\.\d+\.\d+(?:-[\w.]+)?)["']/gi)) out.add(m[1]!);
  }
  return [...out].filter((v) => SEMVER.test(v)).slice(0, 6);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const VAL = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) VAL[B64.charCodeAt(i)] = i;

/**
 * Segments of the built file per source in a v3 map: how much of the file each source became.
 * It walks the whole mappings string once, keeping only the source index. null for a map it can't read.
 */
export function segmentsPerSource(map: unknown): { sources: string[]; counts: number[] } | null {
  if (!map || typeof map !== 'object') return null;
  const m = map as { mappings?: unknown; sources?: unknown; sections?: unknown };
  if (typeof m.mappings !== 'string' || !Array.isArray(m.sources) || m.sections) return null;
  const sources = m.sources.map((s) => String(s));
  const counts = new Array<number>(sources.length).fill(0);
  const s = m.mappings;
  let src = 0;
  let field = 0;
  let value = 0;
  let shift = 0;
  for (let i = 0; i <= s.length; i++) {
    const c = i < s.length ? s.charCodeAt(i) : 44;
    if (c === 44 || c === 59) {
      field = 0;
      continue;
    }
    const d = c < 128 ? VAL[c]! : -1;
    if (d < 0) return null;
    value += (d & 31) << shift;
    if (d & 32) {
      shift += 5;
      continue;
    }
    const n = value & 1 ? -(value >>> 1) : value >>> 1;
    value = 0;
    shift = 0;
    if (field === 1) {
      src += n;
      if (src >= 0 && src < counts.length) counts[src]!++;
    }
    field++;
  }
  return { sources, counts };
}

/** What part of a built file a package is, from its map: sources whose path names node_modules/<name>/. */
export function packageShare(map: unknown, name: string): Found['bundled'] {
  const per = segmentsPerSource(map);
  if (!per) return null;
  const mine = (p: string) => p.includes(`node_modules/${name}/`) || p.includes(`/${name}/`);
  let ofThem = 0;
  let total = 0;
  const examples: string[] = [];
  per.sources.forEach((p, i) => {
    total += per.counts[i]!;
    if (!mine(p)) return;
    ofThem += per.counts[i]!;
    if (examples.length < 3) examples.push(p.replace(/^.*node_modules\//, ''));
  });
  const n = per.sources.filter(mine).length;
  return { sources: n, ofThem, share: total ? ofThem / total : 0, examples };
}

/** The verdict for a file that holds the text, from what is known about it. */
export function verdictOf(f: Pick<Found, 'inUrl' | 'hits' | 'bundled' | 'type'>): Found['verdict'] {
  if (f.bundled && f.bundled.sources) return f.bundled.share >= 0.9 ? 'own file' : 'bundled';
  if (f.inUrl) return 'own file';
  if (/javascript/.test(f.type) && f.hits >= 3) return 'probably bundled';
  return 'mentions it';
}
