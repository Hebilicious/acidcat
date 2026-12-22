# Typed echo across four cores

A Go client calls the same `fixture.echo` capability on each AcidCat core. The [driver](main.go) starts a separate server process for each run. It uses the Go and Rust conformance executables and a [Node entry point](../../src/cross-core.ts) for the TypeScript and Effect fixtures. The Connect control runs as a separate Go process. Each handler increments a counter and echoes one string. AcidCat validates the input and output through the fixture. Connect uses a Protobuf `StringValue` for each direction.

Each case uses one caller, one persistent connection on loopback, no compression and a one-second deadline per call. Gate checks the bearer once. Connect checks the same bearer on the first request and keeps the decision on that connection. The native fixture executables listen on plain TCP. The Connect control uses HTTP/2 without TLS. Keep these results separate from the [TLS shipment measurements](../README.md#authenticated-shipment-lists).

Run from the repository root with the workspace dependencies installed.

```sh
mkdir -p .tmp/crossbench
node packages/cli/src/main.ts generate capnp packages/cli/conformance/acidcatgen/fixture.acidcat.json \
  --target api --out .tmp/crossbench/fixture.capnp --bindings .tmp/crossbench/fixture.bindings.json
cargo build --release --locked --manifest-path packages/core-rust/Cargo.toml --example fixture
go -C packages/core-go build -o "$PWD/.tmp/crossbench/go-fixture" ./cmd/fixture
go -C benchmarks/capnp build -o "$PWD/.tmp/crossbench/driver" ./crosscore
.tmp/crossbench/driver -warmup 1000 -calls 10000
```

The driver generates distinct 15-byte strings before the run. Each call must return its exact input. The driver stops on the first error or mismatch. After 1,000 warm-up calls, it measures 10,000 calls and prints CSV. The second round reverses the order. Each latency includes deadline setup and cleanup. Throughput includes the result check. The percentiles use the nearest rank. Only ten samples come after the p99.9 rank per run. A change in host load or a runtime pause can move that estimate.

## Measurements

Linux amd64, Intel Core Ultra 9 185H, Go 1.27.2, Rust 1.99.0 in release mode, Node 26.10.0. Each row gives one complete run. The client waits for a reply before sending the next request. These rates describe a single caller. They do not measure the maximum server capacity.

| Round | Server | Calls/s | p50 µs | p95 µs | p99 µs | p99.9 µs |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Go | 11440.1 | 83.2 | 141.4 | 195.3 | 524.2 |
| 1 | Rust | 20350.2 | 42.2 | 84.9 | 141.6 | 267.3 |
| 1 | Connect | 9152.3 | 103.2 | 166.1 | 245.3 | 703.7 |
| 1 | TypeScript | 11385.5 | 68.1 | 177.4 | 245.3 | 703.2 |
| 1 | Effect | 8273.4 | 91.3 | 245.5 | 318.1 | 1515.0 |
| 2 | Effect | 8111.4 | 92.8 | 248.6 | 317.0 | 1331.5 |
| 2 | TypeScript | 11997.2 | 62.2 | 175.0 | 238.8 | 753.4 |
| 2 | Connect | 9414.0 | 100.7 | 163.0 | 242.5 | 573.2 |
| 2 | Rust | 16149.8 | 49.2 | 124.7 | 178.6 | 680.3 |
| 2 | Go | 12622.7 | 77.0 | 122.2 | 161.1 | 445.5 |
