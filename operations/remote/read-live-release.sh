#!/bin/bash
# Read only the identity of a running release whose game entry is open.
set -euo pipefail
cd /srv/heroether-test/play/current
python3 - <<'PY'
import json, pathlib, re, subprocess, urllib.request

def process_root():
    pid = subprocess.check_output(['systemctl', 'show', 'heroether-play.service', '-p', 'MainPID', '--value'], text=True).strip()
    if not pid.isdecimal() or int(pid) < 1:
        raise SystemExit('Game service has no running process')
    return pid, pathlib.Path('/proc', pid, 'cwd').resolve(strict=True)

link = pathlib.Path('/srv/heroether-test/play/current')
root = pathlib.Path.cwd()
manifest = root / 'production-manifest.json'
def stamp():
    s = manifest.stat()
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns
initial = stamp()
process = process_root()
if process[1] != root or link.resolve(strict=True) != root:
    raise SystemExit('Release switch in progress')
with manifest.open(encoding='utf-8') as f:
    data = json.load(f)
status = 'http://127.0.0.1:3000/api/service-status'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
with opener.open(status, timeout=5) as response:
    if response.geturl() != status: raise SystemExit('Unexpected status endpoint')
    state = json.load(response)
if state.get('maintenance') is not False or state.get('draining') is not False:
    raise SystemExit('Game admission is closed or draining')
commit = data['sourceCommit']
current = dict(deployment=root.name, server=commit, client=data.get('staticSourceCommit', commit),
               packaging=data.get('packagingSourceCommit', commit))
if not all(re.fullmatch(r'[0-9a-f]{40}',current[k]) for k in ('server','client','packaging')):
    raise SystemExit('Incomplete source revisions')
if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}',current['deployment']):
    raise SystemExit('Unexpected deployment name')
if initial != stamp() or link.resolve(strict=True) != root or process_root() != process:
    raise SystemExit('Deployment changed during verification')
print(json.dumps(current))
PY
