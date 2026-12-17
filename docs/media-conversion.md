# Pictures and video made by the admin app (Phase D)

The owner asked: "the app should automatically convert all images and videos before uploading to website so to maintain a low image size and maintain it high quality." Everything the app uploads passes through one converter, and the Worker checks the result again.

## Pictures: one module

`admin-app/src/renderer/lib/picture.ts` (`toWebp(file, { kind })` / `convertPicture`), numbers in `admin-app/src/shared/media.ts` (the Worker keeps its own copy in `cms-worker/src/media-spec.js`; `test/media.test.ts` fails if they differ).

| kind | longest side | budget | narrowest |
| --- | --- | --- | --- |
| cover, inline | 1400 px | 250,000 bytes | 600 px |
| hero, page | 1920 px | 250,000 bytes | 1280 px, banner shape 1.3 to 2.4 |
| author photo | 512 px | 120 KiB | 256 px |
| video poster | 1280 px | 150,000 bytes | 320 px |

Steps: never enlarge; WebP quality 86, 82, 78, 74, 70, 66, 62, 60 (never lower); only if 60 does not fit, the size goes down 10% at a time, never under the narrowest width; if still over, the person gets a refusal with the numbers ("the smallest version is 310 KB at 1,312 px wide, and the limit is 250 KB"). The canvas gives no metadata (no EXIF), applies the photo's orientation, and draws in sRGB. After encoding, the result is compared with the original at the same size (SSIM on luma, `lib/ssim.ts`, 8 x 8 windows) and the number is shown beside the before and after sizes; 0.985 or more reads "Looks the same as the original".

## Why canvas and not sharp (measured, 2026-12-15)

sharp 0.34 was installed in a scratch folder only (`~/.cache/media-measure`, never in the repo) and run on 11 pictures (the site's own category photographs resized to 1400 px, author photos, a chat-generated picture, one synthetic grain image) at qualities 40 to 95, against Chromium's canvas encoder (libwebp too). At equal SSIM (log-interpolated), canvas bytes divided by sharp bytes, 21 comparable points:

- photographs: 0.99 to 1.12 (typical 1.03 to 1.10; the median is about 1.06), inside the "within about 10%" rule;
- flat graphics (`a-level-subjects`): 2.09 at quality 86 (both are far under the budget: 48 KB against about 23 KB);
- random grain: 1.66 to 1.96 (neither reaches SSIM 0.985 under 250 KB: canvas best 0.883, sharp best 0.933).

Mean 1.175, because of those two outliers. Decision: keep the canvas, which adds no native module to a packaged Electron app. Nothing the owner uses came near the budget in this way (all photographs fit at the first rung, 86 or 90). If the owner ever wants the last 5 to 10% on photographs or the 2x on graphics, sharp can be added in main behind the same interface; it is a new dependency, so it needs the owner's word.

Fixtures for tests are generated in the page (gradients, shapes, noise); no binary fixtures. Real-Chromium checks: `e2e/picture.spec.ts` (module alone), `e2e/media.spec.ts` (through the screen).

## Server

Allowed additions in one commit (`cms-worker/src/guards.js`, `media-spec.js`): `assets/img/heroes/<slug>.webp` and `assets/img/pages/<slug>.webp` (250,000 bytes, real still WebP, 1280 to 1920 px wide, banner shape), `assets/video/<slug>.webm` and `.mp4` (8,000,000 bytes, judged by their own bytes: EBML with DocType webm, `ftyp` with a known brand), `assets/video/<slug>.vtt` (100,000 bytes, UTF-8 starting WEBVTT), and the poster `assets/posts/<slug>-poster.webp`. A file's name never decides its type. Details in `cms-worker/README.md` "Pictures and video".

## Video: ffmpeg in the main process

`admin-app/src/main/video.ts`. ffmpeg is looked for in this order: `resources/ffmpeg/ffmpeg(.exe)` next to the packaged app (when packaging, `asarUnpack` it or place it in `extraResources`), the `FFMPEG_PATH` environment variable, then PATH. None found: the panel says so and offers nothing else (no download, no network).

Output: WebM VP9 (`-b:v 0 -crf 33 -row-mt 1`), at most 720 p (or 480 p), never enlarged, no sound unless "Keep the sound" (then Opus 64 kb/s), metadata removed; a poster still taken at 1 s as WebP; and an MP4 (H.264, CRF 23, slow, `+faststart`) only when `ffmpeg -encoders` lists libx264. The editor uploads and inserts the WebM only, as `::video[Caption](assets/video/<slug>.webm){poster=assets/posts/<slug>-poster.webp}`; the MP4 path in video.ts is built and tested but not used by the editor (the post syntax has no "second format" attribute, `sources=` is for sizes of one video). Each file must be at most 8,000,000 bytes: a bigger result is refused with the size it came to and a "Try 480 p" button, never quietly made worse. ffmpeg runs with an argument array (no shell), `-protocol_whitelist file`, a 20 minute limit, from a private temporary folder removed afterwards; the input path comes only from the system file dialog; progress is read from `-progress` and polled by the screen; Cancel kills the process.

## Decisions for the owner

1. **ffmpeg bundling and licence.** The app does not ship ffmpeg. Whoever builds the installer decides which build to put in `resources/ffmpeg/`. An LGPL build (libvpx and libopus are BSD-licensed, libwebp BSD) is enough for everything the editor uses. x264 is GPL: shipping a GPL build brings GPL obligations for that binary (source offer, notice). The licence-safe default is WebM only, which is why the editor does not need x264.
2. **WebM only.** Every current browser plays WebM. Safari older than 14.1 cannot play VP9 WebM; those readers see the poster and the caption. If that audience matters, an MP4 fallback needs the x264 build and a post-syntax extension.
3. **sharp.** Not added (see above).

## Not verified

Windows and macOS; a packaged build with a bundled ffmpeg; clips longer than a few seconds or with sound in the real app (the unit tests use a generated 3 second clip, no sound); Safari playback.
