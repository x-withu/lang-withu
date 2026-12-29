"""Check the Marketplace package before granting the publish job OIDC access."""

import json
import os
import re
import sys
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

# Globals

__all__ = ["check_release"]

_EXTENSION = "x-withu.lang-withu"
_VERSION = re.compile(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}")
_REQUIRED = {
    "extension/dist/extension.js",
    "extension/dist/notebook.js",
    "extension/dist/notebook.css",
    "extension/dist/api.js",
    "extension/dist/api.css",
    "extension/backend/translate.py",
    "extension/examples/paper/main.tex",
}


# Public functions


def check_release(root: Path, vsix: Path, tag: str | None) -> str:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((root / "package-lock.json").read_text(encoding="utf-8"))
    version = package["version"]
    if not _VERSION.fullmatch(version):
        raise ValueError("Expected a stable X.Y.Z version in package.json")
    if tag is not None and tag != f"v{version}":
        raise ValueError(f"Expected tag v{version}, got {tag}")
    if lock["version"] != version or lock["packages"][""]["version"] != version:
        raise ValueError("package-lock.json version does not match package.json")

    with ZipFile(vsix) as archive:
        manifest = json.loads(archive.read("extension/package.json"))
        xml = ElementTree.fromstring(archive.read("extension.vsixmanifest"))
        identity = xml.find("{*}Metadata/{*}Identity")
        if identity is None:
            raise ValueError("Missing VSIX identity")
        for source, metadata in [("package.json", package), ("extension/package.json", manifest)]:
            if f"{metadata['publisher']}.{metadata['name']}" != _EXTENSION or metadata["version"] != version:
                raise ValueError(f"Unexpected extension or version in {source}")
        if (f"{identity.get('Publisher')}.{identity.get('Id')}" != _EXTENSION
                or identity.get("Version") != version):
            raise ValueError("VSIX identity does not match the release")
        missing = _REQUIRED.difference(archive.namelist())
        if missing:
            raise ValueError(f"Missing VSIX files: {sorted(missing)}")
        for name in archive.namelist():
            filename = Path(name).name
            if filename == ".env" or filename.startswith(".env.") or filename.endswith("-poster.png"):
                raise ValueError(f"Unexpected local file in VSIX: {name}")
    return f"{_EXTENSION}@{version}"


if __name__ == "__main__":
    release_tag = os.environ["GITHUB_REF_NAME"] if os.environ.get("GITHUB_EVENT_NAME") == "push" else None
    print(check_release(Path.cwd(), Path(sys.argv[1]), release_tag))
