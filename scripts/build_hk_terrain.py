"""Prepare the Lands Department 5 m grid as optional local Web Mercator height tiles."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
from zipfile import ZipFile

import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_origin
from rasterio.warp import reproject, Resampling, transform_bounds

WORLD = 40075016.68557849
SOURCE = "https://www.landsd.gov.hk/landsd_psi_data/SMO/data/Whole_HK_DTM_5m.zip"


def build(archive, destination):
    if destination.exists():
        raise FileExistsError("Use an empty new destination, then switch directories")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        tmp = Path(tmp)
        with ZipFile(archive) as z:
            asc = z.extract("Whole_HK_DTM_5m.asc", tmp)
        with rasterio.open(asc) as source:
            if source.res != (5, 5) or source.width != 12751 or source.height != 9601:
                raise ValueError("Unexpected HK1980 grid")
            values = source.read(1, out_dtype="int16")
            bounds = transform_bounds("EPSG:2326", "EPSG:3857", *source.bounds)
            transform = source.transform
        tiles = tmp / "hk"
        index = {"sha256": hashlib.sha256(archive.read_bytes()).hexdigest(), "source": SOURCE,
                 "datum": "HKPD", "tiles": []}
        for z in range(8, 16):
            size = WORLD / 2**z
            left, bottom, right, top = bounds
            x0, x1 = [int((v + WORLD / 2) / size) for v in (left, right)]
            y0, y1 = [int((WORLD / 2 - v) / size) for v in (top, bottom)]
            for y in range(y0, y1 + 1):
                row = np.zeros((256, (x1 - x0 + 1) * 256), dtype=np.int16)
                reproject(values, row, src_transform=transform, src_crs="EPSG:2326", src_nodata=-9999,
                          dst_transform=from_origin(x0 * size - WORLD / 2, WORLD / 2 - y * size,
                                                    size / 256, size / 256),
                          dst_crs="EPSG:3857", dst_nodata=0, resampling=Resampling.bilinear)
                for x in range(x0, x1 + 1):
                    block = row[:, (x-x0)*256:(x-x0+1)*256]
                    if not block.any():
                        continue
                    # Zero in the published raster also covers areas outside the survey.
                    rgb = np.zeros((256, 256, 3), dtype=np.uint8)
                    rgb[:, :, 0] = 128 + (block >> 8)
                    rgb[:, :, 1] = block & 255
                    key = f"{z}/{x}/{y}"
                    path = tiles / (key + ".png")
                    path.parent.mkdir(parents=True, exist_ok=True)
                    Image.fromarray(rgb).save(path)
                    index["tiles"].append(key)
        (tiles / "index.json").write_text(json.dumps(index))
        tiles.rename(destination)
        print(len(index["tiles"]), "tiles", index["sha256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    build(args.archive, args.destination)
