"""MicroPython Pico Wi-Fi health reporter. Requires verified TLS support."""
import binascii
import gc
import json
import os
import socket
import ssl
import time

FIRMWARE = "jomaa-pico-health/1.11.0"
STREAM_SETTINGS_FILE = "stream.json"
MIN_HEALTH_INTERVAL_SECONDS = 15
MAX_HEALTH_INTERVAL_SECONDS = 3600


def _read_exact(stream, count):
    data = b""
    while len(data) < count:
        part = stream.read(count - len(data))
        if not part:
            raise OSError("incomplete HTTP response")
        data += part
    return data


class HTTPSClient:
    """Verified TLS connection shared by length-framed health and capture requests."""
    def __init__(self, config, tls, radio=None):
        self.config = config
        self.tls = tls
        self.radio = radio
        self.raw = None
        self.stream = None

    def _connect(self):
        host, port = self.config["hub_host"], self.config["hub_port"]
        self.raw = self.radio.open_tcp(host, port) if self.radio else socket.socket()
        if self.radio is None:
            self.raw.settimeout(self.config["runtime"]["socketTimeoutSeconds"])
            self.raw.connect(socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1])
        self.stream = self.tls.wrap_socket(self.raw, server_hostname=host)

    def post(self, payload, action):
        try:
            if self.stream is None:
                self._connect()
            if self.radio is not None:
                self.raw.start_request()
            encoded = json.dumps(payload).encode()
            host, port = self.config["hub_host"], self.config["hub_port"]
            authority = host if port == 443 else "%s:%d" % (host, port)
            headers = ("POST /api/devices/%s/%s HTTP/1.1\r\n"
                       "Host: %s\r\nAuthorization: Bearer %s\r\nUser-Agent: %s\r\n"
                       "Content-Type: application/json\r\nContent-Length: %d\r\n"
                       "Connection: keep-alive\r\n\r\n") % (
                           self.config["id"], action, authority, self.config["token"], FIRMWARE, len(encoded))
            data = headers.encode() + encoded
            offset = 0
            while offset < len(data):
                written = self.stream.write(data[offset:])
                if not written:
                    raise OSError("incomplete HTTP write")
                offset += written
            status, response_headers, response = self._response()
            if status not in (200, 201):
                raise OSError("hub rejected report (%d)" % status)
            result = json.loads(response)
            if result.get("ok") is not True:
                raise OSError("hub did not acknowledge report")
            if response_headers.get("connection", "").lower() == "close":
                self.close()
            return result
        except Exception:
            self.close()
            raise

    def _response(self):
        stream = self.stream
        limits = self.config["runtime"]
        maximum = limits["maxResponseBytes"]
        line = stream.readline()
        if not line or len(line) > limits["maxStatusLineBytes"]:
            raise OSError("invalid HTTP status")
        status = int(line.split()[1])
        headers = {}
        total = len(line)
        while True:
            line = stream.readline()
            total += len(line)
            if not line or total > maximum:
                raise OSError("invalid HTTP headers")
            if line == b"\r\n":
                break
            key, value = line.decode().split(":", 1)
            headers[key.lower()] = value.strip()
        if headers.get("transfer-encoding", "").lower() == "chunked":
            response = b""
            while True:
                line = stream.readline()
                if not line or len(line) > limits["maxStatusLineBytes"]:
                    raise OSError("invalid HTTP chunk")
                size = int(line.split(b";", 1)[0], 16)
                if not size:
                    while True:
                        line = stream.readline()
                        total += len(line)
                        if not line or total > maximum:
                            raise OSError("invalid HTTP trailers")
                        if line == b"\r\n":
                            break
                    break
                if size < 0 or len(response) + size > maximum:
                    raise OSError("HTTP response too large")
                response += _read_exact(stream, size)
                if _read_exact(stream, 2) != b"\r\n":
                    raise OSError("invalid HTTP chunk")
        elif "content-length" in headers:
            size = int(headers["content-length"])
            if size < 0 or size > maximum:
                raise OSError("HTTP response too large")
            response = _read_exact(stream, size)
        else:
            raise OSError("HTTP response requires length framing")
        return status, headers, response

    def close(self):
        raw, stream = self.raw, self.stream
        self.raw = None
        self.stream = None
        try:
            if stream is not None:
                stream.close()
        finally:
            if raw is not None:
                raw.close()


def post_json(config, tls, payload, action, radio=None):
    client = HTTPSClient(config, tls, radio)
    try:
        return client.post(payload, action)
    finally:
        client.close()


def post_health(config, tls, payload, radio=None):
    return post_json(config, tls, payload, "health", radio)


def tls_context(config):
    # Missing CERT_REQUIRED / load_verify_locations is a hard failure.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.verify_mode = ssl.CERT_REQUIRED
    with open(config["ca_file"], "rb") as source:
        ctx.load_verify_locations(cadata=source.read())
    return ctx


def run(capture_enabled=True, telemetry=None, apply_wifi=False):
    with open("device_config.json") as source:
        config = json.load(source)
    with open(STREAM_SETTINGS_FILE) as source:
        config["runtime"] = json.load(source)
    tls = tls_context(config)
    if capture_enabled:
        from stream import I2CCapture
        capture = I2CCapture(config["runtime"], sensor=telemetry.sensor if telemetry is not None else None)
    else:
        capture = None
    try:
        if capture is not None:
            capture.start()
        report_loop(config, tls, capture, telemetry, apply_wifi)
    finally:
        if capture is not None:
            capture.stop()


def report_loop(config, tls, capture, telemetry=None, apply_wifi=False):
    radio = None
    transport = config["wifi_transport"]
    if transport == "esp8285":
        from esp8285 import ESP8285
        radio = ESP8285(config)
        wlan = radio
    elif transport == "native":
        import network
        wlan = network.WLAN(network.STA_IF)
        wlan.active(True)
    else:
        raise ValueError("unsupported Wi-Fi transport")
    client = HTTPSClient(config, tls, radio)
    try:
        send_loop(config, capture, radio, wlan, client, telemetry, apply_wifi)
    finally:
        client.close()


class Connection:
    """Keep the radio association independent of the TLS request lifetime."""
    def __init__(self, config, radio, wlan, apply_wifi):
        self.config = config
        self.radio = radio
        self.wlan = wlan
        self.apply_wifi = apply_wifi
        self.ip = None
        self.connected = False
        self.synchronized = False

    def _join(self):
        if self.radio:
            self.radio.connect()
            return
        self.wlan.disconnect()
        self.wlan.connect(self.config["wifi_ssid"], self.config["wifi_password"])
        start = time.ticks_ms()
        runtime = self.config["runtime"]
        while not self.wlan.isconnected():
            if time.ticks_diff(time.ticks_ms(), start) > runtime["joinTimeoutMilliseconds"]:
                raise OSError("Wi-Fi connection timed out")
            time.sleep_ms(runtime["joinPollMilliseconds"])

    def ready(self):
        if not self.connected:
            if self.apply_wifi or not self.wlan.isconnected():
                self._join()
            self.ip = self.wlan.ifconfig()[0]
            self.connected = True
        if self.synchronized:
            return
        if self.radio:
            self.radio.sync_clock()
        else:
            import ntptime
            ntptime.host = self.config.get("ntp_host", "pool.ntp.org")
            ntptime.settime()
        self.synchronized = True


class Heartbeat:
    """Retain the exact sequence and payload through retries until acknowledged."""
    def __init__(self, boot_id, runtime):
        self.boot_id = boot_id
        self.low_heap = runtime["lowHeapBytes"]
        self.sequence = 0
        self.uptime_ms = 0
        self.pending = None
        self.last_tick = self.due = time.ticks_ms()

    def tick(self):
        now = time.ticks_ms()
        self.uptime_ms += time.ticks_diff(now, self.last_tick)
        self.last_tick = now

    def _snapshot(self, connection, capture):
        self.tick()
        gc.collect()
        heap = gc.mem_free()
        report = {"bootId": self.boot_id, "sequence": self.sequence, "firmware": FIRMWARE,
                  "uptimeSeconds": self.uptime_ms // 1000, "freeHeapBytes": heap, "ip": connection.ip}
        if heap < self.low_heap:
            report["message"] = "Low free heap"
        elif capture is not None and capture.stopped:
            report["message"] = "I2C capture stopped"
        report["status"] = "degraded" if "message" in report else "healthy"
        try:
            report["rssi"] = connection.wlan.status("rssi")
        except (OSError, ValueError, AttributeError):
            pass
        return report

    def send(self, client, connection, capture):
        if self.pending is None:
            if time.ticks_diff(time.ticks_ms(), self.due) < 0:
                return False
            self.pending = self._snapshot(connection, capture)
        receipt = client.post(self.pending, "health")
        interval = max(MIN_HEALTH_INTERVAL_SECONDS,
                       min(MAX_HEALTH_INTERVAL_SECONDS, int(receipt["nextIntervalSeconds"])))
        self.pending = None
        self.sequence += 1
        self.due = time.ticks_add(time.ticks_ms(), interval * 1000)
        print("Health report acknowledged")
        return True


class CaptureUpload:
    """Give each bus a turn without consuming another frame during a retry."""
    def __init__(self, capture, runtime, heartbeat):
        self.capture = capture
        self.buses = [bus["id"] for bus in runtime["buses"]]
        self.next_bus = 0
        self.boot_id = heartbeat.boot_id
        self.pending = None
        self.due = heartbeat.due
        self.interval = runtime["uploadMilliseconds"]

    def send(self, client):
        if self.pending is None:
            if time.ticks_diff(time.ticks_ms(), self.due) < 0:
                return False
            for _ in self.buses:
                bus = self.buses[self.next_bus]
                self.next_bus = (self.next_bus + 1) % len(self.buses)
                self.pending = self.capture.buffer.take(bus, self.boot_id)
                if self.pending is not None:
                    break
        if self.pending is None:
            return False
        client.post(self.pending, "i2c")
        self.pending = None
        self.due = time.ticks_add(time.ticks_ms(), self.interval)
        return True


def send_loop(config, capture, radio, wlan, client, telemetry=None, apply_wifi=False):
    runtime = config["runtime"]
    boot_id = telemetry.boot_id if telemetry is not None else binascii.hexlify(os.urandom(16)).decode()
    connection = Connection(config, radio, wlan, apply_wifi)
    heartbeat = Heartbeat(boot_id, runtime)
    uploads = CaptureUpload(capture, runtime, heartbeat) if capture is not None else None
    retry = runtime["retrySeconds"]
    while True:
        if telemetry is not None:
            telemetry.tick(connection.ip)
        heartbeat.tick()
        try:
            connection.ready()
            if heartbeat.send(client, connection, capture):
                retry = runtime["retrySeconds"]
            if telemetry is not None and telemetry.configuration is not None:
                telemetry.configuration.exchange(client, telemetry)
            if telemetry is not None and telemetry.fan is not None:
                telemetry.fan.exchange(client)
            if uploads is not None and uploads.send(client):
                retry = runtime["retrySeconds"]
            else:
                time.sleep_ms(runtime["idleMilliseconds"])
        except Exception as error:
            # Never print config, tokens, network credentials, or HTTP headers.
            print("Report failed (%s); retrying in %ds" % (type(error).__name__, retry))
            try:
                client.close()
            except OSError:
                pass
            connection.connected = False
            time.sleep(retry)
            retry = min(runtime["retryMaxSeconds"], retry * 2)


if __name__ == "__main__":
    run()
