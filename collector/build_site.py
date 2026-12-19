"""Incrementally stage only public assets; --ui-only supports quick UI iteration."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat

ROOT = Path(__file__).resolve().parents[1]


def _tree_files(directory, suffix=None, root=None):
    if not directory.exists():
        return
    base = directory.resolve()
    if base != directory.absolute():
        raise ValueError("Public source directories must not be symlinks or junctions")
    if root is not None and not base.is_relative_to(root):
        raise ValueError("Public source directory points outside the repository")
    # Resolve each directory once, not every one of thousands of icon/history
    # files. This preserves junction/symlink safety without slow Windows opens.
    for parent, directories, files in os.walk(directory, followlinks=False):
        if not Path(parent).resolve().is_relative_to(base):
            directories.clear()
            continue
        for name in files:
            path = Path(parent) / name
            if suffix is None or suffix(path):
                yield path


def public_sources(root, ui_only=False):
    sources = {name: root / name for name in ("index.html", "indexbg.html")}
    for source in _tree_files(root / "assets", root=root):
        sources["assets/" + source.relative_to(root / "assets").as_posix()] = source
    if ui_only:
        return sources
    data = root / ".local/output"
    for name in ("latest.json", "latest.json.gz", "simulation-history.json", "status.json", "commerce.json", "commerce.json.gz"):
        if (data / name).exists():
            sources["data/" + name] = data / name
    assets = root / ".local/assets"
    if (assets / "catalog.json").exists():
        sources["data/catalog.json"] = assets / "catalog.json"
    for source in _tree_files(assets / "icons", lambda path: bool(re.fullmatch(r"[0-9a-f]{24}\.(jpg|jpeg|png|webp)", path.name)), root):
        sources["data/icons/" + source.name] = source
    for source in _tree_files(data / "history", lambda path: path.suffix == ".json" and path.stem.isdecimal(), root):
        sources["data/history/" + source.name] = source
    if "data/latest.json" not in sources:
        raise FileNotFoundError("Collect data first: python collector/collect.py")
    return sources


def stage_site(root=ROOT, ui_only=False):
    root = Path(root).resolve()
    output = root / "_site"
    # Check the resolved target before any cleanup. Symlinked build roots are
    # rejected rather than allowing a generated-file cleanup outside the repo.
    if output.resolve() != output or not output.is_relative_to(root):
        raise ValueError("Build directory must be the repository's own _site")
    output.mkdir(exist_ok=True)
    sources = public_sources(root, ui_only)
    copied = skipped = removed = 0
    checked_sources, checked_destinations = set(), set()
    for relative, source in sources.items():
        if source.parent not in checked_sources:
            if not source.parent.resolve().is_relative_to(root):
                raise ValueError("Public source points outside the repository")
            checked_sources.add(source.parent)
        source_stat = source.lstat()
        if stat.S_ISLNK(source_stat.st_mode):
            raise ValueError("Public source files must not be symlinks")
        target = output / relative
        if target.parent not in checked_destinations:
            if not target.parent.resolve().is_relative_to(output):
                raise ValueError("Build destination points outside _site")
            target.parent.mkdir(parents=True, exist_ok=True)
            checked_destinations.add(target.parent)
        try:
            target_stat = target.lstat()
        except FileNotFoundError:
            target_stat = None
        if target_stat and stat.S_ISLNK(target_stat.st_mode):
            target.unlink()
            target_stat = None
        if target_stat:
            if source_stat.st_size == target_stat.st_size and source_stat.st_mtime_ns == target_stat.st_mtime_ns:
                skipped += 1
                continue
            if source_stat.st_size == target_stat.st_size and source.read_bytes() == target.read_bytes():
                # Preserve source metadata so a subsequent build can skip reads.
                shutil.copystat(source, target)
                skipped += 1
                continue
        shutil.copy2(source, target)
        copied += 1
    expected = set(sources) | {".nojekyll"}
    for parent, directories, files in os.walk(output, topdown=False, followlinks=False):
        parent = Path(parent)
        if ui_only and parent != output and not parent.is_relative_to(output / "assets"):
            continue
        for name in files:
            path = parent / name
            if path.relative_to(output).as_posix() not in expected:
                path.unlink()
                removed += 1
        for name in directories:
            directory = parent / name
            if directory.is_symlink():
                directory.unlink()
                removed += 1
            elif not any(directory.iterdir()):
                directory.rmdir()
    if not (output / ".nojekyll").exists():
        (output / ".nojekyll").touch()
    # Keep staging metadata out of the published directory.
    local = root / ".local"
    if not local.resolve().is_relative_to(root):
        raise ValueError("Build metadata directory points outside the repository")
    local.mkdir(exist_ok=True)
    (local / "build-manifest.json").write_text(json.dumps({"files": sorted(sources), "uiOnly": ui_only}), encoding="utf-8")
    return {"copied": copied, "unchanged": skipped, "removed": removed, "uiOnly": ui_only}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ui-only", action="store_true", help="Refresh HTML/CSS/JS only; preserve already-staged market data")
    args = parser.parse_args()
    stats = stage_site(ui_only=args.ui_only)
    print(f"Staged {ROOT / '_site'}: {stats['copied']} copied, {stats['unchanged']} unchanged, {stats['removed']} obsolete files removed.")


if __name__ == "__main__":
    main()
