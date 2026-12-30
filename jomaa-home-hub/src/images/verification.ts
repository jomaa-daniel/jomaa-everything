import { randomUUID } from "node:crypto";
import { imageEvent, imageRun, Output, verifyStartup } from "./events.js";
import { ImageStatus, terminal, type ImageCheck, type ImageRun, type FlashRequest, type PicoImager } from "./types.js";

export class ImageVerification {
  #final: ImageStatus.Passed | ImageStatus.Failed | null = null;
  private constructor(private readonly run: ImageRun) {}

  static begin(targetId: string, request: FlashRequest) {
    const createdAt = Date.now();
    const features = [...request.features];
    const checks = features.map((feature): ImageCheck => ({
      feature,
      evidence: null,
      status: ImageStatus.Pending,
      message: "Awaiting image startup",
    }));
    return new ImageVerification({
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
    });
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
    const status = ImageStatus.Failed;
    Object.assign(this.run, { status, stage: status, message, updatedAt: Date.now() });
    for (const check of this.run.checks) {
      if (!terminal(check.status)) Object.assign(check, { status, message });
    }
  }
  #check(next: ImageCheck) {
    const { features, checks, status } = this.run;
    const index = features.indexOf(next.feature);
    const current = checks[index];
    if (!current || terminal(current.status)) throw new Error("Invalid image check");
    const updated = checks.with(index, next);
    verifyStartup(updated, status);
    this.run.checks = updated;
  }
  #accept(value: unknown, password: string) {
    const run = this.run;
    if (run.status !== ImageStatus.Running || this.#final !== null)
      throw new Error("Output followed a final imaging result");
    const event = imageEvent(value);
    const clean = (text: string) => (password ? text.replaceAll(password, "[redacted]") : text);
    const message = clean(event.message);
    switch (event.type) {
      case Output.Check: {
        const { feature, status, evidence } = event;
        this.#check({ feature, status, message, evidence });
        break;
      }
      case Output.Stage:
        run.message = message;
        run.stage = clean(event.stage);
        if (event.runtimeTargetId !== null) run.runtimeTargetId = event.runtimeTargetId;
        break;
      case Output.Result:
        run.message = message;
        this.#final = event.status;
        break;
    }
    run.updatedAt = Date.now();
  }
  async flash(imager: PicoImager, request: FlashRequest, flush: () => void) {
    const run = this.run;
    if (run.status !== ImageStatus.Queued) throw new Error("Imaging already started");
    const password = request.wifi?.password ?? "";
    const receive = (value: unknown) => {
      this.#accept(value, password);
      flush();
    };
    try {
      run.status = ImageStatus.Running;
      flush();
      await imager.flash(run.targetId, request, receive);
      if (this.#final !== ImageStatus.Passed) throw new Error("Missing successful imaging result");
      verifyStartup(run.checks, this.#final);
      Object.assign(run, { status: ImageStatus.Passed, stage: "complete", updatedAt: Date.now() });
    } catch {
      const stopped = "Imaging stopped before every function was verified; check USB access and the host imaging setup";
      this.#fail(this.#final === ImageStatus.Failed ? run.message : stopped);
    }
    try {
      flush();
    } catch {
      this.#fail("Unable to persist the imaging result");
    }
  }
}
