#!/bin/sh
# Supply the workstation public key as MONITOR_PUBLIC_KEY when provisioning over the pinned SSH connection.
set -eu
account=killex-monitor-link
account_home=/var/lib/killex-monitor-link
case "${MONITOR_PUBLIC_KEY:-}" in
  'ssh-ed25519 '*) ;;
  *) echo 'A monitoring Ed25519 public key is required' >&2; exit 1;;
esac
key_body=$(printf '%s\n' "$MONITOR_PUBLIC_KEY" | awk 'NR==1 && $1=="ssh-ed25519" {print $2}')
case "$key_body" in ''|*[!A-Za-z0-9+/=]*) exit 1;; esac
if ! id "$account" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$account_home" --shell /usr/sbin/nologin "$account"
fi
test "$(getent passwd "$account" | cut -d: -f6,7)" = "$account_home:/usr/sbin/nologin"
install -d -m 700 -o root -g root "$account_home/.ssh"
tmpkey=$(mktemp "$account_home/.ssh/key.XXXXXX")
trap 'rm -f "$tmpkey"' EXIT
printf 'ssh-ed25519 %s\n' "$key_body" > "$tmpkey"
ssh-keygen -l -f "$tmpkey" >/dev/null
printf 'restrict,port-forwarding,command="/usr/bin/false",permitopen="127.0.0.1:9319",permitopen="127.0.0.1:13308",permitlisten="127.0.0.1:19398" ssh-ed25519 %s killex-monitor-link\n' "$key_body" > "$tmpkey"
# sshd opens authorized_keys as the account. Keep the directory and file root-owned and readable.
chmod 755 "$account_home/.ssh"
chmod 644 "$tmpkey"
target="$account_home/.ssh/authorized_keys"
if test -e "$target" && ! awk -v key="$key_body" 'NR==1 && $2=="ssh-ed25519" && $3==key && $4=="killex-monitor-link" {ok=1} END {exit !(ok && NR==1)}' "$target"; then
  echo 'The account already has a different key. Rotate it explicitly.' >&2; exit 1
fi
mv "$tmpkey" "$target"
chown root:root "$account_home"
chmod 755 "$account_home"
