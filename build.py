#!/usr/bin/env python3
# Copyright (C) 2026 ST Draft Rescue contributors
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the self-contained reader from an explicit list of public files."""

from base64 import b64encode
from html import escape
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
OUTPUT = "ST-Draft-Rescue.html"
WORKER = ("decode", "level", "sqlite", "blob-reader", "worker")
FILES = (
    ".gitignore", ".gitattributes", "README.md", "LICENSE", "NOTICE.md",
    "build.py", "copy-site-macos.command", "src/page.html", "src/screen.css",
    "src/app.js", *(f"src/{name}.js" for name in WORKER),
    "vendor/fzstd/index.js", "vendor/fzstd/LICENSE",
)


def text(name):
    return (ROOT / name).read_text(encoding="utf-8")


def source_archive():
    """Embed the exact source without local paths, user files or timestamps."""
    buf = BytesIO()
    with ZipFile(buf, "w", compression=ZIP_STORED) as archive:
        for name in FILES:
            info = ZipInfo("st-draft-rescue/" + name, (2026, 12, 17, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            archive.writestr(info, text(name).encode("utf-8"))
    return b64encode(buf.getvalue()).decode("ascii")


def build():
    worker = (
        "/* fzstd 0.1.1\n" + text("vendor/fzstd/LICENSE") + " */\n"
        "(function (exports) {\n" + text("vendor/fzstd/index.js") +
        "\n})(self.fzstd = {});\n" +
        ";\n".join(text(f"src/{module}.js") for module in WORKER)
    )
    app = text("src/app.js")
    if "</script" in (worker + app).lower():
        raise ValueError("Unexpected script end tag in JavaScript")
    substitutions = {
        "/*STYLE*/": text("src/screen.css"),
        "/*WORKER*/": worker,
        "/*APP*/": app,
        "{{SOURCE_ZIP}}": source_archive(),
        "{{AGPL}}": escape(text("LICENSE")),
        "{{MIT}}": escape(text("vendor/fzstd/LICENSE")),
    }
    page = text("src/page.html")
    for marker, value in substitutions.items():
        if page.count(marker) != 1:
            raise ValueError("Missing or duplicate template marker: " + marker)
        page = page.replace(marker, value)
    return page.encode("utf-8")


if __name__ == "__main__":
    result = build()
    (ROOT / OUTPUT).write_bytes(result)
    print(f"Built {OUTPUT} ({len(result):,} bytes, source included)")
