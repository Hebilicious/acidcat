# acidcat.capnp

Pure-Blood Cap'n Proto wire format, stream framing, Zstandard compression, compact timestamps, and Level 1 two-party RPC runtime for [AcidCat](../../README.md).

## Features

- Multi-segment Cap'n Proto message reader and builder (`Message`, `MessageBuilder`, `StructReader`, `StructBuilder`, `ListReader`, `ListBuilder`) supporting struct, list (element sizes 0–7 including inline composite), single-hop and double-hop far pointers, and capability pointers.
- Strict decoder resource limits (`max_message_bytes`, `traversal_limit_words`, `nesting_limit`) enforced without runtime traps on malformed, truncated, cyclic, or oversized inputs.
- Unpacked framing, packed framing (`pack_frame`, `unpack_frame`, `PackedFrameReader`), stateless Zstandard with word-delta filtering, and connection-scoped streaming Zstandard (`windowLog <= 16`).
- Compact typed timestamp conversion (`parse_timestamp_ms`, `format_timestamp_ms`) conforming to [spec/surfaces/capnp.md](../../spec/surfaces/capnp.md#typed-occurrences).
- Exact `rpc.capnp` wire encoding/decoding and an event-driven sans-I/O `RpcEndpoint` supporting Level 1 two-party RPC with 1-RTT promise pipelining and `-> stream` flow tracking.

## Test

```bash
moon run capnp-blood:test
```
