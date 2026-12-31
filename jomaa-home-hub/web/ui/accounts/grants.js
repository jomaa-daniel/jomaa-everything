import { element, group, labeled, notify } from "../dom.js";

function homePicker({ scope, homes }, grants, identity) {
  const control = labeled("select", identity + " " + scope.name + " home");
  control.dataset.scope = scope.id;
  const choices = new Map([[new Option("No access", ""), null]]);
  for (const home of homes) choices.set(new Option(home.name, home.id), home);
  control.append(...choices.keys());
  const granted = grants.filter((grant) => grant.scopes.includes(scope.id));
  if (granted.length === 1) control.value = granted[0].node;
  if (granted.length > 1)
    control.prepend(Object.assign(new Option("Choose one home", "", true, true), { disabled: true }));
  let saved = control.selectedIndex;
  return {
    control,
    label: group("label", "", element("span", scope.name + " home"), control),
    read: () => ({ scope, home: choices.get(control.selectedOptions[0]) }),
    settle(ok) {
      if (ok) saved = control.selectedIndex;
      else control.selectedIndex = saved;
    },
  };
}
function permission(scope, home, grants, prefix) {
  let saved = grants.some((grant) => grant.node === home.id && grant.scopes.includes(scope.id));
  const control = labeled("input", `${prefix} ${scope.name} at ${home.name}`, { type: "checkbox", checked: saved });
  Object.assign(control.dataset, { node: home.id, scope: scope.id });
  return {
    control,
    label: group("label", "", control, element("span", scope.name + " · " + home.name)),
    read: () => ({ scope, home: control.checked ? home : null }),
    settle(ok) {
      if (ok) saved = control.checked;
      else control.checked = saved;
    },
  };
}
export function bindGrants(container, directory, grants, identity, prefix, commit) {
  const choices = directory.options.flatMap((option) =>
    option.single
      ? homePicker(option, grants, identity)
      : option.homes.map((home) => permission(option.scope, home, grants, prefix)),
  );
  container.replaceChildren(...choices.map((item) => item.label));
  for (const choice of choices) {
    choice.control.onchange = async () => {
      for (const item of choices) item.control.disabled = true;
      let accepted = false;
      try {
        accepted = await commit(directory.grantsFor(choices.map((item) => item.read())));
      } catch (error) {
        notify(error.message);
      } finally {
        choice.settle(accepted);
        for (const item of choices) item.control.disabled = false;
      }
    };
  }
}
