"""Build and check the Pico diagrams linked from the README."""
from hashlib import sha256
import json
from pathlib import Path

import images
import pinout

DIRECTORY = Path(__file__).with_suffix("")
PREVIEW = DIRECTORY / "images.html"


def documents():
    config = images.load_config()
    _, setup = images.helpers(config)
    runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
    selected = [feature["id"] for feature in config["features"]]
    sheets = {
        "hardware": pinout.render(),
        "all-features": pinout.render(config, runtime, selected, "esp8285"),
    }
    return sheets, pinout.render(config, runtime)


def preview_document(sheets, preview):
    """Bind the printable sheets and README images to their source diagrams."""
    digest = sha256()
    for name, source in sheets.items():
        digest.update(source.encode())
        for suffix in (".pdf", ".png"):
            digest.update((DIRECTORY / name).with_suffix(suffix).read_bytes())
    return preview + f"\n<!-- Print and preview SHA-256 {digest.hexdigest()} -->\n"


def refresh():
    from playwright.sync_api import sync_playwright

    sheets, preview = documents()
    DIRECTORY.mkdir(exist_ok=True)
    with sync_playwright() as api:
        browser = api.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": 1190, "height": 800}, device_scale_factor=2)
        for name, source in sheets.items():
            page.set_content(source)
            page.screenshot(path=DIRECTORY / f"{name}.png", full_page=True)
            page.pdf(path=DIRECTORY / f"{name}.pdf", prefer_css_page_size=True, print_background=True)
        browser.close()
    PREVIEW.write_text(preview_document(sheets, preview), encoding="utf-8")


if __name__ == "__main__":
    refresh()
