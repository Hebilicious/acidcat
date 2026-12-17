# Go stream delivery experiment

The [build script](testdata/delivery/build.sh) leaves the module cache and application dependencies unchanged. It builds three binaries from the same revision. Gate uses the published Go dependency. Ack adds the [optional Finish and grouped writes patch](acks.md). Delivery uses that patch, the [checked reader](fields.md) and the [delivery patch](testdata/delivery/delivery.patch). The comparison measures their combined effect.

## RPC work

A Go event sink has no results to pipeline. For remote calls with the event window and a non-cancellable delivery context, the [sender](testdata/delivery/delivery.go) reserves space in the 64 KiB window before enqueueing the call. It tracks a completion callback per question. A reply, send error or disconnect releases the reservation and completes the pending call. The sender still waits for the stream before it sends the terminal result. Cancellable calls use the normal path. The subscription handle still controls cancellation.

The receiver creates a pipeline promise when a capability descriptor first needs it. For an empty answer queue it defers construction of a resolved answer until a pipeline call arrives. The decoder uses a pooled single-segment arena for a single segment. The client reads event metadata with the same checked accessors as payload text. For plain or packed socket transports, the dispatcher reads directly. A read deadline interrupts a blocked read on shutdown. Other transports retain the reader goroutine.

## Results

Each [stream](buffers.md#method) has 256 synthetic events. Each timed operation checks cursors, truncation, errors and count. Warm-up checks full values. The server checks the catalog and uses a bounded queue. Connect checks IDs, payload presence and status on prebuilt Protobuf events. The batch limit is one or 32. Gate can send partial batches. Connect sends full batches. Gate verifies the bearer once per session. Connect verifies each request. ConnectSession checks the first request on a dedicated connection.

The driver shuffles clients in each round on one Linux host. Both peers share four Go processors. Each run uses persistent TLS 1.3, a five-second deadline per stream and 1,000 closed-loop streams. Each cell is the median across rounds. Latencies and CPU are in microseconds per complete stream. CPU and allocations cover both peers. TCP/IP bytes include both directions. Small differences and rare percentiles depend on host load.

### [Plain traffic, five rounds](rpc-delivery.jsonl)

With one event per RPC, DeliveryTyped reached 726–771 streams/s. Connect reached 523–629 and ConnectSession reached 519–617. The p50 ranges were 1,163–1,324 µs, 1,399–2,045 µs and 1,418–2,062 µs respectively. DeliveryTyped led on median throughput and latency at each reported percentile. Its median CPU time was lower but the ranges overlap. It used over five times the heap, nearly four times the allocations and 76% more traffic than ConnectSession.

At a batch limit of 32, DeliveryTyped reached 1,933–2,359 streams/s against 2,602–3,118 for Connect and 2,303–2,990 for ConnectSession. It used fewer allocations. Both Connect controls led on median throughput, latency, heap and traffic. Stock GateTyped trailed both Connect controls on throughput at both batch limits.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream1 | AckTyped | 549 | 1746 | 2674 | 3179 | 3715 | 5883 | 1388680 | 22465 | 142023 |
| stream1 | DeliveryTyped | 761 | 1239 | 2009 | 2456 | 2738 | 3115 | 898281 | 16264 | 130608 |
| stream1 | Gate | 367 | 2201 | 6645 | 11552 | 15734 | 8849 | 1677635 | 27798 | 184668 |
| stream1 | Connect | 554 | 1774 | 2430 | 2733 | 3322 | 3567 | 170284 | 4280 | 74072 |
| stream1 | ConnectSession | 572 | 1557 | 2388 | 2757 | 3553 | 3445 | 169776 | 4275 | 74058 |
| stream1 | GateTyped | 374 | 2198 | 6512 | 10168 | 13952 | 8655 | 1597848 | 25764 | 184775 |
| stream32 | AckTyped | 2013 | 435 | 819 | 1078 | 1410 | 994 | 227052 | 2275 | 79472 |
| stream32 | DeliveryTyped | 2215 | 393 | 745 | 951 | 1291 | 768 | 208746 | 2047 | 79232 |
| stream32 | Gate | 1717 | 496 | 943 | 1289 | 1730 | 1240 | 319499 | 5170 | 80654 |
| stream32 | Connect | 2687 | 346 | 592 | 788 | 924 | 798 | 147882 | 2879 | 47522 |
| stream32 | ConnectSession | 2787 | 325 | 567 | 748 | 897 | 768 | 147416 | 2874 | 47516 |
| stream32 | GateTyped | 1897 | 473 | 815 | 1158 | 1697 | 1120 | 237303 | 2363 | 80604 |

### [Compression, three rounds](rpc-delivery-compressed.jsonl)

At a batch limit of 32, DeliveryTypedZstd trailed AckTypedZstd and ConnectGzip on median throughput. It led ConnectSessionGzip. Both Connect Zstandard controls led on throughput and sent less than half the traffic. See [compression settings](compression.md).

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | AckTypedZstd | 1790 | 495 | 825 | 1156 | 1471 | 1143 | 221613 | 2268 | 9953 |
| stream32 | DeliveryTypedZstd | 1766 | 508 | 871 | 1170 | 1535 | 1088 | 204712 | 2049 | 9850 |
| stream32 | Gate | 1673 | 532 | 964 | 1264 | 1551 | 1275 | 319500 | 5172 | 80693 |
| stream32 | GatePacked | 1597 | 545 | 992 | 1452 | 1706 | 1392 | 319654 | 5175 | 57457 |
| stream32 | GateZstd | 1479 | 608 | 1012 | 1305 | 1592 | 1524 | 316978 | 5176 | 10773 |
| stream32 | Connect | 2794 | 331 | 568 | 705 | 913 | 763 | 147823 | 2879 | 47519 |
| stream32 | ConnectSession | 2870 | 314 | 556 | 707 | 836 | 744 | 147473 | 2874 | 47519 |
| stream32 | ConnectGzip | 1827 | 484 | 782 | 1109 | 1579 | 962 | 214172 | 2879 | 5669 |
| stream32 | ConnectSessionGzip | 1665 | 543 | 801 | 1070 | 1519 | 1075 | 210239 | 2871 | 5668 |
| stream32 | ConnectZstd | 2282 | 398 | 624 | 964 | 1741 | 852 | 230388 | 2867 | 4478 |
| stream32 | ConnectSessionZstd | 2202 | 437 | 661 | 1010 | 1752 | 880 | 236131 | 2859 | 4478 |
| stream32 | GateTyped | 1754 | 547 | 912 | 1293 | 1494 | 1238 | 236382 | 2367 | 80654 |
| stream32 | GateTypedPacked | 1778 | 502 | 872 | 1268 | 1756 | 1248 | 237280 | 2370 | 57412 |
| stream32 | GateTypedZstd | 1601 | 561 | 920 | 1249 | 1589 | 1385 | 234997 | 2371 | 10701 |

## Reproduce

Use the [Linux setup](load.md) from the repository root on the commit with this report. The [delivery test](testdata/delivery/delivery_test.go) exercises normal returns, optional Finish, errors, disconnects and window release.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/delivery.XXXXXX")
sh benchmarks/capnp/testdata/delivery/build.sh "$work"
go -C "$work/capnp" test -race . ./rpc
go -C "$work/packages/core-go" test -race ./capnpapi
go -C "$work/benchmarks/capnp" test -race -run 'Test(TrackingRecords|GateRecords)'
python3 benchmarks/capnp/load.py "$work/stock" --acks "$work/acks" --delivery "$work/delivery" --cases stream1 stream32 --rounds 5 > "$work/plain.jsonl"
python3 benchmarks/capnp/load.py "$work/stock" --acks "$work/acks" --delivery "$work/delivery" --cases stream32 --compression --rounds 3 > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/plain.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```
