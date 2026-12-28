import { PicoFeature, validFeatures } from "../pico-pins.js";
import { PicoError, type Feature } from "./types.js";

/** Resolve feature IDs once. Changes create a new selection tied to the same catalog. */
export class FeaturePlan {
  readonly #catalog: Map<string, Feature>;
  readonly #enabled = new Set<Feature>();
  constructor(catalog: Feature[], ids: unknown) {
    this.#catalog = new Map(catalog.map((item) => [item.id, item]));
    if (this.#catalog.size !== catalog.length || !validFeatures(ids, catalog))
      throw new PicoError(400, "Select supported features without duplicates");
    for (const id of ids) this.#enabled.add(this.#feature(id));
  }

  #feature(id: string) {
    const choice = this.#catalog.get(id);
    if (!choice) throw new PicoError(400, "Unknown image feature");
    return choice;
  }
  has(id: string) {
    const candidate = this.#catalog.get(id);
    return candidate !== undefined && this.#enabled.has(candidate);
  }
  get usesWifi() {
    return this.has(PicoFeature.Wifi);
  }
  get features() {
    return Array.from(this.#catalog.values()).filter((feature) => this.#enabled.has(feature));
  }
  *[Symbol.iterator]() {
    for (const feature of this.#enabled) yield feature.id;
  }
  #needsOutput(feature: Feature) {
    return !!feature.requiresAny?.length && !feature.requiresAny.some((id) => this.has(id));
  }
  get missingOutput() {
    return this.features.find((item) => this.#needsOutput(item));
  }
  get canFlash() {
    return !this.#problem();
  }
  #problem() {
    if (!this.#enabled.size) return new PicoError(400, "Select supported features without duplicates");
    for (const feature of this.features) {
      if (!feature.requires.every((id) => this.has(id)))
        return new PicoError(400, "Select required features for " + feature.label);
      if (this.#needsOutput(feature)) return new PicoError(400, "Select an output for " + feature.label);
    }
    return null;
  }

  /** An explicit flash request must contain the whole choice, including all prerequisites. */
  forFlash() {
    const reason = this.#problem();
    if (reason) throw reason;
    return this.features.map((feature) => feature.id);
  }

  /** In the editor, selecting a function includes its prerequisites. Removing one drops dependents. */
  #enable(feature: Feature) {
    if (this.#enabled.has(feature)) return;
    this.#enabled.add(feature);
    for (const id of feature.requires) this.#enable(this.#feature(id));
  }
  #disable(feature: Feature) {
    if (!this.#enabled.delete(feature)) return;
    for (const item of this.#enabled) {
      if (item.requires.includes(feature.id) || (item.requiresAny?.includes(feature.id) && this.#needsOutput(item)))
        this.#disable(item);
    }
  }
  static restore(catalog: Feature[], ids: unknown) {
    const choices = new FeaturePlan(catalog, ids);
    const plan = new FeaturePlan(catalog, []);
    for (const item of choices.features) plan.#enable(item);
    return plan;
  }
  change(id: string, checked: boolean) {
    const next = new FeaturePlan([...this.#catalog.values()], [...this]);
    const item = next.#feature(id);
    if (checked) next.#enable(item);
    else next.#disable(item);
    return next;
  }
}
