"""ESP8285 UART transport. Only the Pico terminates TLS."""
import io
import time
from machine import Pin, RTC, UART

MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
MP_STREAM_POLL = 3
MP_STREAM_CLOSE = 4
READABLE = 1
WRITABLE = 4
OK = b"\r\nOK\r\n"
FAIL = b"\r\nFAIL\r\n"
ERROR = b"\r\nERROR\r\n"


def _quoted(value):
    result = ['"']
    for char in value:
        if char in "\r\n\x00":
            raise ValueError("invalid AT argument")
        if char in '\\"':
            result.append("\\")
        result.append(char)
    result.append('"')
    return "".join(result)


class Deadline:
    """Elapsed-time checks use the Pico's wrapping tick counter."""
    def __init__(self, milliseconds):
        self.duration = milliseconds
        self.start = time.ticks_ms()

    def expired(self):
        return time.ticks_diff(time.ticks_ms(), self.start) >= self.duration


class TCPStream(io.IOBase):
    """Present transparent UART traffic to MicroPython's TLS implementation."""
    def __init__(self, radio):
        self.radio = radio
        self.settings = radio.config["runtime"]
        self._closed = False
        self.start_request()

    def start_request(self):
        self.timeout = Deadline(1000 * self.settings["requestTimeoutSeconds"])

    def _port(self):
        if self._closed:
            raise OSError(9)
        if self.timeout.expired():
            raise OSError(110)
        return self.radio.uart

    def _transfer(self, operation, buffer):
        while True:
            self._port()
            transferred = operation(buffer)
            if transferred:
                return transferred
            time.sleep_ms(self.settings["tcpPollMilliseconds"])

    def readinto(self, buffer):
        return self._transfer(self.radio.uart.readinto, buffer)

    def write(self, data):
        return self._transfer(self.radio.uart.write, data)

    def ioctl(self, operation, argument):
        if operation == MP_STREAM_CLOSE:
            self.close()
        elif operation == MP_STREAM_POLL:
            available = WRITABLE
            if self._port().any():
                available |= READABLE
            return available & argument
        return 0

    def close(self):
        if self._closed:
            return
        self._closed = True
        self.radio.close_tcp()


def parse_clock(response, runtime):
    prefix = "+CIPSNTPTIME:"
    for line in response.splitlines():
        if line.startswith(prefix):
            try:
                _, month, day, stamp, year = line[len(prefix):].split()
                year = int(year)
                if runtime["clockMinYear"] <= year <= runtime["clockMaxYear"]:
                    hour, minute, second = stamp.split(":")
                    return (year, MONTHS.index(month) + 1, int(day), 0,
                            int(hour), int(minute), int(second), 0)
            except (IndexError, ValueError):
                continue
    return None


def _poll(probe, timeout, interval, problem):
    timer = Deadline(timeout)
    while not timer.expired():
        if probe():
            return
        time.sleep_ms(interval)
    raise OSError(problem)


class ESP8285:
    def __init__(self, config):
        self.config = config
        self.transparent = False
        interface = config["runtime"]["espUart"]
        tx = Pin(interface["tx"])
        rx = Pin(interface["rx"])
        self.uart = UART(interface["id"], interface["baud"], tx=tx, rx=rx, timeout=0,
                         rxbuf=interface["rxBufferBytes"], txbuf=interface["txBufferBytes"])

    def _drain(self):
        while self.uart.any():
            if not self.uart.read():
                break

    def _receive(self, marker, timeout):
        settings = self.config["runtime"]
        timer = Deadline(timeout * 1000)
        reply = b""
        while not timer.expired():
            chunk = self.uart.read()
            if chunk:
                if len(reply) + len(chunk) > settings["maxResponseBytes"]:
                    raise OSError("radio response too large")
                reply += chunk
                # Echoed lines may contain network credentials. Never copy them into errors.
                if marker in reply:
                    return reply
                if ERROR in reply or FAIL in reply:
                    raise OSError("radio rejected command")
            time.sleep_ms(settings["idleMilliseconds"])
        raise OSError("radio command timed out")

    def command(self, value, timeout=None, marker=OK):
        if self.transparent:
            raise OSError("radio still in TCP mode")
        self._drain()
        self.uart.write(value + "\r\n")
        seconds = self.config["runtime"]["atCommandTimeoutSeconds"] if timeout is None else timeout
        return self._receive(marker, seconds)

    def _escape(self):
        guard = self.config["runtime"]["escapeGuardMilliseconds"]
        time.sleep_ms(guard)
        self.uart.write(b"+++")
        time.sleep_ms(guard)
        self.transparent = False

    def _disconnect(self):
        try:
            self.command("AT+CIPCLOSE", self.config["runtime"]["radioCloseTimeoutSeconds"])
        except OSError:
            pass  # The ESP can report an already closed socket.

    def _recover(self):
        self._escape()
        self.uart.write(b"\r\n")
        time.sleep_ms(self.config["runtime"]["escapeDrainMilliseconds"])
        self._drain()
        for command in ("AT", "ATE0", "AT+CIPMODE=0"):
            self.command(command)
        self._disconnect()

    def _join(self):
        settings = self.config["runtime"]
        ssid = _quoted(self.config["wifi_ssid"])
        password = _quoted(self.config["wifi_password"])
        request = "AT+CWJAP_CUR=" + ssid + "," + password
        for retry in (False, True):
            if retry:
                self.command("AT+RST")
                time.sleep_ms(settings["radioResetMilliseconds"])
                self.command("ATE0")
                self.command("AT+CWMODE_CUR=1")
            try:
                self.command(request, settings["radioJoinTimeoutSeconds"])
                return
            except OSError:
                if retry:
                    raise

    def connect(self):
        self._recover()
        self.command("AT+CWMODE_CUR=1")
        if not self.configured_network():
            self._join()
        self.wait_for_address()

    def _query(self, query):
        return self.command(query).decode("utf-8", "replace")

    def configured_network(self):
        match = "+CWJAP_CUR:%s," % _quoted(self.config["wifi_ssid"])
        try:
            for row in self._query("AT+CWJAP_CUR?").splitlines():
                if row.startswith(match):
                    return True
        except OSError:
            pass
        return False

    def wait_for_address(self):
        settings = self.config["runtime"]
        _poll(self.isconnected, settings["joinTimeoutMilliseconds"],
              settings["joinPollMilliseconds"], "Wi-Fi has no address")

    def ifconfig(self):
        tag = "STAIP,"
        for row in self._query("AT+CIFSR").splitlines():
            offset = row.find(tag)
            if offset >= 0:
                address = row[offset + len(tag):].strip()
                return (address.strip('"'),)
        raise OSError("radio has no address")

    def isconnected(self):
        try:
            address, = self.ifconfig()
        except OSError:
            return False
        return address != "0.0.0.0"

    def read_clock(self):
        try:
            stamp = parse_clock(self._query("AT+CIPSNTPTIME?"), self.config["runtime"])
            if stamp is None:
                return False
            RTC().datetime(stamp)
        except (OSError, ValueError, IndexError):
            return False
        return True

    def sync_clock(self):
        if self.read_clock():
            return
        settings = self.config["runtime"]
        self.command("AT+CIPSNTPCFG=1,0,%s" % _quoted(settings["ntpHost"]))
        _poll(self.read_clock, settings["clockTimeoutMilliseconds"],
              settings["clockPollMilliseconds"], "NTP synchronization timed out")

    def open_tcp(self, host, port):
        settings = self.config["runtime"]
        endpoint = 'AT+CIPSTART="TCP",%s,%d' % (_quoted(host), port)
        for command in ("AT+CIPMUX=0", "AT+CIPMODE=1"):
            self.command(command)
        try:
            self.command(endpoint, settings["socketTimeoutSeconds"])
            self.command("AT+CIPSEND", marker=b">")
            # Discard the remaining prompt bytes before starting the TLS handshake.
            time.sleep_ms(settings["promptDrainMilliseconds"])
            self._drain()
            self.transparent = True
            stream = TCPStream(self)
        except Exception:
            self.close_tcp()
            raise
        return stream

    def close_tcp(self):
        if self.transparent:
            self._escape()
            self._drain()
        self._disconnect()
        self.command("AT+CIPMODE=0")
