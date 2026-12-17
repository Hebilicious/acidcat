# Scheduling Go event batches

When a push first fills a batch, the producer releases the ring lock and yields to other runnable goroutines. The sender yields after it submits a batch with multiple occurrences. Neither waits for more events. The client keeps up to 32 recent strings in each decoded batch. It reuses an owned string only after a byte-for-byte comparison. Nothing is shared between messages. The [ownership test](../../packages/core-go/capnpapi/record_test.go) includes repeated values and collisions.

The batch limit remains 32 events, the flow-control window remains 64 KiB and the sender waits for the delivery replies before the terminal result. The [method](batches.md#method) uses 1,000 closed-loop streams of 256 events per run with warm TLS 1.3, a five-second deadline, shuffled client order and four Go processors on one Linux host. Gate checks the bearer once per session. Connect checks each request. ConnectSession checks the first request on a dedicated connection. Gate validates the catalog payload. Connect checks the ID, payload presence and status of prebuilt Protobuf events. Gate can send partial batches. Connect sends full batches.

Parent and BaseDelivery use [3c2fa458](https://github.com/Hebilicious/acidcat/commit/3c2fa458). Parent and Gate use the published dependency. BaseDelivery and Delivery use the [local patch](delivery.md). Typed clients decode Go structs. The other Gate clients decode maps. Cells show medians. Throughput counts complete streams per second. Latency and CPU are microseconds per stream. CPU, heap and allocations include both peers. TCP/IP bytes include both directions. Rare percentiles depend on individual samples.

## [Default CPU placement, seven rounds](rpc-scheduling.jsonl)

Stock typed throughput rose from 1,787 to 2,023 streams/s. Local patched throughput rose from 1,953 to 2,483. Both Connect controls led on median throughput, latency, CPU and bytes on the wire. The patched typed client used less heap and fewer allocations than either control. Its median CPU time rose from 869 to 904 µs.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | Parent | 1585 | 591 | 1026 | 1357 | 1785 | 1330 | 264404 | 4915 | 80723 |
| stream32 | ParentTyped | 1787 | 526 | 878 | 1124 | 1659 | 1168 | 186470 | 1865 | 80613 |
| stream32 | DeliveryTyped | 2483 | 384 | 691 | 875 | 1276 | 904 | 134342 | 1545 | 79500 |
| stream32 | BaseDeliveryTyped | 1953 | 485 | 801 | 1048 | 1339 | 869 | 157702 | 1553 | 79259 |
| stream32 | Gate | 1757 | 539 | 941 | 1225 | 1814 | 1356 | 268770 | 4919 | 80687 |
| stream32 | Connect | 2511 | 381 | 665 | 874 | 1236 | 841 | 147910 | 2879 | 47497 |
| stream32 | ConnectSession | 2561 | 373 | 642 | 827 | 1037 | 824 | 147642 | 2875 | 47486 |
| stream32 | GateTyped | 2023 | 475 | 763 | 1095 | 1470 | 1161 | 164852 | 1858 | 80577 |

## [Fixed CPU placement, seven rounds](rpc-scheduling-fixed.jsonl)

This repeat limits every process to the same four physical performance cores. DeliveryTyped reached 2,899 streams/s against 2,929 for Connect and 2,837 for ConnectSession. The small differences change direction across runs. Both Connect controls used less CPU, sent fewer bytes and had lower median p99. Stock typed p99 rose from 1,085 to 1,288 µs.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | Parent | 1824 | 480 | 934 | 1302 | 2139 | 1054 | 264483 | 4905 | 80592 |
| stream32 | ParentTyped | 2062 | 434 | 811 | 1085 | 2036 | 931 | 186909 | 1858 | 80515 |
| stream32 | DeliveryTyped | 2899 | 295 | 570 | 926 | 1721 | 699 | 134722 | 1544 | 79427 |
| stream32 | BaseDeliveryTyped | 2262 | 396 | 727 | 1097 | 1847 | 679 | 157316 | 1547 | 79171 |
| stream32 | Gate | 1972 | 436 | 864 | 1228 | 1943 | 1086 | 269518 | 4912 | 80568 |
| stream32 | Connect | 2929 | 297 | 578 | 809 | 1587 | 637 | 147509 | 2880 | 47440 |
| stream32 | ConnectSession | 2837 | 304 | 611 | 922 | 1668 | 636 | 146604 | 2875 | 47430 |
| stream32 | GateTyped | 2200 | 393 | 754 | 1288 | 2251 | 937 | 165523 | 1856 | 80501 |

## [Compression with default CPU placement, five rounds](rpc-scheduling-compressed.jsonl)

DeliveryTypedZstd reached 1,825 streams/s. The gzip controls reached 1,510 and 1,476. The Connect Zstandard controls reached 1,996 and 1,995. The patched client used less heap and fewer allocations but more CPU and traffic than all four compressed controls. Stock typed Zstandard reached 1,554. See [compression settings](compression.md).

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | ParentZstd | 1375 | 683 | 1117 | 1451 | 1810 | 1614 | 262491 | 4918 | 10795 |
| stream32 | ParentTypedZstd | 1412 | 700 | 1017 | 1284 | 1713 | 1544 | 184587 | 1876 | 10764 |
| stream32 | DeliveryTypedZstd | 1825 | 520 | 830 | 1067 | 1361 | 1273 | 132651 | 1551 | 9871 |
| stream32 | BaseDeliveryTypedZstd | 1635 | 547 | 931 | 1209 | 1716 | 1186 | 154915 | 1553 | 9836 |
| stream32 | Gate | 1781 | 530 | 934 | 1218 | 1690 | 1340 | 268905 | 4919 | 80676 |
| stream32 | GatePacked | 1587 | 608 | 972 | 1322 | 1670 | 1561 | 269170 | 4924 | 57464 |
| stream32 | GateZstd | 1421 | 686 | 1052 | 1383 | 1929 | 1686 | 267371 | 4931 | 10801 |
| stream32 | Connect | 2521 | 385 | 650 | 807 | 1016 | 840 | 148213 | 2880 | 47481 |
| stream32 | ConnectSession | 2530 | 387 | 634 | 837 | 1033 | 839 | 147472 | 2874 | 47494 |
| stream32 | ConnectGzip | 1510 | 625 | 946 | 1216 | 1701 | 1160 | 220949 | 2879 | 5670 |
| stream32 | ConnectSessionGzip | 1476 | 674 | 965 | 1211 | 1765 | 1186 | 218110 | 2871 | 5668 |
| stream32 | ConnectZstd | 1996 | 485 | 750 | 1116 | 2070 | 942 | 223239 | 2866 | 4476 |
| stream32 | ConnectSessionZstd | 1995 | 488 | 754 | 1139 | 2129 | 955 | 230843 | 2859 | 4475 |
| stream32 | GateTyped | 2052 | 459 | 781 | 1053 | 1341 | 1149 | 164873 | 1858 | 80580 |
| stream32 | GateTypedPacked | 1763 | 555 | 836 | 1114 | 1492 | 1379 | 164377 | 1865 | 57401 |
| stream32 | GateTypedZstd | 1554 | 613 | 945 | 1321 | 1724 | 1518 | 163186 | 1876 | 10759 |

## Reproduce

Use the [Linux setup](load.md) at the revision with this report. Run from the repository root.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/batches.XXXXXX")
mkdir "$work/base" "$work/head"
git clone --local --no-checkout . "$work/source"
git -C "$work/source" checkout --detach 3c2fa458
(cd "$work/source" && sh benchmarks/capnp/testdata/delivery/build.sh "$work/base")
sh benchmarks/capnp/testdata/delivery/build.sh "$work/head"
compare_streams() {
  python3 benchmarks/capnp/load.py "$work/head/stock" --parent "$work/base/stock" --typed-parent --base-delivery "$work/base/delivery" --delivery "$work/head/delivery" "$@"
}
compare_streams --cases stream32 --rounds 7 > "$work/default.jsonl"
taskset -c 1,3,6,8 python3 benchmarks/capnp/load.py "$work/head/stock" --parent "$work/base/stock" --typed-parent --base-delivery "$work/base/delivery" --delivery "$work/head/delivery" --cases stream32 --rounds 7 > "$work/fixed.jsonl"
compare_streams --cases stream32 --compression --rounds 5 > "$work/compressed.jsonl"
for file in "$work"/*.jsonl; do python3 benchmarks/capnp/load.py --summary "$file"; done
```

Choose four distinct performance cores from `lscpu -e=CPU,CORE,MAXMHZ` if the CPU numbering differs.
