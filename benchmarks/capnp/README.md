# Parcel logistics benchmarks

The [catalog](parcel.acidcat.json) describes a synthetic sorting hub. The sorter status has 17 feature flags, four enums, belt and scale readings, parcel dimensions and a weight range. The routing request includes a shipment and its destination. Each tracking update has a scan number and optional departure, delivery and error fields.

## Reproduce

Run these commands at the repository root after `pnpm install`. Install Nushell and the Cap'n Proto compiler. The [generator](generate.nu) uses the Go plugins from [go.mod](go.mod). It adds Go package annotations to a temporary schema and writes the [Go types](capnpgen/parcel.capnp.go). The [Protobuf generator](tools/genpb/main.go) writes the [Protobuf types](proto/parcel.pb.go).

```nu
benchmarks/capnp/generate.nu
git diff --exit-code -- benchmarks/capnp
moon run benchmarks:capnp-test
go -C benchmarks/capnp test -v '-run=TestWireSizes|TestPipeliningLatency|TestParcelDispatch' .
go -C benchmarks/capnp test '-run=^$' '-bench=Unary|Stream' -benchmem -count=5 .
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

Each case runs one untimed warm-up operation. The timer excludes server startup and parsing the bindings. Each AcidCat server has space for 1,000 updates.

- **Fresh** opens a loopback TCP connection for each call or stream and includes client teardown. The benchmark disables HTTP keep-alive, closes idle Connect connections and dials Cap'n Proto for each operation.
- **Persistent** reuses the connection from the warm-up. Each stream opens a new subscription on that connection. The Go HTTP client reuses idle connections for calls. It closes an idle WebSocket after its last subscription, so WebSocket streams appear only in the fresh cases.

The separate pipelining test adds 5 ms in each direction and uses gate authentication.

### Sorter status

| Client | Connection | µs/call | Calls/s | Bytes/call | Allocations/call |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat HTTP/JSON | Fresh | 333.5 | 2,998 | 94,686 | 895 |
| AcidCat generic Cap'n Proto | Fresh | 449.5 | 2,225 | 127,437 | 1,419 |
| AcidCat typed Cap'n Proto | Fresh | 391.6 | 2,553 | 115,540 | 1,175 |
| Connect reference, HTTP/1.1 | Fresh | 196.3 | 5,095 | 86,676 | 204 |
| Connect reference, HTTP/2 h2c | Fresh | 316.7 | 3,158 | 199,222 | 433 |
| AcidCat HTTP/JSON | Persistent | 207.4 | 4,823 | 78,998 | 825 |
| AcidCat generic Cap'n Proto | Persistent | 201.3 | 4,968 | 43,561 | 777 |
| AcidCat typed Cap'n Proto | Persistent | 190.1 | 5,259 | 42,168 | 645 |
| Connect reference, HTTP/1.1 | Persistent | 81.7 | 12,246 | 40,286 | 138 |
| Connect reference, HTTP/2 h2c | Persistent | 139.4 | 7,172 | 62,331 | 167 |

### Tracking stream

One stream delivers 1,000 updates.

| Client | Connection | ms/stream | Events/s | Bytes/stream | Allocations/stream |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat WebSocket JSON | Fresh | 14.48 | 69,084 | 9,784,999 | 191,156 |
| AcidCat generic Cap'n Proto | Fresh | 29.18 | 34,270 | 12,589,305 | 246,418 |
| AcidCat typed Cap'n Proto | Fresh | 18.09 | 55,286 | 11,682,596 | 219,156 |
| Connect reference, HTTP/2 h2c | Fresh | 14.95 | 66,881 | 7,883,046 | 14,644 |
| AcidCat generic Cap'n Proto | Persistent | 25.90 | 38,613 | 12,272,667 | 253,845 |
| AcidCat typed Cap'n Proto | Persistent | 20.38 | 49,074 | 12,019,327 | 229,925 |
| Connect reference, HTTP/2 h2c | Persistent | 15.38 | 65,027 | 7,739,727 | 14,369 |

Each column shows the median of five runs on a shared Linux amd64 host with an Intel Core Ultra 9 185H, Go 1.27.2, 22 logical processors, Cap'n Proto 1.5.0, capnp-go v3.1.0-alpha.2, Connect v1.21.1 and Protobuf v1.36.12. Bytes and allocations include both ends of the connection. Throughput is for one caller at a time. The measurements exclude TLS, concurrent clients and added network delay. Host load can change the ordering.

In a separate check with one warm-up and three measured operations, a trace of TCP connect calls showed one connection per persistent case and four per fresh case. Reuse reduced the median time for a typed sorter call by 51%. The stream results varied more. Fresh typed streams ranged from 16.72 to 79.26 ms and persistent typed streams from 19.44 to 23.02 ms. These samples do not establish a streaming benefit from reuse.
