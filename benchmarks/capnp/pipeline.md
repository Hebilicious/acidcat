# Go stream pipeline and codec optimization

Two changes target Go Cap'n Proto unary calls, streaming events, Zstandard framing and cold session setup without changing the wire protocol or validation rules.

1. Direct single-segment Cap'n Proto struct/list codecs and compiled struct-field-offset validation (`perf/acid-236-go-direct-codec`).
2. Pooled event payload snapshots, callback-driven subscriptions without extra watcher goroutines, inline `EventSink` delivery on the client hook, fused single-copy Zstandard word-delta decoding, pooled `bufio.Reader` and Zstandard encoders, cached per-subscription payload validators, and immutable per-target session templates with lazy attachment registries (`perf/acid-237-go-stream-pipeline`).

The local [delivery patch](delivery.md) adds inline `DeliveryReceiver` dispatch in `capnproto-go` while keeping individual acknowledgements, flow control, limits and fallback ordering. Stock `Gate` and `GateTyped` use the published `capnproto-go` dependency with no patches.

## Method

All measurements run on one Linux host pinned to four distinct performance cores (`taskset -c 1,3,6,8`, `GOMAXPROCS=4`) over persistent TLS 1.3 (except `cold`, which opens and closes a fresh TLS 1.3 connection for each call). Gate authenticates once per session. Connect checks the bearer on each request. ConnectSession checks the first request on a dedicated connection. Both Zstandard peers use `zstd.SpeedDefault`. Connect includes gzip, default Zstandard and Zstandard with `WithNoEntropyCompression(true)` (`RawLitZstd`) to match AcidCat's short-frame literal setting.

Each table shows medians over five shuffled rounds. Throughput counts complete operations per second. Latency and CPU are in microseconds per operation. CPU, allocated heap and allocation count cover both peers. TCP/IP bytes include both directions.

## [Compressed workloads](rpc-pipeline-comp.jsonl)

Stock `GateZstd` beats every compressed Connect control on `list` (+38% over `ConnectSessionRawLitZstd`, 800 B vs 905 B), `large` (+20%, 1,328 B vs 4,888 B) and `limited` at 20 Mbit/s (+14%, 807 B vs 878 B).

On `stream32`, `DeliveryTypedZstd` reaches 2,988 streams/s against 2,681 for `ConnectSessionZstd` (+11%) and 2,002 for `ConnectSessionGzip` (+49%). Against `ConnectSessionRawLitZstd` (3,007 streams/s) and `ConnectRawLitZstd` (3,053 streams/s), throughput and CPU are within 1–2% while `DeliveryTypedZstd` uses 2.4x less heap (93 KB vs 224 KB), 4.5x fewer allocations (632 vs 2,858) and lower p99 and p99.9 latency (644 / 830 µs vs 708 / 1,350 µs). AcidCat sends more wire bytes on `stream32` (7,708 B vs 4,659 B) because Cap'n Proto sends per-batch acknowledgements and fixed struct headers. Stock `GateTypedZstd` reaches 2,465 streams/s, beating both gzip controls (+23%) while trailing Connect Zstandard.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | DeliveryZstd | 12166 | 78 | 111 | 158 | 351 | 101 | 29850 | 111 | 795 |
| list | Gate | 14726 | 65 | 94 | 130 | 315 | 82 | 32927 | 123 | 10682 |
| list | GatePacked | 10687 | 89 | 123 | 158 | 438 | 115 | 29698 | 125 | 8097 |
| list | GateZstd | 11846 | 80 | 112 | 162 | 341 | 104 | 30284 | 121 | 800 |
| list | Connect | 9333 | 99 | 154 | 260 | 388 | 148 | 42819 | 491 | 8053 |
| list | ConnectSession | 9268 | 98 | 157 | 278 | 439 | 148 | 42716 | 489 | 8052 |
| list | ConnectGzip | 6868 | 138 | 188 | 306 | 568 | 182 | 44298 | 493 | 947 |
| list | ConnectSessionGzip | 6843 | 138 | 190 | 314 | 622 | 183 | 43862 | 491 | 946 |
| list | ConnectZstd | 7919 | 116 | 163 | 296 | 774 | 155 | 48710 | 492 | 906 |
| list | ConnectSessionZstd | 7838 | 116 | 175 | 302 | 793 | 157 | 47914 | 490 | 905 |
| list | ConnectRawLitZstd | 8581 | 108 | 153 | 277 | 696 | 145 | 47931 | 492 | 906 |
| list | ConnectSessionRawLitZstd | 8574 | 107 | 152 | 285 | 699 | 145 | 47885 | 490 | 905 |
| large | DeliveryZstd | 1881 | 514 | 687 | 800 | 1048 | 584 | 317775 | 114 | 1325 |
| large | Gate | 2531 | 387 | 478 | 606 | 975 | 482 | 359866 | 127 | 172649 |
| large | GatePacked | 1309 | 751 | 898 | 1150 | 1614 | 857 | 288544 | 130 | 127678 |
| large | GateZstd | 1911 | 506 | 638 | 808 | 1083 | 578 | 318492 | 124 | 1328 |
| large | Connect | 1671 | 564 | 800 | 960 | 1145 | 862 | 402899 | 5311 | 121040 |
| large | ConnectSession | 1688 | 559 | 794 | 917 | 1191 | 853 | 400509 | 5309 | 121038 |
| large | ConnectGzip | 1122 | 864 | 1098 | 1371 | 2161 | 1049 | 410399 | 5347 | 5385 |
| large | ConnectSessionGzip | 1094 | 874 | 1179 | 1432 | 1999 | 1069 | 393816 | 5345 | 5384 |
| large | ConnectZstd | 1514 | 633 | 835 | 1205 | 1639 | 773 | 508025 | 5302 | 4247 |
| large | ConnectSessionZstd | 1510 | 637 | 834 | 1091 | 1573 | 778 | 504893 | 5300 | 4246 |
| large | ConnectRawLitZstd | 1552 | 612 | 853 | 1163 | 1604 | 771 | 516495 | 5305 | 4889 |
| large | ConnectSessionRawLitZstd | 1589 | 607 | 797 | 1013 | 1540 | 754 | 513846 | 5303 | 4888 |
| limited | DeliveryZstd | 2973 | 1241 | 1744 | 1795 | 1823 | 149 | 32979 | 111 | 806 |
| limited | Gate | 220 | 18217 | 18270 | 18300 | 18387 | 229 | 21607 | 130 | 10848 |
| limited | GatePacked | 291 | 13760 | 13818 | 13857 | 14364 | 246 | 21957 | 130 | 8199 |
| limited | GateZstd | 2973 | 1243 | 1748 | 1790 | 1835 | 151 | 33748 | 121 | 807 |
| limited | Connect | 294 | 13609 | 13663 | 13710 | 13895 | 291 | 42991 | 492 | 8062 |
| limited | ConnectSession | 294 | 13601 | 13657 | 13772 | 14297 | 300 | 42958 | 490 | 8059 |
| limited | ConnectGzip | 2487 | 1607 | 1662 | 1815 | 2405 | 247 | 46676 | 494 | 924 |
| limited | ConnectSessionGzip | 2508 | 1580 | 1657 | 1813 | 2140 | 236 | 50884 | 492 | 910 |
| limited | ConnectZstd | 2594 | 1532 | 1594 | 1654 | 2252 | 212 | 52906 | 492 | 882 |
| limited | ConnectSessionZstd | 2609 | 1524 | 1595 | 1689 | 2346 | 215 | 54691 | 491 | 878 |
| limited | ConnectRawLitZstd | 2599 | 1525 | 1594 | 1734 | 2438 | 200 | 52883 | 492 | 878 |
| limited | ConnectSessionRawLitZstd | 2604 | 1534 | 1604 | 1789 | 2395 | 202 | 56540 | 491 | 880 |
| stream32 | DeliveryTypedZstd | 2988 | 316 | 485 | 644 | 830 | 566 | 92994 | 632 | 7708 |
| stream32 | Gate | 2303 | 391 | 731 | 916 | 1641 | 895 | 241988 | 4406 | 80443 |
| stream32 | GatePacked | 2030 | 451 | 754 | 1077 | 1876 | 1048 | 241116 | 4414 | 57306 |
| stream32 | GateZstd | 2097 | 432 | 761 | 1044 | 1761 | 993 | 238664 | 4375 | 9110 |
| stream32 | Connect | 3275 | 277 | 477 | 593 | 1022 | 589 | 147271 | 2879 | 47443 |
| stream32 | ConnectSession | 3302 | 275 | 466 | 603 | 779 | 585 | 146918 | 2875 | 47450 |
| stream32 | ConnectGzip | 2010 | 472 | 634 | 970 | 1670 | 846 | 220143 | 2879 | 5668 |
| stream32 | ConnectSessionGzip | 2002 | 473 | 641 | 1003 | 1368 | 854 | 217673 | 2871 | 5668 |
| stream32 | ConnectZstd | 2601 | 356 | 510 | 853 | 1287 | 655 | 219821 | 2866 | 4464 |
| stream32 | ConnectSessionZstd | 2681 | 348 | 515 | 855 | 1544 | 660 | 229940 | 2859 | 4462 |
| stream32 | ConnectRawLitZstd | 3053 | 300 | 475 | 860 | 1723 | 564 | 232468 | 2867 | 4658 |
| stream32 | ConnectSessionRawLitZstd | 3007 | 308 | 461 | 708 | 1350 | 562 | 224408 | 2858 | 4659 |
| stream32 | GateTyped | 3285 | 275 | 487 | 842 | 2281 | 618 | 134065 | 995 | 80039 |
| stream32 | GateTypedPacked | 2482 | 367 | 618 | 892 | 1757 | 794 | 130512 | 1016 | 57150 |
| stream32 | GateTypedZstd | 2465 | 362 | 602 | 858 | 2006 | 775 | 128287 | 980 | 8891 |

## [Uncompressed workloads](rpc-pipeline-uncomp.jsonl)

Stock `Gate` beats Connect on `small` (+60%), `list` (+49%), `large` (+49%) and `cold` (+13%, lower CPU and heap). Stock `GateTyped` beats `ConnectSession` on `stream32` (2,545 vs 2,502 streams/s, 131 KB vs 147 KB heap, 1,010 vs 2,875 allocations) and stays within 1% of `Connect` (2,573 streams/s). Without the local delivery patch, stock `Gate` and `GateTyped` trail Connect on `stream1` (301–302 vs 664 streams/s) because each event waits on a full Cap'n Proto RPC promise and `Finish` message. With the local delivery patch, `DeliveryTyped` beats Connect on both `stream1` (+50%) and `stream32` (+21%, 528 vs 693 µs CPU, 95 KB vs 147 KB heap, 639 vs 2,880 allocations). Uncompressed AcidCat sends more wire bytes on `list`, `large`, `stream1` and `stream32` than Protobuf.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Delivery | 23905 | 37 | 62 | 89 | 634 | 52 | 7782 | 112 | 615 |
| small | Gate | 21504 | 42 | 68 | 101 | 675 | 58 | 8551 | 125 | 629 |
| small | Connect | 12875 | 70 | 106 | 210 | 481 | 96 | 16161 | 166 | 574 |
| small | ConnectSession | 13442 | 68 | 107 | 192 | 462 | 93 | 16110 | 164 | 573 |
| list | Delivery | 13145 | 72 | 102 | 139 | 899 | 92 | 30854 | 112 | 10690 |
| list | Gate | 12276 | 77 | 106 | 147 | 487 | 100 | 31101 | 124 | 10700 |
| list | Connect | 8225 | 112 | 173 | 339 | 550 | 165 | 42794 | 491 | 8053 |
| list | ConnectSession | 8018 | 111 | 178 | 349 | 578 | 165 | 42726 | 489 | 8052 |
| large | Delivery | 2186 | 442 | 606 | 751 | 1314 | 551 | 339379 | 115 | 172653 |
| large | Gate | 2287 | 421 | 547 | 725 | 1518 | 522 | 345962 | 127 | 172655 |
| large | Connect | 1405 | 667 | 987 | 1106 | 1788 | 990 | 403131 | 5311 | 121015 |
| large | ConnectSession | 1538 | 606 | 918 | 1082 | 1613 | 898 | 404861 | 5309 | 121013 |
| cold | Delivery | 617 | 1577 | 2140 | 2614 | 3561 | 1807 | 154524 | 1329 | 6160 |
| cold | Gate | 681 | 1416 | 1872 | 2087 | 2968 | 1653 | 156630 | 1359 | 6341 |
| cold | Connect | 605 | 1567 | 2081 | 2691 | 3322 | 1871 | 170365 | 1217 | 5998 |
| stream1 | DeliveryTyped | 998 | 882 | 1692 | 2162 | 2778 | 2199 | 470325 | 11354 | 129590 |
| stream1 | Gate | 301 | 2823 | 6986 | 13337 | 19172 | 9033 | 1604679 | 27143 | 178495 |
| stream1 | Connect | 664 | 1472 | 2026 | 2354 | 4048 | 2403 | 171394 | 4284 | 68406 |
| stream1 | ConnectSession | 661 | 1487 | 2138 | 2703 | 3986 | 2354 | 170921 | 4278 | 68037 |
| stream1 | GateTyped | 302 | 2862 | 5773 | 12746 | 18227 | 8164 | 1286903 | 22700 | 177077 |
| stream32 | DeliveryTyped | 3120 | 289 | 507 | 1107 | 1807 | 528 | 94861 | 639 | 79326 |
| stream32 | Gate | 1907 | 454 | 882 | 1800 | 3283 | 939 | 240791 | 4413 | 80503 |
| stream32 | Connect | 2573 | 348 | 611 | 820 | 1146 | 693 | 147060 | 2880 | 47424 |
| stream32 | ConnectSession | 2502 | 364 | 674 | 847 | 1558 | 733 | 146523 | 2875 | 47422 |
| stream32 | GateTyped | 2545 | 343 | 605 | 1410 | 2690 | 682 | 131053 | 1010 | 80239 |

## Reproduce

Use the [Linux setup](load.md) at the revision with this report. Run from the repository root.

```sh
set -e
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/pipeline.XXXXXX")
sh benchmarks/capnp/testdata/delivery/build.sh "$work/del"
go -C benchmarks/capnp test -c -o "$work/stock" .
taskset -c 1,3,6,8 python3 benchmarks/capnp/load.py "$work/stock" --delivery "$work/del/delivery" --compression --rounds 5 --cases list limited large stream32 > "$work/comp.jsonl"
taskset -c 1,3,6,8 python3 benchmarks/capnp/load.py "$work/stock" --delivery "$work/del/delivery" --rounds 5 --cases small list large cold stream1 stream32 > "$work/uncomp.jsonl"
for file in "$work"/*.jsonl; do python3 benchmarks/capnp/load.py --summary "$file"; done
```
