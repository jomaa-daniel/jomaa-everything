"""Sample PWM and tachometer state independently of network uploads."""
import asyncio


async def run(context):
    config = context.config
    if not config["enabled"]:
        context.ready({"report": None, "hardware": None})
        while True: await asyncio.sleep_ms(config["pollMilliseconds"])
    settings = dict(config)
    settings["gpio"], settings["tachGpio"] = config["pwm"], config["tach"]
    fan = context.load("fan.py")["Fan"](context.boot_id, context.install_id, settings)
    context.on_close(fan.close)
    fan.sequence = context.runtime.counters.get("fan", 0)
    async def sample():
        while True:
            fan.install_id = context.install_id
            if fan.tach is not None: fan.measurement = fan.tach.sample()
            context.ready({"report": fan.state(), "hardware": fan.hardware()})
            await asyncio.sleep_ms(config["pollMilliseconds"])
    async def upload():
        pending = None
        retry = config["retrySeconds"]
        while True:
            if pending is None: pending = fan.state()
            try:
                response = await context.post(pending, "fan/report")
                fan.command(response["command"])
                fan.sequence += 1
                context.runtime.counters["fan"] = fan.sequence
                pending = None
                retry = config["retrySeconds"]
                await asyncio.sleep_ms(config["pollMilliseconds"])
            except OSError:
                await asyncio.sleep(retry)
                retry = min(config["retryMaxSeconds"], retry * 2)
    tasks = [context.spawn(sample()), context.spawn(upload())]
    try: await asyncio.gather(*tasks)
    finally:
        for task in tasks: task.cancel()
        for task in tasks:
            try: await task
            except asyncio.CancelledError: pass
