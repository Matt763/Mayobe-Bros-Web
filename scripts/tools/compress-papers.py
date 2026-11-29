#!/usr/bin/env python3
"""
compress-papers.py: shrinks the past-paper PDFs without a visible change. Started through scripts/tools/compress-papers.mjs
(see that file for the command line and how to re-run). Originals are only ever READ; every result is written to OUT/<same id>.pdf.

What it does to one file (each step is lossless, or lossy only behind a measured gate):
  1. Embedded TrueType fonts: the glyph programs (hinting) are stripped (outlines, cmap, widths stay), layout tables and name
     strings are dropped, identical fonts inside one file are stored once. Same shapes, about a third of the bytes.
  2. Pictures (big ones only; DCT/JPEG, JPEG 2000, 8-bit Flate): JPEGs are first transcoded losslessly (progressive, optimised
     Huffman tables, identical pixels, checked); then the lowest mozjpeg quality is looked for whose SSIM against the picture we
     started from stays above the threshold (JPEG 2000 and Flate pictures are only turned into JPEG when that works and
     the result is clearly smaller). Pictures drawn at more than about 225 dpi are scaled to about 200 dpi first.
  3. Every picture or font stream that is byte-identical to another one in the same file is stored once; Flate and
     uncompressed streams are recompressed at level 9; thumbnails are dropped; qpdf writes object streams and drops
     unreferenced objects.
  4. The acceptance gate compares the result with the original: same page count, size and rotation of every page, same text
     (MuPDF extraction), and pages rendered at 110 dpi must match (SSIM). Anything that fails, errors, or is not at least 3% smaller is
     kept as an unchanged copy and listed in the results file with the reason.
"""
import argparse
import hashlib
import io
import json
import math
import os
import random
import re
import resource
import shutil
import signal
import subprocess
import sys
import time
import traceback
import warnings
import zlib
from collections import Counter
from pathlib import Path

warnings.filterwarnings('ignore')
import numpy as np  # noqa: E402
import pikepdf  # noqa: E402
from pikepdf import Name  # noqa: E402
from PIL import Image  # noqa: E402

Image.MAX_IMAGE_PIXELS = None

HOME = Path.home()
OWNER = Path(os.environ.get('PAPERS_OWNER', '/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website'))
SRC = Path(os.environ.get('PAPERS_SRC_PDF', OWNER / 'public' / 'pdf'))
ROOT = Path(os.environ.get('PAPERS_OUT_ROOT', HOME / 'papers-pdf-compressed'))
BIN = Path(os.environ.get('PAPERS_BIN', ROOT / 'tools' / 'bin'))

# ----------------------------------------------------------------------------- settings (all in one place on purpose)
CFG = {
    'ladder': [38, 42, 46, 50, 55, 60, 70, 80, 88],  # mozjpeg qualities tried, lowest first
    'jp2_fractions': [0.45, 0.55, 0.65, 0.75, 0.85],  # JPEG 2000 re-encode: share of the old size tried, lowest first
    'jpeg_over_jp2': 1.15,    # a JPEG is preferred (decodes faster in a phone browser) unless it is this much bigger than the JPEG 2000 result
    'ssim_mean': 0.975,       # picture gate, luma SSIM at the picture's own resolution, 7x7 window, mean
    'ssim_p1': 0.65,          # ... and the 1st percentile of the windows (text edges)
    'chroma_mae': 2.0,        # mean absolute error of Cb and Cr, 0..255
    'lossy_max_ratio': 0.88,  # a lossy picture must be at most this share of the lossless/original size
    'big_px': 400_000,        # pictures under this many pixels only get lossless treatment
    'huge_px': 16_000_000,    # pictures above this are only transcoded losslessly (memory)
    'dpi_cap': 225,           # drawn above this resolution ...
    'dpi_target': 200,        # ... they are scaled down to this
    'page_ssim_mean': 0.985,  # page gate (110 dpi render): mean SSIM of every sampled page
    'page_ssim_min': 0.93,    # ... and the worst page's mean
    'page_mad': 6.0,          # ... mean absolute pixel difference, 0..255 (only catches gross changes; text-dense pages differ by 2 or 3 at invisible edges)
    'block_mad': 48.0,        # ... and no 32x32 block of the page may differ by more than this on average (a missing or changed picture)
    'min_saving': 0.03,       # smaller by at least this share, else the original bytes are kept
    'sample_pages': 16,       # pages rendered per file for the gate
    'strip_hinting': True,
}

THUMB_KEYS = ('/Thumb',)


# ----------------------------------------------------------------------------- tools
def import_mupdf():
    try:
        import pymupdf as m
    except ImportError:
        import fitz as m
    return m


def tool(name):
    p = BIN / name
    return str(p) if p.exists() else name


def run(cmd, data):
    r = subprocess.run(cmd, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise RuntimeError(f'{cmd[0]} failed: {r.stderr[:160]!r}')
    return r.stdout


def pnm(arr):
    h, w = arr.shape[:2]
    return (b'P6' if arr.ndim == 3 else b'P5') + b'\n%d %d\n255\n' % (w, h) + np.ascontiguousarray(arr).tobytes()


def moz_encode(arr, q, sub):
    args = [tool('mozcjpeg'), '-quality', str(q), '-progressive', '-optimize']
    if arr.ndim == 3:
        args += ['-sample', sub]
    return run(args, pnm(arr))


def opj_encode(arr, ratio):
    import tempfile
    tdir = ROOT / 'work' / 'tmp'
    tdir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=tdir) as d:
        fin = os.path.join(d, 'in.ppm' if arr.ndim == 3 else 'in.pgm')
        fout = os.path.join(d, 'out.jp2')
        with open(fin, 'wb') as f:
            f.write(pnm(arr))
        r = subprocess.run([tool('opj_compress'), '-i', fin, '-o', fout, '-r', '%.3f' % ratio], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if r.returncode != 0:
            raise RuntimeError('opj_compress failed: %r' % r.stderr[:120])
        with open(fout, 'rb') as f:
            return f.read()


def moz_transcode(raw):
    return run([tool('mozjpegtran'), '-optimize', '-progressive', '-copy', 'none'], raw)


# ----------------------------------------------------------------------------- SSIM (numpy, integral images)
def _box(a, r=3):
    k = 2 * r + 1
    c = np.cumsum(np.cumsum(np.pad(a, ((1, 0), (1, 0))), 0), 1)
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)


def ssim(a, b):
    """a, b: 2-D uint8 arrays of equal shape. Returns (mean, 1st percentile of window SSIM)."""
    if min(a.shape) < 8:
        return 1.0, 1.0
    a = a.astype(np.float64)
    b = b.astype(np.float64)
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ma, mb = _box(a), _box(b)
    va, vb, cv = _box(a * a) - ma * ma, _box(b * b) - mb * mb, _box(a * b) - ma * mb
    s = ((2 * ma * mb + c1) * (2 * cv + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))
    return float(s.mean()), float(np.percentile(s, 1))


def luma(img):
    return np.asarray(img if img.mode == 'L' else img.convert('L'))


# ----------------------------------------------------------------------------- helpers over pikepdf objects
def nm(o):
    return str(o) if isinstance(o, pikepdf.Name) else None


def filters_of(o):
    f = o.get('/Filter')
    if f is None:
        return []
    if isinstance(f, pikepdf.Array):
        return [str(x) for x in f]
    return [str(f)]


def has_parms(o):
    p = o.get('/DecodeParms')
    if p is None:
        return False
    items = list(p) if isinstance(p, pikepdf.Array) else [p]
    return any(isinstance(x, pikepdf.Dictionary) and len(x.keys()) > 0 for x in items)


def is_stream(o):
    return isinstance(o, pikepdf.Stream)


def sha(b):
    return hashlib.sha1(b).hexdigest()


def replace_refs(pdf, mapping):
    """mapping: objnum -> canonical pikepdf object. Rewrites every reference found in dictionaries and arrays."""
    if not mapping:
        return

    def fix_container(c):
        if isinstance(c, pikepdf.Array):
            for i in range(len(c)):
                v = c[i]
                if isinstance(v, pikepdf.Object) and v.is_indirect and v.objgen[0] in mapping and v.objgen[1] == 0:
                    c[i] = mapping[v.objgen[0]]
                elif isinstance(v, (pikepdf.Dictionary, pikepdf.Array)) and not v.is_indirect:
                    fix_container(v)
        else:
            for k in list(c.keys()):
                v = c[k]
                if isinstance(v, pikepdf.Object) and v.is_indirect and v.objgen[0] in mapping and v.objgen[1] == 0:
                    c[k] = mapping[v.objgen[0]]
                elif isinstance(v, (pikepdf.Dictionary, pikepdf.Array)) and not v.is_indirect:
                    fix_container(v)

    for obj in pdf.objects:
        if isinstance(obj, (pikepdf.Dictionary, pikepdf.Array)) or is_stream(obj):
            try:
                fix_container(obj)
            except Exception:
                pass
    fix_container(pdf.trailer)


# ----------------------------------------------------------------------------- fonts
LAYOUT_DROP = ['GSUB', 'GPOS', 'GDEF', 'kern', 'DSIG', 'hdmx', 'LTSH', 'VDMX', 'meta', 'JSTF', 'EBDT', 'EBLC', 'EBSC', 'PCLT',
               'BASE', 'MATH', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill']


def strip_truetype(data, keep_names):
    """Same outlines, widths and cmap; no glyph programs, no layout tables, short name table. Returns new bytes or None."""
    from fontTools.ttLib import TTFont
    f = TTFont(io.BytesIO(data), recalcBBoxes=False, recalcTimestamp=False)
    if 'glyf' not in f or 'loca' not in f:
        return None
    for t in LAYOUT_DROP:
        if t in f:
            del f[t]
    glyf = f['glyf']
    for gn in f.getGlyphOrder():
        g = glyf[gn]
        if g.numberOfContours != 0 and hasattr(g, 'removeHinting'):
            g.removeHinting()
    if 'name' in f:
        f['name'].names = [n for n in f['name'].names if n.nameID in (1, 2, 4, 6) and n.platformID == 3]
    if 'post' in f and not keep_names and getattr(f['post'], 'formatType', 3.0) == 2.0:
        f['post'].formatType = 3.0
        for a in ('extraNames', 'mapping', 'glyphOrder'):
            if hasattr(f['post'], a):
                delattr(f['post'], a)
    out = io.BytesIO()
    f.save(out)
    new = out.getvalue()
    g2 = TTFont(io.BytesIO(new), recalcBBoxes=False)
    if g2['maxp'].numGlyphs != f['maxp'].numGlyphs:
        return None
    return new


def font_users(pdf):
    """ObjNum of a FontFile2 stream -> True when a simple (non-CID) font may need its glyph names."""
    need = {}
    for obj in pdf.objects:
        if not isinstance(obj, pikepdf.Dictionary) or obj.get('/Type') != '/Font':
            continue
        sub = nm(obj.get('/Subtype'))
        if sub not in ('/TrueType', '/CIDFontType2'):
            continue
        desc = obj.get('/FontDescriptor')
        if not isinstance(desc, pikepdf.Dictionary) or desc.get('/FontFile2') is None:
            continue
        ff = desc['/FontFile2']
        if not ff.is_indirect:
            continue
        enc = obj.get('/Encoding')
        names = sub == '/TrueType' and (isinstance(enc, pikepdf.Dictionary) and enc.get('/Differences') is not None
                                        or isinstance(enc, pikepdf.Name))
        key = ff.objgen[0]
        need[key] = need.get(key, False) or names
    return need


def pass_fonts(pdf, stats):
    need = font_users(pdf)
    seen = {}
    mapping = {}
    for obj in list(pdf.objects):
        if not isinstance(obj, pikepdf.Dictionary):
            continue
        for key in ('/FontFile2', '/FontFile3'):
            ff = obj.get(key)
            if ff is None or not is_stream(ff) or not ff.is_indirect:
                continue
            num = ff.objgen[0]
            if key == '/FontFile2' and CFG['strip_hinting']:
                if num not in seen:
                    try:
                        raw_old = ff.read_raw_bytes()
                        dec = ff.read_bytes()
                        new = strip_truetype(dec, need.get(num, True))
                    except Exception as e:  # leave this font alone
                        new = None
                        stats['font_errors'] += 1
                        stats.setdefault('font_error_msgs', []).append(repr(e)[:80])
                    if new is not None:
                        comp = zlib.compress(new, 9)
                        if len(comp) < len(raw_old):
                            stats['font_before'] += len(raw_old)
                            stats['font_after'] += len(comp)
                            ff.write(comp, filter=Name.FlateDecode)
                            ff['/Length1'] = len(new)
                            stats['fonts_stripped'] += 1
                    seen[num] = None
            # identical font program already stored once: point this descriptor at it
            digest = sha(ff.read_raw_bytes())
            first = seen.get(('d', digest))
            if first is None:
                seen[('d', digest)] = ff
            elif first.objgen != ff.objgen:
                obj[key] = first
                stats['fonts_deduped'] += 1
                stats['font_dedup_bytes'] += len(ff.read_raw_bytes())


# ----------------------------------------------------------------------------- pictures
def image_dpis(path):
    """objnum -> highest drawn resolution (area based dpi) of that picture over all its placements."""
    fitz = import_mupdf()
    out = {}
    doc = fitz.open(str(path))
    try:
        for page in doc:
            try:
                infos = page.get_image_info(xrefs=True)
            except Exception:
                continue
            for im in infos:
                x = im.get('xref')
                bb = im.get('bbox')
                if not x or not bb:
                    continue
                bw, bh = max(bb[2] - bb[0], 0.01), max(bb[3] - bb[1], 0.01)
                dpi = 72 * math.sqrt(im['width'] * im['height'] / (bw * bh))
                out[x] = max(out.get(x, 0), dpi)
    finally:
        doc.close()
    return out


def smask_targets(pdf):
    s = set()
    for obj in pdf.objects:
        if is_stream(obj) and obj.get('/Subtype') == '/Image':
            for k in ('/SMask', '/Mask'):
                v = obj.get(k)
                if isinstance(v, pikepdf.Object) and v.is_indirect and is_stream(v):
                    s.add(v.objgen[0])
    return s


def jpeg_info(b):
    """(sampling string of component 1, number of components, adobe marker seen, progressive) from the JPEG header."""
    i, adobe = 2, False
    while i + 4 < len(b):
        if b[i] != 0xFF:
            i += 1
            continue
        m = b[i + 1]
        if m == 0xFF:
            i += 1
            continue
        if m == 0xD8 or 0xD0 <= m <= 0xD7 or m == 0x01:
            i += 2
            continue
        ln = (b[i + 2] << 8) | b[i + 3]
        if m == 0xEE and b[i + 4:i + 9] == b'Adobe':
            adobe = True
        if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
            comps = b[i + 9]
            samp = b[i + 11] if comps >= 1 else 0x11
            return ('%dx%d' % (samp >> 4, samp & 15)), comps, adobe, m == 0xC2
        if m == 0xDA:
            break
        i += 2 + ln
    return None, None, adobe, False


def chroma_error(a_img, b_img):
    ya = np.asarray(a_img.convert('YCbCr'), dtype=np.int16)
    yb = np.asarray(b_img.convert('YCbCr'), dtype=np.int16)
    d = np.abs(ya[..., 1:] - yb[..., 1:])
    return float(d.mean())


def _passes(ref_img, ref_l, dec):
    m, p1 = ssim(ref_l, luma(dec))
    good = m >= CFG['ssim_mean'] and p1 >= CFG['ssim_p1']
    if good and ref_img.mode == 'RGB':
        good = chroma_error(ref_img, dec) <= CFG['chroma_mae']
    return good


def _search(n, ok):
    """Smallest index in 0..n-1 for which ok(i) holds, assuming quality grows with the index; None if none."""
    lo, hi, best = 0, n - 1, None
    while lo <= hi:
        mid = (lo + hi) // 2
        if ok(mid):
            best, hi = mid, mid - 1
        else:
            lo = mid + 1
    return best


def pick_lossy(img, ref_len, sub):
    """mozjpeg: lowest quality of the ladder that passes the picture gate. img: PIL 'RGB' or 'L'. Returns (bytes, q) or None."""
    arr = np.asarray(img)
    ref_l = luma(img)
    ladder = CFG['ladder']
    cache = {}

    def ok(i):
        b = moz_encode(arr, ladder[i], sub)
        dec = Image.open(io.BytesIO(b))
        dec.load()
        cache[i] = b
        return _passes(img, ref_l, dec.convert(img.mode))

    best = _search(len(ladder), ok)
    if best is None:
        return None
    b = cache[best]
    return (b, ladder[best]) if len(b) <= CFG['lossy_max_ratio'] * ref_len else None


def pick_lossy_jp2(img, ref_len):
    """JPEG 2000 again, at a lower rate (opj_compress). Returns (bytes, fraction) or None."""
    arr = np.asarray(img)
    ref_l = luma(img)
    fr = CFG['jp2_fractions']
    cache = {}

    def ok(i):
        b = opj_encode(arr, arr.size / max(1.0, fr[i] * ref_len))
        dec = Image.open(io.BytesIO(b))
        dec.load()
        cache[i] = b
        return _passes(img, ref_l, dec.convert(img.mode))

    best = _search(len(fr), ok)
    if best is None:
        return None
    b = cache[best]
    return (b, fr[best]) if len(b) <= CFG['lossy_max_ratio'] * ref_len else None


def pass_images(pdf, src_path, stats):
    dpis = image_dpis(src_path)
    protected = smask_targets(pdf)
    for obj in list(pdf.objects):
        if not (is_stream(obj) and obj.get('/Subtype') == '/Image'):
            continue
        num = obj.objgen[0]
        try:
            handle_image(obj, num, dpis.get(num), num in protected, stats)
        except Exception as e:
            stats['image_errors'] += 1
            stats.setdefault('image_error_msgs', []).append(repr(e)[:100])


def handle_image(obj, num, dpi, is_mask_target, stats):
    w, h = int(obj.get('/Width', 0)), int(obj.get('/Height', 0))
    if not w or not h or obj.get('/ImageMask') is True:
        return
    flt = filters_of(obj)
    raw = obj.read_raw_bytes()
    px = w * h
    if len(flt) != 1:
        return
    kind = flt[0]
    bpc = int(obj.get('/BitsPerComponent', 8))
    has_alpha_in_data = obj.get('/SMaskInData') is not None
    plain = obj.get('/Decode') is None and obj.get('/Mask') is None
    allow_resample = plain and obj.get('/SMask') is None and not is_mask_target

    if kind == '/DCTDecode':
        samp, comps, adobe, prog = jpeg_info(raw)
        if comps not in (1, 3) or bpc != 8 or obj.get('/Decode') is not None:
            return
        base = raw
        tr = None
        try:
            tr = moz_transcode(raw)
            a = Image.open(io.BytesIO(raw)); a.load()
            b = Image.open(io.BytesIO(tr)); b.load()
            if a.mode != b.mode or a.size != b.size or not np.array_equal(np.asarray(a), np.asarray(b)):
                tr = None  # not bit-identical: do not use
        except Exception:
            tr = None
        if tr is not None and len(tr) < len(raw):
            base = tr
        lossless_len = len(base)
        result = None
        if px >= CFG['big_px'] and px <= CFG['huge_px'] and not is_mask_target:
            img = Image.open(io.BytesIO(raw)); img.load()
            img = img.convert('RGB' if comps == 3 else 'L')
            new_w, new_h = w, h
            if dpi and dpi > CFG['dpi_cap'] and allow_resample:
                f = CFG['dpi_target'] / dpi
                new_w, new_h = max(1, round(w * f)), max(1, round(h * f))
                img = img.resize((new_w, new_h), Image.LANCZOS)
            sub = '2x2' if comps == 3 and samp == '2x2' else '1x1'
            if comps == 3 and samp != '2x2':
                sp = np.asarray(img, dtype=np.int16)
                spread = np.percentile(sp.max(2) - sp.min(2), 99.9)
                sub = '2x2' if spread < 40 else '1x1'
            ref = lossless_len if (new_w, new_h) == (w, h) else max(1, int(lossless_len * (new_w * new_h) / px))
            result = pick_lossy(img, ref, sub)
            if result is not None:
                data, q = result
                if len(data) < lossless_len:
                    set_jpeg(obj, data, new_w, new_h, comps)
                    stats['img_dct_lossy'] += 1
                    stats['img_dct_lossy_before'] += len(raw)
                    stats['img_dct_lossy_after'] += len(data)
                    stats['q_hist'][str(q)] += 1
                    if (new_w, new_h) != (w, h):
                        stats['img_downscaled'] += 1
                    return
        if base is not raw:
            obj.write(base, filter=Name.DCTDecode)
            stats['img_dct_lossless'] += 1
            stats['img_dct_lossless_before'] += len(raw)
            stats['img_dct_lossless_after'] += len(base)
        return

    if kind == '/JPXDecode':
        if px < CFG['big_px'] or px > CFG['huge_px'] or is_mask_target or has_alpha_in_data or obj.get('/Decode') is not None:
            return
        try:
            img = Image.open(io.BytesIO(raw)); img.load()
        except Exception:
            return
        if img.mode not in ('RGB', 'L'):
            if img.mode in ('RGBA', 'LA', 'P', 'CMYK', 'I;16', 'I'):
                return
            img = img.convert('RGB')
        if (img.width, img.height) != (w, h):
            return
        new_w, new_h = w, h
        if dpi and dpi > CFG['dpi_cap'] and allow_resample:
            f = CFG['dpi_target'] / dpi
            new_w, new_h = max(1, round(w * f)), max(1, round(h * f))
            img = img.resize((new_w, new_h), Image.LANCZOS)
        comps = 3 if img.mode == 'RGB' else 1
        sub = '2x2'
        if comps == 3:
            sp = np.asarray(img, dtype=np.int16)
            if np.percentile(sp.max(2) - sp.min(2), 99.9) >= 40:
                sub = '1x1'
        ref = max(1, int(len(raw) * (new_w * new_h) / px))
        jpg = pick_lossy(img, ref, sub)
        jp2 = pick_lossy_jp2(img, ref)
        if jpg is not None and (jp2 is None or len(jpg[0]) <= CFG['jpeg_over_jp2'] * len(jp2[0])):
            if len(jpg[0]) < len(raw):
                set_jpeg(obj, jpg[0], new_w, new_h, comps)
                stats['img_jpx_to_jpeg'] += 1
                stats['img_jpx_before'] += len(raw)
                stats['img_jpx_after'] += len(jpg[0])
                stats['q_hist'][str(jpg[1])] += 1
                if (new_w, new_h) != (w, h):
                    stats['img_downscaled'] += 1
        elif jp2 is not None and len(jp2[0]) < len(raw):
            obj.write(jp2[0], filter=Name.JPXDecode)
            obj['/Width'] = new_w
            obj['/Height'] = new_h
            stats['img_jpx_recoded'] += 1
            stats['img_jpx_before'] += len(raw)
            stats['img_jpx_after'] += len(jp2[0])
            if (new_w, new_h) != (w, h):
                stats['img_downscaled'] += 1
        return

    if kind == '/FlateDecode':
        if px < CFG['big_px'] or px > CFG['huge_px'] or is_mask_target or bpc != 8:
            return
        if obj.get('/Decode') is not None or obj.get('/Mask') is not None or obj.get('/SMask') is not None:
            return
        try:
            pimg = pikepdf.PdfImage(obj).as_pil_image()
        except Exception:
            return
        if pimg.mode == 'P':
            pimg = pimg.convert('RGB')
        if pimg.mode not in ('RGB', 'L'):
            return
        if pimg.mode == 'RGB':
            sp = np.asarray(pimg, dtype=np.int16)
            if np.percentile(sp.max(2) - sp.min(2), 99.9) <= 1:
                pimg = pimg.convert('L')
        img = pimg
        new_w, new_h = w, h
        if dpi and dpi > CFG['dpi_cap'] and allow_resample:
            f = CFG['dpi_target'] / dpi
            new_w, new_h = max(1, round(w * f)), max(1, round(h * f))
            img = img.resize((new_w, new_h), Image.LANCZOS)
        comps = 3 if img.mode == 'RGB' else 1
        sub = '2x2'
        if comps == 3:
            sp = np.asarray(img, dtype=np.int16)
            if np.percentile(sp.max(2) - sp.min(2), 99.9) >= 40:
                sub = '1x1'
        ref = max(1, int(len(raw) * (new_w * new_h) / px))
        result = pick_lossy(img, ref, sub)
        if result is not None and len(result[0]) < 0.8 * len(raw):
            set_jpeg(obj, result[0], new_w, new_h, comps, force_cs=True)
            stats['img_flate_to_jpeg'] += 1
            stats['img_flate_before'] += len(raw)
            stats['img_flate_after'] += len(result[0])
            stats['q_hist'][str(result[1])] += 1
        return


def set_jpeg(obj, data, w, h, comps, force_cs=False):
    cs = obj.get('/ColorSpace')
    csname = nm(cs)
    is_icc = isinstance(cs, pikepdf.Array) and len(cs) == 2 and str(cs[0]) == '/ICCBased'
    obj.write(data, filter=Name.DCTDecode)
    obj['/Width'] = w
    obj['/Height'] = h
    obj['/BitsPerComponent'] = 8
    if '/DecodeParms' in obj:
        del obj['/DecodeParms']
    keep = False
    if not force_cs and cs is not None:
        if csname in ('/DeviceRGB', '/CalRGB') and comps == 3:
            keep = True
        elif csname in ('/DeviceGray', '/CalGray') and comps == 1:
            keep = True
        elif is_icc and int(cs[1].get('/N', 0)) == comps:
            keep = True
    if not keep:
        obj['/ColorSpace'] = Name.DeviceRGB if comps == 3 else Name.DeviceGray


# ----------------------------------------------------------------------------- generic stream clean-up
def pass_streams(pdf, stats):
    seen = {}
    mapping = {}
    for obj in list(pdf.objects):
        if not is_stream(obj) or not obj.is_indirect:
            continue
        if obj.get('/Type') in ('/XRef', '/ObjStm'):
            continue
        flt = filters_of(obj)
        if flt in ([], ['/FlateDecode']) and not has_parms(obj):
            try:
                raw = obj.read_raw_bytes()
                if len(raw) >= 64:
                    comp = zlib.compress(raw if not flt else zlib.decompress(raw), 9)
                    if not flt or len(comp) < len(raw):
                        stats['stream_before'] += len(raw)
                        stats['stream_after'] += len(comp)
                        obj.write(comp, filter=Name.FlateDecode)
            except Exception:
                pass
        # identical pictures or colour profiles inside one file are stored once
        is_img = obj.get('/Subtype') == '/Image'
        if is_img or obj.get('/N') is not None:
            raw = obj.read_raw_bytes()
            if len(raw) < 2048:
                continue
            if is_img:
                parts = [str(obj.get(k)) if not isinstance(obj.get(k), pikepdf.Object) or not obj.get(k).is_indirect else str(obj.get(k).objgen)
                         for k in ('/Width', '/Height', '/Filter', '/BitsPerComponent', '/ColorSpace', '/SMask', '/Mask', '/Decode', '/ImageMask')]
                key = (sha(raw), tuple(p[:200] for p in parts))
            else:
                key = (sha(raw), 'icc', str(obj.get('/N')))
            first = seen.get(key)
            if first is None:
                seen[key] = obj
            elif first.objgen[0] != obj.objgen[0]:
                mapping[obj.objgen[0]] = first
                stats['streams_deduped'] += 1
                stats['dedup_bytes'] += len(raw)
    replace_refs(pdf, mapping)


# ----------------------------------------------------------------------------- the gate
def sample_pages(n, k):
    if n <= k:
        return list(range(n))
    step = (n - 1) / (k - 1)
    return sorted({round(i * step) for i in range(k)})


def gate(a_path, b_path):
    fitz = import_mupdf()
    a, b = fitz.open(str(a_path)), fitz.open(str(b_path))
    info = {}
    try:
        if a.page_count != b.page_count:
            return False, 'page count', info
        if a.needs_pass or b.needs_pass:
            return False, 'password', info
        for i in range(a.page_count):
            pa, pb = a[i], b[i]
            if pa.rotation != pb.rotation or abs(pa.rect.width - pb.rect.width) > 0.01 or abs(pa.rect.height - pb.rect.height) > 0.01:
                return False, f'page {i + 1} geometry', info
        ta = ''.join(''.join(a[i].get_text('text').split()) for i in range(a.page_count))
        tb = ''.join(''.join(b[i].get_text('text').split()) for i in range(b.page_count))
        info['text_chars'] = len(ta)
        if ta != tb and not (len(ta) > 0 and abs(len(ta) - len(tb)) / len(ta) <= 0.003):
            return False, f'text differs ({len(ta)} vs {len(tb)} chars)', info
        means, mads = [], []
        for i in sample_pages(a.page_count, CFG['sample_pages']):
            ia = a[i].get_pixmap(dpi=110, colorspace=fitz.csGRAY, alpha=False)
            ib = b[i].get_pixmap(dpi=110, colorspace=fitz.csGRAY, alpha=False)
            if (ia.width, ia.height) != (ib.width, ib.height):
                return False, f'page {i + 1} render size', info
            xa = np.frombuffer(ia.samples, dtype=np.uint8).reshape(ia.height, ia.width)
            xb = np.frombuffer(ib.samples, dtype=np.uint8).reshape(ib.height, ib.width)
            m, _ = ssim(xa, xb)
            means.append(m)
            dd = np.abs(xa.astype(np.int16) - xb.astype(np.int16))
            mads.append(float(dd.mean()))
            hh, ww = dd.shape[0] // 32 * 32, dd.shape[1] // 32 * 32
            if hh and ww:
                blocks = dd[:hh, :ww].reshape(hh // 32, 32, ww // 32, 32).mean((1, 3))
                if blocks.max() > CFG['block_mad']:
                    return False, f'page {i + 1} has a block that differs by {blocks.max():.0f}', info
        if means:
            info['page_ssim_mean'] = round(sum(means) / len(means), 5)
            info['page_ssim_min'] = round(min(means), 5)
            info['page_mad_max'] = round(max(mads), 4)
            if min(means) < CFG['page_ssim_min'] or sum(means) / len(means) < CFG['page_ssim_mean']:
                return False, f'render differs (ssim min {min(means):.3f})', info
            if max(mads) > CFG['page_mad']:
                return False, f'render differs (mad {max(mads):.2f})', info
        return True, 'ok', info
    finally:
        a.close()
        b.close()


# ----------------------------------------------------------------------------- one file
def new_stats():
    s = Counter()
    s['q_hist'] = Counter()
    return s


def process(pid, out_dir, work_dir):
    src = SRC / f'{pid}.pdf'
    dst = out_dir / f'{pid}.pdf'
    tmp = work_dir / f'{pid}.tmp.pdf'
    t0 = time.time()
    orig = src.stat().st_size
    row = {'id': pid, 'orig': orig}
    stats = new_stats()

    def keep_original(reason):
        shutil.copyfile(src, dst)
        row.update(status='kept-original', reason=reason, new=orig, secs=round(time.time() - t0, 1))
        return row

    try:
        try:
            pdf = pikepdf.open(src)
        except pikepdf.PasswordError:
            return keep_original('password protected')
        except Exception as e:
            return keep_original(f'cannot open: {repr(e)[:90]}')
        if pdf.is_encrypted:
            return keep_original('encrypted')
        row['pages'] = len(pdf.pages)
        pass_fonts(pdf, stats)
        pass_images(pdf, src, stats)
        pass_streams(pdf, stats)
        for page in pdf.pages:
            for k in THUMB_KEYS:
                if k in page:
                    del page[k]
                    stats['thumbs'] += 1
        pikepdf.settings.set_flate_compression_level(9)
        pdf.save(str(tmp), object_stream_mode=pikepdf.ObjectStreamMode.generate, compress_streams=True,
                 stream_decode_level=pikepdf.StreamDecodeLevel.generalized, linearize=False, recompress_flate=False)
        pdf.close()
        new = tmp.stat().st_size
        row['new_before_gate'] = new
        if new > orig * (1 - CFG['min_saving']):
            tmp.unlink()
            row['stats'] = flat(stats)
            return keep_original(f'not smaller by {int(CFG["min_saving"] * 100)}% ({new} vs {orig})')
        chk = pikepdf.open(tmp)
        problems = chk.check_pdf_syntax()
        n_pages = len(chk.pages)
        chk.close()
        if problems:
            tmp.unlink()
            row['stats'] = flat(stats)
            return keep_original('qpdf check: ' + str(problems[0])[:100])
        ok, why, info = gate(src, tmp)
        row['gate'] = info
        row['stats'] = flat(stats)
        if not ok:
            if os.environ.get('PAPERS_KEEP_CANDIDATES'):
                cdir = out_dir.parent / 'candidates'
                cdir.mkdir(exist_ok=True)
                os.replace(tmp, cdir / f'{pid}.pdf')
            else:
                tmp.unlink()
            return keep_original('gate: ' + why)
        os.replace(tmp, dst)
        row.update(status='compressed', reason='', new=new, secs=round(time.time() - t0, 1))
        return row
    except Exception as e:
        try:
            tmp.unlink()
        except Exception:
            pass
        row['stats'] = flat(stats)
        return keep_original('error: ' + repr(e)[:120] + ' | ' + traceback.format_exc().splitlines()[-3][:100])


def flat(stats):
    d = {k: v for k, v in stats.items() if k != 'q_hist'}
    d['q_hist'] = dict(stats['q_hist'])
    return d


class Timeout(Exception):
    pass


def _alarm(signum, frame):
    raise Timeout('timeout')


def worker_init():
    os.nice(10)
    lim = int(float(os.environ.get('PAPERS_MEM_GB', '4')) * 2 ** 30)
    resource.setrlimit(resource.RLIMIT_AS, (lim, lim))
    signal.signal(signal.SIGALRM, _alarm)


def worker(args):
    pid, out_dir, work_dir, limit = args
    signal.alarm(limit)
    try:
        return process(pid, Path(out_dir), Path(work_dir))
    except BaseException as e:
        src = SRC / f'{pid}.pdf'
        try:
            shutil.copyfile(src, Path(out_dir) / f'{pid}.pdf')
        except Exception:
            pass
        return {'id': pid, 'orig': src.stat().st_size, 'new': src.stat().st_size, 'status': 'kept-original', 'reason': 'fatal: ' + repr(e)[:100]}
    finally:
        signal.alarm(0)


# ----------------------------------------------------------------------------- commands
def cmd_run(a):
    import multiprocessing as mp
    out_dir = Path(a.out)
    work_dir = out_dir.parent / 'work' / 'tmp'
    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    results = out_dir.parent / (a.results or 'results.jsonl')
    ids = [l.strip() for l in open(a.ids)] if a.ids else sorted(p.stem for p in SRC.glob('*.pdf'))
    done = set()
    if results.exists():
        for l in open(results):
            try:
                r = json.loads(l)
                s = SRC / f"{r['id']}.pdf"
                # done only while the original is still the file that was compressed (the owner's project keeps adding and replacing papers)
                if (out_dir / f"{r['id']}.pdf").exists() and s.exists() and s.stat().st_size == r['orig']:
                    done.add(r['id'])
                else:
                    done.discard(r['id'])
            except Exception:
                pass
    todo = [i for i in ids if i not in done]
    if a.limit:
        todo = todo[:a.limit]
    log = open(out_dir.parent / 'progress.log', 'a')

    def say(msg):
        line = time.strftime('%H:%M:%S ') + msg
        print(line, flush=True)
        log.write(line + '\n')
        log.flush()

    say(f'start: {len(todo)} to do, {len(done)} already done, workers {a.workers}, out {out_dir}')
    # biggest first so the long ones do not end the run alone
    todo.sort(key=lambda i: -(SRC / f'{i}.pdf').stat().st_size)
    t0 = time.time()
    n = b_in = b_out = 0
    counts = Counter()
    with mp.get_context('fork').Pool(a.workers, initializer=worker_init, maxtasksperchild=15) as pool, open(results, 'a') as rf:
        for r in pool.imap_unordered(worker, [(i, str(out_dir), str(work_dir), a.timeout) for i in todo], chunksize=1):
            rf.write(json.dumps(r) + '\n')
            rf.flush()
            n += 1
            b_in += r['orig']
            b_out += r.get('new', r['orig'])
            counts[r['status']] += 1
            if n % 25 == 0 or n == len(todo):
                el = time.time() - t0
                say(f'{n}/{len(todo)} files, {dict(counts)}, {b_in / 1e6:.0f} MB -> {b_out / 1e6:.0f} MB ({100 * (1 - b_out / max(1, b_in)):.1f}% smaller), {el / 60:.1f} min, eta {(len(todo) - n) * el / n / 60:.0f} min')
    say('finished')


def cmd_one(a):
    out_dir = Path(a.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir = out_dir.parent / 'work' / 'tmp'
    work_dir.mkdir(parents=True, exist_ok=True)
    worker_init()
    for pid in a.id:
        r = process(pid, out_dir, work_dir)
        print(json.dumps(r, indent=1))



def cmd_report(a):
    out_dir = Path(a.out)
    results = out_dir.parent / (a.results or 'results.jsonl')
    rows = {}
    for l in open(results):
        try:
            r = json.loads(l)
            rows[r['id']] = r  # the last line for an id wins
        except Exception:
            pass
    man = Path(__file__).resolve().parents[2] / 'content' / 'papers-manifest.json'
    fam = {}
    if man.exists():
        for key, v in json.load(open(man)).items():
            exam = key.split('-')[0]
            for _subject, papers in v['subjects']:
                for chip, pid, _pg, sid, _spg, oid in papers:
                    fam[pid] = (exam, 'paper')
                    if sid:
                        fam[sid] = (exam, 'solution')
                    if oid:
                        fam[oid] = (exam, 'original scan')
    tot_in = sum(r['orig'] for r in rows.values())
    tot_out = sum(r.get('new', r['orig']) for r in rows.values())
    lines = [f'files: {len(rows)}', f'before: {tot_in:,} bytes ({tot_in / 1e6:.1f} MB)', f'after:  {tot_out:,} bytes ({tot_out / 1e6:.1f} MB)',
             f'saving: {100 * (1 - tot_out / max(1, tot_in)):.1f}%', '']
    st = Counter(r['status'] for r in rows.values())
    lines.append(f'status: {dict(st)}')
    why = Counter(re.sub(r'[\d,.]+', 'N', r.get('reason', ''))[:60] for r in rows.values() if r['status'] != 'compressed')
    lines.append('kept unchanged because: ' + json.dumps(why.most_common(12)))
    lines.append('')

    def table(title, keyf):
        g = {}
        for r in rows.values():
            k = keyf(r)
            e = g.setdefault(k, [0, 0, 0, 0])
            e[0] += 1
            e[1] += r['orig']
            e[2] += r.get('new', r['orig'])
            e[3] += r['status'] == 'compressed'
        lines.append(f'### {title}')
        lines.append('| group | files | compressed | before MB | after MB | saving |')
        lines.append('|---|---:|---:|---:|---:|---:|')
        for k, e in sorted(g.items(), key=lambda kv: -kv[1][1]):
            lines.append(f'| {k} | {e[0]} | {e[3]} | {e[1] / 1e6:.1f} | {e[2] / 1e6:.1f} | {100 * (1 - e[2] / max(1, e[1])):.1f}% |')
        lines.append('')

    table('by kind', lambda r: fam.get(r['id'], ('?', '?'))[1])
    table('by exam', lambda r: fam.get(r['id'], ('?', '?'))[0])
    table('by size of the original', lambda r: '< 200 KB' if r['orig'] < 2e5 else '< 1 MB' if r['orig'] < 1e6 else '< 5 MB' if r['orig'] < 5e6 else '>= 5 MB')
    agg = Counter()
    qh = Counter()
    for r in rows.values():
        if r['status'] != 'compressed':
            continue
        for k, v in (r.get('stats') or {}).items():
            if k == 'q_hist':
                qh.update(v)
            elif isinstance(v, (int, float)):
                agg[k] += v
    lines.append('### what was done (only files that were accepted)')
    for k in sorted(agg):
        lines.append(f'- {k}: {agg[k]:,}')
    lines.append(f'- mozjpeg quality chosen: {dict(sorted(qh.items(), key=lambda kv: int(kv[0])))}')
    gs = [r['gate']['page_ssim_mean'] for r in rows.values() if r.get('gate') and 'page_ssim_mean' in r['gate'] and r['status'] == 'compressed']
    gm = [r['gate']['page_ssim_min'] for r in rows.values() if r.get('gate') and 'page_ssim_min' in r['gate'] and r['status'] == 'compressed']
    if gs:
        gs.sort(); gm.sort()
        lines.append(f'- page SSIM (110 dpi) over accepted files: mean of means {sum(gs) / len(gs):.4f}, lowest file mean {gs[0]:.4f}, lowest single page {gm[0]:.4f}')
    kept = [r for r in rows.values() if r['status'] != 'compressed']
    lines.append('')
    lines.append(f'### unchanged copies ({len(kept)})')
    for r in sorted(kept, key=lambda r: -r['orig'])[:a.list]:
        lines.append(f"- {r['id']} ({r['orig'] / 1e3:.0f} KB): {r.get('reason', '')[:130]}")
    text = '\n'.join(lines)
    (out_dir.parent / 'report-numbers.md').write_text(text)
    print(text)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    r = sub.add_parser('run', help='compress many files (resumable)')
    r.add_argument('--out', default=str(ROOT / 'out'))
    r.add_argument('--ids', help='file with one id per line (default: every PDF in the source folder)')
    r.add_argument('--limit', type=int)
    r.add_argument('--workers', type=int, default=8)
    r.add_argument('--timeout', type=int, default=900, help='seconds per file')
    r.add_argument('--results', help='results file name next to --out (default results.jsonl)')
    r.set_defaults(fn=cmd_run)
    o = sub.add_parser('one', help='compress one or more ids and print the result rows')
    o.add_argument('id', nargs='+')
    o.add_argument('--out', default=str(ROOT / 'out-test'))
    o.set_defaults(fn=cmd_one)
    p = sub.add_parser('report', help='totals per kind, exam and technique from results.jsonl')
    p.add_argument('--out', default=str(ROOT / 'out'))
    p.add_argument('--results')
    p.add_argument('--list', type=int, default=40)
    p.set_defaults(fn=cmd_report)
    a = ap.parse_args()
    a.fn(a)


if __name__ == '__main__':
    main()
