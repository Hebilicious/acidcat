import { testCompiledCliCore } from "./cli-core.ts";

testCompiledCliCore("Go", new URL(".out/aircon", new URL("../core-go/", import.meta.url)).pathname);
