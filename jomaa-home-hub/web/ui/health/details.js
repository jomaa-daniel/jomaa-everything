import { $, notify } from "../dom.js";
import { presentMatter, presentReporter, presentGovee } from "./facts.js";

export function bindDetails({ gateway, scope, refresh, fail }) {
  const edit = scope.operation();
  const submit = $("edit-form").querySelector("button");
  const choice = $("matter-group");
  const interval = $("device-interval");
  let device, groups, dirty, saving;
  const presenters = {
    reporter: () => presentReporter(device, dirty),
    govee: presentGovee,
    matter: () => presentMatter(device, groups, dirty, saving),
  };
  function reset() {
    edit.cancel();
    saving = dirty = submit.disabled = false;
    device = undefined;
  }
  function render() {
    $("detail").hidden = $("matter-detail").hidden = $("govee-detail").hidden = true;
    submit.disabled = saving;
    device?.profile.inspect(presenters, device);
  }
  function write(save, message) {
    if (saving || !device) return;
    saving = true;
    render();
    return edit.run(
      save,
      async (_, operation) => {
        dirty = false;
        await refresh();
        if (operation.isCurrent()) notify(message, true);
      },
      fail,
      () => {
        saving = false;
        render();
      },
    );
  }
  choice.onchange = interval.oninput = () => {
    dirty = true;
  };
  $("matter-group-form").onsubmit = (event) => {
    event.preventDefault();
    if (choice.selectedOptions[0]?.disabled || !device?.lightEndpoints?.length) return;
    void write(() => gateway.setGroup(device, choice.value || null), "Matter device group saved.");
  };
  $("edit-form").onsubmit = (event) => {
    event.preventDefault();
    if (device?.reporterId) void write(() => gateway.setInterval(device.id, Number(interval.value)), "Device saved.");
  };
  return {
    reset,
    show(selected, available) {
      if (selected?.key !== device?.key) reset();
      device = selected;
      groups = available;
      render();
    },
  };
}
