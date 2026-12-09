import type { AcidCatEffectContext } from "./core-effect/plugin";
import type { AcidCatTsContext } from "./core-ts/plugin";
import type { WebMcpController } from "./shared/types";

declare module "#app" {
  interface NuxtApp {
    $acidCat?: AcidCatTsContext | undefined;
    $acidCatEffect?: AcidCatEffectContext | undefined;
    $acidCatWebMcp?: WebMcpController | undefined;
  }
}

export {};
