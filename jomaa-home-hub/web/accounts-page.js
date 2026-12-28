import { mountOwnerPage } from "/home/accounts.js";
import { AccountsController } from "./ui/accounts/controller.js";
import { AccountsView } from "./ui/accounts/view.js";

mountOwnerPage(AccountsController, AccountsView);
