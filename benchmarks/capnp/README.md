# Cap'n Proto surface benchmarks (Observatory payloads)

This suite compares Protobuf + Connect-RPC, AcidCat HTTP/JSON (with WebSocket events), and AcidCat Cap'n Proto (Layer 1 generic surface and Layer 2 generated `.capnp` schema) on representative payloads modeled after `observerly/observatory` (`MountStatus`, `EnqueueTaskRequest`, and `Step` events).

## Catalog and generated schemas

- [`observatory.acidcat.json`](observatory.acidcat.json): canonical AcidCat catalog declaring `mount.status.get`, `task.enqueue`, and `step.changed` on the `api` target (`http` and `capnp` surfaces).
- [`observatory.capnp`](observatory.capnp) and [`observatory.capnp.lock.json`](observatory.capnp.lock.json): Layer 2 Cap'n Proto schema and ordinal lockfile generated with `acid-cat generate observatory.acidcat.json --capnp --out observatory.capnp`.
- [`capnpgen/observatory.capnp.go`](capnpgen/observatory.capnp.go): Go bindings compiled from `observatory.capnp` with `capnp compile` and `capnpc-go`.
- [`proto/observatory.pb.go`](proto/observatory.pb.go): Go Protobuf bindings compiled with `protoc-gen-go` via [`tools/genpb/main.go`](tools/genpb/main.go).

## Run

Run wire-size and pipelining checks:

```sh
go -C benchmarks/capnp test -v -run='TestWireSizes|TestPipeliningLatency' .
```

Run serialization, unary RPC, and streaming benchmarks:

```sh
go -C benchmarks/capnp test -run=^$ -bench=. -benchmem -benchtime=1s .
```

## Results

Measured on Linux `amd64`, Intel Core Ultra 9 185H, Go `1.27.2`, `connectrpc.com/connect v1.21.1`, `google.golang.org/protobuf v1.36.12`, and `capnproto.org/go/capnp/v3 v3.1.0-alpha.2`.

### Wire payload size (bytes)

| Payload | Protobuf | AcidCat JSON | Cap'n Proto L2 (unpacked) | Cap'n Proto L2 (packed) |
| --- | ---: | ---: | ---: | ---: |
| `MountStatus` | 165 | 964 | 192 | **114** |
| `EnqueueTaskRequest` | **122** | 254 | 200 | 141 |
| `Step` | **127** | 245 | 208 | 150 |

`MountStatus` carries 17 boolean capability flags, three coordinate structs, and four enums. Packed Cap'n Proto Layer 2 is 31% smaller than Protobuf and 8.5x smaller than AcidCat JSON.

### Encode and decode latency

| Workload | Format | ns/op | B/op | allocs/op |
| --- | --- | ---: | ---: | ---: |
| `MountStatus` | Protobuf | **1,143** | **648** | 8 |
| `MountStatus` | Cap'n Proto L2 (unpacked) | 1,586 | 1,660 | 9 |
| `MountStatus` | Cap'n Proto L2 (packed) | 2,354 | 2,354 | 16 |
| `MountStatus` | AcidCat JSON | 6,482 | 1,659 | **4** |
| `Step` | Protobuf | **482.5** | **392** | 6 |
| `Step` | Cap'n Proto L2 (unpacked) | 1,243 | 1,679 | 9 |
| `Step` | AcidCat JSON | 1,715 | 603 | **5** |

### Unary RPC round-trip (`mount.status.get`, loopback TCP)

| Transport | ns/op | B/op | allocs/op |
| --- | ---: | ---: | ---: |
| Connect-RPC (Protobuf, HTTP/1.1) | **98,908** | 41,728 | **139** |
| AcidCat Cap'n Proto L2 (typed) | 101,295 | **15,008** | 263 |
| Connect-RPC (Protobuf, HTTP/2 h2c) | 163,437 | 65,598 | 168 |
| AcidCat Cap'n Proto L1 (`capnpapi`, JSON Schema validated) | 215,858 | 44,445 | 781 |
| AcidCat HTTP/JSON (`httpapi`, JSON Schema validated) | 404,927 | 135,034 | 1,111 |

Layer 2 typed Cap'n Proto matches Connect-RPC HTTP/1.1 latency at 2.8x lower memory allocation, and is 1.6x faster than Connect-RPC HTTP/2 h2c. Layer 1 generic `capnpapi` (including runtime JSON Schema validation) is 1.9x faster and allocates 3.0x less memory than AcidCat HTTP/JSON.

### Promise pipelining (`Authenticate` + `mount.status.get`, simulated 10 ms RTT)

| Transport | Round trips | Average latency (5 trials) |
| --- | ---: | ---: |
| Connect-RPC (Protobuf, HTTP/2 h2c) | 2 RTT | 22.3 ms |
| AcidCat HTTP/JSON | 2 RTT | 22.3 ms |
| AcidCat Cap'n Proto (`Gate` pipelined) | **1 RTT** | **12.7 ms** |

Cap'n Proto pipelines `Gate.authenticate` -> `Session.startCall` -> `ActiveCall.wait` on one round trip, cutting latency by ~43% on a 10 ms RTT link.

### Event streaming (`1,000` `step.changed` occurrences, loopback TCP)

| Transport | ms / 1,000 events | B/op | allocs/op |
| --- | ---: | ---: | ---: |
| AcidCat HTTP WebSocket JSON | **12.8** | 9,630,173 | 185,179 |
| Connect-RPC ServerStream (Protobuf, HTTP/2 h2c) | 15.1 | 8,933,950 | **14,471** |
| AcidCat Cap'n Proto L2 (typed `EventSink -> stream`) | 17.1 | **5,820,028** | 94,297 |
| AcidCat Cap'n Proto L1 (`capnpapi`, JSON Schema validated) | 21.6 | 12,076,536 | 248,026 |

Layer 2 typed Cap'n Proto streaming uses the least heap memory (35% less than Connect-RPC) while preserving per-occurrence backpressure and bounded slow-client buffering.
