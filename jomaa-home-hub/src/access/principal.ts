import type { Homes } from "./homes.js";
import type { Account, Grant, Scope } from "../accounts.js";

/** A delegation can exercise a capability without gaining an account or its board library. */
export interface Principal {
  readonly session: SessionIdentity | null;
  permits(scope: Scope): boolean;
}
type SessionIdentity =
  { owner: true; username: null; grants: null } | { owner: false; username: string; grants: Grant[] };

export class SessionPrincipal implements Principal {
  private constructor(
    readonly session: SessionIdentity,
    readonly permits: (scope: Scope) => boolean,
  ) {}
  static owner() {
    return new SessionPrincipal({ owner: true, username: null, grants: null }, () => true);
  }
  static member({ username, grants }: Account, homes: Homes) {
    return new SessionPrincipal({ owner: false, username, grants }, (scope) => homes.permits(grants, scope));
  }
}

export class Delegation implements Principal {
  readonly session = null;
  constructor(private readonly granted: Scope) {}
  permits(scope: Scope) {
    return this.granted === scope;
  }
}
