import { mountOwnerPage } from "/home/accounts.js";
import { AccountsController } from "./ui/accounts/controller.js";
import { AccountsView } from "./ui/accounts/view.js";

mountOwnerPage((session) => {
  const view = new AccountsView();
  const controller = new AccountsController(session, view);
  view.bind(controller);
  return controller;
});
