"""Render the Pico W-2023 header and the pin assignments of a Pico image."""
from html import escape
from itertools import combinations
import json
from pathlib import Path
from string import Template

# Header order runs down the left edge and up the right edge.
HEADER = (
    0, 1, "GND", 2, 3, 4, 5, "GND", 6, 7, 8, 9, "GND", 10, 11, 12, 13, "GND", 14, 15,
    16, 17, "GND", 18, 19, 20, 21, "GND", 22, "RUN", 26, 27, "AGND", 28, "ADC_VREF",
    "3V3", "3V3_EN", "GND", "VSYS", "VBUS",
)
FIXED = {
    "GND": "Ground · common return", "AGND": "Analog ground", "ADC_VREF": "Analog reference voltage",
    "RUN": "Pull low to reset", "3V3": "3.3 V supply output", "3V3_EN": "Pull low to disable 3.3 V",
    "VSYS": "Board supply input", "VBUS": "USB power · nominal 5 V",
}
# Copper traces on the W-2023 link the RP2040 to the onboard ESP8285.
RADIO = {"tx": (0, "To Wi-Fi chip"), "rx": (1, "From Wi-Fi chip")}
PINOUT_FILE = "pinout.html"


def capabilities(gpio):
    """RP2040 datasheet, table 2, GPIO bank 0 alternate functions."""
    i2c = f"I²C{gpio // 2 % 2} {('SDA', 'SCL')[gpio % 2]}"
    uart = f"UART{(gpio + 4) // 8 % 2} {('TX', 'RX', 'CTS', 'RTS')[gpio % 4]}"
    spi = f"SPI{gpio // 8 % 2} {('RX', 'CS', 'SCK', 'TX')[gpio % 4]}"
    pwm = f"PWM{gpio // 2 % 8}{'AB'[gpio % 2]}"
    return " · ".join([i2c, uart, spi, pwm] + ([f"ADC{gpio - 26}"] if gpio >= 26 else []))


def assignments(selected, transport, runtime, config):
    uses = {}
    fan = config["fan"]

    def assign(gpio, text, kind):
        if gpio in uses:
            text = "Conflict · " + uses[gpio][0] + " + " + text
            kind = "warning"
        uses[gpio] = text, kind

    if transport == "esp8285":
        uart = runtime["espUart"] if "wifi" in selected else None
        for key, (pin, direction) in RADIO.items():
            if uart and uart[key] == pin:
                assign(pin, f'{direction} · UART{uart["id"]} {key.upper()}', "radio")
            else:
                assign(pin, direction + " · keep clear", "radio")
                if uart:
                    assign(uart[key], "Radio wiring mismatch · " + key.upper(), "warning")
    if "i2c" in selected or "mcp9808" in selected:
        for bus in runtime["buses"]:
            assign(bus["sda"], f'I²C{bus["id"]} · sensor data (SDA)', "bus")
            assign(bus["scl"], f'I²C{bus["id"]} · sensor clock (SCL)', "bus")
    if "fan" in selected:
        assign(fan["gpio"], "Fan speed · PWM to driver", "fan")
        if fan["tachGpio"] is not None:
            assign(fan["tachGpio"], "Fan tach · 3.3 V input", "fan")
    if "encoder" in selected:
        for signal, gpio in config["encoder"].items():
            assign(gpio, "Rotary encoder · " + signal.upper(), "encoder")
    if "ws2815" in selected:
        assign(config["strip"]["gpio"], "WS2815 · DIN via level shifter", "encoder")
    if "button" in selected:
        assign(config["button"]["gpio"], "Momentary button · active-low input", "gpio")
    return uses


def diagram(selected, transport, runtime, config):
    hardware = selected is None
    uses = {} if hardware else assignments(selected, transport, runtime, config)
    board = "RP2040 Pico W-2023" if transport == "esp8285" else "Pico W · native Wi-Fi"

    def edge(number, right):
        gpio = HEADER[number - 1]
        if isinstance(gpio, int):
            label = f"GP{gpio}"
            if hardware:
                text, kind = capabilities(gpio), "gpio"
                for pin, direction in RADIO.values():
                    if pin == gpio:
                        text, kind = direction + " · keep clear", "radio"
            else:
                text, kind = uses.get(gpio, ("Unassigned", "free"))
        else:
            label, text = gpio, FIXED[gpio]
            kind = "ground" if gpio.endswith("GND") else "power"
        cells = [f'<td class="{kind}">{escape(text)}</td>', f'<th scope="row">{label}</th>',
                 f'<td class="number">{number}</td>']
        return "".join(reversed(cells) if right else cells)

    rows = "".join(f'<tr>{edge(n, False)}<td class="board"></td>{edge(len(HEADER) + 1 - n, True)}</tr>'
                   for n in range(1, len(HEADER) // 2 + 1))
    if hardware:
        caption = "GP pins support digital input or output. Each row shows other possible functions. Choose one at a time."
        notes = ["I²C uses SDA for data and SCL for clock. Choose pins on the same bus. They can be nonadjacent.",
                 "UART sends on TX and receives on RX. CTS and RTS provide optional flow control.",
                 "SPI uses RX, TX, clock (SCK) and chip select (CS). PWM controls pulse width. ADC reads an analog voltage."]
    else:
        caption = " · ".join(f["label"] for f in config["features"] if f["id"] in selected)
        notes = ["Unassigned means the image does not use that pin. Check any external wiring before connecting a device."]
        for gpio, (text, _) in uses.items():
            if gpio not in HEADER:
                notes.insert(0, f"Warning · {text} uses GP{gpio}, which has no header pin.")
        if "i2c" in selected:
            notes.append(f'Sensors on each I²C bus share data and clock at {runtime["frequencyHz"]:,} Hz. Use distinct addresses.')
        if "fan" in selected:
            notes.append(f'Fan PWM requests {config["fan"]["frequencyHz"]:,} Hz. Use a driver, a separate fan supply and common ground.')
        if "encoder" in selected:
            notes.append("Connect rotary encoder + to 3V3 and GND to Pico ground.")
        if "ws2815" in selected:
            notes.append(f'Power the WS2815 from a separate {config["strip"]["supplyVolts"]} V supply. Share ground with the Pico.')
        if "button" in selected:
            notes.append("Connect the normally open button between its GPIO and Pico GND. The Pico enables an internal pull-up.")
        if "temperature" in selected:
            notes.append("Temperature uses the internal sensor and needs no header pins.")
        if "health" in selected:
            notes.append("Health reporting uses the Wi-Fi connection and needs no additional pins.")
        if "wifi" not in selected:
            notes.append("No Wi-Fi selected. The board type follows the imaging default. Check the hardware before wiring.")
    if transport == "esp8285":
        tx, rx = (HEADER.index(pin) + 1 for pin, _ in RADIO.values())
        notes.insert(0, f"Leave pins {tx} and {rx} open. They connect directly to the Wi-Fi chip even when Wi-Fi is idle.")
    return dict(board=board, caption=escape(caption), rows=rows,
                notes="".join(f"<li>{escape(note)}</li>" for note in notes))


def render(config=None, runtime=None, selected=None, transport=None):
    hardware = config is None
    controls = script = ""
    if hardware:
        view = diagram(None, "esp8285", None, None)
    elif selected is not None:
        view = diagram(selected, transport or config["defaultWifiTransport"], runtime, config)
    else:
        features = config["features"]
        ids = [f["id"] for f in features]
        default = config["defaultWifiTransport"]
        other = "native" if default == "esp8285" else "esp8285"
        options, views = [], []
        for size in range(len(ids), 0, -1):
            for choice in combinations(ids, size):
                if any(not set(f["requires"]).issubset(choice) for f in features if f["id"] in choice):
                    continue
                if any(set(f["requiresAny"]).isdisjoint(choice)
                       for f in features if f["id"] in choice and f.get("requiresAny")):
                    continue
                radios = (default, other) if "wifi" in choice else (default,)
                for radio in radios:
                    view = diagram(choice, radio, runtime, config)
                    options.append(f'<option>{view["board"]} / {view["caption"]}</option>')
                    views.append(view)
        view = views[0]
        controls = ('<form><label for="choice">Preview an image</label><select id="choice">' +
                    "".join(options) + '</select></form>')
        data = json.dumps(views).replace("<", r"\u003c")
        script = f'<script>const views = {data};</script>' + """
<script>
const picker = document.querySelector("select");
function refresh() {
  const view = views[picker.selectedIndex];
  document.getElementById("board").textContent = view.board;
  document.title = view.board + " | Image pinout";
  document.querySelector("tbody").innerHTML = view.rows;
  document.getElementById("caption").innerHTML = view.caption;
  document.getElementById("notes").innerHTML = view.notes;
}
picker.addEventListener("change", refresh);
refresh();
</script>"""
    return Template(Path(__file__).with_suffix(".html").read_text(encoding="utf-8")).substitute(
        title="Hardware pinout" if hardware else "Image pinout", controls=controls, script=script,
        wiring="" if hardware else "hidden", tx=RADIO["tx"][0], rx=RADIO["rx"][0],
        column="Pin capabilities" if hardware else "Image assignment", **view)
