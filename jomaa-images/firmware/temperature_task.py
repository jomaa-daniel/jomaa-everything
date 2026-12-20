"""Sample the internal temperature sensor in its own task."""
import asyncio
import machine


async def run(context):
    config = context.config
    adc = machine.ADC(config["temperatureAdc"])
    while True:
        voltage = adc.read_u16() * config["referenceVolts"] / 65535
        celsius = config["referenceCelsius"] - (voltage - config["referenceSensorVolts"]) / config["voltsPerCelsius"]
        context.ready({"celsius": celsius})
        await asyncio.sleep_ms(config["sampleMilliseconds"])
