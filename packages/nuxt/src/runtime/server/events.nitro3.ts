import { getAcidCatHttp } from "#acid-cat/server";
import { defineHandler } from "nuxt/server";

import { serveHttpRequest } from "./define";
import { attachCrossWsHooks, createCrossWsHooks } from "./ws-bridge";

const hooks = createCrossWsHooks(getAcidCatHttp, { nitroVersion: 3 });

export default defineHandler((event) => {
  if (event.req.headers.get("upgrade")?.toLowerCase() === "websocket") {
    return attachCrossWsHooks(event.req, hooks);
  }
  return serveHttpRequest(getAcidCatHttp(), event.req);
});
