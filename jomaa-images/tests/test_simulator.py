"""Exercise the actual USB firmware with simulated registers, timer and pins."""
import json
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]
CONFIG = json.loads((ROOT / 'jomaa-images/config.json').read_text())


class SimulatorTests(unittest.TestCase):
    def simulate(self, encoder=False, strip=False, button=None, fan=True, switch=None, **changes):
        payload = {"transport": CONFIG["defaultWifiTransport"], "wiring": {"sensor": {"enabled": True, "bus": 0, "sda": 4, "scl": 5, "address": 24},
                              "fan": {"enabled": fan, "pwm": 15, "tach": 14},
                              "encoder": {"enabled": encoder, "clk": 20, "dt": 21},
                              "strip": {"enabled": strip, "data": 18, "pixels": 37, "color": "#d72946"}},
                   "fans": [{"supplyVolts": 12, "ratedVolts": 12, "override": None, "pwm": 15, "tach": 14}, {"supplyVolts": 0, "ratedVolts": 12, "override": None, "pwm": 22, "tach": None}],
                   "automatic": True, "pwmInverted": False, "sensorPowered": True, "temperature": 40, "percent": 30,
                   "encoderPowered": False, "encoderSteps": 0, **changes}
        if button:
            payload["wiring"]["button"] = {"gpio": CONFIG["button"]["gpio"], "target": button}
        if switch:
            payload["wiring"]["encoder"].update(switch)
        return json.loads(subprocess.check_output(CONFIG["simulation"]["command"], cwd=ROOT,
                                                  input=json.dumps(payload), text=True))

    def test_encoder_translates_both_directions_only_when_powered(self):
        for steps in (-3, 4):
            result = self.simulate(encoder=True, encoderPowered=True, encoderSteps=steps)
            self.assertEqual(result["encoder"], {"position": steps, "clk": 1, "dt": 1})
        self.assertIsNone(self.simulate(encoder=True, encoderSteps=3)["encoder"])

    def test_strip_decodes_the_firmware_frame_on_the_assigned_pin(self):
        self.assertIsNone(self.simulate()["strip"])
        self.assertEqual(self.simulate(strip=True)["strip"], {"gpio": 18, "pixels": 37, "color": "#d72946"})

    def test_shaft_clicks_use_the_button_driver_independently_of_rotation(self):
        for target in (None, "fan", "strip"):
            switch = {"sw": 19}
            if target:
                switch["target"] = target
            for clicks in (1, 2):
                result = self.simulate(encoder=True, switch=switch, encoderPowered=True, encoderSteps=-3,
                                       encoderClicks=clicks, strip=True, automatic=False, percent=46)
                self.assertEqual(result["encoder"], {"position": -3, "clk": 1, "dt": 1, "sw": 1, "clicks": clicks})
                self.assertEqual(result["fans"][0]["percent"], 0 if target == "fan" and clicks == 1 else 46)
                self.assertEqual(result["strip"]["color"], "#000000" if target == "strip" and clicks == 1 else "#d72946")

    def test_register_decode_and_temperature_response(self):
        cold = self.simulate(temperature=-10.5)
        self.assertEqual((cold["raw"], cold["temperature"]), (0x1f58, -10.5))
        self.assertEqual(cold["fans"][0]["percent"], 0)
        hot = self.simulate(temperature=70)
        self.assertEqual(hot["fans"][0]["rpm"], CONFIG["simulation"]["maxRpm"])
        self.assertEqual(hot["fans"][1]["motorRpm"], 0)
        self.assertIsNone(hot["fans"][1]["rpm"])

    def test_shared_pwm_and_independent_channels(self):
        result = self.simulate(fans=[
            {"supplyVolts": 12, "ratedVolts": 12, "pwm": 15, "tach": 14, "override": 25},
            {"supplyVolts": 12, "ratedVolts": 12, "pwm": 15, "tach": None, "override": 25},
            {"supplyVolts": 12, "ratedVolts": 12, "pwm": 22, "tach": None, "override": None},
        ])
        self.assertEqual([fan["percent"] for fan in result["fans"]], [25, 25, 50])
        self.assertEqual(result["fans"][0]["tach"]["pulses"], 20)
        self.assertEqual(result["transfers"][-1]["bytes"], [2, 128])

    def test_button_stops_shared_pwm_and_restores_saved_duty(self):
        fans = [{"supplyVolts": 12, "ratedVolts": 12, "pwm": gpio, "tach": None, "override": None}
                for gpio in (15, 15, 21)]
        paused = self.simulate(button="fan", buttonClicks=1, automatic=False, percent=46, fans=fans)["fans"]
        self.assertEqual([fan["percent"] for fan in paused], [0, 0, 46])
        self.assertEqual([fan["motorRpm"] for fan in paused[:2]], [0, 0])
        self.assertTrue(paused[0]["pausedByButton"])
        resumed = self.simulate(button="fan", buttonClicks=2, automatic=False, percent=46, fans=fans)["fans"]
        self.assertEqual([fan["percent"] for fan in resumed], [46, 46, 46])
        self.assertGreater(resumed[0]["motorRpm"], 0)
        self.assertNotIn("pausedByButton", resumed[0])

    def test_button_toggles_strip_frames_without_changing_fan_pwm(self):
        fans = [{"supplyVolts": 12, "ratedVolts": 12, "pwm": 15, "tach": 14, "override": None}]
        for clicks, color in ((1, "#000000"), (2, "#d72946")):
            result = self.simulate(strip=True, button="strip", buttonClicks=clicks,
                                   automatic=False, percent=46, fans=fans)
            self.assertEqual(result["strip"]["color"], color)
            self.assertEqual(result["buttonPaused"], clicks == 1)
            self.assertEqual(result["fans"][0]["percent"], 46)
        standalone = self.simulate(strip=True, button="strip", fan=False, fans=[], buttonClicks=1)
        self.assertEqual(standalone["strip"]["color"], "#000000")

    def test_manual_and_sensor_failure(self):
        result = self.simulate(automatic=False)
        self.assertEqual(result["fans"][0]["percent"], 30)
        self.assertEqual(result["fans"][0]["rpm"], 720)
        missing = self.simulate(sensorPowered=False)
        self.assertIsNone(missing["temperature"])
        self.assertIsNotNone(missing["error"])
        self.assertEqual(missing["fans"][0]["percent"], 100)

    def test_direct_pwm_uses_the_gpio_signal_for_motor_and_tach(self):
        for inverted, requested, signal in [(True, 100, 0), (True, 25, 75), (False, 100, 100)]:
            with self.subTest(inverted=inverted, requested=requested):
                fan = self.simulate(automatic=False, pwmInverted=inverted, percent=requested)["fans"][0]
                rpm = CONFIG["simulation"]["maxRpm"] * signal // 100
                self.assertEqual((fan["percent"], fan["signalPercent"]), (requested, signal))
                self.assertEqual((fan["motorRpm"], fan["rpm"]), (rpm, rpm))

    def test_voltage_and_pwm_reduce_motor_speed_and_tach_together(self):
        result = self.simulate(automatic=False, percent=25, fans=[
            {"supplyVolts": 9, "ratedVolts": 12, "pwm": 15, "tach": 14, "override": None},
        ])
        fan = result["fans"][0]
        self.assertEqual(fan["signalPercent"], 25)
        self.assertEqual(fan["motorRpm"], 450)
        self.assertEqual(fan["rpm"], 450)
