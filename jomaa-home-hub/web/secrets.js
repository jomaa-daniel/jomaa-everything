import { mountOwnerPage } from "/home/accounts.js";
import { SecretController } from "./ui/secrets/controller.js";
import { SecretView } from "./ui/secrets/view.js";

mountOwnerPage(SecretController, SecretView);
