export const formatViews = {
  source: { select: "/text", contentMediaType: "text/plain" },
  quoted: { select: "/text", contentMediaType: "application/json" },
  paths: { select: "/changed", contentMediaType: "application/json" },
  first: { select: "/changed/0", contentMediaType: "text/plain" },
} as const;

export const formatReport = ({ text, path, check }: { readonly text: string; readonly path?: string | undefined; readonly check?: boolean | undefined }) => {
  const formatted = text.replaceAll("\t", "  ");
  return { changed: formatted === text ? [] : [path ?? "-"], ...(path === undefined && !check ? { text: formatted } : {}) };
};
