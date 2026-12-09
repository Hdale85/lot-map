#!/usr/bin/env python3
"""Build an offline Codex marketplace archive from an explicit distribution list."""
import argparse
import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    version = json.loads((ROOT / "codex/.codex-plugin/plugin.json").read_text())["version"]
    prefix = "lot-map-codex-" + version
    args.out.mkdir(parents=True, exist_ok=True)
    destination = args.out / (prefix + ".tar.gz")
    # The marketplace is portable with relative paths. Include only runtime
    # files and redistributable docs; avoid copying a developer's checkout.
    members = [
        ".agents/plugins/marketplace.json", "codex/browser-server.mjs",
        "codex/.codex-plugin/plugin.json", "codex/mcp.json", "codex/server.mjs",
        "codex/skills/open-lot-map/SKILL.md", "codex/assets/panel.html",
        "codex/LICENSE", "codex/launch-ticket.mjs", "FONTS.md", "LICENSE", "docs/codex/guide.md",
        "docs/codex-integration.md", "docs/codex-demo.png",
        "codex/collector/hooks.json", "codex/collector/hook.mjs",
        "codex/collector/events.mjs", "codex/collector/store.mjs",
        "codex/collector/board.mjs", "codex/collector/run-hook.sh", "codex/run-node.sh",
    ]
    # Resolve all inputs before creating the output so missing source files do
    # not overwrite an existing package with a partial archive.
    contents = {name: (ROOT / name).read_bytes() for name in sorted(members)}
    with destination.open("wb") as output:
        with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as zipped:
            with tarfile.open(fileobj=zipped, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                for name, data in contents.items():
                    entry = tarfile.TarInfo(prefix + "/" + name)
                    entry.size = len(data)
                    entry.mode = 0o644
                    archive.addfile(entry, io.BytesIO(data))
    checksum = hashlib.sha256(destination.read_bytes()).hexdigest()
    destination.with_suffix(".gz.sha256").write_text(f"{checksum}  {destination.name}\n")
    print(f"{checksum}  {destination}")


if __name__ == "__main__":
    main()
