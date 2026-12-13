"""Compile a freestanding kernel and compare identical grids in the local Chrome preview."""
import base64
import os
from pathlib import Path
from subprocess import run
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent
with TemporaryDirectory() as scratch, sync_playwright() as playwright:
    path = Path(scratch) / "gradient.wasm"
    run([os.getenv("CXX", "clang++"), "--target=wasm32", "-O3", "-nostdlib", "-Wl,--no-entry",
         "-Wl,--export=gradient", "-Wl,--export-memory", "-Wl,--initial-memory=1048576",
         str(root / "gradient.cpp"), "-o", str(path)], check=True)
    browser = playwright.chromium.launch(channel="chrome")
    page = browser.new_page()
    page.goto(f"http://127.0.0.1:{int(sys.argv[1])}/terrain/config")
    print(browser.version, page.evaluate((root / "bench.js").read_text(),
          {"wasm": base64.b64encode(path.read_bytes()).decode(), "trials": 100}))
    browser.close()
