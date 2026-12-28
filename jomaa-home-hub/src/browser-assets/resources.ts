import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { assetFiles, pageFiles, html, type PageAccess } from "./catalog.js";

export interface Page {
  name: string;
  path: string;
  access: PageAccess;
  assets: string[];
}

class Resource {
  readonly etag: string;
  readonly body: Buffer;
  constructor(
    text: string,
    readonly type: string,
    readonly dependencies: readonly string[],
  ) {
    this.body = Buffer.from(text);
    this.etag = '"' + createHash("sha256").update(this.body).digest("base64url").slice(0, 27) + '"';
  }
  version(path: string) {
    return path + "?v=" + this.etag.slice(1, -1);
  }
}

const reference = /(<(?:link|script)\b[^>]*?\b(?:href|src)="|\b(?:from|import)\s*")(\/[^"]*)"/g;

/** A single dependency traversal supplies both immutable URLs and per-page prefetch order. */
export class WebResources {
  readonly #resources = new Map<string, Resource>();
  readonly #loading = new Set<string>();
  readonly pages: Page[] = [];
  constructor() {
    for (const path of Object.keys(assetFiles)) this.#asset(path);
    for (const [path, [file, access, name]] of Object.entries(pageFiles)) {
      const page = this.#load(file, html);
      this.#resources.set(path, page);
      this.#resources.set(path + "/", page);
      const dependencies = new Set(page.dependencies);
      const assets: string[] = [];
      for (const id of dependencies) {
        const item = this.#asset(id);
        assets.push(item.version(id));
        for (const child of item.dependencies) dependencies.add(child);
      }
      this.pages.push({ path, name, access, assets });
    }
  }
  resource(path: string) {
    return this.#resources.get(path);
  }
  #load(file: string, type: string) {
    const source = readFileSync(new URL("../web/" + file, import.meta.url), "utf8");
    const dependencies: string[] = [];
    const versioned = source.replace(reference, (token: string, prefix: string, path: string) => {
      if (!Object.hasOwn(assetFiles, path)) return token;
      dependencies.push(path);
      return prefix + this.#asset(path).version(path) + '"';
    });
    return new Resource(versioned, type, dependencies);
  }
  #asset(path: string): Resource {
    const found = this.#resources.get(path);
    if (found) return found;
    const file = assetFiles[path];
    if (!file || this.#loading.has(path)) throw new Error("Missing or cyclic public asset " + path);
    this.#loading.add(path);
    const item = this.#load(...file);
    this.#loading.delete(path);
    this.#resources.set(path, item);
    return item;
  }
}
