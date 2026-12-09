import { getAcidCatHttp } from "#acid-cat/server";
import { defineEventHandler, toWebRequest } from "h3";

import { serveHttpRequest } from "./define";
import { createCrossWsHooks } from "./ws-bridge";

export default defineEventHandler({
  handler: (event) => serveHttpRequest(getAcidCatHttp(), toWebRequest(event)),
  websocket: createCrossWsHooks(getAcidCatHttp, { nitroVersion: 2 }),
});
