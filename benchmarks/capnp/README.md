# Parcel logistics benchmarks

The [catalog](parcel.acidcat.json) describes a synthetic sorting hub. The sorter status has 17 feature flags, four enums, belt and scale readings, parcel dimensions and a weight range. The routing request includes a shipment and its destination. Each tracking update has a scan number and optional departure, delivery and error fields.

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

The Connect baseline uses the normal per-request bearer header. The Connect session control verifies the bearer on the first request and keeps the decision on that connection. This control uses a dedicated connection for one client. It measures the cost of sending and checking the bearer. Both Gate cases use a typed call handle. The original client returns a dynamic result. The optimized client calls `InvokeInto` with a Go struct.

Run from the repository root with the [Gate commit](https://github.com/Hebilicious/acidcat/commit/7718d6e1e1183a2e5994d6bdb0069a296ab278dd) available locally. Build both test binaries before timing. Each round reverses or rotates the order.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/shipments.XXXXXX")
git archive 7718d6e1e1183a2e5994d6bdb0069a296ab278dd benchmarks/capnp packages/core-go packages/catalog/go | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/old" .
go -C benchmarks/capnp test -c -o "$work/new" .
(
  cd benchmarks/capnp
  for pair in old:AcidCat new:Connect new:AcidCat new:ConnectSession \
              new:ConnectSession new:AcidCat new:Connect old:AcidCat \
              new:Connect old:AcidCat new:ConnectSession new:AcidCat \
              new:AcidCat new:ConnectSession old:AcidCat new:Connect; do
    echo "$pair"
    "$work/${pair%:*}" -test.run '^$' -test.bench "^BenchmarkGate$/^${pair#*:}$" -test.benchmem -test.benchtime=1s
  done
)
rm -rf "$work"
```

Four runs on Linux amd64, Intel Core Ultra 9 185H. Each cell gives the observed range per call.

| Client | Records | µs | Heap bytes | Allocations |
| --- | ---: | ---: | ---: | ---: |
| Connect | 1 | 122.3–142.9 | 16782–16839 | 167 |
| Connect session | 1 | 129.7–153.5 | 16757–16811 | 165 |
| Original Gate | 1 | 151.0–181.3 | 26508–26721 | 454–455 |
| Optimized Gate | 1 | 116.4–126.9 | 18244–18453 | 316–317 |
| Connect | 64 | 195.1–229.4 | 46819–47329 | 494 |
| Connect session | 64 | 207.0–260.8 | 46895–47406 | 492–493 |
| Original Gate | 64 | 707.1–821.8 | 359779–361310 | 6846–6848 |
| Optimized Gate | 64 | 184.9–208.9 | 33038–33964 | 515–517 |

The optimized Gate latency range overlaps the Connect baseline at both sizes. The two Connect ranges overlap at each size. Checking the bearer once saves about two allocations per call in this control. These runs do not show a consistent latency advantage from that change.

For 64 records the optimized client and server use less heap space than Connect, but still allocate 21 to 23 more times per call than the baseline. For one record they use more heap space and almost twice as many allocations. The direct and non-cancellable measurements above do not measure this path.
