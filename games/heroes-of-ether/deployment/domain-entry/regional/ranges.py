#!/usr/bin/python3
"""Build a local nginx geo include from the ipverse CC0 allocation list. No user lookups."""
from ipaddress import ip_address, ip_network
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import urllib.request

source = "https://raw.githubusercontent.com/ipverse/country-ip-blocks/master/country/ru/"
target = Path("/etc/nginx/heroether-ru.ranges")


def prefixes(version):
    url = source + "ipv%d-aggregated.txt" % version
    with urllib.request.urlopen(url, timeout=15) as result:
        if result.geturl() != url:
            raise ValueError("unexpected source")
        data = result.read(2000001)
    if len(data) > 2000000 or b"Russia (RU)" not in data[:200]:
        raise ValueError("invalid input")
    nets = [ip_network(s.strip()) for s in data.decode().splitlines() if s.strip() and not s.startswith("#")]
    if not ((5000 if version == 4 else 500) <= len(nets) < 40000):
        raise ValueError("unexpected list length")
    end = -1
    for net in sorted(nets):
        if (net.version != version or net.prefixlen < (8 if version == 4 else 16)
                or not net.is_global or int(net.network_address) <= end):
            raise ValueError("invalid prefix")
        end = int(net.broadcast_address)
    if version == 4:
        if not 25000000 < sum(net.num_addresses for net in nets) < 70000000:
            raise ValueError("unexpected address coverage")
        for ip, expected in [("195.208.123.221", True), ("77.88.8.8", True),
                             ("170.168.91.254", False), ("8.8.8.8", False)]:
            if any(ip_address(ip) in net for net in nets) != expected:
                raise ValueError("unexpected region")
    return nets


def write(data):
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as out:
        out.write(data)
        os.fchmod(out.fileno(), 0o644)
    os.replace(out.name, target)


if __name__ == "__main__":
    v4, v6 = prefixes(4), prefixes(6)
    print("ipverse RU IPv4/IPv6", len(v4), len(v6))
    lines = ["# ipverse/country-ip-blocks, CC0"] + [str(net) + " ru;" for net in v4 + v6]
    data = ("\n".join(lines) + "\n").encode()
    if sys.argv[1:] == ["--test"]:
        sys.exit(0)
    old = target.read_bytes() if target.exists() else None
    if data == old:
        sys.exit(0)
    write(data)
    if old is not None:
        try:
            subprocess.run(["/usr/sbin/nginx", "-t"], check=True)
            subprocess.run(["/usr/bin/systemctl", "reload", "nginx"], check=True)
        except Exception:
            write(old)
            raise
