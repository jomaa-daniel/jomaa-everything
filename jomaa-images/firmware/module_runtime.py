"""Supervise isolated module namespaces and exchange messages across Pico cores."""
import binascii
import json
import io
import os
import time
import image_boot

SETTINGS_FILE = "module_settings.json"
STATE_FILE = "modules.json"
REPORT_ACTION = "modules/report"
FILE_ACTION = "image/file"
ACTIVATE_ACTION = "@activate"
CLOSE_ACTION = "@close"
CORE_MODULES = ("health", "wifi", "ota")
current = None


class ByteCounter(io.IOBase):
    length = 0

    def write(self, data):
        self.length += len(data.encode() if isinstance(data, str) else data)
        return len(data)


def json_size(value):
    import math
    def check(item):
        if isinstance(item, float) and not math.isfinite(item): raise ValueError("Module message contains a non-finite number")
        if isinstance(item, dict):
            for child in item.values(): check(child)
        elif isinstance(item, (list, tuple)):
            for child in item: check(child)
    check(value)
    counter = ByteCounter()
    json.dump(value, counter)
    return counter.length


class BootLock:
    def acquire(self): pass
    def release(self): pass
    def __enter__(self): return self
    def __exit__(self, *args): pass


class Context:
    def __init__(self, runtime, name, spec):
        self.runtime, self.name, self.spec = runtime, name, spec
        self.config = json.loads(json.dumps(spec["config"]))
        self.instance = binascii.hexlify(os.urandom(16)).decode()
        self.latest = {}
        self.phase = "starting"
        self.started = False
        self.successful = False
        self.error = None
        self.pool_keys = []
        self.children = []
        self.cleanups = []

    @property
    def status(self): return self.runtime.status
    @property
    def boot_id(self): return self.status.boot_id
    @property
    def install_id(self): return self.status.image["installId"]
    @property
    def firmware(self): return self.runtime.firmware

    def enabled(self):
        return self.runtime.running and (self.name == "wifi" and self.runtime.network_draining or self.runtime.contexts.get(self.name) is self and self.runtime.specs.get(self.name, {}).get("enabled", False))

    def ready(self, value=None, successful=True):
        value = self.latest if value is None else value
        if not isinstance(value, dict): raise ValueError("Module state must be an object")
        if json_size(value) > self.runtime.settings["maxModuleDataBytes"]: raise ValueError("Module state exceeds its size limit")
        self.started = True
        self.successful = self.successful or successful
        self.runtime.publish(self, "running", value)

    def resource_file(self, filename):
        if not image_boot.valid_name(filename): raise ValueError("Invalid resource filename")
        if self.name != "kernel":
            definition = self.runtime.settings["catalog"][self.name]
            if filename != definition["entry"] and filename not in definition["resources"]: raise ValueError("Resource belongs to another module")
        directory = self.spec["directory"]
        return image_boot.file(filename) if directory is None else directory + "/" + filename

    def load(self, filename):
        path = self.resource_file(filename)
        namespace = {"__name__": "pico_" + self.name + "_" + filename[:-3]}
        with open(path) as source: exec(compile(source.read(), path, "exec"), namespace)
        return namespace

    def read_json(self, filename):
        with open(self.resource_file(filename)) as source: return json.load(source)

    def data_file(self, filename):
        if not filename or filename.startswith(".") or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-" for char in filename): raise ValueError("Invalid data filename")
        directory = image_boot.root_file(self.runtime.settings["dataDirectory"])
        try: os.mkdir(directory)
        except OSError:
            if not os.stat(directory)[0] & 0x4000: raise
        directory += "/" + self.name
        try: os.mkdir(directory)
        except OSError:
            if not os.stat(directory)[0] & 0x4000: raise
        return directory + "/" + filename

    def spawn(self, coroutine):
        import asyncio
        task = asyncio.create_task(coroutine)
        self.children.append(task)
        return task

    def on_close(self, callback): self.cleanups.append(callback)

    async def close(self):
        import asyncio
        for task in self.children: task.cancel()
        for task in self.children:
            try: await task
            except (asyncio.CancelledError, Exception): pass
        for callback in reversed(self.cleanups):
            try: callback()
            except Exception: pass
        self.release_i2c()

    def acquire_i2c(self, settings):
        key = (settings["bus"], settings["sda"], settings["scl"], settings["frequencyHz"], settings["timeoutUs"])
        for existing in self.runtime.buses:
            if existing[0] == key[0] and existing != key:
                raise ValueError("I2C bus is already configured with different pins or timing")
        if key not in self.runtime.buses:
            import machine
            bus = machine.I2C(key[0], sda=machine.Pin(key[1]), scl=machine.Pin(key[2]), freq=key[3], timeout=key[4])
            self.runtime.buses[key] = [bus, 0]
        self.runtime.buses[key][1] += 1
        self.pool_keys.append(key)
        return self.runtime.buses[key][0]

    def release_i2c(self):
        for key in self.pool_keys:
            item = self.runtime.buses[key]
            item[1] -= 1
            if item[1] == 0:
                import machine
                item[0].deinit()
                machine.Pin(key[1], machine.Pin.IN, pull=None)
                machine.Pin(key[2], machine.Pin.IN, pull=None)
                del self.runtime.buses[key]
        self.pool_keys = []

    async def post(self, payload, action):
        import asyncio
        request = self.runtime.enqueue(self.name, payload, action)
        try:
            while True:
                done, result, error = self.runtime.response(request)
                if done:
                    if error is not None: raise OSError(error)
                    return result
                await asyncio.sleep_ms(self.runtime.settings["pollMilliseconds"])
        finally:
            self.runtime.cancel_request(request)

    async def close_network(self):
        await self.post({}, CLOSE_ACTION)

    async def activate_image(self, image_id):
        await self.post({"id": image_id}, ACTIVATE_ACTION)


class Runtime:
    def __init__(self, status):
        global current
        current = self
        self.status = status
        with open(image_boot.file(SETTINGS_FILE)) as source: self.settings = json.load(source)
        with open(image_boot.file(STATE_FILE)) as source: self.saved = json.load(source)
        self.specs = self.saved["modules"]
        self.contexts, self.tasks, self.buses, self.counters = {}, {}, {}, {}
        self.requests, self.commands, self.wiring_commands = [], [], []
        self.lock = BootLock()
        self.running, self.started, self.finished = True, False, True
        self.firmware = None
        self.last_update = None
        self.ip = None
        self.uptime_ms = 0
        self.last_tick = time.ticks_ms()
        self.processed_commands = {}
        self.command_errors = {}
        self.update_task = None
        self.network_draining = False
        self.worker_error = None
        self.worker_due = time.ticks_ms()
        self.worker_retry = self.settings["retrySeconds"]
        self.status.bind(self)
        self._features()

    def tick_clock(self):
        now = time.ticks_ms()
        self.uptime_ms += time.ticks_diff(now, self.last_tick)
        self.last_tick = now

    def publish(self, context, phase, latest):
        if self.lock is not None: self.lock.acquire()
        try:
            context.phase, context.latest, context.error = phase, latest, None
        finally:
            if self.lock is not None: self.lock.release()

    def metadata(self):
        if self.lock is not None: self.lock.acquire()
        try:
            modules = []
            for name, spec in self.specs.items():
                context = self.contexts.get(name)
                modules.append({"id": name, "version": spec["version"], "enabled": spec["enabled"],
                    "revision": spec["revision"], "config": spec["config"],
                    "instanceId": context.instance if context is not None else None,
                    "state": "backoff" if self.worker_error is not None and name != "wifi" else context.phase if context is not None else "stopped", "error": self.worker_error if self.worker_error is not None and name != "wifi" else context.error if context is not None else None, "ready": context.started if context is not None else False, "data": context.latest if context is not None else {}})
            return {"installId": self.status.image["installId"], "bootId": self.status.boot_id,
                "modules": modules, "lastUpdate": self.last_update, "ip": self.ip, "firmware": self.firmware, "commandErrors": dict(self.command_errors)}
        finally:
            if self.lock is not None: self.lock.release()

    def enqueue(self, name, payload, action):
        if json_size(payload) > self.settings["maxMessageBytes"]: raise ValueError("Module request exceeds its size limit")
        with self.lock:
            if len(self.requests) >= self.settings["maxPendingRequests"]:
                raise OSError("Module message queue is full")
            request = {"module": name, "payload": payload, "action": action, "done": False,
                "result": None, "error": None, "cancelled": False}
            self.requests.append(request)
            return request

    def next_request(self):
        if self.lock is None: return None
        with self.lock:
            while self.requests:
                request = self.requests.pop(0)
                if not request["cancelled"]: return request
        return None

    def answer(self, request, result=None, error=None):
        with self.lock:
            request["result"], request["error"], request["done"] = result, error, True

    def response(self, request):
        with self.lock: return request["done"], request["result"], request["error"]

    def cancel_request(self, request):
        with self.lock: request["cancelled"] = True

    def accept_commands(self, commands):
        if self.lock is not None: self.lock.acquire()
        try:
            for command in commands:
                if self.processed_commands.get(command["module"], -1) < command["revision"] and command not in self.commands:
                    self.commands.append(command)
        finally:
            if self.lock is not None: self.lock.release()

    def start(self):
        if self.started: return
        import _thread
        _thread.stack_size(self.settings["workerStackBytes"])
        self.lock = _thread.allocate_lock()
        self.finished, self.started = False, True
        try: _thread.start_new_thread(self._worker, ())
        except Exception:
            self.finished, self.started = True, False
            raise

    def try_worker(self):
        if self.started or time.ticks_diff(time.ticks_ms(), self.worker_due) < 0: return
        try:
            self.start()
            self.worker_error = None
        except Exception as error:
            self.worker_error = (type(error).__name__ + ": " + str(error))[:self.settings["maxErrorCharacters"]]
            self.worker_due = time.ticks_add(time.ticks_ms(), self.worker_retry * 1000)
            self.worker_retry = min(self.settings["retryMaxSeconds"], self.worker_retry * 2)

    def _worker(self):
        try:
            import asyncio
            asyncio.run(self._main())
        except Exception as error:
            self.worker_error = (type(error).__name__ + ": " + str(error))[:self.settings["maxErrorCharacters"]]
            self.worker_due = time.ticks_add(time.ticks_ms(), self.worker_retry * 1000)
            self.worker_retry = min(self.settings["retryMaxSeconds"], self.worker_retry * 2)
        finally:
            self.finished, self.started = True, False

    async def _supervise(self, name):
        import asyncio
        retry = self.specs[name]["config"]["retrySeconds"]
        while self.running and name in self.specs and self.specs[name]["enabled"]:
            context = Context(self, name, self.specs[name])
            with self.lock: self.contexts[name] = context
            failed = False
            try:
                code = context.load(self.settings["catalog"][name]["entry"])
                await code["run"](context)
                if context.enabled(): raise RuntimeError("Module exited")
            except asyncio.CancelledError: raise
            except Exception as error:
                if context.successful: retry = context.config["retrySeconds"]
                with self.lock:
                    context.phase = "backoff"
                    context.error = (type(error).__name__ + ": " + str(error))[:self.settings["maxErrorCharacters"]]
                failed = True
            finally:
                await context.close()
            if failed:
                await asyncio.sleep(retry)
                retry = min(context.config["retryMaxSeconds"], retry * 2)

    async def _stop_module(self, name):
        import asyncio
        task = self.tasks.pop(name, None)
        if task is not None:
            task.cancel()
            try: await task
            except asyncio.CancelledError: pass
        context = self.contexts.get(name)
        if context is not None and name != "wifi":
            context.phase, context.latest, context.started = "stopped", {}, False

    async def _restart(self, name):
        import asyncio
        await self._stop_module(name)
        if name == "wifi":
            with self.lock: self.contexts.pop(name, None)
        elif name in self.specs and self.specs[name]["enabled"]:
            self.tasks[name] = asyncio.create_task(self._supervise(name))

    def set_config_value(self, name, key, value):
        if self.specs[name]["config"][key] != value:
            with self.lock:
                config = dict(self.specs[name]["config"])
                config[key] = value
                self.specs[name]["config"] = config
                self.specs[name]["revision"] += 1
            self.save()

    def save(self):
        with open(image_boot.file(STATE_FILE + ".new"), "w") as output:
            json.dump(self.saved, output)
            output.flush()
        os.rename(image_boot.file(STATE_FILE + ".new"), image_boot.file(STATE_FILE))
        os.sync()

    async def configure(self, name, config):
        if self.specs[name]["config"] != config:
            with self.lock:
                self.specs[name]["config"] = dict(config)
                self.specs[name]["revision"] += 1
            await self._restart(name)
            self.save()

    async def _command(self, command):
        name, action = command["module"], command["action"]
        if name == "wifi" and action in ("stop", "remove"): self.network_draining = True
        if name not in self.specs: raise ValueError("Module is not installed")
        if action == "configure": await self.configure(name, command["config"])
        elif action in ("start", "stop", "restart"):
            with self.lock: self.specs[name]["enabled"] = action != "stop"
            await self._restart(name)
            self.save()
        elif action == "remove":
            with self.lock: self.specs[name]["enabled"] = False
            await self._stop_module(name)
            with self.lock: del self.specs[name]
            with self.lock: self.contexts.pop(name, None)
            self._features()
            self.save()
        else: raise ValueError("Invalid module command")
        self.processed_commands[name] = command["revision"]
        self.command_errors.pop(name, None)
        if name == "wifi" and action in ("stop", "remove"):
            context = Context(self, "kernel", {"config": {}, "directory": None})
            report = self.metadata()
            report["processedCommands"] = dict(self.processed_commands)
            try: await context.post(report, REPORT_ACTION)
            finally: self.network_draining = False

    def _features(self):
        features = [name for name in self.settings["catalog"] if name in self.specs]
        if features == self.status.image["features"]: return
        self.status.image["installId"] = binascii.hexlify(os.urandom(16)).decode()
        self.status.image["features"] = features
        with open(image_boot.file("image.json.new"), "w") as output: json.dump(self.status.image, output)
        os.rename(image_boot.file("image.json.new"), image_boot.file("image.json"))
        os.sync()

    async def apply_module(self, descriptor, directory, update_id):
        import asyncio
        name = descriptor["id"]
        previous = self.specs.get(name)
        await self._stop_module(name)
        with self.lock: self.specs[name] = {"directory": directory, "version": descriptor["version"],
            "config": dict(previous["config"] if previous is not None else descriptor["config"]),
            "revision": previous["revision"] if previous is not None else 0, "enabled": previous["enabled"] if previous is not None else True}
        await self._restart(name)
        if not self.specs[name]["enabled"]:
            context = Context(self, name, self.specs[name])
            context.phase, context.instance = "stopped", None
            self.contexts[name] = context
            self.save()
            self.last_update = {"id": update_id, "module": name, "status": "verified", "error": None, "downloadedBytes": 0}
            return
        deadline = time.ticks_add(time.ticks_ms(), self.settings["activationMilliseconds"])
        while time.ticks_diff(deadline, time.ticks_ms()) > 0:
            context = self.contexts.get(name)
            if context is not None and context.started:
                self.save()
                self._features()
                self.last_update = {"id": update_id, "module": name, "status": "verified", "error": None, "downloadedBytes": 0}
                return
            await asyncio.sleep_ms(self.settings["pollMilliseconds"])
        error = self.contexts[name].error if name in self.contexts else "Module did not start"
        await self._stop_module(name)
        if previous is None: self.specs.pop(name, None)
        else: self.specs[name] = previous
        await self._restart(name)
        self.last_update = {"id": update_id, "module": name, "status": "failed", "error": error, "downloadedBytes": 0}
        raise OSError(error)

    async def _agent(self):
        import asyncio
        context = Context(self, "kernel", {"config": {}, "directory": None})
        while self.running:
            try:
                report = self.metadata()
                report["processedCommands"] = dict(self.processed_commands)
                response = await context.post(report, REPORT_ACTION)
                self.accept_commands(response["commands"])
                if response["manifest"] is not None:
                    if self.update_task is None and (self.last_update is None or self.last_update["id"] != response["manifest"]["id"]):
                        self.update_task = asyncio.create_task(self._install(context, response["manifest"]))
                await self._wiring(context)
            except asyncio.CancelledError: raise
            except Exception as error:
                print("Module agent failed (%s): %s" % (type(error).__name__, error))
            await asyncio.sleep_ms(self.settings["reportMilliseconds"])

    async def _install(self, context, manifest):
        try:
            updater = context.load("module_update.py")["ModuleUpdater"](self.status.ota_settings)
            await updater.install(context, manifest)
        finally: self.update_task = None

    def accept_wiring(self, response):
        with self.lock: self.wiring_commands.append(response)

    async def _wiring(self, context):
        sensor = self.status.latest("mcp9808")
        with open(image_boot.root_file("device_config.json")) as source: device = json.load(source)
        response = await context.post({"features": self.status.image["features"], "installId": self.status.image["installId"],
            "uniqueId": self.status.unique_id, "transport": device["wifi_transport"],
            "appliedRevision": self.status.saved_wiring["revision"], "wiring": self.status.wiring(),
            "celsius": sensor.get("celsius"), "sensorError": sensor.get("error"), "hardware": self.status.hardware()}, "configuration/report")
        await self.apply_wiring(response)

    async def apply_wiring(self, response):
        if response["revision"] != self.status.saved_wiring["revision"]:
            for name, target in (("fan", "fan"), ("mcp9808", "sensor")):
                if name not in self.specs: continue
                config = dict(self.specs[name]["config"])
                config.update(response["wiring"][target])
                await self.configure(name, config)
            self.status.saved_wiring = response
            with open(image_boot.file("wiring.json.new"), "w") as output: json.dump(response, output)
            os.rename(image_boot.file("wiring.json.new"), image_boot.file("wiring.json"))
            os.sync()

    async def _main(self):
        import asyncio
        for name, spec in self.specs.items():
            if name != "wifi" and spec["enabled"]: await self._restart(name)
        agent = asyncio.create_task(self._agent())
        try:
            while self.running:
                with self.lock:
                    commands, self.commands = self.commands, []
                    wiring, self.wiring_commands = self.wiring_commands, []
                for response in wiring: await self.apply_wiring(response)
                for command in commands:
                    try: await self._command(command)
                    except Exception as error:
                        self.processed_commands[command["module"]] = command["revision"]
                        self.command_errors[command["module"]] = (type(error).__name__ + ": " + str(error))[:self.settings["maxErrorCharacters"]]
                await asyncio.sleep_ms(self.settings["pollMilliseconds"])
        finally:
            if self.update_task is not None:
                self.update_task.cancel()
                try: await self.update_task
                except asyncio.CancelledError: pass
            agent.cancel()
            try: await agent
            except asyncio.CancelledError: pass
            for name in list(self.tasks): await self._stop_module(name)

    def run(self):
        paused = False
        try:
            while self.running:
                if "wifi" not in self.specs or not self.specs["wifi"]["enabled"]:
                    time.sleep_ms(self.settings["pollMilliseconds"])
                    continue
                context = Context(self, "wifi", self.specs["wifi"])
                with self.lock: self.contexts["wifi"] = context
                try: context.load(self.settings["catalog"]["wifi"]["entry"])["run"](context)
                except Exception as error:
                    context.phase = "backoff"
                    context.error = (type(error).__name__ + ": " + str(error))[:self.settings["maxErrorCharacters"]]
                    time.sleep(self.settings["retrySeconds"])
        except KeyboardInterrupt:
            paused = True
            context = self.contexts.get("wifi")
            if context is not None: context.phase = "stopped"
        finally:
            self.final_snapshot = {"modules": self.metadata(), "hardware": self.status.hardware(), "sensor": self.status.latest("mcp9808"), "fan": self.status.latest("fan")}
            if not paused: self.running = False
            while not paused and not self.finished: time.sleep_ms(self.settings["pollMilliseconds"])

    def resume_console(self):
        import machine
        self.resume_timer = machine.Timer(-1)
        self.resume_timer.init(mode=machine.Timer.ONE_SHOT, period=self.settings["consoleResumeMilliseconds"],
            callback=lambda timer: machine.schedule(lambda value: self.run(), None))
