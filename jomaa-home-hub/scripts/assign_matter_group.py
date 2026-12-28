#!/usr/bin/env python3
"""Apply one hub layout request under the same lock as light onboarding."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from hub_client import Driver, HubError
from light_layout import editing, register, unique_id


class Rooms:
    def __init__(self, layout):
        self.layout = layout

    @property
    def groups(self):
        return self.layout.setdefault("rooms", [])

    def room(self, identifier):
        for group in self.groups:
            if group["id"] == identifier:
                return group
        raise ValueError("Group not found")

    def check_name(self, name, current=None):
        for group in self.groups:
            if group is not current and group["name"].casefold() == name.casefold():
                raise ValueError("Group name already exists")

    def create(self, name):
        self.check_name(name)
        self.groups.append({"id": unique_id(name, self.layout), "name": name, "members": []})

    def rename(self, identifier, name):
        group = self.room(identifier)
        self.check_name(name, group)
        group["name"] = name

    def remove(self, identifier):
        self.groups.remove(self.room(identifier))
        self.replace_membership([identifier], [])

    def rename_device(self, identifier, name):
        for device in self.layout.get("devices", []):
            if device["id"] == identifier:
                device["name"] = name
                return
        raise ValueError("Device not found")

    def new_endpoints(self, node_id, endpoints, name):
        if not endpoints:
            raise ValueError("this device has no light or plug endpoints")
        for endpoint in endpoints:
            label = name if len(endpoints) == 1 else f"{name} {endpoint}"
            device = {"driver": Driver.MATTER.value, "id": unique_id(label, self.layout),
                      "name": label, "nodeId": node_id, "endpoint": endpoint}
            self.layout = register(self.layout, device, None, None)
            yield device["id"]

    def assign(self, node_id, endpoints, name, group_ids, target_ids):
        if set(group_ids).difference(room["id"] for room in self.groups):
            raise ValueError("selected group does not exist")
        devices = self.layout.get("devices", [])
        if node_id is None:
            ids = [device["id"] for device in devices if device["id"] in target_ids]
        else:
            ids = [device["id"] for device in devices
                   if device["driver"] == Driver.MATTER.value and device["nodeId"] == node_id]
            if group_ids and not ids:
                ids = list(self.new_endpoints(node_id, endpoints, name))
        self.replace_membership(ids, group_ids)

    def replace_membership(self, ids, destinations):
        for room in self.groups:
            remaining = [item for item in room["members"] if item not in ids]
            room["members"] = remaining + ids if room["id"] in destinations else remaining


def apply(config: Path, root: Path, body: dict) -> dict:
    with editing(root, config) as edit:
        rooms = Rooms(edit.layout)
        actions = {
            "assign": lambda: rooms.assign(body["nodeId"], body["endpoints"], body["name"],
                                           body["groupIds"], body["targetIds"]),
            "device.rename": lambda: rooms.rename_device(body["id"], body["name"]),
            "group.create": lambda: rooms.create(body["name"]),
            "group.rename": lambda: rooms.rename(body["id"], body["name"]),
            "group.delete": lambda: rooms.remove(body["id"]),
        }
        operation = actions.get(body["action"])
        if operation is None:
            raise ValueError("Unknown group action")
        operation()
        return edit.publish(rooms.layout)


if __name__ == "__main__":
    try:
        print(json.dumps(apply(Path(sys.argv[1]), Path(sys.argv[2]), json.load(sys.stdin))))
    except (HubError, ValueError, OSError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
