from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tarfile import TarInfo, open as open_tar

import pytest

from scripts import stage_hk_web as hk


def test_build_local_web(tmp_path, monkeypatch):
    # Fixture archives keep this test offline, including the integrity gate.
    for name, (filename, _, assets) in hk.PACKAGES.items():
        archive = tmp_path / filename
        with open_tar(archive, "w:gz") as tar:
            for path in ["LICENSE", *("dist/" + asset for asset in assets)]:
                entry = TarInfo("package/" + path)
                entry.size = 1
                tar.addfile(entry, BytesIO(b"x"))
        monkeypatch.setitem(hk.PACKAGES, name, (filename, sha256(archive.read_bytes()).hexdigest(), assets))

    web = tmp_path / "web"
    hk.stage(tmp_path, web)
    index = (web / "index.html").read_text()
    for url, asset in hk.URLS.items():
        assert url not in index
        assert "/static/vendor/" + asset in index
        assert (web / "vendor" / asset).read_bytes() == b"x"
    assert "https://unpkg.com" not in (web / "storm.html").read_text()
    assert (web / "vendor/leaflet/dist/images/marker-icon.png").is_file()
    assert all((web / "vendor" / name / "LICENSE").is_file() for name in hk.PACKAGES)
    assert "47.238.64.250" not in index + (web / "video-wall.js").read_text()
    assert "/static/map-desk.css?v=field-sync-1" in index
    assert "/static/app.js?v=workspace-sse-1" in index
    assert "./workspace-stream.js?v=workspace-sse-1" in (web / "app.js").read_text()
    assert (web / "workspace-stream.js").read_bytes() == (hk.WEB / "workspace-stream.js").read_bytes()
    for module in ("app.js", "tactical-map.js"):
        assert "./transfer-context.js?v=field-sync-1" in (web / module).read_text()
    assert (web / "transfer-context.js").read_bytes() == (hk.WEB / "transfer-context.js").read_bytes()

    with pytest.raises(FileExistsError):
        hk.stage(tmp_path, web)
    archive.write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="SHA-256"):
        hk.stage(tmp_path, tmp_path / "bad")
    assert not (tmp_path / "bad").exists()
