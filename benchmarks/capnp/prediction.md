# Word prediction before Zstandard

The [filter](../../spec/surfaces/capnp.md#zstandard-framing) predicts each 64-bit word from an earlier word in the same message. It sends the difference through Zstandard. Each peer starts with an empty table for each message. The filter uses no catalog fields, fixture values, previous messages or dictionaries. The sender uses raw bytes if the compressed result would be as large as the original or larger.

The filter can increase CPU time and use more bytes than plain Zstandard. It uses a second message buffer on the sender. The receiver restores words in place. For compressed frames with the flag set, both peers need support for word prediction.

## Reproduce

Use the [Linux load test setup](load.md#reproduce). Build [plain Zstandard](https://github.com/Hebilicious/acidcat/commit/2537f3b7) and the current code separately. Use the current driver for both.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/prediction.XXXXXX")
git archive 2537f3b7 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/parent" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/parent" --compression --cases list large limited steady stream32 > "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary benchmarks/capnp/rpc-prediction.jsonl
```

## Controls

The [compression test](compression.md#modes) defines each mode. ParentZstd runs GateZstd from the parent. GateZstd includes prediction on messages of at least 4,096 bytes. Gate and Connect still give the uncompressed comparison. Gate checks the bearer once per session. Connect checks every request. ConnectSession checks once on a dedicated connection.

The [150 runs](rpc-prediction.jsonl) use three rounds in shuffled order. Both peers share four Go processors on one host. Each case uses persistent TLS 1.3, validation, five-second deadlines and the same synthetic data. Each cell is the median of three runs. Latencies are in microseconds. CPU and heap figures include both peers. TCP/IP bytes include both directions. A stream operation delivers all 256 events. Gate batches up to 32 available events. Connect uses fixed batches of 32.

The driver uses closed-loop load. Host scheduling can move the results. For the limited case, Linux netem sets a 20 Mbit/s rate on loopback. This does not simulate a particular production network.

## Results

On the 20 Mbit/s link, GateZstd serves 3,037 to 3,073 calls/s. Its p50 ranges from 1,214 to 1,227 µs and p99 from 1,733 to 1,757 µs. ConnectSessionGzip serves 2,483 to 2,551 calls/s. Its p50 ranges from 1,564 to 1,610 µs and p99 from 1,716 to 1,953 µs. GateZstd has a higher median p95 and p99. The uncompressed Gate control still loses to uncompressed Connect.

On unrestricted loopback, prediction reduces the 1,024-record traffic from 9,157 to 1,375 bytes per call. CPU time increases from 1,202 to 1,308 µs. Throughput falls from 886 to 818 calls/s. GateZstd leads gzip for 64 records with one worker. ConnectSessionZstd leads both there. Connect gzip also leads GateZstd on the large, steady and stream32 workloads.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | ParentZstd | 7117 | 130 | 196 | 317 | 651 | 173 | 25496 | 132 | 1115 |
| list | Gate | 9267 | 100 | 148 | 283 | 560 | 132 | 27239 | 131 | 10728 |
| list | GatePacked | 6520 | 133 | 232 | 293 | 619 | 194 | 25131 | 132 | 8124 |
| list | GateZstd | 6947 | 131 | 207 | 342 | 733 | 174 | 25431 | 132 | 824 |
| list | Connect | 8187 | 104 | 196 | 304 | 515 | 174 | 42755 | 491 | 8053 |
| list | ConnectSession | 8333 | 103 | 207 | 338 | 693 | 171 | 42748 | 489 | 8052 |
| list | ConnectGzip | 5363 | 188 | 262 | 446 | 851 | 245 | 46671 | 493 | 947 |
| list | ConnectSessionGzip | 5833 | 151 | 250 | 389 | 751 | 221 | 44649 | 491 | 946 |
| list | ConnectZstd | 7253 | 120 | 210 | 408 | 873 | 176 | 49823 | 492 | 906 |
| list | ConnectSessionZstd | 7221 | 120 | 209 | 352 | 781 | 178 | 50447 | 490 | 905 |
| large | ParentZstd | 886 | 1114 | 1269 | 1577 | 2746 | 1202 | 302539 | 202 | 9157 |
| large | Gate | 1010 | 941 | 1407 | 1542 | 1787 | 1131 | 262474 | 202 | 172662 |
| large | GatePacked | 772 | 1236 | 1798 | 2051 | 2415 | 1419 | 259964 | 203 | 127700 |
| large | GateZstd | 818 | 1160 | 1702 | 1852 | 2094 | 1308 | 301010 | 202 | 1375 |
| large | Connect | 1414 | 674 | 1041 | 1194 | 1462 | 1065 | 402584 | 5311 | 121050 |
| large | ConnectSession | 1618 | 566 | 863 | 1135 | 1325 | 917 | 400948 | 5309 | 121049 |
| large | ConnectGzip | 988 | 896 | 1569 | 1807 | 2204 | 1189 | 387747 | 5346 | 5385 |
| large | ConnectSessionGzip | 1016 | 894 | 1381 | 1660 | 2122 | 1162 | 423430 | 5346 | 5384 |
| large | ConnectZstd | 1542 | 613 | 874 | 1353 | 1891 | 769 | 499114 | 5302 | 4248 |
| large | ConnectSessionZstd | 1462 | 630 | 931 | 1350 | 1700 | 814 | 489079 | 5299 | 4247 |
| limited | ParentZstd | 2212 | 1707 | 2048 | 2096 | 2591 | 233 | 30348 | 131 | 1087 |
| limited | Gate | 220 | 18203 | 18278 | 18362 | 18408 | 253 | 20414 | 135 | 10842 |
| limited | GatePacked | 291 | 13770 | 13851 | 13908 | 14185 | 351 | 20834 | 135 | 8203 |
| limited | GateZstd | 3061 | 1219 | 1692 | 1743 | 2054 | 218 | 34026 | 129 | 779 |
| limited | Connect | 294 | 13612 | 13692 | 13855 | 16842 | 334 | 43011 | 492 | 8060 |
| limited | ConnectSession | 294 | 13603 | 13706 | 13992 | 16836 | 306 | 42964 | 490 | 8059 |
| limited | ConnectGzip | 2497 | 1601 | 1670 | 1825 | 2441 | 280 | 46523 | 493 | 920 |
| limited | ConnectSessionGzip | 2499 | 1600 | 1667 | 1719 | 2245 | 260 | 45615 | 491 | 920 |
| limited | ConnectZstd | 2604 | 1532 | 1612 | 1834 | 2479 | 241 | 51221 | 492 | 878 |
| limited | ConnectSessionZstd | 2643 | 1512 | 1633 | 1888 | 2206 | 252 | 51152 | 490 | 869 |
| stream32 | ParentZstd | 1316 | 661 | 1239 | 1604 | 2220 | 1792 | 418117 | 8307 | 11693 |
| stream32 | Gate | 1475 | 593 | 1137 | 1392 | 2089 | 1528 | 418957 | 8300 | 81211 |
| stream32 | GatePacked | 1253 | 698 | 1287 | 1898 | 2287 | 1889 | 418981 | 8316 | 57906 |
| stream32 | GateZstd | 1308 | 690 | 1239 | 1659 | 2231 | 1813 | 417920 | 8308 | 11337 |
| stream32 | Connect | 3001 | 290 | 542 | 845 | 1219 | 700 | 148032 | 2879 | 47516 |
| stream32 | ConnectSession | 3012 | 290 | 543 | 700 | 1226 | 700 | 147202 | 2874 | 47518 |
| stream32 | ConnectGzip | 1774 | 493 | 826 | 1215 | 1740 | 1001 | 220105 | 2879 | 5668 |
| stream32 | ConnectSessionGzip | 1754 | 495 | 812 | 1147 | 1930 | 1012 | 214060 | 2871 | 5667 |
| stream32 | ConnectZstd | 2380 | 370 | 619 | 972 | 1777 | 807 | 232779 | 2867 | 4477 |
| stream32 | ConnectSessionZstd | 2487 | 350 | 623 | 1069 | 2123 | 763 | 226002 | 2859 | 4477 |
| steady | ParentZstd | 20581 | 2981 | 4210 | 4746 | 6331 | 138 | 19950 | 134 | 1156 |
| steady | Gate | 19728 | 3334 | 4046 | 4522 | 6761 | 130 | 20541 | 134 | 10783 |
| steady | GatePacked | 20214 | 2960 | 4164 | 4738 | 6218 | 140 | 20128 | 134 | 8153 |
| steady | GateZstd | 20405 | 2981 | 4216 | 4767 | 6484 | 140 | 19963 | 134 | 852 |
| steady | Connect | 24943 | 2563 | 3770 | 4484 | 5183 | 133 | 43156 | 489 | 7849 |
| steady | ConnectSession | 25746 | 2505 | 3528 | 4245 | 5130 | 129 | 43116 | 487 | 7849 |
| steady | ConnectGzip | 25832 | 2418 | 3569 | 4175 | 5091 | 136 | 46531 | 492 | 716 |
| steady | ConnectSessionGzip | 25675 | 2434 | 3597 | 4268 | 5021 | 137 | 46683 | 490 | 716 |
| steady | ConnectZstd | 29426 | 2065 | 3275 | 3993 | 5298 | 116 | 49903 | 491 | 675 |
| steady | ConnectSessionZstd | 28797 | 2115 | 3381 | 4155 | 5235 | 119 | 50421 | 489 | 674 |
