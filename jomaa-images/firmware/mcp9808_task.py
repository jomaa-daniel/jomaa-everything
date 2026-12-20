"""Sample an independently configured MCP9808 module."""
import asyncio


async def run(context):
    config = context.config
    if not config["enabled"]:
        context.ready({"celsius": None, "error": None, "hardware": None})
        while True: await asyncio.sleep_ms(config["sampleMilliseconds"])
    sensor = context.load("mcp9808.py")["MCP9808"](config, context.acquire_i2c(config))
    context.ready({"celsius": None, "error": None, "hardware": sensor.hardware()}, successful=False)
    while True:
        context.ready({"celsius": sensor.read(), "error": None, "hardware": sensor.hardware()})
        await asyncio.sleep_ms(config["sampleMilliseconds"])
