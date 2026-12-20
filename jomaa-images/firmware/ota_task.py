"""Run full application OTA imaging as an independent module task."""
import asyncio
import image_boot
from module_runtime import CORE_MODULES


async def run(context):
    updater = context.load("ota.py")["OtaImage"](context.config)
    context.ready(successful=False)
    while True:
        if image_boot.state()["pending"] and not all(context.status.checks(None, context.runtime.ip).get(name) for name in CORE_MODULES):
            await asyncio.sleep_ms(context.runtime.settings["pollMilliseconds"])
            continue
        await updater.exchange(context, context.status, None, context.runtime.ip)
        context.ready()
        await asyncio.sleep_ms(context.config["pollMilliseconds"])
