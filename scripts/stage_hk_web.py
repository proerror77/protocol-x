"""Build a self-contained HK web directory from the published npm archives."""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from shutil import copy2
from tarfile import open as open_tar
from tempfile import TemporaryDirectory

WEB = Path(__file__).resolve().parents[1] / "web"
# Only publish the requested runtime assets and their licenses, never entire packages.
PACKAGES = {
    "leaflet": (
        "leaflet-1.9.4.tgz", "84c65a256e50657896f54c33bd857b6849ebe94c817803be818bf32a3dde0b77",
        ("leaflet.css", "leaflet.js", "images/layers.png", "images/layers-2x.png",
         "images/marker-icon.png", "images/marker-icon-2x.png", "images/marker-shadow.png"),
    ),
    "hls": (
        "hls.js-1.5.17.tgz", "8f9e60001992f59dbfb1dbc397e145743c41bb6dde233ec8a7974013c8a031fe",
        ("hls.min.js",),
    ),
    "livekit": (
        "livekit-client-2.9.1.tgz", "52a64faa92bf4b40c0e4935242ab56a62bd55487e42a5b1239a9fa46cd84cdd0",
        ("livekit-client.umd.js",),
    ),
}
URLS = {
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css": "leaflet/dist/leaflet.css",
    "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js": "leaflet/dist/leaflet.js",
    "https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js": "hls/dist/hls.min.js",
    "https://cdn.jsdelivr.net/npm/livekit-client@2.9.1/dist/livekit-client.umd.min.js":
        "livekit/dist/livekit-client.umd.js",
}


def stage(archives: Path, destination: Path):
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        output = Path(temp) / "web"
        vendor = output / "vendor"
        for name, (filename, digest, assets) in PACKAGES.items():
            data = (archives / filename).read_bytes()
            if sha256(data).hexdigest() != digest:
                raise ValueError(f"SHA-256 mismatch: {filename}")
            with open_tar(fileobj=BytesIO(data), mode="r:gz") as package:
                for path in ["LICENSE", *("dist/" + asset for asset in assets)]:
                    target = vendor / name / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with package.extractfile("package/" + path) as source:
                        target.write_bytes(source.read())

        for path in WEB.iterdir():
            if path.suffix in {".js", ".css"}:
                copy2(path, output / path.name)
            elif path.suffix == ".html":
                html = path.read_text(encoding="utf-8")
                for url, local in URLS.items():
                    if path.name == "index.html" and url not in html:
                        raise ValueError(f"Update HK vendor pins for {local}")
                    html = html.replace(url, "/static/vendor/" + local)
                (output / path.name).write_text(html, encoding="utf-8")
        output.rename(destination)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, help="directory containing pinned npm pack archives")
    parser.add_argument("destination", type=Path, help="new release web/ directory")
    args = parser.parse_args()
    stage(args.archives, args.destination)
