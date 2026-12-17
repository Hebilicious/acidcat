# Internal Cap'n Proto runtime

This directory holds a minimal internal copy of `capnproto.org/go/capnp/v3` (`v3.1.0-alpha.2`, MIT licensed — see [LICENSE](LICENSE)) used by `packages/core-go/capnpapi`. Keeping it under `internal/` avoids exposing forked types or `replace` directives to callers of `packages/core-go`.

It carries the standard-protocol streaming and transport optimizations pending upstream review in `capnproto/go-capnp`:

- [capnproto/go-capnp#667](https://github.com/capnproto/go-capnp/pull/667) — decode single-segment messages with `SingleSegmentArena`
- [capnproto/go-capnp#668](https://github.com/capnproto/go-capnp/pull/668) — set `Return.noFinishNeeded` on empty capability-free returns
- [capnproto/go-capnp#669](https://github.com/capnproto/go-capnp/pull/669) — coalesce queued writes via optional `writeGroup` transport
- [capnproto/go-capnp#670](https://github.com/capnproto/go-capnp/pull/670) — avoid per-call goroutines in `SendStreamCall`

Once these changes land in a released `capnproto.org/go/capnp/v3` version, `packages/core-go` can switch back to the published module.
