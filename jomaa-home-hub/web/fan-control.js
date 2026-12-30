import { RequestScope } from "/home/request-scope.js";
import { $, element } from "./ui/board/dom.js";

const waiting = "Waiting for a fan report";
function showDuty(samples) {
  const count = samples.length;
  const width = $("fan-history").viewBox.baseVal.width / count;
  const path = samples.map((value, index) => `${index ? "V" : "M0 "}${100 - value}H${(index + 1) * width}`);
  $("fan-trace").setAttribute("d", path.join(""));
  const average = Math.round(samples.reduce((sum, value) => sum + value, 0) / count);
  const stats = [
    count + (count === 1 ? " report" : " reports"),
    `Min ${Math.min(...samples)}%`,
    `Avg ${average}%`,
    `Max ${Math.max(...samples)}%`,
  ];
  $("fan-stats").replaceChildren(...stats.map((text) => element("span", text)));
}

function history({ recentDuty, rpm, report, available, ageMilliseconds }) {
  showDuty(recentDuty);
  const { tach, gpio, frequencyHz, inverted, sequence } = report;
  const polarity = inverted ? "Inverted" : "Normal";
  const settings = `GP${gpio} · ${frequencyHz.toLocaleString()} Hz · ${polarity}`;
  $("fan-pin").replaceChildren(element("span", settings), element("span", "#" + sequence));
  $("fan-age").textContent = Math.floor(ageMilliseconds / 1000) + " s ago";
  const value = $("fan-tach");
  if (rpm === null) {
    value.textContent = available ? "Tach · No reading" : "Tach · Unavailable";
    return;
  }
  const heading = tach.pulses === 0 ? "No pulses" : rpm.toLocaleString() + " RPM";
  const reading = `GP${tach.gpio} · ${tach.pulses} pulses / ${tach.elapsedMilliseconds} ms · ${tach.pulsesPerRevolution} pulses/rev`;
  value.replaceChildren(element("strong", "Tach · " + heading), element("span", reading));
}

function message({ saving, fan }) {
  if (saving) return "Sending PWM setting…";
  if (!fan) return waiting;
  const { available, percentSetting, percentCurrent, pending, report } = fan;
  if (!available) return `Unavailable · Set ${percentSetting}%`;
  if (report.pausedByButton) return `Paused by button · 0% PWM · Resume at ${percentSetting}%`;
  return `Reported ${percentCurrent}% · ${pending ? "Pending" : "Set"} ${percentSetting}%`;
}

export function setupFanControl(client, devicesPath, failsSession, onReading) {
  const form = $("fan-form"),
    controls = $("fan-controls"),
    slider = $("fan-duty"),
    number = $("fan-percent");
  const submit = $("fan-set"),
    status = $("fan-status"),
    error = $("fan-error");
  const requests = new RequestScope();
  const read = requests.operation(),
    write = requests.operation();
  let selected = null,
    timer;
  function render() {
    const { fan, saving } = selected;
    controls.disabled = !fan?.available || saving;
    status.textContent = message(selected);
    status.classList.toggle("pending", !!(saving || fan?.pending));
    if (!fan) return;
    if (!selected.dirty || fan.percentSetting === number.valueAsNumber) {
      selected.dirty = false;
      number.value = slider.value = String(fan.percentSetting);
      submit.hidden = true;
    }
    history(fan);
  }
  function pause() {
    clearTimeout(timer);
    read.cancel();
  }
  function schedule() {
    clearTimeout(timer);
    if (!document.hidden && selected) timer = setTimeout(refresh, selected.fan?.pollMilliseconds ?? selected.interval);
  }
  function refresh() {
    if (!selected || document.hidden || selected.saving) return;
    clearTimeout(timer);
    return read.run(
      (signal) => client.get(selected.path, signal),
      ({ fan }) => {
        selected.fan = fan;
        render();
        onReading(fan);
      },
      (reason) => {
        if (failsSession(reason)) return;
        controls.disabled = true;
        status.textContent = reason.status === 404 ? waiting : "Could not read the Pico’s PWM";
      },
      schedule,
    );
  }
  controls.oninput = ({ target }) => {
    if (!selected?.fan) return;
    if (target === slider) number.value = slider.value;
    else if (number.validity.valid) slider.value = number.value;
    selected.dirty = number.valueAsNumber !== selected.fan.percentSetting;
    submit.disabled = !number.validity.valid;
    submit.hidden = !selected.dirty || target === slider;
    error.hidden = true;
  };
  slider.onchange = () => form.requestSubmit();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!selected?.fan?.available || selected.saving || !selected.dirty || !number.validity.valid) return;
    pause();
    const restore = document.activeElement === slider;
    const body = { percentSetting: number.valueAsNumber };
    selected.saving = true;
    error.hidden = true;
    render();
    void write.run(
      (signal) => client.request(selected.path, { method: "PUT", body, signal }),
      ({ fan }) => {
        selected.fan = fan;
        selected.dirty = false;
      },
      (reason) => {
        if (failsSession(reason)) return;
        submit.hidden = error.hidden = false;
        error.textContent = reason.message;
      },
      () => {
        selected.saving = false;
        render();
        if (restore && document.activeElement === document.body) slider.focus({ preventScroll: true });
        schedule();
      },
    );
  };
  document.addEventListener("visibilitychange", () => (document.hidden ? pause() : refresh()));
  return (id, interval) => {
    if ((selected?.id ?? null) === id) return;
    clearTimeout(timer);
    requests.reset();
    selected = null;
    form.hidden = !id;
    if (!id) return;
    selected = { id, interval, path: devicesPath + "/" + encodeURIComponent(id) + "/fan" };
    error.hidden = submit.hidden = true;
    $("fan-trace").removeAttribute("d");
    for (const field of [$("fan-stats"), $("fan-tach"), $("fan-pin"), $("fan-age")]) field.replaceChildren();
    render();
    void refresh();
  };
}
