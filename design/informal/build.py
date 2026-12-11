"""Build the picker: smaller copies of the drawn pictures and one HTML page.

    python3 design/informal/build.py      # writes design/informal/dist/ (git-ignored)

Pictures are read from ~/Pictures/hubnerlab-gen/ (gen_images.py draws them),
names and numbers from the repository's own content.
"""
import base64
import json
import re
from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
GEN = Path.home() / "Pictures/hubnerlab-gen"
DIST = HERE / "dist"


def uri(svg):
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()


def main():
    (DIST / "img").mkdir(parents=True, exist_ok=True)
    for name in json.loads((HERE / "prompts.json").read_text()):
        im = Image.open(GEN / f"{name}.png").convert("RGB")
        im.thumbnail((1100, 800))
        im.save(DIST / "img" / f"{name}.jpg", quality=80, optimize=True)
    people = []
    for f in sorted((ROOT / "src/content/team").glob("*.md")):
        text = f.read_text()
        name = re.search(r'^name: *"?(.*?)"? *$', text, re.M).group(1)
        people.append({"name": name, "alumni": bool(re.search(r"alumni", text, re.I))})
    pubs = json.loads((ROOT / "src/data/publications.json").read_text())
    data = {
        "alumni": [p["name"] for p in people if p["alumni"]],
        "papers": len(pubs),
        "citations": f'{sum(p.get("citations", 0) for p in pubs):,}',
        "first": min(p["year"] for p in pubs),
        "last": max(p["year"] for p in pubs),
        # The logo has white lettering: the light theme takes a copy lettered in ink.
        "ibcc": uri((HERE / "ibcc-logo.svg").read_text()),
        "ibccInk": uri((HERE / "ibcc-logo.svg").read_text().replace('fill="white"', 'fill="#0B0F14"')),
    }
    page = (HERE / "picker.html").read_text()
    page = page.replace("/*DATA*/{}", json.dumps(data, ensure_ascii=False).replace("<", "\\u003c"))
    (DIST / "index.html").write_text(page)
    print(f"{DIST / 'index.html'}: {len(page)} bytes, {len(list((DIST / 'img').glob('*.jpg')))} pictures")


if __name__ == "__main__":
    main()
