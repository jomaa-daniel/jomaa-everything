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


class HTTPReply:
    """A single reply owns its framing and byte budgets on a reusable connection."""
    def __init__(self, stream, runtime):
        self.stream = stream
        self.line_limit = runtime["maxStatusLineBytes"]
        self.body_limit = self.fields_left = runtime["maxResponseBytes"]
        self.body = bytearray()
        self.headers = {}

    def _line(self, limit, problem):
        data = self.stream.readline()
        if not data or len(data) > limit:
            raise OSError(problem)
        return data

    def _fields(self, trailers=False):
        problem = "invalid HTTP trailers" if trailers else "invalid HTTP headers"
        while True:
            field = self._line(self.fields_left, problem)
            self.fields_left -= len(field)
            if field == b"\r\n":
                return
            if not trailers:
                pair = field.decode().split(":", 1)
                if len(pair) != 2:
                    raise OSError(problem)
                self.headers[pair[0].lower()] = pair[1].strip()

    def _consume(self, remaining, destination):
        while remaining:
            data = self.stream.read(remaining)
            if not data:
                raise OSError("incomplete HTTP response")
            remaining -= len(data)
            destination.extend(data)

    def _payload(self, size):
        if size < 0 or size > self.body_limit - len(self.body):
            raise OSError("HTTP response too large")
        self._consume(size, self.body)

    def _chunked(self):
        while True:
            header = self._line(self.line_limit, "invalid HTTP chunk")
            length = int(header.split(b";", 1)[0], 16)
            if length == 0:
                self._fields(True)
                return
            self._payload(length)
            boundary = bytearray()
            self._consume(2, boundary)
            if bytes(boundary) != b"\r\n":
                raise OSError("invalid HTTP chunk")

    def acknowledge(self):
        status_line = self._line(self.line_limit, "invalid HTTP status")
        self.fields_left -= len(status_line)
        parts = status_line.split()
        if len(parts) < 2:
            raise OSError("invalid HTTP status")
        code = int(parts[1])
        self._fields()
        if self.headers.get("transfer-encoding", "").lower() == "chunked":
            self._chunked()
        else:
            length = self.headers.get("content-length")
            if length is None:
                raise OSError("HTTP response requires length framing")
            self._payload(int(length))
        if code != 200 and code != 201:
            raise OSError("hub rejected report (%d)" % code)
        receipt = json.loads(bytes(self.body))
        if receipt.get("ok") is not True:
            raise OSError("hub did not acknowledge report")
        return receipt

    def closing(self):
        return self.headers.get("connection", "").lower() == "close"


def _request(config, action, payload):
    host = config["hub_host"]
    port = config["hub_port"]
    if port != 443:
        host += ":%d" % port
    body = json.dumps(payload).encode()
    lines = (
        "POST /api/devices/%s/%s HTTP/1.1" % (config["id"], action),
        "Host: " + host,
        "Authorization: Bearer " + config["token"],
        "User-Agent: " + FIRMWARE,
        "Content-Type: application/json",
        "Content-Length: %d" % len(body),
        "Connection: keep-alive", "", "",
    )
    return "\r\n".join(lines).encode() + body


def _send(stream, data):
    view = memoryview(data)
    position = 0
    while position != len(view):
        size = stream.write(view[position:])
        if not size or size < 0 or size > len(view) - position:
            raise OSError("incomplete HTTP write")
        position += size


class HTTPSClient:
    """A failed exchange retires both the verified stream and the underlying transport."""
    def __init__(self, config, tls, radio=None):
        self.config = config
        self.radio = radio
        self.tls = tls
        self.stream = self.raw = None

    def _transport(self):
        if self.stream is None:
            host = self.config["hub_host"]
            port = self.config["hub_port"]
            if self.radio is None:
                endpoint = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1]
                self.raw = socket.socket()
                self.raw.settimeout(self.config["runtime"]["socketTimeoutSeconds"])
                self.raw.connect(endpoint)
            else:
                self.raw = self.radio.open_tcp(host, port)
            self.stream = self.tls.wrap_socket(self.raw, server_hostname=host)
        if self.radio is not None:
            self.raw.start_request()
        return self.stream

    def post(self, payload, action):
        keep = False
        try:
            connection = self._transport()
            _send(connection, _request(self.config, action, payload))
            reply = HTTPReply(connection, self.config["runtime"])
            receipt = reply.acknowledge()
            keep = not reply.closing()
            return receipt
        finally:
            if not keep:
                self.close()

    def close(self):
        stream = self.stream
        transport = self.raw
        self.stream = self.raw = None
        try:
            if stream is not None:
                stream.close()
        finally:
            if transport is not None:
                transport.close()


def post_health(config, tls, payload, radio=None):
    exchange = HTTPSClient(config, tls, radio)
    try:
        return exchange.post(payload, "health")
    finally:
        exchange.close()


def tls_context(config):
    with open(config["ca_file"], "rb") as certificate:
        trust = certificate.read()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(cadata=trust)
    return context


def _settings(file_name):
    with open(file_name) as source:
        return json.load(source)


def run(capture_enabled=True, telemetry=None, apply_wifi=False):
    settings = _settings("device_config.json")
    settings["runtime"] = _settings(STREAM_SETTINGS_FILE)
    tls = tls_context(settings)
    if not capture_enabled:
        return report_loop(settings, tls, None, telemetry, apply_wifi)
    from stream import I2CCapture
    sensor = None if telemetry is None else telemetry.sensor
    capture = I2CCapture(settings["runtime"], sensor=sensor)
    try:
        capture.start()
        report_loop(settings, tls, capture, telemetry, apply_wifi)
    finally:
        capture.stop()


def _network(config):
    transport = config["wifi_transport"]
    if transport == "native":
        import network
        interface = network.WLAN(network.STA_IF)
        interface.active(True)
        return interface, None
    if transport == "esp8285":
        from esp8285 import ESP8285
        interface = ESP8285(config)
        return interface, interface
    raise ValueError("unsupported Wi-Fi transport")


def report_loop(config, tls, capture, telemetry=None, apply_wifi=False):
    wlan, radio = _network(config)
    session = HTTPSClient(config, tls, radio)
    try:
        send_loop(config, capture, radio, wlan, session, telemetry, apply_wifi)
    finally:
        session.close()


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
            ntptime.host = self.config.get("ntp_host", self.config["runtime"]["ntpHost"])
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
