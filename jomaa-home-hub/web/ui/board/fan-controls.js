const curve = { value: "auto", automatic: true };
const modes = [curve, { value: "manual", automatic: false }];
const polarities = [
  { value: "normal", pwmInverted: false },
  { value: "inverted", pwmInverted: true },
];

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
