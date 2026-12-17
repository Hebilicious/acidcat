# Parcel logistics benchmarks

The [catalog](parcel.acidcat.json) describes a synthetic sorting hub. The sorter status has 17 feature flags, four enums, belt and scale readings, parcel dimensions and a weight range. The routing request includes a shipment and its destination. Each tracking update has a scan number and optional departure, delivery and error fields.

## Summary: Go Cap'n Proto vs Connect (TLS 1.3)

All measurements run on one Linux host pinned to four distinct performance cores (`taskset -c 1,3,6,8`, `GOMAXPROCS=4`) over persistent TLS 1.3 (except `cold`, which opens and closes a fresh TLS 1.3 connection for each call). Gate authenticates once per session. Connect checks the bearer on each request (`Connect`) or once on a dedicated connection (`ConnectSession`). Both peers validate inputs and outputs and keep cancellation, deadlines and individual event delivery.

The tables below show five-round medians from [Go stream pipeline](pipeline.md) ([uncompressed](rpc-pipeline-uncomp.jsonl), [compressed](rpc-pipeline-comp.jsonl)). The `Delivery` and `DeliveryTyped` entries run the exact Cap'n Proto runtime optimizations now vendored internally in [`packages/core-go/capnpapi/internal/capnp`](../../packages/core-go/capnpapi/internal/capnp/README.md) as the default `capnpapi` implementation. Each AcidCat row compares against the fastest Connect control for that compression configuration (with both default Zstandard and `RawLitZstd` shown on compressed `stream32`).

### Uncompressed workloads

| Workload | AcidCat Go | Best Connect control | Throughput | CPU / op | Heap / op | Allocs / op | Wire bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `small` (1 record) | **23,905/s** | 13,442/s (`ConnectSession`) | **+78%** | 52 vs 93 µs (**−44%**) | 7.8 vs 16.1 KB (**−52%**) | 112 vs 164 | 615 vs 573 B |
| `list` (64 records) | **13,145/s** | 8,225/s (`Connect`) | **+60%** | 92 vs 165 µs (**−44%**) | 30.9 vs 42.8 KB (**−28%**) | 112 vs 491 (**4.4× less**) | 10,690 vs 8,053 B |
| `large` (1,024 records) | **2,186/s** | 1,538/s (`ConnectSession`) | **+42%** | 551 vs 898 µs (**−39%**) | 339 vs 405 KB (**−16%**) | 115 vs 5,309 (**46.2× less**) | 172,653 vs 121,013 B |
| `cold` (fresh TLS 1.3) | **617/s** | 605/s (`Connect`) | **+2%** | 1,807 vs 1,871 µs (**−3%**) | 155 vs 170 KB (**−9%**) | 1,329 vs 1,217 | 6,160 vs 5,998 B |
| `stream1` (256 single events) | **998/s** | 664/s (`Connect`) | **+50%** | 2,199 vs 2,403 µs (**−8%**) | 470 vs 171 KB | 11,354 vs 4,284 | 129,590 vs 68,406 B |
| `stream32` (256 events, batch ≤ 32) | **3,120/s** | 2,573/s (`Connect`) | **+21%** | 528 vs 693 µs (**−24%**) | 94.9 vs 147 KB (**−35%**) | 639 vs 2,880 (**4.5× less**) | 79,326 vs 47,424 B |

### Compressed workloads (Zstandard `SpeedDefault`)

Connect includes default Zstandard (`ConnectZstd` / `ConnectSessionZstd`) and Zstandard with `WithNoEntropyCompression(true)` (`RawLitZstd`) to match AcidCat's short-frame literal setting.

| Workload | AcidCat Zstd | Best Connect control | Throughput | CPU / op | Heap / op | Allocs / op | Wire bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `list` (64 records) | **12,166/s** | 8,581/s (`ConnectRawLitZstd`) | **+42%** | 101 vs 145 µs (**−30%**) | 29.9 vs 47.9 KB (**1.6× less**) | 111 vs 492 (**4.4× less**) | **795** vs 906 B (**−12%**) |
| `large` (1,024 records) | **1,881/s** | 1,589/s (`ConnectSessionRawLitZstd`) | **+18%** | 584 vs 754 µs (**−23%**) | 318 vs 514 KB (**1.6× less**) | 114 vs 5,303 (**46.5× less**) | **1,325** vs 4,888 B (**3.7× less**) |
| `limited` (64 records, 20 Mbit/s) | **2,973/s** | 2,609/s (`ConnectSessionZstd`) | **+14%** | 149 vs 215 µs (**−31%**) | 33.0 vs 54.7 KB (**1.7× less**) | 111 vs 491 (**4.4× less**) | **806** vs 878 B (**−8%**) |
| `stream32` vs default Zstd | **2,988/s** | 2,681/s (`ConnectSessionZstd`) | **+11%** | 566 vs 660 µs (**−14%**) | **93.0** vs 230 KB (**2.5× less**) | **632** vs 2,859 (**4.5× less**) | 7,708 vs 4,462 B |
| `stream32` vs `RawLitZstd` | 2,988/s | **3,053/s** (`ConnectRawLitZstd`) | −2% | 566 vs 564 µs (0%) | **93.0** vs 232 KB (**2.5× less**) | **632** vs 2,867 (**4.5× less**) | 7,708 vs 4,658 B |

Tradeoffs: uncompressed Cap'n Proto sends more wire bytes than Protobuf because structs use fixed 64-bit word headers. Both streaming workloads also send more wire bytes than unidirectional HTTP/2 server streams because Cap'n Proto sends per-delivery `Return` acknowledgements and stateless Zstandard frames (`stream1` also allocates more heap per stream than Connect).

## Manual benchmark runs

Timing benchmarks do not run on normal CI pushes or pull requests so CI stays fast. `moon run benchmarks:capnp-test` runs in CI only to check wire sizes, dispatch validation and pipelining correctness.

- **GitHub Actions (manual trigger):** run [`.github/workflows/benchmark-capnp.yml`](../../.github/workflows/benchmark-capnp.yml) with `gh workflow run benchmark-capnp.yml` (optional inputs: `rounds`, `uncompressed_cases`, `compressed_cases`). The workflow writes the summary tables to the GitHub Actions job summary and uploads the raw JSONL files and `summary.md` as an artifact.
- **Local Linux:** run `moon run benchmarks:capnp-load` (configured in [`benchmarks/moon.yml`](../moon.yml) with `runInCI: false`).

## Upstream Cap'n Proto Go PRs

`packages/core-go/capnpapi` vendors a minimal internal copy of `capnproto.org/go/capnp/v3` (`v3.1.0-alpha.2`, MIT) under [`packages/core-go/capnpapi/internal/capnp`](../../packages/core-go/capnpapi/internal/capnp/README.md) so `packages/core-go` exposes no `capnp` or `rpc` types and ships these four fixes while waiting for upstream review and release:

- [capnproto/go-capnp#667](https://github.com/capnproto/go-capnp/pull/667) — decode single-segment messages with `SingleSegmentArena`
- [capnproto/go-capnp#668](https://github.com/capnproto/go-capnp/pull/668) — set `Return.noFinishNeeded` on empty capability-free returns
- [capnproto/go-capnp#669](https://github.com/capnproto/go-capnp/pull/669) — coalesce queued writes via optional `writeGroup` transport
- [capnproto/go-capnp#670](https://github.com/capnproto/go-capnp/pull/670) — avoid per-call goroutines in `SendStreamCall`

## Detailed reports

See [RPC under load](load.md) for concurrency, network limits, cancellation and matched streaming. See [unpacked RPC](segments.md) for the single-segment comparison and bandwidth limit. See [typed echo](crosscore/README.md) for the four-core comparison.
See [Go event payloads](events.md) for typed and map clients with the same event stream.
See [Go record text encoding](records.md) for concurrent calls and large responses.
See [Go RPC and event buffers](buffers.md) for the full matrix with typed stream controls on both revisions.
See [Go record fields](fields.md) for stock capnproto-go and a separate local reader experiment.
See [Go word prediction cost](predictor.md) for isolated filter timings and a repeat of the compressed stream comparison.
See [Go stream acknowledgements](acks.md) for a local RPC experiment with the stock dependency as a control.
See [Go event queue](queue.md) for isolated delivery costs and stock TLS stream comparisons.
See [Go stream delivery](delivery.md) for a local patch with single-event and batched controls.
See [Go batch queue](batches.md) for stock and patched clients on both revisions.
See [Go batch scheduling](scheduling.md) for default and fixed CPU placement.
See [short Zstandard frames](literals.md) for matching Connect literal settings on lists and batches.
See [Go stream pipeline](pipeline.md) for direct codecs, inline delivery, fused Zstandard word deltas and lazy session setup.
See [Go RPC with compression](compression.md) for gzip and Zstandard. See [word prediction](prediction.md) for the cost and size of the reversible filter.

## Reproduce

Run these commands at the repository root after `pnpm install`. Install Nushell and the Cap'n Proto compiler. The [generator](generate.nu) uses the Go plugins from [go.mod](go.mod). It adds Go package annotations to a temporary schema and writes the [Go types](capnpgen/parcel.capnp.go). The [Protobuf generator](tools/genpb/main.go) writes the [Protobuf types](proto/parcel.pb.go).

```nu
benchmarks/capnp/generate.nu
git diff --exit-code -- benchmarks/capnp
moon run benchmarks:capnp-test
go -C benchmarks/capnp test -v '-run=TestWireSizes|TestPipeliningLatency|TestParcelDispatch' .
for round in 1..5 { go -C benchmarks/capnp test '-run=^$' '-bench=Unary|Stream' -benchmem -count=1 . }
```

## Payload sizes

These sizes exclude RPC envelopes and transport headers.

| Payload | Protobuf bytes | JSON bytes | Cap'n Proto bytes | Packed bytes |
| --- | ---: | ---: | ---: | ---: |
| Sorter status | 162 | 847 | 184 | 95 |
| Shipment routing request | 117 | 257 | 192 | 125 |
| Tracking update | 115 | 237 | 192 | 138 |

The `BenchmarkSerialize` cases measure only encoding and decoding. Cap'n Proto reads one field from the message. JSON and Protobuf decode the whole object. The routing request is a size sample only.

## Session dispatch

HTTP/JSON, generic Cap'n Proto and typed Cap'n Proto use the same Go application and handlers. Both Cap'n Proto clients use direct mode and unpacked framing. The typed client and server use the [generated codec bindings](parcel.bindings.json). The separate Connect reference serves Protobuf fixtures directly without AcidCat validation.

`TestParcelDispatch` sends an empty sorter ID and checks for `invalid-input` and zero handler calls. A valid request must reach the handler once and return the requested ID and the complete status. The test checks every tracking payload, cursor and event name. It rejects truncation and requires exactly 1,000 events.

Unary calls use a background context. The typed client calls the generated method that returns an outcome directly. The separate `CapnpTypedActiveCall` case uses a cancellable context and pipelines `wait` on the call handle. Both paths validate input and run the same handler. The typed stream sends up to 32 queued updates per RPC. Connect sends one message per update. Both deliver individual events to the caller.

Each case runs one untimed warm-up operation. The timer excludes server startup and parsing the bindings. Each AcidCat server has space for 1,000 updates.

- **Fresh** opens a loopback TCP connection for each call or stream and includes client teardown. The benchmark disables HTTP keep-alive, closes idle Connect connections and dials Cap'n Proto for each operation.
- **Persistent** reuses the connection from the warm-up. Each stream opens a new subscription on that connection. The Go HTTP client reuses idle connections for calls. It closes an idle WebSocket after its last subscription, so WebSocket streams appear only in the fresh cases.

The separate pipelining test adds 5 ms in each direction and uses gate authentication.

### Sorter status

| Client | Connection | µs/call | Calls/s | Bytes/call | Allocations/call |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat HTTP/JSON | Fresh | 235.4 | 4,248 | 45,005 | 419 |
| AcidCat generic Cap'n Proto | Fresh | 389.3 | 2,569 | 79,295 | 935 |
| AcidCat typed Cap'n Proto | Fresh | 205.2 | 4,874 | 57,106 | 511 |
| AcidCat typed with `ActiveCall` | Fresh | 264.6 | 3,779 | 66,399 | 687 |
| Connect reference, HTTP/1.1 | Fresh | 180.9 | 5,528 | 82,213 | 204 |
| Connect reference, HTTP/2 h2c | Fresh | 303.1 | 3,300 | 196,475 | 433 |
| AcidCat HTTP/JSON | Persistent | 101.9 | 9,809 | 28,948 | 349 |
| AcidCat generic Cap'n Proto | Persistent | 137.4 | 7,277 | 30,226 | 516 |
| AcidCat typed Cap'n Proto | Persistent | 66.5 | 15,033 | 16,794 | 193 |
| AcidCat typed with `ActiveCall` | Persistent | 128.2 | 7,798 | 26,599 | 378 |
| Connect reference, HTTP/1.1 | Persistent | 82.9 | 12,063 | 41,591 | 138 |
| Connect reference, HTTP/2 h2c | Persistent | 140.7 | 7,106 | 63,689 | 167 |

### Tracking stream

One stream delivers 1,000 updates.

| Client | Connection | ms/stream | Events/s | Bytes/stream | Allocations/stream |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat WebSocket JSON | Fresh | 8.15 | 122,632 | 5,917,720 | 95,136 |
| AcidCat generic Cap'n Proto | Fresh | 16.19 | 61,751 | 8,276,151 | 149,696 |
| AcidCat typed Cap'n Proto | Fresh | 3.53 | 282,996 | 2,605,111 | 40,711 |
| Connect reference, HTTP/2 h2c | Fresh | 13.42 | 74,534 | 8,105,805 | 14,648 |
| AcidCat generic Cap'n Proto | Persistent | 18.39 | 54,373 | 8,513,940 | 159,301 |
| AcidCat typed Cap'n Proto | Persistent | 3.14 | 318,575 | 2,533,261 | 40,675 |
| Connect reference, HTTP/2 h2c | Persistent | 13.62 | 73,436 | 7,943,397 | 14,377 |

Each column shows the median of five runs on a shared Linux amd64 host with an Intel Core Ultra 9 185H, Go 1.27.2, 22 logical processors, Cap'n Proto 1.5.0, capnp-go v3.1.0-alpha.2, Connect v1.21.1 and Protobuf v1.36.12. Bytes and allocations include both ends of the connection. Throughput is for one caller at a time. The measurements exclude TLS, concurrent clients and added network delay. Host load can change the ordering.

In a separate check with one warm-up and three measured operations, a trace of TCP connect calls showed one connection per persistent case and four per fresh case. The persistent typed call took 20% less time than Connect HTTP/1.1 and 53% less than Connect h2c. With a fresh connection it took 13% more time than HTTP/1.1 and 32% less than h2c. The persistent typed stream delivered 4.3 times as many events per second as Connect h2c. The typed client with a call handle took 128.2 µs per persistent call.

A second check alternated which client ran first in 12 pairs of 500 ms persistent calls. The typed call beat HTTP/1.1 in 10 pairs. Its median was 80.8 µs against 88.7 µs. The margin varied with host load.

## Authenticated shipment lists

`BenchmarkGate` uses one warm TLS 1.3 connection per client on loopback. Gate checks the bearer once per session. Connect checks the same bearer in each HTTP/2 request. Neither peer compresses messages. Each call has a one-second deadline. Both servers require a nonempty sorter id and validate each shipment, its packaging and its destination. The clients compare the full warm-up response with the fixture before timing. Heap counts include both peers. They do not measure traffic.

The Connect baseline uses the normal per-request bearer header. The Connect session control verifies the bearer on the first request and keeps the decision on that connection. This control uses a dedicated connection for one client. It measures the cost of sending and checking the bearer. The original Gate client returns a dynamic result. Both Go codec cases use `InvokeInto` with a Go struct. The first uses a call handle. In the second, Gate lists `shipment.list` in `cancellableInvokes`. The client uses one RPC and sends `Finish` if the deadline expires. The benchmark times successful calls. The interop tests cancel pending calls and check that the server stops the work.

Run from the repository root with the [original Gate](https://github.com/Hebilicious/acidcat/commit/7718d6e1) and [Go codec](https://github.com/Hebilicious/acidcat/commit/caba12f4) commits available locally. Build all binaries before timing. Each pair of rounds reverses the order.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/shipments.XXXXXX")
for b in 7718d6e1 caba12f4; do
  mkdir -p "$work/$b"
  git archive "$b" benchmarks/capnp packages/core-go packages/catalog/go | tar -x -C "$work/$b"
  go -C "$work/$b/benchmarks/capnp" test -c -o "$work/$b.test" .
done
go -C benchmarks/capnp test -c -o "$work/new.test" .
(
  cd benchmarks/capnp
  for pair in 7718d6e1:AcidCat new:Connect caba12f4:AcidCat new:ConnectSession new:AcidCat \
              new:AcidCat new:ConnectSession caba12f4:AcidCat new:Connect 7718d6e1:AcidCat \
              new:ConnectSession 7718d6e1:AcidCat new:AcidCat caba12f4:AcidCat new:Connect \
              new:Connect caba12f4:AcidCat new:AcidCat 7718d6e1:AcidCat new:ConnectSession \
              caba12f4:AcidCat new:AcidCat new:Connect new:ConnectSession 7718d6e1:AcidCat \
              7718d6e1:AcidCat new:ConnectSession new:Connect new:AcidCat caba12f4:AcidCat; do
    echo "$pair"
    "$work/${pair%:*}.test" -test.run '^$' -test.bench "^BenchmarkGate$/^${pair#*:}$" -test.benchmem -test.benchtime=1s
  done
)
rm -rf "$work"
```

Six runs on Linux amd64, Intel Core Ultra 9 185H. Each range covers all six per-run averages. The median is the middle of those averages.

| Client | Records | µs | Median µs | Heap bytes | Allocations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Connect | 1 | 119.4–131.9 | 124.2 | 16794–16839 | 167 |
| Connect session | 1 | 115.6–126.4 | 122.2 | 16741–16794 | 165 |
| Original Gate | 1 | 138.3–171.3 | 141.7 | 26473–26833 | 454–458 |
| Go codecs with handle | 1 | 92.9–118.0 | 100.7 | 18259–18511 | 316–317 |
| Go codecs with single RPC | 1 | 51.7–62.6 | 54.6 | 8017–8176 | 130–131 |
| Connect | 64 | 184.0–217.2 | 195.9 | 47054–47178 | 494 |
| Connect session | 64 | 182.9–196.1 | 188.0 | 46776–47342 | 492 |
| Original Gate | 64 | 664.0–717.3 | 700.7 | 359255–360668 | 6845–6847 |
| Go codecs with handle | 64 | 159.4–188.5 | 163.9 | 33172–34154 | 515–517 |
| Go codecs with single RPC | 64 | 128.2–160.2 | 141.1 | 23467–24286 | 328–329 |

The single RPC took less time, used fewer heap bytes and made fewer allocations than both Connect cases in every round. Against the session control, median time fell by 55% for one record and 25% for 64 records. The two Connect latency ranges overlap at each size. The session control saved two allocations per call.

Calls that need a final result after cancellation still use a handle. The handle case made more allocations than Connect at both sizes. These measurements exclude connection setup, the Gate reply with the list of ids, concurrent calls and network delay beyond loopback.
