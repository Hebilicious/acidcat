import { parseAst } from "vite";

/** The flag of a Vapor template that has no dynamic part. */
const staticFlag = 2;

type AstNode = { readonly type: string; readonly start: number; readonly end: number } & Readonly<Record<string, unknown>>;

const isAstNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string" && typeof Reflect.get(value, "start") === "number" && typeof Reflect.get(value, "end") === "number";

const nodeList = (value: unknown): AstNode[] => (Array.isArray(value) ? value.filter((item) => isAstNode(item)) : []);

const childrenOf = (node: AstNode): AstNode[] => Object.values(node).flatMap((value) => (isAstNode(value) ? [value] : nodeList(value)));

const isFunction = (node: AstNode): boolean => node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" || node.type === "FunctionDeclaration";

const branching: ReadonlySet<string> = new Set([
  "IfStatement",
  "ConditionalExpression",
  "LogicalExpression",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "TryStatement",
  "ChainExpression",
]);

const nameOf = (node: unknown): string | undefined => (isAstNode(node) && node.type === "Identifier" && typeof node["name"] === "string" ? node["name"] : undefined);

interface StaticTemplate {
  readonly html: AstNode;
}

const staticTemplates = (program: AstNode): Map<string, StaticTemplate> => {
  const templates = new Map<string, StaticTemplate>();
  for (const statement of childrenOf(program)) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const declarator of childrenOf(statement)) {
      const init = declarator["init"];
      const name = nameOf(declarator["id"]);
      if (name === undefined || !isAstNode(init) || init.type !== "CallExpression") continue;
      const callee = nameOf(init["callee"]);
      if (callee !== "template" && callee !== "_template") continue;
      const [html, flags] = nodeList(init["arguments"]);
      if (!isAstNode(html) || typeof html["value"] !== "string" || !isAstNode(flags) || typeof flags["value"] !== "number") continue;
      if ((flags["value"] & staticFlag) !== 0) templates.set(name, { html });
    }
  }
  return templates;
};

const calleeOf = (node: AstNode | undefined): string | undefined => (node?.type === "CallExpression" ? nameOf(node["callee"])?.replace(/^_/, "") : undefined);

const isRenderFunction = (ancestors: readonly AstNode[], index: number): boolean => {
  const owner = ancestors[index - 1];
  const key = owner?.type === "Property" ? nameOf(owner["key"]) : undefined;
  return key === "setup" || key === "render";
};

/** Vapor passes the slots of a component as the third argument of `createComponent`: one function, or an object of functions, either in `extend`. */
const isSlotOf = (ancestors: readonly AstNode[], index: number, components: ReadonlySet<string>): boolean => {
  const extendedAt = (position: number): number => {
    const parent = ancestors[position - 1];
    return parent !== undefined && calleeOf(parent) === "extend" && nodeList(parent["arguments"])[0] === ancestors[position] ? position - 1 : position;
  };
  let at = extendedAt(index);
  const property = ancestors[at - 1];
  if (property?.type === "Property" && property["value"] === ancestors[at] && ancestors[at - 2]?.type === "ObjectExpression") at = extendedAt(at - 2);
  const call = ancestors[at - 1];
  if (call === undefined || calleeOf(call) !== "createComponent") return false;
  const [component, , slots] = nodeList(call["arguments"]);
  const name = nameOf(calleeOf(component) === "unref" && component !== undefined ? nodeList(component["arguments"])[0] : component);
  return slots === ancestors[at] && name !== undefined && components.has(name);
};

const alwaysRendered = (program: AstNode, templates: ReadonlyMap<string, StaticTemplate>, slotComponents: ReadonlySet<string>): Set<string> => {
  const sure = new Set<string>();
  const unsure = new Set<string>();
  const visit = (node: AstNode, ancestors: readonly AstNode[]): void => {
    const name = node.type === "CallExpression" ? nameOf(node["callee"]) : undefined;
    if (name !== undefined && templates.has(name)) {
      const first = ancestors.findIndex((ancestor) => isFunction(ancestor));
      const rendered =
        first !== -1 &&
        isRenderFunction(ancestors, first) &&
        ancestors.every((ancestor, index) => index < first || (!branching.has(ancestor.type) && (index === first || !isFunction(ancestor) || isSlotOf(ancestors, index, slotComponents))));
      if (rendered) sure.add(name);
      else unsure.add(name);
    }
    for (const child of childrenOf(node)) visit(child, [...ancestors, node]);
  };
  visit(program, []);
  return new Set([...sure].filter((name) => !unsure.has(name)));
};

/** While it hydrates, Vapor takes a static template from the DOM when its HTML is empty, and keeps a copy for the next render. */
export const leanTemplates = (code: string, slotComponents: ReadonlySet<string> = new Set()): string => {
  const program: unknown = parseAst(code);
  if (!isAstNode(program)) return code;
  const templates = staticTemplates(program);
  const lean = [...alwaysRendered(program, templates, slotComponents)].map((name) => templates.get(name)?.html).filter((html) => html !== undefined);
  return lean
    .sort((a, b) => b.start - a.start)
    .reduce((result, html) => `${result.slice(0, html.start)}""${result.slice(html.end)}`, code);
};
