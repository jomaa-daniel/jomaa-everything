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
    const feature = this.#catalog.get(id);
    return feature !== undefined && this.#enabled.has(feature);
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
    return !this.#problem(this.features);
  }
  #problem(selected: Feature[]) {
    if (!selected.length) return "Select supported features without duplicates";
    for (const feature of selected) {
      if (!feature.requires.every((id) => this.has(id))) return "Select required features for " + feature.label;
      if (this.#needsOutput(feature)) return "Select an output for " + feature.label;
    }
    return null;
  }

  /** An explicit flash request must contain the whole choice, including all prerequisites. */
  forFlash() {
    const selected = this.features;
    const reason = this.#problem(selected);
    if (reason) throw new PicoError(400, reason);
    return selected.map((feature) => feature.id);
  }

  /** In the editor, selecting a function includes its prerequisites. Removing one drops dependents. */
  #select(feature: Feature, selected: boolean) {
    if (this.#enabled.has(feature) === selected) return;
    if (selected) {
      this.#enabled.add(feature);
      for (const id of feature.requires) this.#select(this.#feature(id), true);
      return;
    }
    this.#enabled.delete(feature);
    for (const item of this.#enabled) {
      if (item.requires.includes(feature.id) || (item.requiresAny?.includes(feature.id) && this.#needsOutput(item)))
        this.#select(item, false);
    }
  }
  static restore(catalog: Feature[], ids: unknown) {
    const plan = new FeaturePlan(catalog, ids);
    const chosen = plan.features;
    plan.#enabled.clear();
    for (const feature of chosen) plan.#select(feature, true);
    return plan;
  }
  change(id: string, checked: boolean) {
    const plan = new FeaturePlan([...this.#catalog.values()], [...this]);
    plan.#select(plan.#feature(id), checked);
    return plan;
  }
}
