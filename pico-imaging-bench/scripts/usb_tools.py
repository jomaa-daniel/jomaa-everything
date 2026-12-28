"""Install pinned portable wheels with digest and archive-path checks."""
import hashlib
import io
import json
from pathlib import Path
import zipfile

PACKAGES = {"mpremote": "1.29.0", "pyserial": "3.5", "platformdirs": "4.14.5"}


def install(target, download):
    for package, version in PACKAGES.items():
        metadata = json.loads(download("https://pypi.org/pypi/%s/%s/json" % (package, version)))
        wheels = [item for item in metadata["urls"] if item["filename"].endswith("-none-any.whl")]
        if len(wheels) != 1:
            raise ValueError("could not find a portable wheel for " + package)
        wheel = wheels[0]
        payload = download(wheel["url"])
        if hashlib.sha256(payload).hexdigest() != wheel["digests"]["sha256"]:
            raise ValueError("USB tool download failed its SHA-256 check")
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            for member in archive.infolist():
                name = Path(member.filename)
                if (name.is_absolute() or ".." in name.parts or ".data" in name.parts
                        or (member.external_attr >> 16) & 0o170000 == 0o120000):
                    raise ValueError("unsafe USB tool archive")
            archive.extractall(target)
