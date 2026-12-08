#!/usr/bin/env bash
# Smoke test using an isolated loopback server with disposable files.
set -eu
src=${1:-"$(dirname "$0")/../../deployment/domain-entry"}
tmp=$(mktemp -d)
cleanup() {
    if test -s "$tmp/nginx.pid"; then nginx -p "$tmp" -c "$tmp/nginx.conf" -s quit 2>/dev/null || :; fi
    rm -rf -- "$tmp"
}
trap cleanup EXIT
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
mkdir -p "$tmp/www/api" "$tmp/www/ws" "$tmp/logs"
chmod 755 "$tmp"
for file in api/profile ws/arena-1 ws/joker ws/winter-bustle plain; do echo ok >"$tmp/www/$file"; done
# Use one slot in each fixture bucket so two ordinary requests exercise dry run.
sed -e 's@/var/log/nginx/heroether-ingress.log@ingress.log@' \
    -e 's/rate=[0-9]*r\/s;/rate=1r\/m;/' "$src/ingress-http.conf" >"$tmp/http.inc"
sed -E -e 's/ burst=[0-9]+ nodelay;/;/' -e 's@/var/log/nginx/access.log@game.log@' -e 's@/var/log/nginx/heroether-ingress.log@ingress.log@' "$src/ingress-location.conf" >"$tmp/location.inc"
cat >"$tmp/nginx.conf" <<EOF
worker_processes 1;
pid $tmp/nginx.pid;
error_log $tmp/error.log warn;
events { worker_connections 32; }
http {
    access_log $tmp/default.log;
    include $tmp/http.inc;
    server {
        listen 127.0.0.1:$port;
        root $tmp/www;
        location / { include $tmp/location.inc; }
    }
}
EOF
nginx -e stderr -p "$tmp" -c "$tmp/nginx.conf" -t
nginx -e stderr -p "$tmp" -c "$tmp/nginx.conf"
read_url() {
    actual=$(curl --noproxy '*' -sS --max-time 3 -o /dev/null -w '%{http_code}' "$@")
    test "$actual" = 200 || { echo "Unexpected status $actual" >&2; exit 1; }
}
base="http://127.0.0.1:$port"
read_url "$base/api/profile"
read_url -e "$base/?sign=test-only-referrer" "$base/api/profile?fixture=redacted"
read_url -H 'Upgrade: websocket' "$base/ws/arena-1"
read_url -H 'Upgrade: websocket' "$base/ws/joker"
read_url -H 'Upgrade: websocket' "$base/ws/winter-bustle"
read_url "$base/ws/arena-1"
read_url "$base/plain"
nginx -p "$tmp" -c "$tmp/nginx.conf" -s quit
for i in $(seq 1 30); do test -f "$tmp/nginx.pid" || break; sleep 0.1; done
test ! -f "$tmp/nginx.pid"
test "$(wc -l <"$tmp/game.log")" -eq 7
if grep -Eq "fixture=redacted|test-only-referrer" "$tmp/game.log" "$tmp/ingress.log"; then exit 1; fi
awk '
 NF!=5 || $1!~/^[0-9]+[.][0-9]+$/ || $4!=200 || $5!~/^[0-9]+[.][0-9]+$/ {bad++}
 {seen[$2,$3]++}
 END {exit !(NR==5 && !bad && seen["entry","PASSED"]==1 && seen["socket","PASSED"]==1 &&
             seen["entry","REJECTED_DRY_RUN"]==1 && seen["socket","REJECTED_DRY_RUN"]==2)}
' "$tmp/ingress.log"
echo 'PASS: seven normal responses, two independent dry-run buckets, scoped anonymous log, game access log excludes query and referrer'
