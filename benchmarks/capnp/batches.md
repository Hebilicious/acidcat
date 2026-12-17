# Go batch queue

The Go client decodes a typed batch into one slice. Each occurrence points to a distinct element. Keeping one payload can keep the slice alive for up to 32 payloads. The server copies each flat payload and its optional scalar values before queueing it. Validation and encoding share the same snapshot.

The client publishes as many decoded occurrences as fit in a bounded ring. A full ring blocks the publisher until a reader takes an item or the sink stops. Readers drain the queue before they see the terminal error. Each read clears its slot. The empty ring returns to the shared pool after the sink stops. The [queue test](../../packages/core-go/capnpapi/queue_test.go) checks wraparound, the bound, a blocked writer and the terminal error. The server still waits for delivery replies before sending the end result.

## Method

Each [stream](buffers.md#method) has 256 synthetic updates. Each run uses 1,000 closed-loop streams over persistent TLS 1.3 with a five-second deadline and four Go processors shared by both peers. The driver shuffles clients each round. It checks complete values before timing and checks cursors, order, truncation, count and errors during timing. Connect sends full batches of prebuilt Protobuf events and checks the ID, payload presence and status. Gate validates the catalog payload and sends up to the batch limit without waiting for more events.

Gate authenticates once per session. Connect checks each request. ConnectSession checks the first request on a dedicated connection. Parent and Gate use the published Go dependency. BaseDelivery and Delivery use the same [local experiment](delivery.md). Parent and BaseDelivery refer to [37303422](https://github.com/Hebilicious/acidcat/commit/37303422). Typed clients return Go payload structs. Other Gate clients use maps.

Each cell shows the median across rounds on one Linux host. Throughput counts complete streams per second. Latency and CPU use microseconds per stream. CPU, heap and allocations cover both peers. TCP/IP bytes include both directions. Host load can move small differences. One sample can move p99.9.

## [Plain traffic, five rounds](rpc-batches.jsonl)

At a limit of 32, the stock typed client used 187,440 heap bytes and 1,859 allocations per stream against 236,802 and 2,367 on the parent. Median throughput rose from 1,838 to 2,001 streams/s. The ranges overlap. The patched client used 157,550 bytes and 1,552 allocations. Both Connect controls led on throughput, latency, CPU, heap and traffic. Gate used fewer allocations.

With one event per RPC, the patched client reached 707–760 streams/s against 501–550 for Connect and 503–553 for ConnectSession. It led on median CPU time and p50 through p99 but spent more heap, allocations and bytes on the wire. The stock typed client trailed both controls. Its median fell from 334 to 317 streams/s.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream1 | Parent | 340 | 2329 | 6621 | 10535 | 17057 | 9416 | 1683969 | 27828 | 184586 |
| stream1 | ParentTyped | 334 | 2382 | 6453 | 10951 | 15701 | 9513 | 1602772 | 25787 | 184934 |
| stream1 | DeliveryTyped | 740 | 1282 | 2087 | 2549 | 3020 | 3207 | 836988 | 16006 | 130748 |
| stream1 | BaseDeliveryTyped | 712 | 1351 | 2197 | 2644 | 2933 | 3380 | 899319 | 16267 | 130632 |
| stream1 | Gate | 320 | 2577 | 7026 | 10835 | 20136 | 9931 | 1632607 | 27580 | 184435 |
| stream1 | Connect | 525 | 2035 | 2481 | 2703 | 3021 | 3800 | 170358 | 4280 | 74142 |
| stream1 | ConnectSession | 528 | 2022 | 2479 | 2768 | 3004 | 3760 | 169913 | 4276 | 74075 |
| stream1 | GateTyped | 317 | 2463 | 6674 | 10946 | 16737 | 9880 | 1546532 | 25578 | 184948 |
| stream32 | Parent | 1624 | 579 | 961 | 1288 | 1672 | 1330 | 319270 | 5174 | 80710 |
| stream32 | ParentTyped | 1838 | 508 | 850 | 1265 | 1610 | 1172 | 236802 | 2367 | 80637 |
| stream32 | DeliveryTyped | 2033 | 466 | 763 | 989 | 1354 | 839 | 157550 | 1552 | 79257 |
| stream32 | BaseDeliveryTyped | 1918 | 497 | 817 | 1021 | 1291 | 943 | 209142 | 2054 | 79293 |
| stream32 | Gate | 1660 | 569 | 962 | 1325 | 1529 | 1281 | 264817 | 4912 | 80699 |
| stream32 | Connect | 2835 | 324 | 553 | 763 | 991 | 767 | 148104 | 2880 | 47519 |
| stream32 | ConnectSession | 2608 | 378 | 577 | 697 | 866 | 825 | 147555 | 2874 | 47519 |
| stream32 | GateTyped | 2001 | 446 | 787 | 1097 | 1347 | 1043 | 187440 | 1859 | 80541 |

## [Compressed traffic, three rounds](rpc-batches-compressed.jsonl)

The patched Zstandard client reached 1,737 streams/s against 1,502 for Connect gzip and 1,694 for ConnectSession gzip. The small difference against session gzip is inconclusive. The stock typed Zstandard client reached 1,519. Both Connect Zstandard controls led on throughput, CPU and traffic. See [compression settings](compression.md).

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | ParentZstd | 1473 | 607 | 1044 | 1451 | 1842 | 1521 | 316888 | 5181 | 10809 |
| stream32 | ParentTypedZstd | 1515 | 627 | 958 | 1427 | 1764 | 1487 | 235204 | 2374 | 10746 |
| stream32 | DeliveryTypedZstd | 1737 | 506 | 805 | 1135 | 1451 | 1152 | 154928 | 1552 | 9816 |
| stream32 | BaseDeliveryTypedZstd | 1730 | 507 | 842 | 1146 | 1430 | 1132 | 204815 | 2049 | 9850 |
| stream32 | Gate | 1702 | 531 | 904 | 1222 | 1676 | 1246 | 265113 | 4917 | 80731 |
| stream32 | GatePacked | 1470 | 672 | 1025 | 1442 | 1750 | 1532 | 264234 | 4921 | 57498 |
| stream32 | GateZstd | 1369 | 728 | 1074 | 1436 | 1643 | 1645 | 263051 | 4925 | 10832 |
| stream32 | Connect | 2696 | 366 | 581 | 776 | 1156 | 805 | 148056 | 2879 | 47522 |
| stream32 | ConnectSession | 2809 | 345 | 559 | 699 | 831 | 775 | 147471 | 2874 | 47523 |
| stream32 | ConnectGzip | 1502 | 682 | 908 | 1157 | 1566 | 1208 | 219018 | 2879 | 5670 |
| stream32 | ConnectSessionGzip | 1694 | 513 | 830 | 1144 | 1714 | 1062 | 227745 | 2871 | 5669 |
| stream32 | ConnectZstd | 2182 | 448 | 651 | 1011 | 2254 | 896 | 235994 | 2867 | 4479 |
| stream32 | ConnectSessionZstd | 2272 | 435 | 634 | 838 | 1668 | 859 | 221790 | 2858 | 4478 |
| stream32 | GateTyped | 1933 | 482 | 810 | 1137 | 1333 | 1099 | 187024 | 1865 | 80609 |
| stream32 | GateTypedPacked | 1699 | 557 | 877 | 1174 | 1657 | 1326 | 186727 | 1869 | 57402 |
| stream32 | GateTypedZstd | 1519 | 643 | 943 | 1339 | 1629 | 1460 | 185413 | 1873 | 10720 |

## Reproduce

Use the [Linux setup](load.md) at the revision with this report. Run from the repository root.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/batches.XXXXXX")
mkdir "$work/base" "$work/head"
git clone --local --no-checkout . "$work/source"
git -C "$work/source" checkout --detach 37303422
(cd "$work/source" && sh benchmarks/capnp/testdata/delivery/build.sh "$work/base")
sh benchmarks/capnp/testdata/delivery/build.sh "$work/head"
compare_streams() {
  python3 benchmarks/capnp/load.py "$work/head/stock" --parent "$work/base/stock" --typed-parent --base-delivery "$work/base/delivery" --delivery "$work/head/delivery" "$@"
}
compare_streams --cases stream32 stream1 --rounds 5 > "$work/plain.jsonl"
compare_streams --cases stream32 --compression --rounds 3 > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/plain.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```
