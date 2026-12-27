import { RequestScope } from "/home/request-scope.js";
const $ = (id) => document.getElementById(id);
const text = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });

function showHistory(fan) {
  const samples = fan.recentDuty;
  const average = samples.reduce((total, value) => total + value, 0) / samples.length;
  const width = $("fan-history").viewBox.baseVal.width / samples.length;
  const trace = samples.map((value, index) => `${index ? "V" : "M0 "}${100 - value}H${(index + 1) * width}`);
  $("fan-trace").setAttribute("d", trace.join(""));
  $("fan-stats").replaceChildren(
    text("span", `${samples.length} ${samples.length === 1 ? "report" : "reports"}`),
    text("span", `Min ${Math.min(...samples)}%`),
    text("span", `Avg ${Math.round(average)}%`),
    text("span", `Max ${Math.max(...samples)}%`),
  );
  const { gpio, frequencyHz, inverted, sequence, tach } = fan.report;
  const reading = $("fan-tach");
  if (fan.rpm === null) reading.textContent = fan.available ? "Tach · No reading" : "Tach · Unavailable";
  else {
    reading.replaceChildren(
      text("strong", tach.pulses === 0 ? "Tach · No pulses" : `Tach · ${fan.rpm.toLocaleString()} RPM`),
      text(
        "span",
        `GP${tach.gpio} · ${tach.pulses} pulses / ${tach.elapsedMilliseconds} ms · ${tach.pulsesPerRevolution} pulses/rev`,
      ),
    );
  }
  $("fan-pin").replaceChildren(
    text("span", `GP${gpio} · ${frequencyHz.toLocaleString()} Hz · ${inverted ? "Inverted" : "Normal"}`),
    text("span", `#${sequence}`),
  );
  $("fan-age").textContent = `${Math.floor(fan.ageMilliseconds / 1000)} s ago`;
}

export function setupFanControl(client, devicesPath, failsSession, onReading) {
  const form = $("fan-form");
  const controls = $("fan-controls");
  const slider = $("fan-duty");
  const percent = $("fan-percent");
  const submit = $("fan-set");
  const status = $("fan-status");
  const error = $("fan-error");
  let editor = null;
  let timer;
  const scope = new RequestScope();
  const reads = scope.operation();
  const changes = scope.operation();

  function render() {
    const { fan, dirty, saving } = editor;
    if (fan && (!dirty || percent.valueAsNumber === fan.percentSetting)) {
      editor.dirty = false;
      slider.value = percent.value = fan.percentSetting;
      submit.hidden = true;
    }
    controls.disabled = saving || !fan?.available;
    status.classList.toggle("pending", Boolean(saving || fan?.pending));
    status.textContent = saving
      ? "Sending PWM setting…"
      : !fan
        ? "Waiting for a fan report"
        : fan.available
          ? fan.report.pausedByButton
            ? `Paused by button · 0% PWM · Resume at ${fan.percentSetting}%`
            : `Reported ${fan.percentCurrent}% · ${fan.pending ? "Pending" : "Set"} ${fan.percentSetting}%`
          : `Unavailable · Set ${fan.percentSetting}%`;
    if (fan) showHistory(fan);
  }

  function schedule() {
    clearTimeout(timer);
    if (editor && !editor.saving && !document.hidden) {
      timer = setTimeout(read, editor.fan?.pollMilliseconds ?? editor.discoveryPoll);
    }
  }

  function stopRead() {
    reads.cancel();
    clearTimeout(timer);
  }

  async function read() {
    const current = editor;
    if (!current || current.saving || document.hidden) return;
    stopRead();
    const readback = reads.begin();
    try {
      const { fan } = await client.request(current.path, { signal: readback.signal });
      if (!readback.isCurrent()) return;
      current.fan = fan;
      render();
      onReading(fan);
    } catch (reason) {
      if (!readback.isCurrent()) return;
      if (failsSession(reason)) return;
      controls.disabled = true;
      status.textContent = reason.status === 404 ? "Waiting for a fan report" : "Could not read the Pico’s PWM";
    } finally {
      if (readback.isCurrent()) schedule();
      readback.finish();
    }
  }

  controls.addEventListener("input", ({ target }) => {
    if (!editor?.fan) return;
    if (target === slider) percent.value = slider.value;
    else if (percent.validity.valid) slider.value = percent.value;
    editor.dirty = percent.valueAsNumber !== editor.fan.percentSetting;
    submit.hidden = target === slider || !editor.dirty;
    submit.disabled = !percent.validity.valid;
    error.hidden = true;
  });
  slider.addEventListener("change", () => form.requestSubmit());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const current = editor;
    if (!current?.dirty || current.saving || !current.fan?.available || !percent.validity.valid) return;
    const percentSetting = percent.valueAsNumber;
    const focused = document.activeElement;
    stopRead();
    const request = changes.begin();
    current.saving = true;
    error.hidden = true;
    render();
    try {
      const { fan } = await client.request(current.path, {
        method: "PUT",
        body: { percentSetting },
        signal: request.signal,
      });
      if (!request.isCurrent()) return;
      current.fan = fan;
      current.dirty = false;
    } catch (reason) {
      if (current !== editor || failsSession(reason)) return;
      submit.hidden = false;
      error.textContent = reason.message;
      error.hidden = false;
    } finally {
      if (request.isCurrent()) {
        current.saving = false;
        render();
        if (focused === slider && document.activeElement === document.body) slider.focus({ preventScroll: true });
        schedule();
      }
      request.finish();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && editor) stopRead();
    else void read();
  });

  return (id, discoveryPoll) => {
    if ((editor?.id ?? null) === id) return;
    if (editor) stopRead();
    scope.reset();
    editor = id
      ? {
          id,
          discoveryPoll,
          path: `${devicesPath}/${encodeURIComponent(id)}/fan`,
          fan: null,
          dirty: false,
          saving: false,
        }
      : null;
    form.hidden = !editor;
    if (!editor) return;
    error.hidden = submit.hidden = true;
    $("fan-trace").removeAttribute("d");
    for (const id of ["fan-stats", "fan-tach", "fan-pin", "fan-age"]) $(id).replaceChildren();
    render();
    void read();
  };
}
