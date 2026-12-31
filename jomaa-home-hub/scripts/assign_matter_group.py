#!/usr/bin/env python3
"""Apply one hub layout request under the same lock as light onboarding."""

from __future__ import annotations

import json
import sys
from enum import Enum
from pathlib import Path

from hub_client import Driver, HubError
from light_layout import MAX_INTEGER, VALID_ID, check_room_name, editing, register, unique_id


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

    def create(self, name):
        check_room_name(self.groups, name)
        self.groups.append({"id": unique_id(name, self.layout), "name": name, "members": []})

    def rename(self, identifier, name):
        group = self.room(identifier)
        check_room_name(self.groups, name, group)
        group["name"] = name

    def remove(self, identifier):
        self.groups.remove(self.room(identifier))
        self.replace_membership([identifier], [])

    def rename_device(self, identifier, name):
        for device in Driver.GOVEE.devices(self.layout):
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
        for identifiers in (group_ids, target_ids):
            if not isinstance(identifiers, list) or not all(
                isinstance(value, str) and VALID_ID.fullmatch(value) for value in identifiers
            ):
                raise ValueError("Invalid target selection")
        if not isinstance(endpoints, list) or (node_id is None and (endpoints or not target_ids)):
            raise ValueError("Invalid light selection")
        if node_id is not None and (target_ids or not all(
            type(value) is int and 0 < value <= MAX_INTEGER for value in (node_id, *endpoints)
        )):
            raise ValueError("Invalid Matter selection")
        if set(group_ids).difference(room["id"] for room in self.groups):
            raise ValueError("selected group does not exist")
        if node_id is None:
            ids = [device["id"] for device in Driver.GOVEE.devices(self.layout) if device["id"] in target_ids]
            if set(target_ids).difference(ids):
                raise ValueError("Device not found")
        else:
            ids = [device["id"] for device in Driver.MATTER.devices(self.layout) if device["nodeId"] == node_id]
            if group_ids and not ids:
                ids = list(self.new_endpoints(node_id, endpoints, name))
        self.replace_membership(ids, group_ids)

    def replace_membership(self, ids, destinations):
        for room in self.groups:
            remaining = [item for item in room["members"] if item not in ids]
            room["members"] = remaining + ids if room["id"] in destinations else remaining


class LayoutAction(Enum):
    ASSIGN = "assign", Rooms.assign, ("nodeId", "endpoints", "name", "groupIds", "targetIds")
    RENAME_DEVICE = "device.rename", Rooms.rename_device, ("id", "name")
    CREATE = "group.create", Rooms.create, ("name",)
    RENAME = "group.rename", Rooms.rename, ("id", "name")
    DELETE = "group.delete", Rooms.remove, ("id",)

    def __new__(cls, code, operation, fields):
        action = object.__new__(cls)
        action._value_ = code
        action.operation = operation
        action.fields = fields
        return action

    def execute(self, rooms, body):
        if set(body) != {"action", *self.fields}:
            raise ValueError("Invalid group action fields")
        self.operation(rooms, *(body[key] for key in self.fields))


def apply(config: Path, root: Path, body: dict) -> dict:
    with editing(root, config) as edit:
        rooms = Rooms(edit.layout)
        try:
            action = LayoutAction(body["action"])
        except (ValueError, TypeError, KeyError):
            raise ValueError("Unknown group action") from None
        try:
            action.execute(rooms, body)
        except HubError as error:
            raise ValueError(str(error)) from error
        return edit.publish(rooms.layout)


if __name__ == "__main__":
    try:
        print(json.dumps(apply(Path(sys.argv[1]), Path(sys.argv[2]), json.load(sys.stdin))))
    except (HubError, ValueError, OSError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
