# Parcel logistics benchmarks

The [catalog](parcel.acidcat.json) describes a synthetic sorting hub. The sorter status has 17 feature flags, four enums, belt and scale readings, parcel dimensions and a weight range. The routing request includes a shipment and its destination. Each tracking update has a scan number and optional departure, delivery and error fields.

## Reproduce

Run these commands at the repository root after `pnpm install`. Install Nushell and the Cap'n Proto compiler. The [generator](generate.nu) uses the Go plugins from [go.mod](go.mod). It adds Go package annotations to a temporary schema and writes the [Go types](capnpgen/parcel.capnp.go). The [Protobuf generator](tools/genpb/main.go) writes the [Protobuf types](proto/parcel.pb.go).

```nu
benchmarks/capnp/generate.nu
git diff --exit-code -- benchmarks/capnp
moon run benchmarks:capnp-test
go -C benchmarks/capnp test -v '-run=TestWireSizes|TestPipeliningLatency|TestParcelDispatch' .
go -C benchmarks/capnp test -run=^$ -bench=. -benchmem .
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

Each operation opens a fresh loopback TCP connection. The Go HTTP client creates a transport for each request and closes an idle WebSocket after its last subscription. The benchmark disables HTTP keep-alive, closes idle Connect connections and dials Cap'n Proto for each operation. Timing includes connection setup, the call or subscription and client teardown. Server startup and parsing the bindings are outside the loop. Each AcidCat server has space for 1,000 updates. The separate pipelining test adds 5 ms in each direction and uses gate authentication.

### Sorter status

| Client | µs/call | Calls/s | Bytes/call | Allocations/call |
| --- | ---: | ---: | ---: | ---: |
| AcidCat HTTP/JSON | 446.9 | 2,238 | 134,658 | 1,072 |
| AcidCat generic Cap'n Proto | 682.8 | 1,464 | 129,008 | 1,424 |
| AcidCat typed Cap'n Proto | 498.5 | 2,006 | 119,268 | 1,189 |
| Connect reference, HTTP/1.1 | 317.1 | 3,154 | 100,872 | 205 |
| Connect reference, HTTP/2 h2c | 448.5 | 2,229 | 217,966 | 434 |

### Tracking stream

One stream delivers 1,000 updates.

| Client | ms/stream | Events/s | Bytes/stream | Allocations/stream |
| --- | ---: | ---: | ---: | ---: |
| AcidCat WebSocket JSON | 17.61 | 56,786 | 9,938,675 | 191,867 |
| AcidCat generic Cap'n Proto | 20.34 | 49,159 | 12,956,418 | 247,875 |
| AcidCat typed Cap'n Proto | 18.44 | 54,244 | 12,426,803 | 222,357 |
| Connect reference, HTTP/2 h2c | 16.25 | 61,535 | 11,882,535 | 14,779 |

These results are from one run on a shared Linux amd64 host with an Intel Core Ultra 9 185H, Go 1.27.2, 22 logical processors, Cap'n Proto 1.5.0, capnp-go v3.1.0-alpha.2, Connect v1.21.1 and Protobuf v1.36.12. Bytes and allocations include both ends of the connection. Throughput is for one caller at a time. The run excludes TLS, concurrent clients, persistent connections and network delay. Host load can change the ordering.
