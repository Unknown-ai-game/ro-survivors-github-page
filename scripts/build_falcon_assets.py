"""Import the Hunter's falcon from an extracted RO client as an indexed character part.

python3 scripts/build-falcon-sprite.py --source /path/to/RAGNAROK_261002-assets
Build dependencies: Pillow and numpy. Runtime needs only the exported web assets.

The client draws the falcon from data/sprite/이팩트/매 (byte-identical to 몬스터/매):
actions 0-7 are the eight-direction landing sequence (frames 3-5 are perched),
actions 8-15 the eight-direction glide. The part keeps the client palette and
pixel indices, like the other character parts, so it renders through the same
loader as carts and headgear.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from ro_client_assets import Client, read_actions, read_sprite_indexed
from ro_asset_packing import save_png
from build_pyramid_assets import ASSETS, dump, source_metadata

SOURCE = "data/sprite/이팩트/매"
FOLDER = "parts/falcon"
NAME = "falcon"
PERCHED_FRAME = 4
# Where the perched falcon sits, relative to the head's own origin, per RO direction
# (0 = facing the camera, then clockwise: SW, W, NW, N, NE, E, SE). The values place the
# bird on the Hunter's left shoulder; the head anchors make it follow the head while the
# body walks, attacks or sits.
SHOULDER = ((17, -60), (14, -60), (10, -61), (-12, -60), (-17, -60), (-14, -61), (-10, -61), (14, -61))
# Head anchors of the idle pose (identical for every hair style); the part anchor
# cancels them so the falcon is placed relative to where the head is drawn.
HEAD_ANCHOR = {"m": ((1, -56), (-4, -57), (-6, -57), (10, -74), (11, -73), (-9, -74), (7, -56), (6, -57))}


def build(client, target):
    frames_ix, palette = read_sprite_indexed(client.read(SOURCE + ".spr"))
    actions, _ = read_actions(client.read(SOURCE + ".act"))
    if len(actions) != 16:
        raise ValueError(f"Expected 16 falcon actions, found {len(actions)}")
    cells, lookup = [], {}

    def cell(layer):
        if layer["index"] < 0 or layer["kind"]:
            raise ValueError("Unexpected falcon ACT layer")
        if (layer["sx"], layer["sy"], layer["angle"]) != (1.0, 1.0, 0) or layer["color"] != (255, 255, 255, 255):
            raise ValueError("Falcon ACT layer uses transforms this importer does not reproduce")
        key = (layer["index"], bool(layer["mirror"]), layer["x"], layer["y"])
        if key not in lookup:
            pixels = frames_ix[layer["index"]]
            if layer["mirror"]:
                pixels = pixels[:, ::-1]
            h, w = pixels.shape
            # ox/oy: the ACT origin inside the image, including the layer offset.
            lookup[key] = len(cells)
            cells.append((np.ascontiguousarray(pixels), w//2 - layer["x"], h//2 - layer["y"]))
        return lookup[key]

    def only(frame):
        layers = [layer for layer in frame[0] if layer["index"] >= 0]
        if len(layers) != 1:
            raise ValueError("Expected one falcon layer per frame")
        return cell(layers[0])

    land = [[only(frame) for frame in actions[d]["frames"]] for d in range(8)]
    glide = [[only(frame) for frame in actions[8 + d]["frames"]] for d in range(8)]
    # Shelf-pack the indexed cells with one pixel of padding.
    width = 512
    x = y = row = 0
    places = []
    for pixels, _, _ in cells:
        h, w = pixels.shape
        if x + w > width:
            x, y, row = 0, y + row + 1, 0
        places.append((x, y))
        x, row = x + w + 1, max(row, h)
    height = y + row
    indices = np.zeros((height, width, 4), dtype=np.uint8)
    frames = []
    for (pixels, ox, oy), (px, py) in zip(cells, places):
        h, w = pixels.shape
        view = indices[py:py + h, px:px + w]
        view[..., 0] = pixels
        view[..., 3] = np.where(pixels > 0, 255, 0)
        frames.append([px, py, w, h, int(ox), int(oy)])
    colours = palette.copy()
    colours[:, 3] = 255
    colours[0, 3] = 0
    target.mkdir(parents=True, exist_ok=True)
    meta = source_metadata(SOURCE + ".spr / .act")
    save_png(Image.fromarray(indices, "RGBA"), target / f"{NAME}.png", meta)
    save_png(Image.fromarray(colours.reshape(1, 256, 4), "RGBA"), target / f"{NAME}.pal.png", meta)
    head = HEAD_ANCHOR["m"]
    perched = [[[land[d][PERCHED_FRAME], head[d][0] - SHOULDER[d][0], head[d][1] - SHOULDER[d][1]]] for d in range(8)]
    exported = {
        # Character-part actions: one perched frame per direction, anchored like a head.
        "idle": {"delay": actions[0]["delay"], "dirs": perched},
        # Free-flying actions for skill effects; anchors are unused there.
        "land": {"delay": actions[0]["delay"], "dirs": [[[f, 0, 0] for f in seq] for seq in land]},
        "glide": {"delay": actions[8]["delay"], "dirs": [[[f, 0, 0] for f in seq] for seq in glide]},
    }
    dump(target / f"{NAME}.json", {"image": f"{NAME}.png", "palette": f"{NAME}.pal.png", "palettes": 1,
                                   "frames": frames, "actions": exported})
    return {"source": SOURCE, "sourceFrames": len(frames_ix), "sourceActions": len(actions),
            "exportedFrames": len(frames), "atlasSize": [width, height], "perchedFrame": PERCHED_FRAME}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    args = parser.parse_args()
    client = Client(args.source.resolve())
    target = ASSETS / FOLDER
    report = build(client, target)
    manifest_path = ASSETS / "manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["characters"]["falcon"] = f"{FOLDER}/{NAME}.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    outputs = []
    for path in sorted(target.iterdir()):
        if path.is_file() and path.name != "import-provenance.json":
            data = path.read_bytes()
            outputs.append({"file": path.relative_to(ASSETS).as_posix(), "bytes": len(data),
                            "sha256": hashlib.sha256(data).hexdigest()})
    dump(target / "import-provenance.json", {
        "installer": "RAGNAROK_261002.exe",
        "installerSHA256": "3d4202eb52b885b94b4e84b40ae5669b97d0c3649a8302f2246d0d1af0e1dc71",
        "falcon": report, "sources": list(client.used.values()), "outputs": outputs,
        "notes": "Native SPR palette and pixel indices with ACT offsets and timing. The perched pose is the "
                 "client's landed frame; only its shoulder placement is chosen here. No generated artwork or recoloring."})
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
