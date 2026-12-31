import { $, notify } from "../dom.js";
import { presentMatter, presentReporter, presentGovee } from "./facts.js";

export function bindDetails({ gateway, scope, refresh, fail }) {
  const edit = scope.operation();
  const form = $("edit-form"),
    submit = form.querySelector("button"),
    choice = $("matter-group"),
    interval = $("device-interval");
  let device,
    groups,
    dirty = false,
    saving = false;
  function render() {
    for (const panel of [$("detail"), $("matter-detail"), $("govee-detail")]) panel.hidden = true;
    submit.disabled = saving;
    device?.profile.inspect(
      {
        govee: presentGovee,
        matter: (item) => presentMatter(item, groups, dirty, saving),
        reporter: (item) => presentReporter(item, dirty),
      },
      device,
    );
  }
  function show(selected, available) {
    if (selected?.key !== device?.key) {
      edit.cancel();
      dirty = saving = false;
    }
    device = selected;
    groups = available;
    render();
  }
  function save(send, message) {
    if (saving || !device) return;
    saving = true;
    render();
    void edit.run(
      send,
      async (_, request) => {
        dirty = false;
        await refresh();
        if (request.isCurrent()) notify(message, true);
      },
      fail,
      () => {
        saving = false;
        render();
      },
    );
  }
  choice.onchange = interval.oninput = () => (dirty = true);
  $("matter-group-form").onsubmit = (event) => {
    event.preventDefault();
    const [option] = choice.selectedOptions;
    if (!option || option.disabled || !device?.lightEndpoints?.length) return;
    const group = groups.find((item) => item.id === option.value);
    if (option.value && !group) return;
    save((signal) => gateway.setGroup(device, group?.id ?? null, signal), "Matter device group saved.");
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (device?.reporterId)
      save((signal) => gateway.setInterval(device.id, Number(interval.value), signal), "Device saved.");
  };
  return { show, reset: () => show(undefined, []) };
}
