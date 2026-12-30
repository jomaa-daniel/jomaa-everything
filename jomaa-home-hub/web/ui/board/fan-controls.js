const modes = new Map([
  ["auto", { label: "Temperature curve", automatic: true }],
  ["manual", { label: "Manual PWM", automatic: false }],
]);
const polarities = new Map([
  ["normal", { label: "Normal", pwmInverted: false }],
  ["inverted", { label: "Inverted", pwmInverted: true }],
]);
const [defaultMode] = modes.keys();
export function populateFanControls(mode, polarity) {
  const option = ([value, choice]) => new Option(choice.label, value);
  mode.replaceChildren(...Array.from(modes, option));
  polarity.replaceChildren(...Array.from(polarities, option));
}
export function fanChoices(mode = defaultMode, pwmInverted = false) {
  const option = [...polarities].find(([, item]) => item.pwmInverted === pwmInverted);
  return { mode: modes.has(mode) ? mode : null, polarity: option?.[0] ?? null };
}
export function readFanControls(mode, polarity) {
  const control = modes.get(mode),
    output = polarities.get(polarity);
  return control && output ? { automatic: control.automatic, pwmInverted: output.pwmInverted } : null;
}
