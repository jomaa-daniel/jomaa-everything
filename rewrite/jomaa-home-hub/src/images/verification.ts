import { Fields } from "../json.js";
import { imageEvent } from "./events.js";
import { bootIdFormat, type ImageRun, type FlashRequest, type PicoImager } from "./types.js";
import { failRun, type ImageHistory } from "./history.js";

export class ImageVerification {
  #boot: string | null = null;
  #final: "passed" | "failed" | null = null;
  constructor(
    private readonly run: ImageRun,
    private readonly history: ImageHistory,
  ) {}
  #proof(value: unknown) {
    const id = new Fields(value, "installed startup").only("bootId").required("bootId").string("bootId");
    if (!id || !bootIdFormat.test(id) || (this.#boot !== null && id !== this.#boot))
      throw new Error("Invalid boot ID from installed startup");
    this.#boot = id;
    return { bootId: id };
  }
  #accept(value: unknown, password: string) {
    if (this.#final !== null) throw new Error("Output followed a final imaging result");
    const event = imageEvent(value);
    const clean = (text: string) => (password ? text.replaceAll(password, "[redacted]") : text);
    const run = this.run;
    if (event.type === "stage") {
      run.stage = clean(event.stage);
      run.message = clean(event.message);
      if (event.runtimeTargetId !== null) run.runtimeTargetId = event.runtimeTargetId;
    } else if (event.type === "check") {
      const check = run.checks.find((c) => c.feature === event.feature);
      if (!check) throw new Error("Invalid image check");
      check.evidence = event.status === "passed" ? this.#proof(event.evidence) : null;
      check.message = clean(event.message);
      check.status = event.status;
    } else {
      this.#final = event.status;
      run.message = clean(event.message);
    }
    run.updatedAt = Date.now();
    this.history.flush();
  }
  async flash(imager: PicoImager, request: FlashRequest) {
    const run = this.run;
    try {
      run.status = "running";
      this.history.flush();
      await imager.flash(run.targetId, request, (value) => {
        this.#accept(value, request.wifi?.password ?? "");
      });
      if (this.#final !== "passed" || run.checks.some((c) => c.status !== "passed"))
        throw new Error("Selected functions did not pass verification");
      run.status = "passed";
      run.stage = "complete";
    } catch {
      run.stage = "failed";
      failRun(
        run,
        this.#final === "failed"
          ? run.message
          : "Imaging stopped before every function was verified; check USB access and the host imaging setup",
      );
    } finally {
      run.updatedAt = Date.now();
      this.history.flush();
    }
  }
}
