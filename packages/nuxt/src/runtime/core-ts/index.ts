export { useAcidCatSession, useCapability, useEvent, useWebMcp } from "./composables/use-acid-cat";
export type { AcidCatTsContext } from "./plugin";
export type {
  CapabilityStatus,
  EventStreamStatus,
  UseCapabilityOptions,
  UseCapabilityReturn,
  UseEventOptions,
  UseEventReturn,
  WebMcpController,
  WebMcpPhase,
} from "../shared/types";
export type { WebMcpActivity, WebMcpActivityStatus } from "../shared/webmcp-host";
