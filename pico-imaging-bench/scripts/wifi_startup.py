import json
import time

with open("wifi_config.json") as source:
    config = json.load(source)

try:
    if config["transport"] == "esp8285":
        from machine import UART
        uart = UART(0, 115200, timeout=0, rxbuf=4096)

        def command(value, timeout=5):
            while uart.any():
                uart.read()
            uart.write(value + "\r\n")
            response = b""
            start = time.ticks_ms()
            while time.ticks_diff(time.ticks_ms(), start) < timeout * 1000:
                part = uart.read()
                if part:
                    response += part
                    if b"\r\nOK\r\n" in response:
                        return response
                    if b"\r\nERROR\r\n" in response or b"\r\nFAIL\r\n" in response:
                        raise OSError("radio command failed")
                    if len(response) > 8192:
                        raise OSError("radio response too large")
                time.sleep_ms(10)
            raise OSError("radio command timed out")

        def quoted(value):
            if any(c in value for c in ("\r", "\n", "\x00")):
                raise ValueError("invalid Wi-Fi setting")
            return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'

        time.sleep_ms(1100)
        uart.write(b"+++")
        time.sleep_ms(1100)
        uart.write(b"\r\n")
        time.sleep_ms(100)
        command("AT")
        command("ATE0")
        command("AT+CIPMODE=0")
        try:
            command("AT+CIPCLOSE", 3)
        except OSError:
            pass
        command("AT+CWMODE_CUR=1")
        join = "AT+CWJAP_CUR=%s,%s" % (quoted(config["wifi_ssid"]), quoted(config["wifi_password"]))
        try:
            command(join, 30)
        except OSError:
            command("AT+RST")
            time.sleep(3)
            command("ATE0")
            command("AT+CWMODE_CUR=1")
            command(join, 30)
        response = command("AT+CIFSR").decode("utf-8", "replace")
        address = ""
        for line in response.splitlines():
            if "STAIP," in line:
                address = line.split("STAIP,", 1)[1].strip().strip('"')
    else:
        import network
        wifi = network.WLAN(network.STA_IF)
        wifi.active(True)
        wifi.connect(config["wifi_ssid"], config["wifi_password"])
        start = time.ticks_ms()
        while not wifi.isconnected() and time.ticks_diff(time.ticks_ms(), start) < 30000:
            time.sleep_ms(200)
        address = wifi.ifconfig()[0] if wifi.isconnected() else ""
    if not address or address == "0.0.0.0":
        raise OSError("Wi-Fi has no address")
    print("JOMAA_WIFI_READY:" + address)
except Exception:
    print("JOMAA_WIFI_FAILED")
