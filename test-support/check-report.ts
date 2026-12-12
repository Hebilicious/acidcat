export const checkReport = ({ path, strict }: { readonly path: string; readonly strict?: boolean | undefined }) => ({
  passed: path === "good" || (path === "warning" && !strict),
  path,
  line: path === "invalid" ? 0 : 1,
});
