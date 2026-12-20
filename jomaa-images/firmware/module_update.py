"""Load verified module packages without restarting unrelated tasks."""
import binascii
import hashlib
import json
import os
import time
import image_boot
from module_runtime import FILE_ACTION


class ModuleUpdater:
    def __init__(self, settings): self.settings = settings

    async def install(self, context, manifest):
        descriptor = manifest["module"]
        if not isinstance(descriptor, dict) or descriptor["id"] not in context.runtime.settings["catalog"]:
            raise ValueError("Invalid module package")
        names = {item["name"] for item in manifest["files"]}
        if "module.json" not in names or context.runtime.settings["catalog"][descriptor["id"]]["entry"] not in names:
            raise ValueError("Incomplete module package")
        if not image_boot.valid_id(manifest["id"]) or any(not image_boot.valid_name(item["name"]) for item in manifest["files"]):
            raise ValueError("Invalid module filenames")
        folder = image_boot.root_file("ota_" + manifest["id"])
        image_boot.begin(manifest["id"])
        downloaded = 0
        try:
            os.mkdir(folder)
            with open(folder + "/ota_manifest.json", "w") as output: json.dump(manifest, output)
            started = time.ticks_ms()
            for item in manifest["files"]:
                if not 0 < item["size"] <= self.settings["maxFileBytes"]: raise ValueError("Invalid module file size")
                digest, offset = hashlib.sha256(), 0
                with open(folder + "/" + item["name"], "wb") as output:
                    while offset < item["size"]:
                        if time.ticks_diff(time.ticks_ms(), started) > self.settings["downloadSeconds"] * 1000:
                            raise ValueError("Module download deadline exceeded")
                        chunk = await context.post({"imageId": manifest["id"], "name": item["name"], "offset": offset}, FILE_ACTION)
                        if chunk["imageId"] != manifest["id"] or chunk["name"] != item["name"] or chunk["offset"] != offset:
                            raise ValueError("Invalid module file response")
                        data = binascii.unhexlify(chunk["data"])
                        if not data or offset + len(data) > item["size"]: raise ValueError("Invalid module file length")
                        output.write(data)
                        digest.update(data)
                        offset += len(data)
                        downloaded += len(data)
                    output.flush()
                if binascii.hexlify(digest.digest()).decode() != item["sha256"]:
                    raise ValueError("Module checksum mismatch")
            os.sync()
            for item in manifest["files"]:
                if item["name"].endswith(".py"):
                    with open(folder + "/" + item["name"]) as source: compile(source.read(), item["name"], "exec")
            await context.runtime.apply_module(descriptor, folder, manifest["id"])
            context.runtime.last_update["downloadedBytes"] = downloaded
        except Exception as error:
            context.runtime.last_update = {"id": manifest["id"], "module": descriptor["id"], "status": "failed",
                "error": (type(error).__name__ + ": " + str(error))[:context.runtime.settings["maxErrorCharacters"]], "downloadedBytes": downloaded}
        finally: image_boot.finish_transfer(manifest["id"])
