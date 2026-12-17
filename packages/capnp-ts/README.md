# `@acid-cat/capnp-ts`

Pure TypeScript Level 1 two-party Cap'n Proto RPC runtime built on [`capnp-es`](https://github.com/unjs/capnp-es).

This package has no dependency on AcidCat. It provides:

- `@acid-cat/capnp-ts/framing`: Cap'n Proto stream framing, frame size/traversal/nesting limits, browser/WHATWG WebSocket binary transport, and in-memory transport pairs.
- `@acid-cat/capnp-ts/rpc`: Level 1 two-party `rpc.capnp` connection (`Bootstrap`, `Call`, `Return`, `Finish`, `Release`, `Resolve`, `Abort`, promise pipelining, streaming `-> stream`, and capability tables).
- `@acid-cat/capnp-ts/node`: Node.js `Duplex` stream and `ws` WebSocket transport adapters.

The Node stream adapter accepts a framing object with `inspect`, `encode` and `decode` functions. The AcidCat Node adapters use this interface for [stateless Zstandard](../../spec/surfaces/capnp.md#zstandard-framing). For streaming Zstandard, they pass a compressed duplex stream to the unpacked message reader.
