import { getAcidCatHttp } from "#acid-cat/server";
import { defineHandler } from "nuxt/server";

export default defineHandler(async (event) => {
  const handler = getAcidCatHttp();
  if (handler === undefined) {
    return new Response(JSON.stringify({ kind: "unknown-capability", message: "The AcidCat HTTP surface is not configured." }), {
      status: 404,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  return await handler(event.req);
});
