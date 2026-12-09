import { getAcidCatHttp } from "#acid-cat/server";
import { defineHandler } from "nuxt/server";

import { serveHttpRequest } from "./define";

export default defineHandler((event) => serveHttpRequest(getAcidCatHttp(), event.req));
