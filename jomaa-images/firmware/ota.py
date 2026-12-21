"""Download verified application files and request a confirmed image boot."""
import binascii
import hashlib
import json
import os
import time
import image_boot

PROTOCOL_VERSION = 1
REPORT_ACTION = "image/report"
from module_runtime import FILE_ACTION
SETTINGS_FILE = "ota_settings.json"


class OtaImage:
    def __init__(self, settings):
        self.settings = dict(settings)
        self.sequence = 0
        self.due = time.ticks_ms()

    async def _report(self, client, status, capture, ip, phase, update_id=None, downloaded=0, message=None):
        response = await client.post({"protocol": PROTOCOL_VERSION, "sequence": self.sequence,
            "installId": status.image["installId"], "bootId": status.boot_id,
            "features": status.image["features"], "hardware": status.hardware(),
            "checks": status.checks(capture, ip), "phase": phase,
            "updateId": update_id, "downloadedBytes": downloaded, "message": message}, REPORT_ACTION)
        self.sequence += 1
        return response

    async def exchange(self, client, status, capture, ip):
        now = time.ticks_ms()
        if time.ticks_diff(now, self.due) < 0:
            return
        boot = image_boot.state()
        phase = "booting" if boot["pending"] else "failed" if boot["failure"] else "ready"
        update_id = boot["imageId"] if boot["pending"] else boot["failure"]["imageId"] if boot["failure"] else None
        message = boot["failure"]["message"] if boot["failure"] else None
        response = await self._report(client, status, capture, ip, phase, update_id, message=message)
        if boot["pending"] and response.get("confirm") is True:
            image_boot.confirm(update_id)
        if phase == "failed":
            image_boot.clear_failure()
        manifest = response.get("manifest")
        if manifest is not None:
            try:
                await self._download(client, status, capture, ip, manifest)
            except Exception as error:
                message = "%s: %s" % (type(error).__name__, error)
                image_boot.fail(manifest["id"], message)
                await self._report(client, status, capture, ip, "failed", manifest["id"], message=message)
                image_boot.clear_failure()
        self.due = time.ticks_add(now, self.settings["pollMilliseconds"])

    def _manifest(self, value):
        if not isinstance(value, dict) or not image_boot.valid_id(value.get("id")) or not isinstance(value.get("files"), list):
            raise ValueError("Invalid image manifest")
        files = value["files"]
        if not files or len(files) > self.settings["maxFiles"]:
            raise ValueError("Invalid image file count")
        names, total = set(), 0
        for item in files:
            if not isinstance(item, dict) or not image_boot.valid_name(item.get("name")) or item["name"] in names:
                raise ValueError("Invalid image filename")
            names.add(item["name"])
            if type(item.get("size")) is not int or not 0 < item["size"] <= self.settings["maxFileBytes"]:
                raise ValueError("Invalid image file size")
            digest = item.get("sha256")
            if not isinstance(digest, str) or len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
                raise ValueError("Invalid image file digest")
            total += item["size"]
        if not {"app.py", "module_runtime.py", "module_update.py", "modules.json", "module_settings.json", "image_status.py", "image.json", "wiring.json", "ota.py", "ota_settings.json"}.issubset(names) or total > self.settings["maxBundleBytes"] or value.get("totalBytes") != total:
            raise ValueError("Incomplete or oversized image")
        return value

    def _cleanup(self, keep):
        for name in os.listdir(image_boot.root_file("")):
            if not name.startswith("ota_") or not image_boot.valid_id(name[4:]) or image_boot.root_file(name) in keep:
                continue
            try:
                with open(image_boot.root_file(name + "/ota_manifest.json")) as source:
                    manifest = json.load(source)
                if manifest["id"] != name[4:]:
                    continue
                for item in manifest["files"]:
                    if not image_boot.valid_name(item["name"]):
                        continue
                    for filename in (item["name"], item["name"] + ".part"):
                        try: os.remove(image_boot.root_file(name + "/" + filename))
                        except OSError: pass
                os.remove(image_boot.root_file(name + "/ota_manifest.json"))
                os.rmdir(image_boot.root_file(name))
            except (OSError, ValueError, KeyError):
                pass

    async def _download(self, client, status, capture, ip, value):
        manifest = self._manifest(value)
        boot = image_boot.state()
        folder = image_boot.root_file("ota_" + manifest["id"])
        keep = {image_boot.root_file(slot) for slot in (boot["active"], boot["previous"]) if slot is not None}
        for slot in (boot["active"], boot["previous"]):
            if slot is None: continue
            with open(image_boot.root_file(slot + "/modules.json")) as source: modules = json.load(source)["modules"]
            keep.update(spec["directory"] for spec in modules.values() if spec["directory"] is not None)
        self._cleanup(keep)
        image_boot.begin(manifest["id"])
        try:
            os.mkdir(folder)
        except OSError:
            raise ValueError("Could not create the image slot")
        with open(folder + "/ota_manifest.json", "w") as output:
            json.dump(manifest, output)
            output.flush()
        os.sync()
        started, downloaded = time.ticks_ms(), 0
        for item in manifest["files"]:
            digest = hashlib.sha256()
            offset = 0
            with open(folder + "/" + item["name"] + ".part", "wb") as output:
                while offset < item["size"]:
                    if time.ticks_diff(time.ticks_ms(), started) > self.settings["downloadSeconds"] * 1000:
                        raise ValueError("Image download deadline exceeded")
                    status.tick(ip)
                    try:
                        chunk = await client.post({"imageId": manifest["id"], "name": item["name"], "offset": offset}, FILE_ACTION)
                    except Exception as error:
                        raise RuntimeError("Downloading %s at offset %d: %s: %s" % (item["name"], offset, type(error).__name__, error))
                    data = chunk.get("data")
                    if chunk.get("imageId") != manifest["id"] or chunk.get("name") != item["name"] or chunk.get("offset") != offset or not isinstance(data, str) or len(data) % 2 or len(data) > self.settings["chunkBytes"] * 2:
                        raise ValueError("Invalid image file chunk")
                    raw = binascii.unhexlify(data)
                    if not raw or offset + len(raw) > item["size"]:
                        raise ValueError("Invalid image file length")
                    output.write(raw)
                    digest.update(raw)
                    offset += len(raw)
                    downloaded += len(raw)
                output.flush()
            if binascii.hexlify(digest.digest()).decode() != item["sha256"]:
                raise ValueError("Image checksum mismatch: " + item["name"])
            os.rename(folder + "/" + item["name"] + ".part", folder + "/" + item["name"])
            await self._report(client, status, capture, ip, "downloading", manifest["id"], downloaded)
        with open(folder + "/ota_manifest.json", "w") as output:
            json.dump(manifest, output)
            output.flush()
        os.sync()
        response = await self._report(client, status, capture, ip, "staged", manifest["id"], downloaded)
        if response.get("activate") is not True:
            raise ValueError("The hub did not authorize image activation")
        await client.close_network()
        await client.activate_image(manifest["id"])
