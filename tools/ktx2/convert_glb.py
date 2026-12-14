#!/usr/bin/env python3
"""Convert the textures embedded in a (non-meshopt) GLB to KTX2/Basis (KHR_texture_basisu), leaving the geometry bytes untouched.
usage: convert_glb.py in.glb out.glb [--toktx PATH] [--albedo etc1s|uastc] [--orm etc1s|uastc]
 - baseColor / emissive -> ETC1S (sRGB) unless --albedo uastc;  normal -> UASTC (linear, normal mode);  ORM -> UASTC unless --orm etc1s
 - images smaller than 64 px (flame gradient etc.) or not a multiple of 4 are left as WebP.
Requires: Pillow, toktx (KTX-Software 4.x)."""
import json, struct, sys, os, io, subprocess, tempfile, argparse
from PIL import Image
ap = argparse.ArgumentParser(); ap.add_argument('src'); ap.add_argument('dst'); ap.add_argument('--toktx', default='toktx')
ap.add_argument('--albedo', default='etc1s'); ap.add_argument('--orm', default='uastc'); ap.add_argument('--qlevel', default='200'); ap.add_argument('--max', type=int, default=0, help='downscale larger images to this size (0 = keep)'); ap.add_argument('--keep', action='append', default=[], help='image names to leave as WebP (read back by CPU code)')
a = ap.parse_args()
b = open(a.src, 'rb').read(); n = struct.unpack('<I', b[8:12])[0]; off = 12; js = binc = None
while off < n:
    l, t = struct.unpack('<II', b[off:off + 8]); d = b[off + 8:off + 8 + l]; off += 8 + l
    if t == 0x4E4F534A: js = json.loads(d)
    elif t == 0x004E4942: binc = d
assert len(js['buffers']) == 1 and 'uri' not in js['buffers'][0], 'single embedded buffer expected'
bvs = js['bufferViews']; imgs = js.get('images', []); texs = js.get('textures', [])
def src_of(t): return t.get('source', t.get('extensions', {}).get('EXT_texture_webp', {}).get('source'))
# classify each image by how materials use it
use = {}
def mark(info, kind):
    if info is None: return
    t = texs[info['index']]; use.setdefault(src_of(t), set()).add(kind)
for m in js.get('materials', []):
    p = m.get('pbrMetallicRoughness', {})
    mark(p.get('baseColorTexture'), 'color'); mark(p.get('metallicRoughnessTexture'), 'orm'); mark(m.get('emissiveTexture'), 'color'); mark(m.get('occlusionTexture'), 'orm'); mark(m.get('normalTexture'), 'normal')
new_data = {}  # image idx -> ktx2 bytes
rep = []
for i, im in enumerate(imgs):
    kinds = use.get(i, set()); raw = binc[bvs[im['bufferView']]['byteOffset'] if 'byteOffset' in bvs[im['bufferView']] else 0:][:bvs[im['bufferView']]['byteLength']]
    pil = Image.open(io.BytesIO(raw)); w, h = pil.size
    kind = 'normal' if 'normal' in kinds else ('orm' if 'orm' in kinds and 'color' not in kinds else ('color' if kinds else None))
    if kind is None or min(w, h) < 64 or w % 4 or h % 4 or im.get('name') in a.keep:
        rep.append((i, im.get('name'), w, h, 'kept webp', len(raw), len(raw))); continue
    if a.max and max(w, h) > a.max:
        s = a.max / max(w, h); w, h = max(4, round(w * s / 4) * 4), max(4, round(h * s / 4) * 4); pil = pil.resize((w, h), Image.LANCZOS)
    has_alpha = pil.mode in ('RGBA', 'LA') and pil.getchannel('A').getextrema()[0] < 255
    pil = pil.convert('RGBA' if has_alpha else 'RGB')
    mode = ('uastc' if (kind == 'normal' or (kind == 'orm' and a.orm == 'uastc') or (kind == 'color' and a.albedo == 'uastc')) else 'etc1s')
    with tempfile.TemporaryDirectory() as td:
        pin, pout = os.path.join(td, 'in.png'), os.path.join(td, 'out.ktx2'); pil.save(pin)
        cmd = [a.toktx, '--t2', '--genmipmap', '--encode', mode]
        if mode == 'etc1s': cmd += ['--clevel', '2', '--qlevel', a.qlevel]
        else: cmd += ['--uastc_quality', '2', '--zcmp', '18']
        cmd += (['--assign_oetf', 'srgb', '--assign_primaries', 'bt709'] if kind == 'color' else ['--assign_oetf', 'linear', '--assign_primaries', 'none'])
        cmd += [pout, pin]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode: sys.exit('toktx failed: ' + r.stderr)
        new_data[i] = open(pout, 'rb').read()
    rep.append((i, im.get('name'), w, h, f'{kind}->{mode}{"+a" if has_alpha else ""}', len(raw), len(new_data[i])))
# rebuild the BIN: drop the replaced images' bufferViews, append the KTX2 payloads
drop = {imgs[i]['bufferView'] for i in new_data}
others = [i for i, im in enumerate(imgs) if 'bufferView' in im and i not in new_data]
assert not (drop & {imgs[i]['bufferView'] for i in others}), 'shared bufferView'
out = bytearray(); remap = {}; nbv = []
def pad(x, k=4): return (-len(x)) % k
for i, bv in enumerate(bvs):
    if i in drop: continue
    data = binc[bv.get('byteOffset', 0):][:bv['byteLength']]
    out += b'\0' * pad(out); nb = dict(bv); nb['byteOffset'] = len(out); out += data; remap[i] = len(nbv); nbv.append(nb)
for i, data in new_data.items():
    out += b'\0' * pad(out); nbv.append({'buffer': 0, 'byteOffset': len(out), 'byteLength': len(data)}); imgs[i]['bufferView'] = len(nbv) - 1; out += data
    imgs[i]['mimeType'] = 'image/ktx2'
for im in imgs:
    if 'bufferView' in im and im['bufferView'] in remap and im.get('mimeType') != 'image/ktx2': im['bufferView'] = remap[im['bufferView']]
for acc in js.get('accessors', []):
    if 'bufferView' in acc: acc['bufferView'] = remap[acc['bufferView']]
    sp = acc.get('sparse')
    if sp: sp['indices']['bufferView'] = remap[sp['indices']['bufferView']]; sp['values']['bufferView'] = remap[sp['values']['bufferView']]
js['bufferViews'] = nbv; out += b'\0' * pad(out); js['buffers'][0]['byteLength'] = len(out)
for t in texs:
    s = src_of(t)
    if s in new_data:
        t.pop('source', None); ex = t.setdefault('extensions', {}); ex.pop('EXT_texture_webp', None); ex['KHR_texture_basisu'] = {'source': s}
used = js.setdefault('extensionsUsed', []); req = js.setdefault('extensionsRequired', [])
if new_data:
    if 'KHR_texture_basisu' not in used: used.append('KHR_texture_basisu')
    if 'KHR_texture_basisu' not in req: req.append('KHR_texture_basisu')
    if not any('EXT_texture_webp' in t.get('extensions', {}) for t in texs):
        for lst in (used, req):
            if 'EXT_texture_webp' in lst: lst.remove('EXT_texture_webp')
if not req: js.pop('extensionsRequired')
jb = json.dumps(js, separators=(',', ':')).encode(); jb += b' ' * pad(jb)
total = 12 + 8 + len(jb) + 8 + len(out)
open(a.dst, 'wb').write(b'glTF' + struct.pack('<II', 2, total) + struct.pack('<II', len(jb), 0x4E4F534A) + jb + struct.pack('<II', len(out), 0x004E4942) + bytes(out))
for r in rep: print('  img %d %-22s %4dx%-4d %-16s %8d -> %8d B' % r)
print(f'{os.path.basename(a.src)}: {os.path.getsize(a.src)} -> {os.path.getsize(a.dst)} B')
