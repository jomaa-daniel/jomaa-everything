import { createJsonClient } from "/home/json-client.js";
import { openPrototype } from "/debug/prototype.js";
import { bindAccess } from "./ui/board/access.js";
import { $, notice } from "./ui/board/dom.js";

const back = $("prototype-back");
let dispose;
bindAccess(
  createJsonClient(),
  {
    open({ edit, username, node }) {
      if (!edit) throw new Error("Ask the owner for Device health access.");
      back.hidden = false;
      dispose = openPrototype(JSON.stringify(["prototypeBoard", username, node]));
      $("prototype").hidden = false;
      notice("");
    },
    close() {
      dispose?.();
      dispose = undefined;
      $("prototype").hidden = true;
    },
    canLeave: () => true,
    forget() {},
  },
  back,
);
