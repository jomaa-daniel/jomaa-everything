import { HttpError, writeJSON, readBody } from "../http/message.js";
import { Entry, Capability, type RequestContext, type Router } from "../http/router.js";
import type { Principal } from "../access/principal.js";
import { type Accounts } from "../accounts.js";
import { Fields, parseJson } from "../json.js";
import { type Federation } from "../federation.js";
import { wiringCatalog } from "../pico-wiring.js";
import { simulate } from "../health/pico-simulator.js";

export class BoardShares {
  constructor(
    private readonly accounts: Accounts,
    private readonly federation: Federation,
  ) {}

  register(routes: Router) {
    routes.post("/api/pico-boards", Entry.Owner, (context) => this.#shareBoard(context));
    routes.get("/api/pico-boards", Capability.Pico, (context) => {
      this.#boardList(context);
    });
    routes.get("/api/pico-boards/{id}", Capability.Pico, (context) => {
      this.#sharedBoard(context);
    });
    routes.post("/api/pico-boards/{id}/simulate", Capability.Pico, (context) => this.#simulateSharedBoard(context));
    routes.delete("/api/pico-boards/{id}", Entry.Owner, (context) => {
      this.#revokeBoard(context);
    });
  }

  async #shareBoard({ req, res }: RequestContext) {
    const body = (await readBody(req))
      .only("username", "drawing", "simulation")
      .required("username", "drawing", "simulation");
    const drawing = body.value("drawing");
    new Fields(drawing, "drawing")
      .only("items", "settings", "positions", "power", "grid", "wiring", "zoom", "outputs", "controls")
      .required("wiring", "items", "power", "settings");
    const simulation = body.value("simulation");
    const inputs = new Fields(simulation, "simulation");
    const username = body.string("username");
    const node = this.federation.local.id;
    this.federation.validateGrants([{ node, scopes: [Capability.Pico] }]);
    await simulate(simulation);
    const snapshot = JSON.stringify({ drawing, transport: inputs.string("transport") });
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 201, this.accounts.shareBoard(node, username, snapshot));
  }

  #boardUser(principal: Principal | null) {
    if (!principal?.session) throw new HttpError(403, "An account is required");
    return principal.session.username;
  }

  #boardList({ res, principal }: RequestContext) {
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, { boards: this.accounts.boards(this.#boardUser(principal)) });
  }

  #sharedBoard({ res, principal, params }: RequestContext) {
    res.setHeader("Cache-Control", "no-store");
    const snapshot = parseJson(this.accounts.board(params[0] ?? "", this.#boardUser(principal)));
    writeJSON(res, 200, { snapshot, catalog: wiringCatalog() });
  }

  async #simulateSharedBoard({ req, res, principal, params }: RequestContext) {
    this.accounts.board(params[0] ?? "", this.#boardUser(principal));
    const body = (await readBody(req)).only("simulation").required("simulation");
    res.setHeader("Cache-Control", "no-store");
    writeJSON(res, 200, await simulate(body.value("simulation")));
  }

  #revokeBoard({ res, params }: RequestContext) {
    this.accounts.revokeBoard(params[0] ?? "");
    writeJSON(res, 200, { ok: true });
  }
}
