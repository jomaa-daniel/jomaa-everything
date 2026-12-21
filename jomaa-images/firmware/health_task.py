"""Publish health reports with an independent cadence and retry lifecycle."""
import asyncio
import gc
import time

MIN_INTERVAL = 15
MAX_INTERVAL = 3600


async def run(context):
    sequence = context.runtime.counters.get("health", 0)
    interval = context.config["intervalSeconds"]
    while True:
        gc.collect()
        heap = gc.mem_free()
        degraded = heap < context.config["lowHeapBytes"] or any(
            item.error is not None for item in context.runtime.contexts.values())
        payload = {"bootId": context.boot_id, "sequence": sequence, "firmware": context.firmware,
            "uptimeSeconds": max(0, context.runtime.uptime_ms) // 1000,
            "freeHeapBytes": heap, "ip": context.runtime.ip, "status": "degraded" if degraded else "healthy"}
        if heap < context.config["lowHeapBytes"]: payload["message"] = "Low free heap"
        elif degraded: payload["message"] = "A module is retrying"
        response = await context.post(payload, "health")
        sequence += 1
        context.runtime.counters["health"] = sequence
        context.ready({"sequence": sequence})
        interval = max(MIN_INTERVAL, min(MAX_INTERVAL, int(response["nextIntervalSeconds"])))
        context.runtime.set_config_value(context.name, "intervalSeconds", interval)
        await asyncio.sleep(interval)
