#!/bin/sh
# Rebuild assets/ktx2/*.glb from the original WebP GLBs in assets/ (originals are never modified).
# Needs: python3 + Pillow, and toktx from KTX-Software 4.x (set TOKTX=/path/to/toktx if it is not on PATH).
cd "$(dirname "$0")/../.." || exit 1
mkdir -p assets/ktx2
for f in tiger_skinned cent_skinned villain_a_skinned villain_b_skinned swat_skinned black_feud_skinned thrug_skinned; do
  # villain_a_head_albedo stays WebP: Thrug's head is painted from its pixels on the CPU (js/villainc.js paintHead)
  python3 tools/ktx2/convert_glb.py assets/$f.glb assets/ktx2/$f.glb --toktx "${TOKTX:-toktx}" --keep villain_a_head_albedo --keep villain_c_head_albedo || exit 1
done
