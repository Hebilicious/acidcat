export const checkReport = ({ path, strict }: { readonly path: string; readonly strict?: boolean | undefined }) => {
  const passed = path === "good" || (path === "warning" && !strict);
  return { report: { passed, path, line: path === "invalid" ? 0 : 1 }, negative: !passed && path !== "ordinary" };
};
