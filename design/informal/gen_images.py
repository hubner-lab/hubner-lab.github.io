"""Draft pictures for the picker, from Gemini's image models ("Nano Banana").

    python3 design/informal/gen_images.py NAME... [--pro] [--out DIR]

NAME is a key of prompts.json beside this file. Pictures go to
~/Pictures/hubnerlab-gen/ and are never written into the repository from here.
A prompt describes plants, landscapes or genomes, never a person, and holds no
personal data: it is sent to Google. The key is read as character-gen reads it
and is never printed.
"""
import argparse
import base64
import json
import os
import sys
from io import BytesIO
from pathlib import Path

import requests
from PIL import Image

MODELS = {False: "gemini-2.5-flash-image", True: "gemini-3-pro-image-preview"}
API = "https://generativelanguage.googleapis.com/v1beta/models"
KEY_FILE = Path.home() / ".config/sops-nix/secrets/gemini/api_key"


def api_key():
    key = os.environ.get("GEMINI_API_KEY") or (KEY_FILE.read_text() if KEY_FILE.exists() else "")
    if not key.strip():
        sys.exit("no Gemini key found")
    return key.strip()


def generate(model, prompt, aspect, key):
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"imageConfig": {"aspectRatio": aspect}},
    }
    r = requests.post(f"{API}/{model}:generateContent", headers={"x-goog-api-key": key}, json=body, timeout=180)
    if not r.ok:
        sys.exit(f"Gemini API error {r.status_code}: {r.text.replace(key, '<redacted>')[:600]}")
    data = r.json()
    for cand in data.get("candidates", []):
        for part in cand.get("content", {}).get("parts", []):
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                return base64.b64decode(inline["data"])
    sys.exit(f"no image returned by {model}: {json.dumps(data)[:600]}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="+")
    ap.add_argument("--pro", action="store_true")
    ap.add_argument("--out", type=Path, default=Path.home() / "Pictures/hubnerlab-gen")
    args = ap.parse_args()
    prompts = json.loads((Path(__file__).parent / "prompts.json").read_text())
    args.out.mkdir(parents=True, exist_ok=True)
    key = api_key()
    for name in args.names:
        spec = prompts[name]
        raw = generate(MODELS[args.pro], spec["prompt"], spec.get("aspect", "16:9"), key)
        dest = args.out / f"{name}{'-pro' if args.pro else ''}.png"
        n = 2
        while dest.exists():  # a picture already drawn is never overwritten
            dest = args.out / f"{name}{'-pro' if args.pro else ''}-{n}.png"
            n += 1
        Image.open(BytesIO(raw)).save(dest, format="PNG")
        print(dest)


if __name__ == "__main__":
    main()
