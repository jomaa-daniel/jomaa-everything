import { mountOwnerPage } from "/home/accounts.js";
import { SecretController } from "./ui/secrets/controller.js";
import { SecretView } from "./ui/secrets/view.js";

mountOwnerPage((session) => {
  const view = new SecretView();
  const controller = new SecretController(session, view);
  view.bind(controller);
  return controller;
});
