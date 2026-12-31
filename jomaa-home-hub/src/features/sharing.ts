import { selectAccount } from "../access/selection.js";
import { checkRequest } from "../request-body.js";
import { HttpError, readBody } from "../http/message.js";
import { Entry, Capability, type RequestContext, type Router } from "../http/router.js";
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
    const account = ({ principal }: RequestContext) => {
      if (!principal?.session) throw new HttpError(403, "An account is required");
      return principal.session.username;
    };
    const read = (context: RequestContext) => this.accounts.board(context.params[0] ?? "", account(context));
    reader.get("", (context) => ({ boards: this.accounts.boards(account(context)) }));
    reader.get("/{id}", (context) => ({ snapshot: parseJson(read(context)), catalog: wiringCatalog() }));
    reader.post("/{id}/simulate", async (context) => {
      read(context);
      const body = (await readBody(context.req)).exact("simulation");
      return simulate(body.value("simulation"));
    });
    owner.delete("/{id}", ({ params: [id = ""] }) => {
      this.accounts.revokeBoard(id);
      return { ok: true };
    });
    owner.post("", (context) => this.#publish(context), 201);
  }
  async #publish({ req, res }: RequestContext) {
    const body = (await readBody(req)).exact("username", "drawing", "simulation");
    const user = body.string("username");
    const drawing = body.value("drawing");
    const simulation = body.value("simulation");
    new Fields(drawing, "drawing")
      .only("items", "settings", "positions", "power", "grid", "wiring", "zoom", "outputs", "controls")
      .required("wiring", "items", "power", "settings");
    const home = this.federation.local.id;
    this.federation.validateGrants([{ node: home, scopes: [Capability.Pico] }]);
    const parameters = new Fields(simulation, "simulation");
    const tag = user === null ? undefined : selectAccount(this.accounts, user, req.headers["if-match"]);
    await simulate(simulation);
    checkRequest(req);
    res.setHeader("Cache-Control", "no-store");
    return this.accounts.shareBoard(
      home,
      user,
      JSON.stringify({ drawing, transport: parameters.string("transport") }),
      tag,
    );
  }
}
