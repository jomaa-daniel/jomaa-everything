"""Capture and upload raw I2C bytes with separate sampling and upload tasks."""
import asyncio
import time


async def run(context):
    settings = context.config
    def factory(bus):
        return context.acquire_i2c({"bus": bus["id"], "sda": bus["sda"], "scl": bus["scl"],
            "frequencyHz": settings["frequencyHz"], "timeoutUs": settings["timeoutUs"]})
    capture = context.load("stream.py")["I2CCapture"](settings, factory)
    capture.buffer.sequences = context.runtime.counters.setdefault("i2c", capture.buffer.sequences)
    async def sample():
        elapsed, last = context.runtime.counters.get("i2cElapsed", 0), time.ticks_us()
        for bus in settings["buses"]: capture.buffer.pending[bus["id"]] = capture.buffer._empty(elapsed)
        while True:
            now = time.ticks_us()
            elapsed += time.ticks_diff(now, last)
            context.runtime.counters["i2cElapsed"] = elapsed
            last = now
            capture.sample(max(1, elapsed))
            context.ready({"elapsedUs": elapsed})
            await asyncio.sleep_ms(settings["sampleMilliseconds"])
    async def upload():
        buses = [bus["id"] for bus in settings["buses"]]
        index = 0
        pending = None
        retry = settings["retrySeconds"]
        while True:
            if pending is None:
                for _ in buses:
                    bus = buses[index]
                    index = (index + 1) % len(buses)
                    pending = capture.buffer.take(bus, context.boot_id)
                    if pending is not None: break
            if pending is None:
                await asyncio.sleep_ms(settings["idleMilliseconds"])
                continue
            try:
                await context.post(pending, "i2c")
                pending = None
                retry = settings["retrySeconds"]
                await asyncio.sleep_ms(settings["uploadMilliseconds"])
            except OSError:
                await asyncio.sleep(retry)
                retry = min(settings["retryMaxSeconds"], retry * 2)
    tasks = [context.spawn(sample()), context.spawn(upload())]
    try: await asyncio.gather(*tasks)
    finally:
        for task in tasks: task.cancel()
        for task in tasks:
            try: await task
            except asyncio.CancelledError: pass
