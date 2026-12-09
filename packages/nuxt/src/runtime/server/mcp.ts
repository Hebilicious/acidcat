import { getAcidCatMcp } from "#acid-cat/server";
import { defineHandler } from "nuxt/server";

export default defineHandler(async (event) => {
  const handler = getAcidCatMcp();
  if (handler === undefined) {
    return new Response("Not Found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  return await handler(event.req);
});
