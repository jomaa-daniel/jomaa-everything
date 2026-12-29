import { selectAccount } from "../access/selection.js";
import { checkRequest } from "../request-body.js";
import { HttpError, readBody } from "../http/message.js";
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

  register(router: Router) {
    const path = "/api/pico-boards";
    const owner = router.json(Entry.Owner, path);
    const reader = router.json(Capability.Pico, path, { noStore: true });
    owner.post("", (context) => this.#shareBoard(context), 201);
    owner.delete("/{id}", ({ params: [id = ""] }) => {
      this.accounts.revokeBoard(id);
      return { ok: true };
    });
    reader.get("", ({ principal }) => ({ boards: this.accounts.boards(boardUser(principal)) }));
    const snapshot = ({ params: [id = ""], principal }: RequestContext) =>
      this.accounts.board(id, boardUser(principal));
    reader.get("/{id}", (ctx) => ({ snapshot: parseJson(snapshot(ctx)), catalog: wiringCatalog() }));
    reader.post("/{id}/simulate", async (ctx) => {
      snapshot(ctx);
      const body = (await readBody(ctx.req)).exact("simulation");
      return simulate(body.value("simulation"));
    });
  }

  async #shareBoard({ req, res }: RequestContext) {
    const fields = (await readBody(req)).exact("username", "drawing", "simulation");
    const username = fields.string("username");
    const node = this.federation.local.id;
    const simulation = fields.value("simulation");
    const drawing = fields.value("drawing");
    new Fields(drawing, "drawing")
      .only("items", "settings", "positions", "power", "grid", "wiring", "zoom", "outputs", "controls")
      .required("wiring", "items", "power", "settings");
    this.federation.validateGrants([{ node, scopes: [Capability.Pico] }]);
    const inputs = new Fields(simulation, "simulation");
    const recipient = username === null ? undefined : selectAccount(this.accounts, username, req.headers["if-match"]);
    await simulate(simulation);
    checkRequest(req);
    const snapshot = JSON.stringify({ drawing, transport: inputs.string("transport") });
    res.setHeader("Cache-Control", "no-store");
    return this.accounts.shareBoard(node, username, snapshot, recipient);
  }
}
function boardUser(principal: Principal | null) {
  if (!principal?.session) throw new HttpError(403, "An account is required");
  return principal.session.username;
}
