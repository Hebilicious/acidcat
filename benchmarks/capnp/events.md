# Go event payloads

The [tracking driver](stream_linux_test.go) delivers all 256 synthetic events per stream. Gate uses the map client. GateTyped uses `SubscribeAs` to read Go structs from the same server. Parent uses the map client and server at [95d3a9d5](https://github.com/Hebilicious/acidcat/commit/95d3a9d5). Connect returns Protobuf records. Gate authenticates once per session. Connect checks the bearer per request. ConnectSession checks the first request on a dedicated connection.

The [load test](load.md) defines the workload and network setup. Each stream has a five-second deadline. Both peers share four Go processors and use persistent TLS 1.3. Warm-up checks every field. Each timed stream checks every cursor, truncation, errors and event count. Gate takes up to the batch limit without waiting. Connect sends fixed batches. The driver uses closed-loop load. All measurements come from one host.

## Reproduce

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/events.XXXXXX")
git archive 95d3a9d5 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/base" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --cases stream32 stream1 list large steady > "$work/events.jsonl"
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --compression --cases stream32 > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/events.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```

## Uncompressed

The [66 runs](rpc-events.jsonl) include list and sustained call controls. Each cell gives the median of three shuffled rounds. Latencies are in microseconds. CPU time, heap bytes and allocation count include both peers. TCP/IP bytes cover both directions.

For batches of up to 32 events, GateTyped serves 1,509 to 1,546 streams/s. Its p50 ranges from 606 to 628 µs and p99 from 1,312 to 1,422 µs. Parent serves 1,187 to 1,217 streams/s. ConnectSession serves 2,504 to 2,680 streams/s with p50 from 344 to 382 µs and p99 from 794 to 955 µs. GateTyped allocates fewer objects than ConnectSession in this case but uses more heap bytes and CPU time. Connect leads both stream cases, large calls and sustained throughput.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | Parent | 7760 | 113 | 200 | 266 | 493 | 163 | 25876 | 131 | 10740 |
| list | Gate | 7873 | 111 | 196 | 286 | 665 | 161 | 26000 | 131 | 10739 |
| list | Connect | 6838 | 133 | 238 | 388 | 702 | 215 | 42816 | 491 | 8053 |
| list | ConnectSession | 6792 | 141 | 243 | 403 | 660 | 218 | 42772 | 489 | 8052 |
| large | Parent | 997 | 953 | 1364 | 1546 | 1700 | 1142 | 260170 | 202 | 172667 |
| large | Gate | 984 | 954 | 1405 | 1620 | 1918 | 1156 | 262295 | 202 | 172667 |
| large | Connect | 1379 | 698 | 1059 | 1239 | 1410 | 1083 | 405058 | 5312 | 121050 |
| large | ConnectSession | 1406 | 676 | 1048 | 1193 | 1532 | 1071 | 403212 | 5309 | 121046 |
| stream1 | Parent | 281 | 2935 | 7733 | 13038 | 16328 | 10957 | 1773734 | 29957 | 186370 |
| stream1 | Gate | 295 | 2731 | 7602 | 13273 | 17203 | 10698 | 1722181 | 28093 | 185023 |
| stream1 | Connect | 484 | 2132 | 2597 | 2975 | 3424 | 4004 | 170520 | 4281 | 73617 |
| stream1 | ConnectSession | 497 | 2096 | 2589 | 2926 | 3297 | 3928 | 169934 | 4276 | 73642 |
| stream1 | GateTyped | 298 | 2768 | 7006 | 12487 | 16671 | 10466 | 1643819 | 26050 | 185251 |
| stream32 | Parent | 1199 | 792 | 1340 | 1713 | 2196 | 1907 | 418489 | 8315 | 81351 |
| stream32 | Gate | 1440 | 655 | 1108 | 1437 | 2145 | 1523 | 367163 | 5433 | 80749 |
| stream32 | Connect | 2510 | 388 | 659 | 840 | 975 | 843 | 148241 | 2880 | 47516 |
| stream32 | ConnectSession | 2629 | 363 | 631 | 806 | 1002 | 808 | 147875 | 2875 | 47503 |
| stream32 | GateTyped | 1519 | 609 | 1037 | 1377 | 1788 | 1436 | 285198 | 2629 | 80718 |
| steady | Parent | 19499 | 3324 | 4084 | 4914 | 6854 | 134 | 19977 | 134 | 10785 |
| steady | Gate | 19019 | 3413 | 4166 | 5132 | 6765 | 138 | 19914 | 134 | 10785 |
| steady | Connect | 21537 | 2971 | 4447 | 5181 | 6058 | 152 | 43243 | 490 | 7850 |
| steady | ConnectSession | 22017 | 2907 | 4337 | 5091 | 5850 | 149 | 43192 | 487 | 7849 |

## Compression

The [39 runs](rpc-events-compressed.jsonl) use the [compression controls](compression.md#modes) and [word prediction](prediction.md). ParentZstd uses the same framing as GateTypedZstd. GateTypedZstd serves 1,338 to 1,402 streams/s. ConnectSessionGzip serves 1,419 to 1,513. ConnectSessionZstd leads both.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| stream32 | ParentZstd | 1101 | 880 | 1351 | 1856 | 2178 | 2125 | 416864 | 8318 | 11445 |
| stream32 | Gate | 1410 | 678 | 1124 | 1468 | 1906 | 1568 | 367219 | 5435 | 80782 |
| stream32 | GatePacked | 1374 | 665 | 1152 | 1552 | 2211 | 1672 | 367351 | 5437 | 57510 |
| stream32 | GateZstd | 1255 | 754 | 1228 | 1574 | 1989 | 1855 | 365986 | 5438 | 10811 |
| stream32 | Connect | 2480 | 385 | 661 | 897 | 1131 | 845 | 148313 | 2880 | 47508 |
| stream32 | ConnectSession | 2544 | 381 | 646 | 820 | 994 | 831 | 147515 | 2875 | 47493 |
| stream32 | ConnectGzip | 1440 | 691 | 1005 | 1272 | 1827 | 1214 | 228985 | 2879 | 5670 |
| stream32 | ConnectSessionGzip | 1478 | 674 | 968 | 1291 | 1946 | 1179 | 221052 | 2871 | 5668 |
| stream32 | ConnectZstd | 2017 | 488 | 726 | 1026 | 1460 | 941 | 228629 | 2867 | 4476 |
| stream32 | ConnectSessionZstd | 2072 | 471 | 699 | 981 | 1379 | 915 | 218527 | 2858 | 4476 |
| stream32 | GateTyped | 1579 | 602 | 954 | 1410 | 1753 | 1400 | 285474 | 2626 | 80697 |
| stream32 | GateTypedPacked | 1404 | 677 | 1079 | 1471 | 1858 | 1640 | 285392 | 2633 | 57483 |
| stream32 | GateTypedZstd | 1341 | 719 | 1092 | 1441 | 1990 | 1721 | 284279 | 2632 | 10753 |
