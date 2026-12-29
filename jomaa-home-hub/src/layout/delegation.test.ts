import assert from "node:assert/strict";
import { test } from "node:test";
import { Federation } from "../production/federation.js";
import { catalog, type NodeConfig } from "../production/nodes.js";
import { ScopeId } from "../access/protocol.js";
import { readBody } from "../http/message.js";
import { serve } from "../testing.js";

test("production delegation and the shared management handler read the same request", async () => {
  const remote: NodeConfig = {
    id: "remote",
    name: "Remote",
    enabled: true,
    mode: "node",
    hostname: "remote.example.org",
    tunnelName: "remote",
    secretEnv: "REMOTE_KEY",
    deploySecret: "REMOTE_DEPLOY_KEY",
    scopes: [ScopeId.Manage],
    publicRoutes: [],
    modules: ["hub"],
    moduleOverrides: {},
  };
  const config = { ...catalog, nodes: [...catalog.nodes, remote] };
  const env = { REMOTE_KEY: "test key for a temporary remote node" };
  const node = new Federation(config, remote.id, env);
  const path = "/api/manage";
  const target = await serve((req, res) => {
    void node
      .authenticate(req, ScopeId.Manage)
      .then(async () => {
        const body = await readBody(req);
        res.end((body.string("name") ?? "") + String(req.headers["if-match"]));
      })
      .catch(() => {
        res.writeHead(400);
        res.end();
      });
  });
  const gateway = new Federation(config, catalog.defaultNode, env, (_url, init) => fetch(target + path, init));
  const origin = await serve((req, res) => {
    void gateway.forward(req, res, remote, ScopeId.Manage, new AbortController().signal).catch(() => {
      res.writeHead(502);
      res.end();
    });
  });
  const response = await fetch(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json", "if-match": '"13"' },
    body: JSON.stringify({ action: "group.create", name: "Office" }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'Office"13"');
});
