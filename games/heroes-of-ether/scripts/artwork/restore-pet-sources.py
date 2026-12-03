"""Verify the 2026-11-24 pet artwork and optionally restore the approved PNGs."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile


def digest(stream):
    result = hashlib.sha256()
    for part in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(part)
    return result.hexdigest()


def restore(archive, destination=None):
    game = Path(__file__).resolve().parents[2]
    registry = json.loads((game / "docs/artwork/development-materials.json").read_text("utf-8"))
    record = next(item for item in registry if item["id"] == "pet-art-20261124")
    with archive.open("rb") as stream:
        if digest(stream) != record["sha256"]:
            raise ValueError("Archive does not match the approved SHA-256")
    rows = json.loads((game / record["memberManifest"]).read_text("utf-8"))
    expected = {row["file"]: row for row in rows}
    if len(rows) != len(expected) or len(rows) != record["members"]:
        raise ValueError("Incorrect source manifest")
    if destination:
        destination = destination.resolve()
    with tarfile.open(archive, "r:gz") as bundle:
        seen = set()
        for member in bundle:
            if member.isdir() and member.name == "sources":
                continue
            name = PurePosixPath(member.name)
            if not member.isfile() or name.parent != PurePosixPath("sources") or name.suffix != ".png":
                raise ValueError(f"Unexpected archive member {member.name}")
            row = expected.get(member.name)
            if not row or member.name in seen or member.size != row["bytes"]:
                raise ValueError(f"Unexpected, duplicate or incomplete artwork {member.name}")
            with bundle.extractfile(member) as source:
                if digest(source) != row["sha256"]:
                    raise ValueError(f"Incorrect source bytes {member.name}")
            if destination:
                target = destination / member.name
                if target.resolve().parent != destination / "sources":
                    raise ValueError(f"Unexpected target {target}")
                if target.exists():
                    with target.open("rb") as existing:
                        if digest(existing) != row["sha256"]:
                            raise ValueError(f"Existing artwork differs {target}")
            seen.add(member.name)
        if seen != set(expected):
            raise ValueError("The archive is missing artwork")
        if destination:
            (destination / "sources").mkdir(parents=True, exist_ok=True)
            for name in sorted(seen):
                target = destination / name
                if not target.exists():
                    with bundle.extractfile(name) as source, target.open("xb") as output:
                        while data := source.read(1024 * 1024):
                            output.write(data)
    print(f"Verified {len(expected)} PNG originals, {sum(row['bytes'] for row in rows)} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--extract-to", type=Path, help="restore the sources directory beneath this location")
    arguments = parser.parse_args()
    restore(arguments.archive, arguments.extract_to)
