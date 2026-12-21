"""Build and check the Pico diagrams linked from the README."""
from hashlib import sha256
import json
from pathlib import Path

import images
import pinout

DIRECTORY = Path(__file__).with_suffix("")
PREVIEW = DIRECTORY / "images.html"
READMES = (DIRECTORY.parent / "README.md", images.ROOT / "README.md")
PIN_START = "<!-- pico-pins -->"
PIN_END = "<!-- /pico-pins -->"


def pin_table(runtime, fan):
    def label(gpio):
        return f"**GP{gpio}** (pin {pinout.HEADER.index(gpio) + 1})"

    rows = ["| Bus | SDA · data | SCL · clock |", "| --- | --- | --- |"]
    for bus in runtime["buses"]:
        rows.append(f'| I²C{bus["id"]} | {label(bus["sda"])} | {label(bus["scl"])} |')
    signals = [f'PWM output to driver on {label(fan["gpio"])}']
    if fan["tachGpio"] is not None:
        signals.append(f'tach input on {label(fan["tachGpio"])}')
    return "\n".join([*rows, "", "Four-wire fan · " + ", ".join(signals) + "."])


def with_pin_table(markdown, table):
    before, body = markdown.split(PIN_START)
    _, after = body.split(PIN_END)
    return f"{before}{PIN_START}\n\n{table}\n\n{PIN_END}{after}"


def documents():
    config = images.load_config()
    _, setup = images.helpers(config)
    runtime = json.loads(setup.provisioner().STREAM_SETTINGS.read_text())
    selected = [feature["id"] for feature in config["features"] if feature["id"] != "i2c"]
    sheets = {
        "hardware": pinout.render(),
        "all-features": pinout.render(config, runtime, selected, "esp8285"),
    }
    return sheets, pinout.render(config, runtime), pin_table(runtime, config["fan"])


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

    sheets, preview, table = documents()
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
    for path in READMES:
        path.write_text(with_pin_table(path.read_text(encoding="utf-8"), table), encoding="utf-8")


if __name__ == "__main__":
    refresh()
