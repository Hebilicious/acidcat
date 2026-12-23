import { testCompiledCliCore } from "./cli-core.ts";

testCompiledCliCore("Blood", new URL(".out/aircon", new URL("../core-blood/", import.meta.url)).pathname);
