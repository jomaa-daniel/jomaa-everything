"""Verified Wi-Fi transport for independently supervised Pico modules."""
import binascii
import gc
import io
import json
import os
import socket
import ssl
import time

FIRMWARE = "jomaa-pico-health/1.8.0"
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


class ApplicationResponseError(OSError):
    pass


class ReportBody(io.IOBase):
    """Encode a JSON report in blocks sized for the radio's transmit buffer."""
    def __init__(self, size):
        self.size = size
        self.blocks = []
        self.length = 0

    def write(self, data):
        if isinstance(data, str): data = data.encode()
        offset = 0
        while offset < len(data):
            pos = self.length % self.size
            if pos == 0: self.blocks.append(bytearray(self.size))
            count = min(self.size - pos, len(data) - offset)
            self.blocks[-1][pos:pos+count] = data[offset:offset+count]
            self.length += count
            offset += count
        return len(data)

    def parts(self):
        left = self.length
        for block in self.blocks:
            yield memoryview(block)[:min(left, self.size)]
            left -= self.size


class HTTPSClient:
    """Verified TLS connection shared by length-framed health and capture requests."""
    def __init__(self, config, tls, radio, record_startup):
        self.config = config
        self.tls = tls
        self.radio = radio
        self.record_startup = record_startup
        self.raw = None
        self.stream = None
        self.retired = None

    def _release_tls(self):
        if self.retired is not None:
            try: self.retired.close()
            except OSError: pass
            self.retired = None

    def _connect(self):
        host, port = self.config["hub_host"], self.config["hub_port"]
        self.raw = self.radio.open_tcp(host, port) if self.radio else socket.socket()
        if self.radio is None:
            self.raw.settimeout(self.config["runtime"]["socketTimeoutSeconds"])
            self.raw.connect(socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1])
        self._release_tls()
        gc.collect()
        self.stream = self.tls.wrap_socket(self.raw, server_hostname=host)

    def post(self, payload, action):
        try:
            if self.record_startup is not None:
                self.record_startup("Request " + action)
            if self.stream is None:
                self._connect()
            if self.radio is not None:
                self.raw.start_request()
            gc.collect()
            if self.radio is not None:
                body = ReportBody(self.config["runtime"]["espUart"]["txBufferBytes"])
                json.dump(payload, body)
                length = body.length
                parts = body.parts()
            else:
                encoded = json.dumps(payload).encode()
                length = len(encoded)
                parts = (encoded,)
            host, port = self.config["hub_host"], self.config["hub_port"]
            authority = host if port == 443 else "%s:%d" % (host, port)
            headers = ("POST /api/devices/%s/%s HTTP/1.1\r\n"
                       "Host: %s\r\nAuthorization: Bearer %s\r\nUser-Agent: %s\r\n"
                       "Content-Type: application/json\r\nContent-Length: %d\r\n"
                       "Connection: keep-alive\r\n\r\n") % (
                           self.config["id"], action, authority, self.config["token"], FIRMWARE, length)
            self._write(headers.encode())
            for part in parts: self._write(part)
            status, response_headers, response = self._response()
            if response_headers.get("connection", "").lower() == "close": self.close(reconnecting=True)
            if status not in (200, 201):
                raise ApplicationResponseError("hub rejected report (%d)" % status)
            result = json.loads(response)
            if result.get("ok") is not True:
                raise ApplicationResponseError("hub did not acknowledge report")
            return result
        except ApplicationResponseError:
            raise
        except Exception:
            self.close(reconnecting=True)
            raise

    def _write(self, data):
        remaining = memoryview(data)
        while remaining:
            written = self.stream.write(remaining)
            if not written: raise OSError("incomplete HTTP write")
            remaining = remaining[written:]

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

    def close(self, reconnecting=False):
        raw, stream = self.raw, self.stream
        self.raw = None
        self.stream = None
        try:
            if reconnecting and self.radio is not None:
                # Keep TLS buffers allocated until the replacement TCP connection is ready.
                if stream is not None: self.retired = stream
            else:
                self._release_tls()
                if stream is not None: stream.close()
        finally:
            if raw is not None:
                raw.close()


def post_json(config, tls, payload, action, radio=None):
    client = HTTPSClient(config, tls, radio, None)
    try:
        return client.post(payload, action)
    finally:
        try: client.close()
        except OSError: pass


def post_health(config, tls, payload, radio=None):
    return post_json(config, tls, payload, "health", radio)


def tls_context(config):
    # Missing CERT_REQUIRED / load_verify_locations is a hard failure.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.verify_mode = ssl.CERT_REQUIRED
    with open(config["ca_file"], "rb") as source:
        ctx.load_verify_locations(cadata=source.read())
    return ctx



def run(context):
    from module_runtime import ACTIVATE_ACTION, CLOSE_ACTION
    import image_boot
    with open(image_boot.root_file("device_config.json")) as source:
        config = json.load(source)
    config["ca_file"] = image_boot.root_file(config["ca_file"])
    config["runtime"] = context.config
    runtime = context.config
    context.runtime.firmware = FIRMWARE
    tls = tls_context(config)
    radio = None
    if config["wifi_transport"] == "esp8285":
        radio = context.load("esp8285.py")["ESP8285"](config)
        wlan = radio
    else:
        import network
        wlan = network.WLAN(network.STA_IF)
        wlan.active(True)
    client = HTTPSClient(config, tls, radio, context.status.startup)
    connected, clock_ready = False, False
    retry = runtime["retrySeconds"]
    worker_report_due = time.ticks_ms()
    try:
        while context.enabled():
            context.runtime.tick_clock()
            request = None
            try:
                if not connected:
                    context.status.startup("Connecting Wi-Fi")
                    if radio is not None:
                        radio.connect()
                    else:
                        wlan.disconnect()
                        wlan.connect(config["wifi_ssid"], config["wifi_password"])
                        started = time.ticks_ms()
                        while not wlan.isconnected():
                            if time.ticks_diff(time.ticks_ms(), started) >= runtime["joinTimeoutMilliseconds"]:
                                raise OSError("Wi-Fi connection timed out")
                            time.sleep_ms(runtime["joinPollMilliseconds"])
                    ip = wlan.ifconfig()[0]
                    if not clock_ready:
                        context.status.startup("Synchronizing clock")
                        if radio is not None: radio.sync_clock()
                        else:
                            import ntptime
                            ntptime.host = runtime["ntpHost"]
                            ntptime.settime()
                        clock_ready = True
                    context.runtime.ip = ip
                    report = context.runtime.metadata()
                    report["processedCommands"] = dict(context.runtime.processed_commands)
                    response = client.post(report, "modules/report")
                    context.runtime.accept_commands(response["commands"])
                    context.ready({"ip": ip})
                    connected = True
                    retry = runtime["retrySeconds"]
                context.runtime.try_worker()
                if not context.runtime.started and time.ticks_diff(time.ticks_ms(), worker_report_due) >= 0:
                    report = context.runtime.metadata()
                    report["processedCommands"] = dict(context.runtime.processed_commands)
                    response = client.post(report, "modules/report")
                    context.runtime.accept_commands(response["commands"])
                    worker_report_due = time.ticks_add(time.ticks_ms(), context.runtime.settings["reportMilliseconds"])
                try: context.status.tick(context.runtime.ip)
                except Exception as error: print("Console report failed (%s)" % type(error).__name__)
                request = context.runtime.next_request()
                if request is None:
                    time.sleep_ms(runtime["idleMilliseconds"])
                    continue
                if request["action"] == ACTIVATE_ACTION:
                    client.close()
                    import image_boot
                    image_boot.activate(request["payload"]["id"])
                elif request["action"] == CLOSE_ACTION:
                    client.close()
                    context.runtime.answer(request, {})
                else:
                    response = client.post(request["payload"], request["action"])
                    context.runtime.answer(request, response)
                retry = runtime["retrySeconds"]
            except ApplicationResponseError as error:
                if request is None: raise
                context.runtime.answer(request, error=str(error))
            except Exception as error:
                context.status.startup(error=error)
                if request is not None:
                    context.runtime.answer(request, error=str(error))
                try: client.close(reconnecting=True)
                except OSError: pass
                connected = False
                context.phase = "backoff"
                context.error = (type(error).__name__ + ": " + str(error))[:context.runtime.settings["maxErrorCharacters"]]
                print("Wi-Fi failed (%s); retrying in %ds" % (type(error).__name__, retry))
                time.sleep(retry)
                retry = min(runtime["retryMaxSeconds"], retry * 2)
    finally:
        try: client.close()
        except OSError: pass
