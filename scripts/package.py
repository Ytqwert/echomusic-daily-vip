# SPDX-License-Identifier: GPL-3.0-only
"""Create the installable and source archives using the standard library."""

import argparse
import hashlib
import json
import re
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ("manifest.json", "index.js", "style.css", "icon.svg")
PROJECT = (
    ".gitattributes",
    ".gitignore",
    ".github/workflows/check.yml",
    "CHANGELOG.md",
    "CONTRIBUTING.md",
    "LICENSE",
    "README.md",
    "package.json",
    "docs/INSTALL.md",
    "docs/comparison.md",
    "docs/images/extended.png",
    "docs/images/pending.png",
    "scripts/package.py",
    "tests/checkin.test.js",
    "tests/lifecycle.test.js",
)


def source_bytes(relative: str) -> bytes:
    path = ROOT / relative
    path.resolve(strict=True).relative_to(ROOT)
    raw = path.read_bytes()
    if path.suffix == ".png":
        if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError(f"Invalid screenshot: {relative}")
        return raw
    return raw.decode("utf-8-sig").replace("\r\n", "\n").encode("utf-8")


def archive(files: dict[str, bytes]) -> bytes:
    # Use stable ordering, timestamps and permissions across machines.
    buf = BytesIO()
    with ZipFile(buf, "w") as output:
        for name, data in sorted(files.items()):
            entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            output.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(buf, "r") as result:
        if result.testzip() is not None or set(result.namelist()) != set(files):
            raise ValueError("Archive content check failed")
        for name, data in files.items():
            if result.read(name) != data:
                raise ValueError(f"Archive mismatch: {name}")
    return buf.getvalue()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    out = parser.parse_args().out
    project = {name: source_bytes(name) for name in PROJECT}
    plugin = {name: source_bytes("plugin/" + name) for name in PLUGIN}
    manifest = json.loads(plugin["manifest.json"])
    version = manifest["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Invalid version")
    if json.loads(project["package.json"])["version"] != version:
        raise ValueError("Project and plugin versions must match")
    if manifest["id"] != "daily-vip-checkin" or manifest["main"] != "index.js":
        raise ValueError("Unexpected plugin identity or entry point")
    for field in ("main", "style", "icon"):
        if manifest[field] not in plugin:
            raise ValueError(f"Missing {field} in plugin archive")

    stem = f"EchoMusic-DailyVIP-{version}"
    for doc in ("README.md", "docs/INSTALL.md"):
        if (stem + ".zip").encode() not in project[doc]:
            raise ValueError(f"Update the version in {doc}")
    install = {**plugin, "LICENSE": project["LICENSE"], "README.md": project["docs/INSTALL.md"]}
    source = {**project, **{f"plugin/{name}": data for name, data in plugin.items()}}
    prefix = "echomusic-daily-vip/"
    releases = {
        stem + ".zip": archive(install),
        stem + "-source.zip": archive({prefix + name: data for name, data in source.items()}),
    }
    out.mkdir(parents=True, exist_ok=True)
    for name, data in releases.items():
        (out / name).write_bytes(data)
        print(f"{hashlib.sha256(data).hexdigest()}  {name}")


if __name__ == "__main__":
    main()
