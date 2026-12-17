// Video made in main (src/main/video.ts): the finder, the argument builders, the budget and the job with a fake ffmpeg. The last
// describe really runs ffmpeg when this computer has one (skipped, with the reason, when not).
import { describe, it, expect } from 'vitest';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { EventEmitter } from 'node:events';
import {
  findFfmpeg, encodersOf, webmArgs, mp4Args, posterArgs, durationOf, progressSeconds, fitBudget, scaleFilter, createVideo, CRF_WEBM, CRF_MP4,
} from '../src/main/video';
import { videoNames, videoLine, videosInBody, captionProblem, cleanCaption, videoFailure, VIDEO_TEXT } from '../src/renderer/lib/video';

describe('finding ffmpeg', () => {
  // paths are compared with "/" so the same test holds on a Windows computer (node:path joins with "\" there) and PATH uses the system's separator
  const norm = (p: string | null) => (p === null ? null : p.replace(/\\/g, '/'));
  const have = (...ps: string[]) => (p: string) => ps.includes(norm(p) as string);
  it('the packaged copy comes first, then FFMPEG_PATH, then PATH', () => {
    const all = have('/app/res/ffmpeg/ffmpeg', '/opt/ff', '/usr/bin/ffmpeg');
    expect(norm(findFfmpeg({ resourcesPath: '/app/res', env: { FFMPEG_PATH: '/opt/ff', PATH: '/usr/bin' }, platform: 'linux', exists: all }))).toBe('/app/res/ffmpeg/ffmpeg');
    expect(norm(findFfmpeg({ resourcesPath: '/app/res', env: { FFMPEG_PATH: '/opt/ff', PATH: '/usr/bin' }, platform: 'linux', exists: have('/opt/ff', '/usr/bin/ffmpeg') }))).toBe('/opt/ff');
    expect(norm(findFfmpeg({ resourcesPath: '/app/res', env: { PATH: ['/bin', '/usr/bin'].join(delimiter) }, platform: 'linux', exists: have('/usr/bin/ffmpeg') }))).toBe('/usr/bin/ffmpeg');
  });
  it('uses ffmpeg.exe on Windows and answers null when there is none', () => {
    expect(findFfmpeg({ resourcesPath: 'C:\\app\\resources', env: {}, platform: 'win32', exists: (p) => p.endsWith('ffmpeg.exe') })).toMatch(/ffmpeg\.exe$/);
    expect(findFfmpeg({ env: { PATH: '/bin' }, platform: 'linux', exists: () => false })).toBeNull();
  });
  it('reads the encoder list', () => {
    const t = encodersOf(' V....D libx264              libx264 H.264\n V....D libvpx-vp9           libvpx VP9\n A....D libopus             Opus\n V....D libwebp              WebP\n');
    expect(t).toEqual({ webm: true, opus: true, x264: true, webp: true });
    expect(encodersOf(' V....D libvpx-vp9 x\n')).toEqual({ webm: true, opus: false, x264: false, webp: false });
  });
});

describe('the arguments', () => {
  const o = { height: 720 as const, keepSound: false };
  it('WebM: VP9 at CRF 33, row-mt, 720 p never enlarged, no sound, no metadata, files only', () => {
    const a = webmArgs('/in/a.mov', '/tmp/x/clip.webm', o);
    expect(Array.isArray(a)).toBe(true);
    expect(a).toContain('-an');
    expect(a).not.toContain('libopus');
    expect(a.join(' ')).toContain(`-c:v libvpx-vp9 -b:v 0 -crf ${CRF_WEBM} -row-mt 1`);
    expect(a.join(' ')).toContain("min(720,ih)");
    expect(a.join(' ')).toContain('-map_metadata -1');
    expect(a.join(' ')).toContain('-protocol_whitelist file');
    expect(a[a.indexOf('-i') + 1]).toBe('/in/a.mov');
    expect(a.at(-1)).toBe('/tmp/x/clip.webm');
  });
  it('keeping the sound adds Opus', () => {
    const a = webmArgs('/in/a.mov', '/o.webm', { height: 480, keepSound: true });
    expect(a.join(' ')).toContain('-c:a libopus');
    expect(a).not.toContain('-an');
    expect(a.join(' ')).toContain('min(480,ih)');
  });
  it('MP4: H.264 CRF 23, slow, faststart', () => {
    const a = mp4Args('/in/a.mov', '/o.mp4', o);
    expect(a.join(' ')).toContain(`-c:v libx264 -crf ${CRF_MP4} -preset slow`);
    expect(a).toContain('+faststart');
  });
  it('the poster is one WebP frame', () => {
    const a = posterArgs('/in/a.mov', '/o.webp', 1, 720);
    expect(a.join(' ')).toContain('-frames:v 1');
    expect(a.join(' ')).toContain('-c:v libwebp');
    expect(a).toContain('-ss');
    expect(posterArgs('/in/a.mov', '/o.webp', 0, 720)).not.toContain('-ss');
  });
  it('a path with spaces, quotes or shell characters stays one argument', () => {
    const odd = '/in/it\'s "a" $(rm -rf x); clip.mov';
    const a = webmArgs(odd, '/o.webm', o);
    expect(a[a.indexOf('-i') + 1]).toBe(odd);
    expect(scaleFilter(720)).not.toMatch(/[;&|`$]/);
  });
});

describe('numbers from ffmpeg and the budget', () => {
  it('duration and progress', () => {
    expect(durationOf('  Duration: 00:01:02.50, start: 0.000000, bitrate: 900 kb/s')).toBeCloseTo(62.5);
    expect(durationOf('nothing')).toBe(0);
    expect(progressSeconds('frame=10\nout_time_us=1500000\nprogress=continue\nout_time_us=2500000\n')).toBeCloseTo(2.5);
    expect(progressSeconds('out_time_us=N/A')).toBe(0);
  });
  it('8,000,000 bytes fit; one more does not and says what it came to, with 480 p as the retry from 720 p', () => {
    expect(fitBudget(8_000_000, 720)).toEqual({ ok: true });
    expect(fitBudget(8_000_001, 720)).toEqual({ ok: false, need: 8_000_001, max: 8_000_000, retry: 480 });
    expect(fitBudget(9_000_000, 480)).toMatchObject({ ok: false, retry: null });
  });
});

describe('the job with a fake ffmpeg', () => {
  /** A fake spawn: answers by what the command line asks. */
  function fake(opts: { encoders?: string; fail?: boolean; webmSize?: number } = {}) {
    const calls: string[][] = [];
    const spawnFn = ((bin: string, argv: string[]) => {
      calls.push(argv);
      const ee = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      ee.stdout = new EventEmitter();
      ee.stderr = new EventEmitter();
      ee.kill = () => true;
      setImmediate(() => {
        if (argv.includes('-encoders')) ee.stdout.emit('data', Buffer.from(opts.encoders ?? ' V....D libvpx-vp9 x\n V....D libwebp y\n A....D libopus z\n'));
        else if (!argv.includes('-vf') && !argv.includes('-frames:v')) ee.stderr.emit('data', Buffer.from('  Duration: 00:00:03.00\n  Stream #0:0: Video: h264, yuv420p, 640x360, 25 fps\n'));
        else {
          const out = argv[argv.length - 1];
          if (!opts.fail) {
            const size = out.endsWith('.webm') ? opts.webmSize ?? 2000 : 500;
            writeFileSync(out, Buffer.alloc(size, 1));
          }
          ee.stdout.emit('data', Buffer.from('out_time_us=1500000\n'));
        }
        ee.emit('close', opts.fail && argv.includes('-vf') ? 1 : 0);
      });
      return ee;
    }) as unknown as typeof spawn;
    return { spawnFn, calls };
  }
  const input = () => {
    const d = mkdtempSync(join(tmpdir(), 'mb-vt-'));
    const f = join(d, 'in.mp4');
    writeFileSync(f, 'x');
    return { d, f };
  };

  it('says plainly when there is no ffmpeg, and offers nothing else', async () => {
    const v = createVideo({ env: { PATH: '/nonexistent' }, resourcesPath: '/nonexistent' });
    expect(await v.tools()).toEqual({ found: false, webm: false, mp4: false, sound: false });
    const { d, f } = input();
    expect(v.setPicked(f)).toMatchObject({ name: 'in.mp4' });
    expect(await v.start({ height: 720, keepSound: false })).toEqual({ state: 'failed', error: 'no_ffmpeg' });
    rmSync(d, { recursive: true });
  });

  it('only a video file name is accepted as an input', () => {
    const v = createVideo({ env: {} });
    expect(v.setPicked('/etc/passwd')).toEqual({ error: 'not_video' });
    expect(v.setPicked('/nonexistent/a.mp4')).toEqual({ error: 'not_video' });
  });

  it('makes a WebM and a poster, leaves no temporary folder, and gives the bytes once', async () => {
    const { d, f } = input();
    const tmp = mkdtempSync(join(tmpdir(), 'mb-vt-tmp-'));
    const { spawnFn, calls } = fake();
    const ff = join(d, 'ffmpeg');
    writeFileSync(ff, '');
    const v = createVideo({ env: { FFMPEG_PATH: ff, PATH: '' }, spawn: spawnFn, tmp });
    expect(await v.tools()).toMatchObject({ found: true, webm: true, mp4: false, sound: true });
    v.setPicked(f);
    const done = await v.start({ height: 720, keepSound: false });
    expect(done).toMatchObject({ state: 'done', webm: 2000, mp4: null, poster: 500, width: 640, height: 360 });
    expect(readdirSync(tmp)).toEqual([]); // the private folder is gone
    const files = v.take();
    expect(files?.webm.byteLength).toBe(2000);
    expect(files?.mp4).toBeNull();
    expect(v.take()).toBeNull();
    expect(calls.some((a) => a.includes('libx264'))).toBe(false);
    rmSync(d, { recursive: true });
    rmSync(tmp, { recursive: true });
  });

  it('adds the MP4 only when the encoder list has libx264', async () => {
    const { d, f } = input();
    const { spawnFn, calls } = fake({ encoders: ' V....D libvpx-vp9 a\n V....D libwebp b\n V....D libx264 c\n' });
    const ff = join(d, 'ffmpeg');
    writeFileSync(ff, '');
    const v = createVideo({ env: { FFMPEG_PATH: ff, PATH: '' }, spawn: spawnFn });
    v.setPicked(f);
    const done = await v.start({ height: 720, keepSound: false });
    expect(done).toMatchObject({ state: 'done', mp4: 500 });
    expect(calls.some((a) => a.includes('libx264'))).toBe(true);
    rmSync(d, { recursive: true });
  });

  it('refuses a result over the ceiling with the size it came to, never a smaller try on its own', async () => {
    const { d, f } = input();
    const { spawnFn, calls } = fake({ webmSize: 9000 });
    const ff = join(d, 'ffmpeg');
    writeFileSync(ff, '');
    const v = createVideo({ env: { FFMPEG_PATH: ff, PATH: '' }, spawn: spawnFn, max: 8000 });
    v.setPicked(f);
    const r = await v.start({ height: 720, keepSound: false });
    expect(r).toEqual({ state: 'failed', error: 'too_big', need: 9000, max: 8000 });
    expect(calls.filter((a) => a.includes('libvpx-vp9'))).toHaveLength(1);
    expect(v.take()).toBeNull();
    rmSync(d, { recursive: true });
  });

  it('a failing ffmpeg is a plain failure', async () => {
    const { d, f } = input();
    const { spawnFn } = fake({ fail: true });
    const ff = join(d, 'ffmpeg');
    writeFileSync(ff, '');
    const v = createVideo({ env: { FFMPEG_PATH: ff, PATH: '' }, spawn: spawnFn });
    v.setPicked(f);
    expect(await v.start({ height: 720, keepSound: false })).toMatchObject({ state: 'failed', error: 'failed' });
    rmSync(d, { recursive: true });
  });
});

describe('the editor side of video', () => {
  it('names: <slug>.webm and <slug>-poster.webp, then -2', () => {
    expect(videoNames('study-plan', new Set(), new Set())).toEqual({ webm: 'study-plan.webm', poster: 'study-plan-poster.webp' });
    expect(videoNames('study-plan', new Set(['study-plan.webm']), new Set())).toEqual({ webm: 'study-plan-2.webm', poster: 'study-plan-2-poster.webp' });
    expect(videoNames('study-plan', new Set(), new Set(['study-plan-poster.webp']))?.webm).toBe('study-plan-2.webm');
    expect(videoNames('Bad Slug', new Set(), new Set())).toBeNull();
    expect(videoNames('', new Set(), new Set())).toBeNull();
  });
  it('the line is the site\'s own ::video syntax', () => {
    expect(videoLine('A desk with a study plan', 'x.webm', 'x-poster.webp')).toBe('::video[A desk with a study plan](assets/video/x.webm){poster=assets/posts/x-poster.webp}');
    expect(cleanCaption(' A [clip]\nof it ')).toBe('A clip of it');
  });
  it('finds videos already in the text', () => {
    expect([...videosInBody('::video[a b c d](assets/video/one.webm){poster=assets/posts/one-poster.webp captions=assets/video/one.vtt}')].sort()).toEqual(['one.vtt', 'one.webm']);
  });
  it('caption rules and plain wording', () => {
    expect(captionProblem('')).toBe('Caption is required.');
    expect(captionProblem('abc')).toMatch(/at least 4/);
    expect(captionProblem('A clip')).toBe('');
    expect(videoFailure({ state: 'failed', error: 'too_big', need: 9_500_000, max: 8_000_000 })).toBe('The video would be 9.5 MB, and the limit is 8.0 MB. Try 480 p, or choose a shorter clip.');
    for (const t of Object.values(VIDEO_TEXT)) {
      const s = typeof t === 'function' ? t(9_000_000, 8_000_000) : t;
      expect(s).not.toMatch(/Sorry|Please|!|\bcode\b/i);
    }
  });
});

// ---- really runs ffmpeg when there is one ----
const ff = findFfmpeg({ env: process.env });
const real = ff && spawnSync(ff, ['-hide_banner', '-encoders']).stdout?.toString().includes('libvpx-vp9') ? ff : null;
describe.skipIf(!real)(`real ffmpeg (${real ?? 'skipped: no ffmpeg with libvpx-vp9 on this computer'})`, () => {
  it('converts a generated 3 second clip to a WebM under 8 MB and a WebP poster', async () => {
    const d = mkdtempSync(join(tmpdir(), 'mb-vt-real-'));
    const src = join(d, 'src.mp4');
    const made = spawnSync(real!, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=1280x720:rate=25', '-pix_fmt', 'yuv420p', '-y', src]);
    expect(made.status).toBe(0);
    const tmp = mkdtempSync(join(tmpdir(), 'mb-vt-real-tmp-'));
    const v = createVideo({ env: { FFMPEG_PATH: real!, PATH: '' }, tmp });
    expect(v.setPicked(src)).toMatchObject({ name: 'src.mp4' });
    const r = await v.start({ height: 480, keepSound: false });
    expect(r.state).toBe('done');
    const f = v.take()!;
    expect(f.webm.byteLength).toBeGreaterThan(1000);
    expect(f.webm.byteLength).toBeLessThanOrEqual(8_000_000);
    expect([...f.webm.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]); // EBML
    expect(new TextDecoder().decode(f.poster.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(f.poster.subarray(8, 12))).toBe('WEBP');
    expect(readdirSync(tmp)).toEqual([]);
    expect(existsSync(src)).toBe(true); // the original is untouched
    rmSync(d, { recursive: true });
    rmSync(tmp, { recursive: true });
  }, 120_000);
});
