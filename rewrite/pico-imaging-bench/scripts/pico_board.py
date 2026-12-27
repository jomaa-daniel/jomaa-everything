"""Wire protocol shared by the standalone setup commands and the image host."""
from enum import Enum


class Radio(Enum):
    EXTERNAL = "esp8285"
    NATIVE = "native"


ERASE_FILESYSTEM = ("import vfs,rp2; vfs.umount('/'); bdev=rp2.Flash(); "
             "vfs.VfsLfs2.mkfs(bdev,progsize=256); vfs.mount(vfs.VfsLfs2(bdev,progsize=256),'/')")
IDENTITY = ("import machine,binascii,json; "
            "print('JOMAA_SETUP:'+json.dumps({'uid':binascii.hexlify(machine.unique_id()).decode()}))")
