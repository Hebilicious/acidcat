declare module "#acid-cat/runtime-ts" {
  export const declarations: import("@acid-cat/core-ts").Declarations;
  export const application: {
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly targets: { readonly [name: string]: import("@acid-cat/core-ts").Target };
  };
}

declare module "#acid-cat/runtime-effect" {
  export const declarations: import("@acid-cat/core-effect").App.Declarations;
  export const application: {
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly targets: { readonly [name: string]: import("@acid-cat/core-effect").App.Target };
  };
}
