import type { Accounts } from "./accounts.js";
import type { Cameras } from "./cameras.js";
import type { Clicks } from "./clicks.js";
import { Federation } from "./federation.js";
import type { HealthStore } from "./health/store.js";
import type { Hub } from "./hub.js";
import type { Log } from "./log.js";
import type { MatterAdmin } from "./matter/nodes.js";
import type { Organization } from "./organization.js";
import type { PicoRuns } from "./picos.js";
import { Sessions } from "./access/sessions.js";
import { Dispatch } from "./access/policy.js";
import { Router } from "./http/router.js";
import { listener } from "./http/listener.js";
import { DeviceCatalog } from "./layout/catalog.js";
import { LayoutChanges } from "./layout/changes.js";
import { AccountRoutes } from "./features/accounts.js";
import { CameraRoutes } from "./features/cameras.js";
import { ImageRoutes } from "./features/images.js";
import { LightRoutes } from "./features/lights.js";
import { Management } from "./features/management.js";
import { MatterRoutes } from "./features/matter.js";
import { PageRoutes } from "./features/pages.js";
import { SecretsRoutes, type SecretsAdmin } from "./features/secrets.js";
import { BoardShares } from "./features/sharing.js";
import { HealthHttp } from "./health/http.js";

export { ownerPasswordTag } from "./access/sessions.js";
export type { SecretsAdmin } from "./features/secrets.js";

export interface ApiServices {
  cameras?: Cameras | null;
  health: HealthStore | null;
  layoutPath: string | null;
  organization: Organization | null;
  secrets: SecretsAdmin | null;
  picos: PicoRuns | null;
}

/** One dependency graph and one route table per listener. */
export class Api {
  readonly management: Management;
  readonly handle: ReturnType<typeof listener>;
  constructor(
    hub: Hub,
    matter: MatterAdmin,
    password: string,
    accounts: Accounts,
    clicks: Clicks,
    log: Log,
    services: ApiServices,
    federation = new Federation(),
  ) {
    const { health, organization, cameras, secrets, picos, layoutPath } = services;
    const catalog = new DeviceCatalog(hub, matter, health, organization);
    const layout = new LayoutChanges(hub, matter, catalog, organization, layoutPath, log);
    const sessions = new Sessions(accounts, log, federation, password);
    const router = new Router();
    this.management = new Management(catalog, layout, log);
    const features = [
      sessions,
      new PageRoutes(matter, clicks),
      new AccountRoutes(accounts, federation, log),
      new SecretsRoutes(sessions, secrets, log),
      new CameraRoutes(cameras ?? null, federation),
      this.management,
      new LightRoutes(hub, log),
      new MatterRoutes(matter, hub, this.management),
      new ImageRoutes(picos, health),
      new BoardShares(accounts, federation),
      new HealthHttp(health, catalog, log.with({ component: "device-health" })),
    ];
    for (const feature of features) feature.register(router);

    this.handle = listener(new Dispatch(router, sessions, federation), log);
  }
}
