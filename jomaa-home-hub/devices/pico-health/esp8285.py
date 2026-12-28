"""ESP8285 AT transport. The Pico verifies TLS over an ordinary TCP UART stream."""
import io
import time
from machine import Pin, RTC, UART

MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _quoted(value):
    if any(c in value for c in ("\r", "\n", "\x00")):
        raise ValueError("invalid AT argument")
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


class TCPStream(io.IOBase):
    """MicroPython stream protocol with a deadline, suitable for SSLContext.wrap_socket."""
    def __init__(self, radio):
        self.radio = radio
        self._closed = False
        self.start_request()

    def start_request(self):
        self.deadline = time.ticks_add(time.ticks_ms(), self.radio.config["runtime"]["requestTimeoutSeconds"] * 1000)

    def _check(self):
        if self._closed:
            raise OSError(9)
        if time.ticks_diff(time.ticks_ms(), self.deadline) >= 0:
            raise OSError(110)

    def _transfer(self, operation, data):
        while True:
            self._check()
            count = operation(data)
            if count:
                return count
            time.sleep_ms(self.radio.config["runtime"]["tcpPollMilliseconds"])

    def readinto(self, buffer):
        return self._transfer(self.radio.uart.readinto, buffer)

    def write(self, data):
        return self._transfer(self.radio.uart.write, data)

    def ioctl(self, operation, argument):
        if operation == 3:  # MP_STREAM_POLL
            self._check()
            return argument & (4 | (1 if self.radio.uart.any() else 0))
        if operation == 4:  # MP_STREAM_CLOSE
            self.close()
        return 0

    def close(self):
        if not self._closed:
            self._closed = True
            self.radio.close_tcp()


def parse_clock(response, runtime):
    for line in response.splitlines():
        if not line.startswith("+CIPSNTPTIME:"):
            continue
        parts = line.split(":", 1)[1].split()
        if len(parts) != 5:
            continue
        try:
            year, month, day = int(parts[4]), MONTHS.index(parts[1]) + 1, int(parts[2])
            if not runtime["clockMinYear"] <= year <= runtime["clockMaxYear"]:
                continue
            hour, minute, second = [int(n) for n in parts[3].split(":")]
            return (year, month, day, 0, hour, minute, second, 0)
        except (ValueError, IndexError):
            continue
    return None

class ESP8285:
    def __init__(self, config):
        self.config = config
        uart = config["runtime"]["espUart"]
        self.uart = UART(uart["id"], uart["baud"], tx=Pin(uart["tx"]), rx=Pin(uart["rx"]),
                         timeout=0, rxbuf=uart["rxBufferBytes"], txbuf=uart["txBufferBytes"])
        self.transparent = False

    def _drain(self):
        while self.uart.any():
            self.uart.read()

    def command(self, value, timeout=None, marker=b"\r\nOK\r\n"):
        if timeout is None:
            timeout = self.config["runtime"]["atCommandTimeoutSeconds"]
        if self.transparent:
            raise OSError("radio still in TCP mode")
        self._drain()
        self.uart.write(value + "\r\n")
        response = b""
        start = time.ticks_ms()
        while time.ticks_diff(time.ticks_ms(), start) < timeout * 1000:
            data = self.uart.read()
            if data:
                response += data
                if marker in response:
                    return response
                if b"\r\nERROR\r\n" in response or b"\r\nFAIL\r\n" in response:
                    # AT echoes and replies can contain credentials; never include them in errors.
                    raise OSError("radio rejected command")
                if len(response) > self.config["runtime"]["maxResponseBytes"]:
                    raise OSError("radio response too large")
            time.sleep_ms(self.config["runtime"]["idleMilliseconds"])
        raise OSError("radio command timed out")

    def _recover(self):
        # Escape a TCP session left by an interrupted program. The guard times are required by AT.
        time.sleep_ms(self.config["runtime"]["escapeGuardMilliseconds"])
        self.uart.write(b"+++")
        time.sleep_ms(self.config["runtime"]["escapeGuardMilliseconds"])
        self.uart.write(b"\r\n")
        time.sleep_ms(self.config["runtime"]["escapeDrainMilliseconds"])
        self._drain()
        self.transparent = False
        self.command("AT")
        self.command("ATE0")
        self.command("AT+CIPMODE=0")
        try:
            self.command("AT+CIPCLOSE", self.config["runtime"]["radioCloseTimeoutSeconds"])
        except OSError:
            pass  # Already closed.

    def connect(self):
        self._recover()
        self.command("AT+CWMODE_CUR=1")
        if self.configured_network():
            self.wait_for_address()
            return
        join = "AT+CWJAP_CUR=%s,%s" % (_quoted(self.config["wifi_ssid"]),
                                       _quoted(self.config["wifi_password"]))
        try:
            self.command(join, self.config["runtime"]["radioJoinTimeoutSeconds"])
        except OSError:
            # Clear stale radio state before one more attempt, preserving stored flash settings.
            self.command("AT+RST")
            time.sleep_ms(self.config["runtime"]["radioResetMilliseconds"])
            self.command("ATE0")
            self.command("AT+CWMODE_CUR=1")
            self.command(join, self.config["runtime"]["radioJoinTimeoutSeconds"])
        self.wait_for_address()

    def configured_network(self):
        prefix = "+CWJAP_CUR:" + _quoted(self.config["wifi_ssid"]) + ","
        try:
            response = self.command("AT+CWJAP_CUR?").decode("utf-8", "replace")
        except OSError:
            return False
        return any(line.startswith(prefix) for line in response.splitlines())

    def wait_for_address(self):
        runtime = self.config["runtime"]
        started = time.ticks_ms()
        while time.ticks_diff(time.ticks_ms(), started) < runtime["joinTimeoutMilliseconds"]:
            if self.isconnected():
                return
            time.sleep_ms(runtime["joinPollMilliseconds"])
        raise OSError("Wi-Fi has no address")

    def ifconfig(self):
        response = self.command("AT+CIFSR").decode("utf-8", "replace")
        for line in response.splitlines():
            if "STAIP," in line:
                return (line.split("STAIP,", 1)[1].strip().strip('"'),)
        raise OSError("radio has no address")

    def isconnected(self):
        try:
            return self.ifconfig()[0] != "0.0.0.0"
        except OSError:
            return False

    def read_clock(self):
        try:
            response = self.command("AT+CIPSNTPTIME?").decode("utf-8", "replace")
        except OSError:
            return False
        current = parse_clock(response, self.config["runtime"])
        if current is None:
            return False
        try:
            RTC().datetime(current)
        except (ValueError, IndexError):
            return False
        return True

    def sync_clock(self):
        if self.read_clock():
            return
        runtime = self.config["runtime"]
        host = _quoted(runtime["ntpHost"])
        self.command("AT+CIPSNTPCFG=1,0," + host)
        start = time.ticks_ms()
        while time.ticks_diff(time.ticks_ms(), start) < runtime["clockTimeoutMilliseconds"]:
            if self.read_clock():
                return
            time.sleep_ms(runtime["clockPollMilliseconds"])
        raise OSError("NTP synchronization timed out")

    def open_tcp(self, host, port):
        self.command("AT+CIPMUX=0")
        self.command("AT+CIPMODE=1")
        try:
            self.command("AT+CIPSTART=\"TCP\",%s,%d" % (_quoted(host), port), self.config["runtime"]["socketTimeoutSeconds"])
            self.command("AT+CIPSEND", marker=b">")
            # The prompt can have a trailing space/newline. No TLS bytes have been sent yet.
            time.sleep_ms(self.config["runtime"]["promptDrainMilliseconds"])
            self._drain()
            self.transparent = True
            return TCPStream(self)
        except Exception:
            self.close_tcp()
            raise

    def close_tcp(self):
        if self.transparent:
            time.sleep_ms(self.config["runtime"]["escapeGuardMilliseconds"])
            self.uart.write(b"+++")
            time.sleep_ms(self.config["runtime"]["escapeGuardMilliseconds"])
            self.transparent = False
            self._drain()
        try:
            self.command("AT+CIPCLOSE", self.config["runtime"]["radioCloseTimeoutSeconds"])
        except OSError:
            pass
        self.command("AT+CIPMODE=0")
