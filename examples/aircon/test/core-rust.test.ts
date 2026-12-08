import { testCompiledCliCore } from "./cli-core.ts";

testCompiledCliCore("Rust", new URL("target/debug/aircon", new URL("../core-rust/", import.meta.url)).pathname);
