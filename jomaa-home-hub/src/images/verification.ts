import { randomUUID } from "node:crypto";
import { imageEvent, imageRun, Output, verifyStartup } from "./events.js";
import { ImageStatus, terminal, type ImageRun, type FlashRequest, type PicoImager } from "./types.js";

export class ImageVerification {
  #final: ImageStatus.Passed | ImageStatus.Failed | null = null;
  private constructor(private readonly run: ImageRun) {}

  static begin(targetId: string, request: FlashRequest) {
    const createdAt = Date.now();
    const features = [...request.features];
    const checks = features.map((feature): ImageRun["checks"][number] => ({
      feature,
      evidence: null,
      status: ImageStatus.Pending,
      message: "Awaiting image startup",
    }));
    const run: ImageRun = {
      id: randomUUID(),
      createdAt,
      updatedAt: createdAt,
      features,
      checks,
      targetId,
      runtimeTargetId: null,
      wifiTransport: request.wifi?.transport ?? null,
      status: ImageStatus.Queued,
      stage: ImageStatus.Queued,
      message: "Imaging requested",
    };

    return new ImageVerification(run);
  }
  static restore(value: unknown) {
    const verification = new ImageVerification(imageRun(value));
    if (!terminal(verification.status)) verification.#fail("The hub restarted before verification completed");
    return verification;
  }
  get id() {
    return this.run.id;
  }
  get board() {
    return this.run.runtimeTargetId ?? this.run.targetId;
  }
  get status() {
    return this.run.status;
  }
  snapshot() {
    return structuredClone(this.run);
  }
  #fail(message: string) {
    const run = this.run;
    run.status = ImageStatus.Failed;
    run.stage = ImageStatus.Failed;
    run.message = message;
    run.updatedAt = Date.now();
    for (const check of run.checks) {
      if (terminal(check.status)) continue;
      check.status = ImageStatus.Failed;
      check.message = message;
    }
  }
  #accept(value: unknown, password: string) {
    if (this.status !== ImageStatus.Running || this.#final !== null)
      throw new Error("Output followed a final imaging result");
    const event = imageEvent(value);
    const clean = (text: string) => (password ? text.replaceAll(password, "[redacted]") : text);
    const run = this.run;
    const message = clean(event.message);
    if (event.type === Output.Stage) {
      run.stage = clean(event.stage);
      run.message = message;
      if (event.runtimeTargetId !== null) run.runtimeTargetId = event.runtimeTargetId;
    } else if (event.type === Output.Check) {
      const index = run.checks.findIndex((c) => c.feature === event.feature);
      const check = run.checks[index];
      if (!check || terminal(check.status)) throw new Error("Invalid image check");
      const next = { ...check, message, evidence: event.evidence, status: event.status };
      verifyStartup(run.checks.with(index, next), run.status);
      run.checks[index] = next;
    } else {
      this.#final = event.status;
      run.message = message;
    }
    run.updatedAt = Date.now();
  }
  async flash(imager: PicoImager, request: FlashRequest, flush: () => void) {
    const run = this.run;
    if (run.status !== ImageStatus.Queued) throw new Error("Imaging already started");
    try {
      run.status = ImageStatus.Running;
      flush();
      await imager.flash(run.targetId, request, (value) => {
        this.#accept(value, request.wifi?.password ?? "");
        flush();
      });
      if (this.#final !== ImageStatus.Passed) throw new Error("Missing successful imaging result");
      verifyStartup(run.checks, this.#final);
      run.status = ImageStatus.Passed;
      run.stage = "complete";
      run.updatedAt = Date.now();
    } catch {
      this.#fail(
        this.#final === ImageStatus.Failed
          ? run.message
          : "Imaging stopped before every function was verified; check USB access and the host imaging setup",
      );
    }
    try {
      flush();
    } catch {
      this.#fail("Unable to persist the imaging result");
    }
  }
}
