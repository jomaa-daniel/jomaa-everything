import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { assetFiles, pageFiles, html, type PageAccess } from "./catalog.js";

export interface Page {
  name: string;
  path: string;
  access: PageAccess;
  assets: string[];
}

const reference = /(<(?:link|script)\b[^>]*?\b(?:href|src)="|\b(?:from|import)\s*")(\/[^"]*)"/g;
const directory = new URL("../web/", import.meta.url);

class Resource {
  readonly dependencies: string[] = [];
  readonly body: Buffer;
  readonly etag: string;
  constructor(
    file: string,
    readonly type: string,
    resolve: (path: string) => Resource,
  ) {
    const source = readFileSync(new URL(file, directory), "utf8");
    const text = source.replace(reference, (token: string, prefix: string, path: string) => {
      if (!Object.hasOwn(assetFiles, path)) return token;
      this.dependencies.push(path);
      return prefix + resolve(path).version(path) + '"';
    });
    this.body = Buffer.from(text);
    const hash = createHash("sha256").update(this.body).digest("base64url").slice(0, 27);
    this.etag = '"' + hash + '"';
  }
  version(path: string) {
    return path + "?v=" + this.etag.slice(1, -1);
  }
  prefetch(resolve: (path: string) => Resource) {
    const pending = new Set(this.dependencies);
    const links: string[] = [];
    for (const path of pending) {
      const asset = resolve(path);
      links.push(asset.version(path));
      for (const dependency of asset.dependencies) pending.add(dependency);
    }
    return links;
  }
}

export class WebResources {
  readonly #files = new Map<string, Resource>();
  readonly pages: Page[];
  constructor() {
    const remaining = new Map(Object.entries(assetFiles));
    const asset = (path: string): Resource => {
      const cached = this.#files.get(path);
      if (cached) return cached;
      const entry = remaining.get(path);
      if (!entry) throw new Error("Missing or cyclic public asset " + path);
      remaining.delete(path);
      const resource = new Resource(...entry, asset);
      this.#files.set(path, resource);
      return resource;
    };
    for (const path of remaining.keys()) asset(path);
    this.pages = Object.entries(pageFiles).map(([path, [file, access, name]]) => {
      const page = new Resource(file, html, asset);
      this.#files.set(path, page);
      this.#files.set(path + "/", page);
      return { path, name, access, assets: page.prefetch(asset) };
    });
  }
  resource(path: string) {
    return this.#files.get(path);
  }
}
