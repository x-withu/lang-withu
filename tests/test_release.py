import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from scripts.check_release import check_release


class TestRelease(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.vsix = self.root / "lang-withu.vsix"

    def test_stable_tag_and_manual_build(self):
        self._package()
        self.assertEqual(check_release(self.root, self.vsix, "v1.2.3"), "x-withu.lang-withu@1.2.3")
        self.assertEqual(check_release(self.root, self.vsix, None), "x-withu.lang-withu@1.2.3")

    def test_wrong_or_unstable_tag(self):
        self._package()
        for tag in ("v1.2.2", "v1.2.3-beta.1", "1.2.3", "v1.2.03"):
            with self.subTest(tag=tag), self.assertRaisesRegex(ValueError, "Expected tag"):
                check_release(self.root, self.vsix, tag)

    def test_wrong_publisher(self):
        self._package(publisher="other")
        with self.assertRaisesRegex(ValueError, "extension or version"):
            check_release(self.root, self.vsix, "v1.2.3")

    def test_lock_file_mismatch(self):
        self._package(lock_version="1.2.2")
        with self.assertRaisesRegex(ValueError, "package-lock"):
            check_release(self.root, self.vsix, "v1.2.3")

    def test_mispackaged_vsix(self):
        self._package(xml_version="1.2.1")
        with self.assertRaisesRegex(ValueError, "VSIX identity"):
            check_release(self.root, self.vsix, "v1.2.3")

    def test_missing_backend(self):
        self._package(backend=False)
        with self.assertRaisesRegex(ValueError, "translate.py"):
            check_release(self.root, self.vsix, "v1.2.3")

    def test_local_files(self):
        for name in (".env", ".env.local", ".github/assets/lang-withu-poster.png"):
            with self.subTest(name=name):
                self._package()
                with ZipFile(self.vsix, "a") as archive:
                    archive.writestr(f"extension/{name}", "")
                with self.assertRaisesRegex(ValueError, "local file"):
                    check_release(self.root, self.vsix, "v1.2.3")

    def _package(self, publisher="x-withu", lock_version="1.2.3", xml_version="1.2.3", backend=True):
        package = {"name": "lang-withu", "version": "1.2.3", "publisher": publisher}
        lock = {"version": "1.2.3", "packages": {"": {"version": lock_version}}}
        (self.root / "package.json").write_text(json.dumps(package))
        (self.root / "package-lock.json").write_text(json.dumps(lock))
        with ZipFile(self.vsix, "w") as archive:
            archive.writestr("extension/package.json", json.dumps(package))
            archive.writestr("extension/examples/paper/main.tex", "\\documentclass{article}")
            archive.writestr("extension.vsixmanifest", (
                f'<PackageManifest><Metadata><Identity Publisher="{publisher}" '
                f'Id="lang-withu" Version="{xml_version}" /></Metadata></PackageManifest>'
            ))
            for name in ("extension.js", "notebook.js", "notebook.css", "api.js", "api.css"):
                archive.writestr(f"extension/dist/{name}", "")
            if backend:
                archive.writestr("extension/backend/translate.py", "")
