# Go stream acknowledgements

This [local patch](testdata/acks/acks.patch) changes a temporary copy of capnproto-go and the Go transport. Only the Ack rows use it. The Gate rows use the published dependency. Neither uses the [experimental record reader](fields.md).

Each event call still receives a Return. A successful call without an allocated result or capabilities can set the standard Cap’n Proto Return.noFinishNeeded flag. The sender releases the answer and remembers up to 4,096 IDs per connection to accept a late Finish from an older peer. Reuse of an ID clears the entry. At capacity the sender uses normal Finish handling. The caller skips the delayed Finish only for a flagged empty result without capabilities or pipeline calls. Cancellation before Return keeps the original Finish path.

The plain and packed transports also flush up to 32 queued RPC messages together. The sender never waits to fill a group. The messages keep separate framing, callbacks and errors. Each callback runs after the flush. A failed flush fails the group. Zstandard uses only the optional Finish change.

## Reproduce

Use the [Linux load setup](load.md) on a clean checkout of this report. The [build script](testdata/acks/build.sh) reads the module cache and edits only temporary copies.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/acks.XXXXXX")
sh benchmarks/capnp/testdata/acks/build.sh "$work"
go -C "$work/capnp" test -race ./rpc
go -C "$work/packages/core-go" test -race ./capnpapi
go -C "$work/benchmarks/capnp" test -race -run 'Test(TrackingRecords|GateRecords)'
python3 benchmarks/capnp/load.py "$work/stock" --acks "$work/acks" --cases stream1 stream32 list cancel --rounds 3 > "$work/plain.jsonl"
python3 benchmarks/capnp/load.py "$work/stock" --acks "$work/acks" --compression --cases stream32 --rounds 3 > "$work/zstd.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/plain.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/zstd.jsonl"
```

## Results

The [method](buffers.md#method) uses four Go processors, persistent TLS 1.3 and five-second deadlines. Gate and Ack authenticate once per session. Connect checks each request. ConnectSession checks the first request on a dedicated connection. Each stream delivers the same 256 synthetic events. The batch limit is one or 32. Connect sends full batches. Gate can send a partial batch when fewer events are ready. The driver checks complete values before timing and verifies cursors, counts, truncation and errors during timing. Each cell is the median of three shuffled rounds. Latencies are microseconds per call or complete stream. CPU and heap include both peers. TCP/IP bytes cover both directions.

Single-event throughput rose from 312 to 493 streams/s. Connect reached 502 and ConnectSession reached 498. The experimental client had lower median latency but higher p99, CPU, heap, allocation count and traffic. At batch size 32 the throughput change was small. Connect kept a clear lead. The 64-record and cancellation controls show little change between Gate and Ack. These closed-loop runs on one host cannot resolve small differences or rare tails.

Across the three single-event rounds, AckTyped reached 471–497 streams/s with p50 of 1,943–2,021 µs. GateTyped reached 298–324 with p50 of 2,528–2,786 µs. Connect reached 481–504 with p50 of 2,066–2,155 µs. ConnectSession reached 488–502 with p50 of 2,072–2,140 µs.

## [Plain runs](rpc-acks.jsonl)

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | Ack | 8744 | 100 | 182 | 264 | 573 | 144 | 27732 | 124 | 10727 |
| list | Gate | 8580 | 102 | 184 | 250 | 588 | 149 | 27800 | 124 | 10732 |
| list | Connect | 6706 | 137 | 241 | 393 | 617 | 218 | 42827 | 491 | 8053 |
| list | ConnectSession | 6715 | 140 | 244 | 385 | 643 | 221 | 42768 | 489 | 8052 |
| stream1 | AckTyped | 493 | 1955 | 2944 | 3343 | 3700 | 6492 | 1392039 | 22470 | 141496 |
| stream1 | Gate | 306 | 2643 | 7876 | 13747 | 18041 | 10390 | 1672773 | 27826 | 184365 |
| stream1 | Connect | 502 | 2099 | 2564 | 2891 | 3165 | 3920 | 170414 | 4281 | 73756 |
| stream1 | ConnectSession | 498 | 2089 | 2555 | 2859 | 3366 | 3917 | 169823 | 4276 | 73716 |
| stream1 | GateTyped | 312 | 2688 | 7286 | 12544 | 18458 | 10135 | 1588794 | 25763 | 184760 |
| stream32 | AckTyped | 1686 | 565 | 995 | 1225 | 1706 | 1200 | 227746 | 2278 | 79490 |
| stream32 | Gate | 1471 | 635 | 1111 | 1461 | 1869 | 1466 | 318574 | 5184 | 80806 |
| stream32 | Connect | 2489 | 389 | 652 | 836 | 1067 | 847 | 148374 | 2880 | 47486 |
| stream32 | ConnectSession | 2506 | 381 | 675 | 867 | 1020 | 836 | 147765 | 2875 | 47497 |
| stream32 | GateTyped | 1659 | 567 | 947 | 1446 | 2205 | 1290 | 236339 | 2370 | 80698 |
| cancel | Ack | 16230 | 60 | 99 | 168 | 395 | 78 | 7586 | 128 | 602 |
| cancel | Gate | 16212 | 60 | 100 | 170 | 422 | 77 | 7582 | 128 | 602 |
| cancel | Connect | 11563 | 83 | 145 | 232 | 436 | 107 | 13398 | 158 | 338 |
| cancel | ConnectSession | 11641 | 83 | 139 | 213 | 356 | 107 | 13357 | 156 | 337 |

## [Compression runs](rpc-acks-compressed.jsonl)

AckTypedZstd reached 1,476 streams/s. Both gzip controls were close at 1,480–1,483. Both Connect Zstandard controls exceeded 2,000 and used less than half the traffic. See the [compression settings](compression.md).

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | AckTypedZstd | 1476 | 666 | 980 | 1363 | 2039 | 1408 | 221779 | 2270 | 9960 |
| stream32 | Gate | 1541 | 587 | 1050 | 1367 | 1717 | 1394 | 318391 | 5178 | 80759 |
| stream32 | GatePacked | 1372 | 676 | 1147 | 1555 | 1657 | 1636 | 318627 | 5181 | 57525 |
| stream32 | GateZstd | 1304 | 736 | 1159 | 1477 | 1903 | 1739 | 316477 | 5182 | 10841 |
| stream32 | Connect | 2511 | 385 | 662 | 856 | 1232 | 838 | 147998 | 2880 | 47517 |
| stream32 | ConnectSession | 2642 | 354 | 628 | 792 | 1124 | 802 | 147499 | 2874 | 47500 |
| stream32 | ConnectGzip | 1483 | 629 | 1007 | 1335 | 1805 | 1173 | 216973 | 2879 | 5669 |
| stream32 | ConnectSessionGzip | 1480 | 671 | 955 | 1235 | 1609 | 1186 | 211475 | 2871 | 5669 |
| stream32 | ConnectZstd | 2037 | 479 | 711 | 918 | 1831 | 935 | 225090 | 2866 | 4477 |
| stream32 | ConnectSessionZstd | 2011 | 478 | 772 | 1203 | 1896 | 939 | 235031 | 2859 | 4475 |
| stream32 | GateTyped | 1676 | 565 | 973 | 1399 | 1537 | 1284 | 236399 | 2370 | 80691 |
| stream32 | GateTypedPacked | 1544 | 594 | 1014 | 1376 | 1706 | 1456 | 236723 | 2371 | 57440 |
| stream32 | GateTypedZstd | 1408 | 667 | 1017 | 1426 | 1859 | 1571 | 234733 | 2376 | 10777 |
