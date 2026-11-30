import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paint } from '../src/tui.js';
import { width } from '../src/text.js';
import { humanize } from '../src/format.js';
import { argsFromWords, COMMANDS } from '../src/q.js';
import { startDevServer, type DevServer } from '../src/server.js';
import { packageShare, packageUrl, segmentsPerSource, Swaps, verdictOf, versionsNear } from '../src/swap.js';
import { parseSpec } from '../src/trial.js';
import { KEY } from './keyed.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('swapping what the app loads, through the proxy', () => {
  let app: Server;
  let tlpt: DevServer;
  let base = '';
  let asked: Record<string, string | undefined> = {};
  const dir = mkdtempSync(join(tmpdir(), 'tlpt-swap-'));
  const mine = join(dir, 'mine.js');

  beforeAll(async () => {
    writeFileSync(mine, 'var lib = "mine";');
    app = createServer((req, res) => {
      asked = { etag: req.headers['if-none-match'] };
      if (req.url?.startsWith('/assets/lib.abc123.js')) res.writeHead(200, { 'content-type': 'application/javascript', etag: '"v1"', 'cache-control': 'max-age=3600' }).end('var lib = "v1"; var goal = 10; var again = 10;');
      else if (req.url === '/assets/app.js') res.writeHead(200, { 'content-type': 'application/javascript' }).end('lib; // café');
      else res.writeHead(200, { 'content-type': 'text/html' }).end('<html><head></head></html>');
    });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
    tlpt = await startDevServer({ port: 0, host: '127.0.0.1', app: `http://127.0.0.1:${(app.address() as AddressInfo).port}` });
    base = `http://127.0.0.1:${(tlpt.http.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await tlpt.close();
    app.close();
  });

  const swap = async (body: unknown) => {
    const r = await fetch(`${base}/__teleport/${KEY}/api/swap`, { method: 'POST', headers: { 'x-teleport': 'q', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { headers });
    return { text: await r.text(), type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), etag: r.headers.get('etag') };
  };

  it('passes the app through when nothing is swapped', async () => {
    expect((await get('/assets/lib.abc123.js')).text).toContain('"v1"');
  });

  it('answers a file with another one, typed as the file it stands in for, and never cached', async () => {
    const r = await swap({ file: 'lib.', with: mine });
    expect(r.body.swaps).toHaveLength(1);
    const got = await get('/assets/lib.abc123.js?v=2');
    expect(got).toMatchObject({ text: 'var lib = "mine";', cache: 'no-store' });
    expect(got.type).toContain('javascript');
    expect((await get('/assets/app.js')).text).toBe('lib; // café');
  });

  it('reads the other file again on every request, so an edit shows on reload', async () => {
    writeFileSync(mine, 'var lib = "edited";');
    expect((await get('/assets/lib.abc123.js')).text).toBe('var lib = "edited";');
    expect((await swap({})).status).toBe(400);
  });

  it('says why when the other file is not there, and changes nothing', async () => {
    const r = await swap({ file: 'app.js', with: join(dir, 'missing.js') });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('missing.js');
    expect((await get('/assets/app.js')).text).toBe('lib; // café');
  });

  it('removes swaps', async () => {
    expect((await swap({ off: true })).body.swaps).toEqual([]);
    expect((await get('/assets/lib.abc123.js')).text).toContain('"v1"');
  });

  it('replaces a text everywhere in a file, asking the app for the whole file', async () => {
    await swap({ file: 'lib.', from: '= 10', to: '= 30' });
    const got = await get('/assets/lib.abc123.js', { 'if-none-match': '"v1"' });
    expect(got.text).toBe('var lib = "v1"; var goal = 30; var again = 30;');
    expect(got).toMatchObject({ cache: 'no-store', etag: null });
    expect(asked.etag).toBeUndefined();
    const list = (await (await fetch(`${base}/__teleport/${KEY}/api/swap`)).json()) as any;
    expect(list.swaps[0]).toMatchObject({ file: 'lib.', replaced: 2, missed: 0 });
  });

  it('keeps every other byte, and counts a text that is not there', async () => {
    await swap({ off: true });
    await swap({ file: 'app.js', from: 'café', to: 'thé' });
    await swap({ file: 'app.js', from: 'nowhere', to: 'x' });
    expect((await get('/assets/app.js')).text).toBe('lib; // thé');
    const { swaps } = (await swap({ file: 'zzz', from: 'a', to: 'b' })).body;
    expect(swaps.map((s: any) => [s.file, s.replaced, s.missed])).toEqual([
      ['app.js', 1, 0],
      ['app.js', 0, 1],
      ['zzz', 0, 0],
    ]);
    await swap({ off: true });
  });

  it('is under the key', async () => {
    expect((await fetch(`${base}/__teleport/api/swap`, { method: 'POST', body: '{}' })).status).toBe(403);
  });
});

describe('swapping a file of a folder', () => {
  let tlpt: DevServer;
  let base = '';
  const dir = mkdtempSync(join(tmpdir(), 'tlpt-swap-dir-'));
  beforeAll(async () => {
    writeFileSync(join(dir, 'index.html'), '<html><head></head><body></body></html>');
    writeFileSync(join(dir, 'player.js'), 'var version = "1.0.0";');
    writeFileSync(join(dir, 'other.js'), 'var version = "2.0.0";');
    tlpt = await startDevServer({ port: 0, host: '127.0.0.1', app: dir });
    base = `http://127.0.0.1:${(tlpt.http.address() as AddressInfo).port}`;
  });
  afterAll(() => tlpt.close());
  const post = (body: unknown) => fetch(`${base}/__teleport/${KEY}/api/swap`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('answers it with another file, and replaces text in it', async () => {
    await post({ file: 'player.js', with: join(dir, 'other.js') });
    expect(await (await fetch(`${base}/player.js`)).text()).toBe('var version = "2.0.0";');
    await post({ off: true });
    await post({ file: 'player', from: '1.0.0', to: '1.0.1' });
    expect(await (await fetch(`${base}/player.js`)).text()).toBe('var version = "1.0.1";');
    await post({ off: true });
    expect(await (await fetch(`${base}/player.js`)).text()).toBe('var version = "1.0.0";');
  });
});

describe('a trial that swaps', () => {
  it('runs where the app loads afresh, and each variant has its own swaps', () => {
    const spec = parseSpec({ variants: [{ name: 'old' }, { name: 'new', swap: [{ file: 'player', with: '/tmp/new.js' }] }] });
    expect(spec.where).toBe('app');
    expect(spec.variants.map((v) => v.swap)).toEqual([[], [{ file: 'player', with: '/tmp/new.js', from: undefined, to: undefined }]]);
    expect(() => parseSpec({ where: 'frame', variants: [{ swap: [{ file: 'x', with: '/a' }] }] })).toThrow(/where: app/);
    expect(() => parseSpec({ variants: [{ swap: [{ file: 'x' }] }] })).toThrow(/either with, or from and to/);
    expect(() => parseSpec({ variants: [{ swap: [{ file: 'x', with: 'relative.js' }] }] })).toThrow(/absolute path/);
  });

  it("puts each variant's swaps in place of the person's, and serves every file they name fresh", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tlpt-swap-trial-'));
    writeFileSync(join(dir, 'new.js'), 'new');
    const s = new Swaps();
    await s.ask({ file: 'mine', from: 'a', to: 'b' });
    const t = await s.forTrial([[], [{ file: 'player', with: join(dir, 'new.js') }]]);
    t.use(0);
    expect(s.whole('/js/player.min.js')).toBeUndefined();
    expect(s.uncached('/js/player.min.js')).toBe(true);
    expect(s.edits('/mine.js')).toBe(false);
    t.use(1);
    expect(s.whole('/js/player.min.js')?.with).toBe(join(dir, 'new.js'));
    t.end();
    expect(s.uncached('/js/player.min.js')).toBe(false);
    expect(s.edits('/mine.js')).toBe(true);
  });
});

describe('finding a library', () => {
  // Two sources: the app's, and a package's, which makes up three of the four segments.
  const map = { version: 3, sources: ['src/app.js', '../node_modules/vplayer/dist/vplayer.js'], names: [], mappings: 'AAAA,CCAA;AAAA,CAAA' };

  it('counts how much of a built file each source became', () => {
    expect(segmentsPerSource(map)).toEqual({ sources: map.sources, counts: [1, 3] });
    expect(segmentsPerSource({ sections: [] })).toBeNull();
    expect(packageShare(map, 'vplayer')).toEqual({ sources: 1, ofThem: 3, share: 0.75, examples: ['vplayer/dist/vplayer.js'] });
  });

  it('says what a swap can do with each file', () => {
    expect(verdictOf({ inUrl: true, hits: 1, bundled: null, type: 'application/javascript' })).toBe('own file');
    expect(verdictOf({ inUrl: false, hits: 9, bundled: { sources: 4, ofThem: 75, share: 0.75, examples: [] }, type: 'application/javascript' })).toBe('bundled');
    expect(verdictOf({ inUrl: false, hits: 9, bundled: { sources: 4, ofThem: 99, share: 0.99, examples: [] }, type: 'application/javascript' })).toBe('own file');
    expect(verdictOf({ inUrl: false, hits: 9, bundled: null, type: 'application/javascript' })).toBe('probably bundled');
  });

  it('reads versions written near the name', () => {
    expect(versionsNear('/*! vplayer v4.3.2 */ var x={name:"vplayer",version:"4.3.2"}', 'vplayer')).toEqual(['4.3.2']);
    expect(versionsNear('vplayer@1.2.3-beta.1', 'vplayer')).toEqual(['1.2.3-beta.1']);
  });
});

describe('swap, as a command', () => {
  const cmd = (name: string) => COMMANDS.find((c) => c.name === name)!;
  const call = (words: string[], flags: Record<string, string> = {}) => cmd('swap').call!(argsFromWords(cmd('swap'), words, flags), '/work') as { path: string; post?: true; body?: any };

  it('reads a published package, a URL and a path', () => {
    expect(packageUrl('vplayer@4.3.0')).toBe('https://cdn.jsdelivr.net/npm/vplayer@4.3.0');
    expect(packageUrl('@scope/pkg@1.2.3/dist/a.js')).toBe('https://cdn.jsdelivr.net/npm/@scope/pkg@1.2.3/dist/a.js');
    expect(packageUrl('./my-build.js')).toBeNull();
    expect(call(['player', 'vplayer@4.3.0']).body).toMatchObject({ file: 'player', with: 'https://cdn.jsdelivr.net/npm/vplayer@4.3.0' });
    expect(call(['player', 'build/p.js']).body.with).toBe('/work/build/p.js');
    expect(call(['player', 'https://x.test/s.js']).body.with).toBe('https://x.test/s.js');
  });

  it('lists without words, finds, replaces text with flags, and removes', () => {
    expect(call([])).toEqual({ path: 'swap' });
    expect(call([], { find: 'vplayer' })).toEqual({ path: 'find', q: { text: 'vplayer' } });
    expect(call(['player.js'], { from: 'a', to: 'b' }).body).toMatchObject({ file: 'player.js', from: 'a', to: 'b' });
    expect(call([], { off: '' }).body).toMatchObject({ off: true });
  });

  it('prints what each swap does and warns when it applies to nothing', () => {
    const p = paint('none');
    const out = humanize('swap', {}, { swaps: [{ file: 'player', with: '/work/p.js', served: 2, replaced: 0, missed: 0 }, { file: 'zzz', from: 'a', to: 'b', served: 0, replaced: 0, missed: 0 }], loaded: { player: ['/a/player.js'], zzz: [] }, reloaded: [] }, 'k3x9q2ab', p, 100).map(strip).join('\n');
    expect(out).toContain('/work/p.js');
    expect(out).toContain('2 answers');
    expect(out).toContain('no file of this page load matches yet');
    const found = humanize('swap', { find: 'vplayer' }, { text: 'vplayer', files: [{ url: 'http://tv.test/main.js', type: 'application/javascript', bytes: 2048, hits: 12, inUrl: false, versions: ['4.3.2'], bundled: { sources: 30, ofThem: 300, share: 0.4, examples: ['vplayer/lib/a.js'] }, verdict: 'bundled' }] }, 'k3x9q2ab', p, 120).map(strip).join('\n');
    expect(found).toMatch(/bundled with other code/);
    expect(found).toMatch(/version 4.3.2/);
    expect(found).toMatch(/40% of it/);
    // Resized down to a narrow terminal, every line still fits and none is cut off at its end.
    for (let cols = 30; cols <= 140; cols += 5)
      for (const l of [
        ...humanize('swap', {}, { swaps: [{ file: 'player', with: '/a/very/long/path/to/a/build/of/the/player/library-4.3.0.min.js', served: 2, replaced: 0, missed: 0 }], loaded: { player: ['/vendor/player.1a2b3c4d5e6f.js'] }, reloaded: [] }, 'k3x9q2ab', p, cols),
        ...humanize('swap', { find: 'vplayer' }, { text: 'vplayer', files: [{ url: 'http://tv.test/static/js/main.4f9a2c1b.chunk.js', type: 'application/javascript', bytes: 812048, hits: 12, inUrl: false, versions: ['4.3.2'], bundled: { sources: 30, ofThem: 300, share: 0.4, examples: ['vplayer/lib/a.js'] }, verdict: 'bundled' }] }, 'k3x9q2ab', p, cols),
      ]) {
        expect(width(strip(l)), `${cols}: ${strip(l)}`).toBeLessThanOrEqual(cols - 1);
        expect(strip(l), `${cols}`).not.toMatch(/…$/);
      }
  });
});
