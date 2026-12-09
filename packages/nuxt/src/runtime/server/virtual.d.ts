declare module "#acid-cat/server" {
  export function getAcidCatHttp(): import("./define").AcidCatServerHttpHandler | undefined;
  export function getAcidCatMcp(): import("./define").AcidCatServerMcpHandler | undefined;
  export function closeAcidCatServer(): Promise<void>;
}
