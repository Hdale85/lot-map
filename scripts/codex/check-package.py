"""Verify the shipped archive works without the source tree or npm dependencies."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
VERSION = json.loads((ROOT / "codex/.codex-plugin/plugin.json").read_text())["version"]
NAME = "lot-map-codex-" + VERSION
ARCHIVE = ROOT / "dist" / (NAME + ".tar.gz")


def exchange(plugin, env, requests):
    lines = [json.dumps({"id": i, "jsonrpc": "2.0", **request}) for i, request in enumerate(requests)]
    output = subprocess.run(["node", "server.mjs"], cwd=plugin, env=env, input="\n".join(lines) + "\n",
                            text=True, capture_output=True, check=True)
    return [json.loads(line)["result"] for line in output.stdout.splitlines()]


with tempfile.TemporaryDirectory(prefix="lot-map-package-") as work:
    temp = Path(work)
    subprocess.run([sys.executable, str(ROOT / "scripts/codex/package.py"), "--out", str(temp)], check=True)
    assert (temp / ARCHIVE.name).read_bytes() == ARCHIVE.read_bytes(), "Archive rebuild differs"
    assert ARCHIVE.with_suffix(".gz.sha256").read_text().split()[0] == hashlib.sha256(ARCHIVE.read_bytes()).hexdigest()
    with tarfile.open(ARCHIVE) as archive:
        for entry in archive.getmembers():
            assert entry.isfile() and entry.name.startswith(NAME + "/") and ".." not in Path(entry.name).parts
            target = temp / entry.name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.extractfile(entry).read())
    plugin = temp / NAME / "codex"
    env = {**os.environ, "CODEX_HOME": str(temp / "profile"), "LOT_MAP_DATA_DIR": str(temp / "activity"),
           "PLUGIN_ROOT": str(plugin)}
    chat = "00000000-0000-4000-8000-000000000003"
    payload = {"hook_event_name": "UserPromptSubmit", "session_id": chat, "turn_id": "synthetic-turn"}
    subprocess.run(["/bin/sh", str(plugin / "collector/run-hook.sh")], env=env,
                   input=json.dumps(payload), text=True, check=True)
    def call(name, args):
        return {"method": "tools/call", "params": {"name": name, "arguments": args, "_meta": {"threadId": chat}}}
    previous_uris = ["ui://lot-map/panel.html", "ui://lot-map/panel-v2.html", "ui://lot-map/panel-v3.html"]
    result, *resources = exchange(plugin, env, [call("open_map", {})] + [
        {"method": "resources/read", "params": {"uri": uri}} for uri in previous_uris])
    assert "right panel" in result["content"][0]["text"], "Text-only launches need the native tab instructions"
    for uri, resource in zip(previous_uris, resources):
        assert resource["contents"][0]["uri"] == uri, "Existing chat cards must still load"
        assert "Copyright (c) 2026 Aleksei Volodin" in resource["contents"][0]["text"]
    key = result["_meta"]["binding"]
    board = exchange(plugin, env, [call("read_board", {"binding": key})])[0]["_meta"]["board"]
    assert board["counts"].get("you") == 1, "Packaged hook and panel store disagree"
    assert (plugin / "LICENSE").read_bytes() == (ROOT / "LICENSE").read_bytes()
print("Identical archive rebuild and clean extracted plugin passed")
