"""Stage only public site assets and the latest dashboard data."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def main():
    output = ROOT / "_site"
    # Only clean this known build directory, never source files.
    if output.exists():
        shutil.rmtree(output)
    output.mkdir()
    for name in ("index.html", "indexbg.html"):
        shutil.copy2(ROOT / name, output / name)
    shutil.copytree(ROOT / "assets", output / "assets")
    (output / "data").mkdir()
    shutil.copy2(ROOT / ".local/output/latest.json", output / "data/latest.json")
    (output / ".nojekyll").touch()
    print(f"Staged site in {output}")


if __name__ == "__main__":
    main()
