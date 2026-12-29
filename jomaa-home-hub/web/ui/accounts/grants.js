import { element, notify } from "../dom.js";

function homePicker({ scope, homes }, grants, identity) {
  const select = element("select");
  select.dataset.scope = scope.id;
  select.setAttribute("aria-label", `${identity} ${scope.name} home`);
  const options = new Map([
    [new Option("No access", ""), null],
    ...homes.map((home) => [new Option(home.name, home.id), home]),
  ]);
  select.append(...options.keys());
  const assigned = grants.filter((grant) => grant.scopes.includes(scope.id));
  if (assigned.length === 1) select.value = assigned[0].node;
  if (assigned.length > 1) {
    const choose = new Option("Choose one home", "", true, true);
    choose.disabled = true;
    select.prepend(choose);
  }
  const label = element("label");
  label.append(element("span", scope.name + " home"), select);
  return {
    label,
    control: select,
    choice: () => ({ scope, home: options.get(select.selectedOptions[0]) }),
    save: () => {
      const saved = select.selectedIndex;
      return () => (select.selectedIndex = saved);
    },
  };
}

function permission(scope, home, grants, prefix) {
  const box = element("input");
  box.type = "checkbox";
  box.dataset.node = home.id;
  box.dataset.scope = scope.id;
  box.checked = grants.some((grant) => grant.node === home.id && grant.scopes.includes(scope.id));
  box.setAttribute("aria-label", `${prefix} ${scope.name} at ${home.name}`);
  const label = element("label");
  label.append(box, element("span", `${scope.name} · ${home.name}`));
  return {
    label,
    control: box,
    choice: () => ({ scope, home: box.checked ? home : null }),
    save: () => {
      const saved = box.checked;
      return () => (box.checked = saved);
    },
  };
}

export function bindGrants(container, directory, grants, identity, prefix, commit) {
  const choices = directory.options.flatMap((option) =>
    option.single
      ? [homePicker(option, grants, identity)]
      : option.homes.map((home) => permission(option.scope, home, grants, prefix)),
  );
  const lock = (value) => {
    for (const item of choices) item.control.disabled = value;
  };
  container.replaceChildren(...choices.map((item) => item.label));
  for (const item of choices) {
    let restore = item.save();
    item.control.onchange = async () => {
      lock(true);
      try {
        if (await commit(directory.grantsFor(choices.map((item) => item.choice())))) restore = item.save();
        else restore();
      } catch (error) {
        restore();
        notify(error.message);
      } finally {
        lock(false);
      }
    };
  }
}
