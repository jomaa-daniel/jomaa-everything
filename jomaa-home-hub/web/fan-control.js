import { RequestScope } from "/home/request-scope.js";
import { $, element } from "./ui/board/dom.js";

function dutyHistory(samples) {
  const trace = $("fan-trace");
  const interval = $("fan-history").viewBox.baseVal.width / samples.length;
  let path = "",
    low = Infinity,
    high = -Infinity,
    total = 0,
    index = 0;
  for (const sample of samples) {
    low = Math.min(low, sample);
    high = Math.max(high, sample);
    total += sample;
    path += (index ? "V" : "M0 ") + (100 - sample) + "H" + ++index * interval;
  }
  trace.setAttribute("d", path);
  const labels = [
    index + (index === 1 ? " report" : " reports"),
    "Min " + low + "%",
    "Avg " + Math.round(total / index) + "%",
    "Max " + high + "%",
  ];
  $("fan-stats").replaceChildren(...labels.map((label) => element("span", label)));
}
function tachometer({ rpm, available, report }) {
  const node = $("fan-tach");
  if (rpm === null) {
    node.textContent = "Tach · " + (available ? "No reading" : "Unavailable");
    return;
  }
  const { gpio, pulses, elapsedMilliseconds, pulsesPerRevolution } = report.tach;
  const heading = pulses === 0 ? "No pulses" : rpm.toLocaleString() + " RPM";
  const detail = [
    "GP" + gpio,
    pulses + " pulses / " + elapsedMilliseconds + " ms",
    pulsesPerRevolution + " pulses/rev",
  ];
  node.replaceChildren(element("strong", "Tach · " + heading), element("span", detail.join(" · ")));
}
function history(fan) {
  dutyHistory(fan.recentDuty);
  tachometer(fan);
  const { gpio, frequencyHz, inverted, sequence } = fan.report;
  const facts = ["GP" + gpio, frequencyHz.toLocaleString() + " Hz", inverted ? "Inverted" : "Normal"];
  $("fan-pin").replaceChildren(element("span", facts.join(" · ")), element("span", "#" + sequence));
  $("fan-age").textContent = Math.floor(fan.ageMilliseconds / 1000) + " s ago";
}
function message({ fan, saving }) {
  if (saving) return "Sending PWM setting…";
  if (!fan) return "Waiting for a fan report";
  const target = fan.percentSetting + "%";
  if (!fan.available) return "Unavailable · Set " + target;
  if (fan.report.pausedByButton) return "Paused by button · 0% PWM · Resume at " + target;
  return "Reported " + fan.percentCurrent + "% · " + (fan.pending ? "Pending " : "Set ") + target;
}
class DutyEditor {
  slider = $("fan-duty");
  number = $("fan-percent");
  submit = $("fan-set");
  error = $("fan-error");
  controls = $("fan-controls");
  form = $("fan-form");
  status = $("fan-status");

  open(visible) {
    this.form.hidden = !visible;
    if (!visible) return;
    this.error.hidden = true;
    this.submit.hidden = true;
    $("fan-trace").removeAttribute("d");
    for (const field of [$("fan-stats"), $("fan-tach"), $("fan-pin"), $("fan-age")]) field.replaceChildren();
  }
  show(editor) {
    const { fan, saving } = editor;
    if (fan) {
      if (!editor.dirty || this.number.valueAsNumber === fan.percentSetting) {
        editor.dirty = false;
        this.number.value = String(fan.percentSetting);
        this.slider.value = this.number.value;
        this.submit.hidden = true;
      }
      history(fan);
    }
    this.status.textContent = message(editor);
    this.status.classList.toggle("pending", Boolean(fan?.pending || saving));
    this.controls.disabled = !fan?.available || saving;
  }
  edit(editor, source) {
    const immediate = source === this.slider;
    if (immediate) this.number.value = this.slider.value;
    const valid = this.number.validity.valid;
    if (!immediate && valid) this.slider.value = this.number.value;
    editor.dirty = this.number.valueAsNumber !== editor.fan.percentSetting;
    this.submit.disabled = !valid;
    this.submit.hidden = immediate || !editor.dirty;
    this.error.hidden = true;
  }
  unavailable(error) {
    this.controls.disabled = true;
    this.status.textContent = error.status === 404 ? "Waiting for a fan report" : "Could not read the Pico’s PWM";
  }
  rejected(reason) {
    this.submit.hidden = false;
    this.error.textContent = reason.message;
    this.error.hidden = false;
  }
}

// A selected fan owns both requests and its next poll. Switching boards retires all three together.
class Fan {
  scope = new RequestScope();
  reads = this.scope.operation();
  updates = this.scope.operation();
  saving = false;
  dirty = false;
  constructor(id, interval, view, api) {
    this.id = id;
    this.interval = interval;
    this.view = view;
    this.api = api;
    this.path = api.devicesPath + "/" + encodeURIComponent(id) + "/fan";
  }
  pause() {
    clearTimeout(this.timer);
    this.reads.cancel();
  }
  close() {
    this.pause();
    this.scope.reset();
  }
  poll() {
    clearTimeout(this.timer);
    if (document.hidden || this.saving) return;
    const delay = this.fan?.pollMilliseconds ?? this.interval;
    this.timer = setTimeout(() => this.refresh(), delay);
  }
  async refresh() {
    if (document.hidden || this.saving) return;
    this.pause();
    const job = this.reads.begin();
    try {
      const result = await this.api.client.request(this.path, { signal: job.signal });
      if (!job.isCurrent()) return;
      this.fan = result.fan;
      this.view.show(this);
      this.api.onReading(this.fan);
    } catch (error) {
      if (job.isCurrent() && !this.api.failsSession(error)) this.view.unavailable(error);
    } finally {
      if (job.isCurrent()) this.poll();
      job.finish();
    }
  }
  async submit() {
    const { number, slider } = this.view;
    if (this.saving || !this.dirty || !this.fan?.available || !number.validity.valid) return;
    this.pause();
    const job = this.updates.begin();
    const body = { percentSetting: number.valueAsNumber };
    const restore = document.activeElement === slider;
    this.saving = true;
    this.view.error.hidden = true;
    this.view.show(this);
    try {
      const saved = await this.api.client.request(this.path, { method: "PUT", body, signal: job.signal });
      if (job.isCurrent()) {
        this.fan = saved.fan;
        this.dirty = false;
      }
    } catch (error) {
      if (job.isCurrent() && !this.api.failsSession(error)) this.view.rejected(error);
    } finally {
      if (job.isCurrent()) {
        this.saving = false;
        this.view.show(this);
        if (restore && document.activeElement === document.body) slider.focus({ preventScroll: true });
        this.poll();
      }
      job.finish();
    }
  }
}

export function setupFanControl(client, devicesPath, failsSession, onReading) {
  const view = new DutyEditor();
  const api = { client, devicesPath, failsSession, onReading };
  let selected = null;
  view.controls.addEventListener("input", (event) => {
    if (selected?.fan) view.edit(selected, event.target);
  });
  view.slider.addEventListener("change", () => view.form.requestSubmit());
  view.form.addEventListener("submit", (event) => {
    event.preventDefault();
    void selected?.submit();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) selected?.pause();
    else void selected?.refresh();
  });
  return (id, interval) => {
    if ((selected?.id ?? null) === id) return;
    selected?.close();
    selected = id ? new Fan(id, interval, view, api) : null;
    view.open(!!selected);
    if (selected) {
      view.show(selected);
      void selected.refresh();
    }
  };
}
