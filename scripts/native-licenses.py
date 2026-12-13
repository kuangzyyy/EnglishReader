"""Assemble upstream notices for the locked Windows runtime dependency graph."""

import os
import re
import subprocess
import tomllib
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[1]
REGISTRY = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry" / "src"
OUTPUT = PROJECT / "resources" / "runtime" / "licenses" / "RUST-DEPENDENCIES.txt"
NOTICE = re.compile(r"^(?:licen[sc]e|copying|notice)(?:[._-].*)?$", re.IGNORECASE)


def collect():
    tree = subprocess.check_output(
        [
            "cargo", "tree", "--manifest-path", PROJECT / "src-tauri/Cargo.toml",
            "--locked", "--target", "x86_64-pc-windows-msvc", "--prefix", "none",
            "--edges", "normal", "--format", "{p}",
        ],
        text=True,
        encoding="utf-8",
    )
    packages = set(re.findall(r"^([\w-]+) v([\w.+-]+)", tree, re.MULTILINE))
    packages = sorted((name, version) for name, version in packages if name != "englishreader")
    registries = sorted(REGISTRY.iterdir())
    with OUTPUT.open("w", encoding="utf-8") as out:
        for name, version in packages:
            folders = [entry / f"{name}-{version}" for entry in registries]
            folder = next(path for path in folders if (path / "Cargo.toml").is_file())
            info = tomllib.loads((folder / "Cargo.toml").read_text(encoding="utf-8"))["package"]
            upstream = f"https://crates.io/crates/{name}/{version}"
            print(f"\n{name} {version} · {info.get('license', 'See upstream')}\n{upstream}", file=out)
            notices = {
                p for p in folder.iterdir()
                if p.is_file() and NOTICE.fullmatch(p.name)
            }
            if "license-file" in info:
                notices.add(folder / info["license-file"])
            for notice in sorted(notices):
                print(f"\n--- {notice.name} ---\n{notice.read_text(encoding='utf-8', errors='replace')}", file=out)
    print(f"Collected notices and source URLs for {len(packages)} Windows Rust packages.")


if __name__ == "__main__":
    collect()
