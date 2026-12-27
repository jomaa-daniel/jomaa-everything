"""Start the selected reporting loop, or run local telemetry with optional Wi-Fi."""
import image_status as status
import json
import time


class NativeNetwork:
    def __init__(self, config):
        import network
        self.config = config
        self.wifi = network.WLAN(network.STA_IF)
        self.wifi.active(True)

    def connect(self):
        self.wifi.disconnect()
        self.wifi.connect(self.config["wifi_ssid"], self.config["wifi_password"])
        runtime = self.config["runtime"]
        start = time.ticks_ms()
        while not self.wifi.isconnected():
            if time.ticks_diff(time.ticks_ms(), start) >= runtime["joinTimeoutMilliseconds"]:
                raise OSError("Wi-Fi connection timed out")
            time.sleep_ms(runtime["joinPollMilliseconds"])


class LocalNetwork:
    def __init__(self, config):
        self.runtime = config["runtime"]
        if config["wifi_transport"] == "esp8285":
            from esp8285 import ESP8285
            self.wifi = ESP8285(config)
            self.connect = self.wifi.connect
        elif config["wifi_transport"] == "native":
            network = NativeNetwork(config)
            self.wifi = network.wifi
            self.connect = network.connect
        else:
            raise ValueError("unsupported Wi-Fi transport")
        self.ip = None
        self.due = time.ticks_ms()

    def sample(self):
        now = time.ticks_ms()
        if self.ip is not None and time.ticks_diff(now, self.due) >= 0:
            try:
                self.ip = self.wifi.ifconfig()[0] if self.wifi.isconnected() else None
            except Exception:
                self.ip = None
            self.due = time.ticks_add(now, status.settings["sampleMilliseconds"])
        status.tick(self.ip)
        if self.ip is not None:
            return
        try:
            self.connect()
            address = self.wifi.ifconfig()[0]
            if address != "0.0.0.0":
                self.ip = address
        except Exception:
            time.sleep(self.runtime["retrySeconds"])


def run():
    features = status.image["features"]
    if "health" in features:
        import health
        health.run(capture_enabled="i2c" in features, telemetry=status, apply_wifi=True)
        return
    if "wifi" in features:
        with open("device_config.json") as source:
            sample = LocalNetwork(json.load(source)).sample
    else:
        sample = status.tick
    while True:
        sample()
        time.sleep_ms(status.settings["idleMilliseconds"])


if __name__ == "__main__":
    run()
