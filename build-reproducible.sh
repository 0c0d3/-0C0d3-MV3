#!/usr/bin/env bash
set -euo pipefail

# Reproducible AMO source build for 0c0d3 MV3
# Produces a deterministic unsigned XPI from the source in this folder.
# No network access. No filter changes. No code generation.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$ROOT_DIR/dist"
OUT_XPI="$OUT_DIR/0c0d3-3.2.xpi"

command -v python3 >/dev/null 2>&1 || { echo "python3 is required" >&2; exit 1; }

mkdir -p "$OUT_DIR"
rm -f "$OUT_XPI"

cd "$ROOT_DIR"
python3 - <<'PY'
import os, zipfile, json, hashlib
from pathlib import Path

root = Path.cwd()
out = root / 'dist' / '0c0d3-3.2.xpi'

# Fixed timestamp for reproducibility (DOS epoch-compatible)
fixed_dt = (2024, 1, 1, 0, 0, 0)

files = []
for p in root.rglob('*'):
    if not p.is_file():
        continue
    rel = p.relative_to(root).as_posix()
    # exclude build outputs / VCS / local junk
    if rel.startswith('dist/') or rel.startswith('.git/') or rel.startswith('node_modules/'):
        continue
    if rel in ('build-reproducible.sh', 'README-BUILD-AMO.md', '.DS_Store'):
        continue
    if rel.startswith('META-INF/'):
        continue
    files.append(rel)
files.sort()

# Basic manifest sanity check (do not alter contents)
manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
assert manifest.get('manifest_version') == 3, 'manifest_version must be 3'
assert manifest.get('name') == '0c0d3'
assert manifest.get('version')

with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for rel in files:
        data = (root / rel).read_bytes()
        zi = zipfile.ZipInfo(rel, date_time=fixed_dt)
        zi.compress_type = zipfile.ZIP_DEFLATED
        # regular file, rw-r--r--
        zi.external_attr = (0o100644 & 0xFFFF) << 16
        zi.create_system = 3  # Unix
        z.writestr(zi, data)

print(out)
print('sha256:', hashlib.sha256(out.read_bytes()).hexdigest())
print('files:', len(files))
PY
