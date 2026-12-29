const curve = { value: "auto", label: "Temperature curve", automatic: true };
const modes = [curve, { value: "manual", label: "Manual PWM", automatic: false }];
const polarities = [
  { value: "normal", label: "Normal", pwmInverted: false },
  { value: "inverted", label: "Inverted", pwmInverted: true },
];

export function populateFanControls(mode, polarity) {
  const option = ({ label, value }) => new Option(label, value);
  mode.replaceChildren(...modes.map(option));
  polarity.replaceChildren(...polarities.map(option));
}

function modeFor(value) {
  return modes.find((option) => option.value === value);
}

export function fanChoices(mode = curve.value, pwmInverted = false) {
  return {
    mode: modeFor(mode)?.value ?? null,
    polarity: polarities.find((option) => option.pwmInverted === pwmInverted)?.value ?? null,
  };
}

export function readFanControls(mode, polarity) {
  const control = modeFor(mode);
  const output = polarities.find((option) => option.value === polarity);
  if (!control || !output) return null;
  return { automatic: control.automatic, pwmInverted: output.pwmInverted };
}
