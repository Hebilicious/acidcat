# Go record text encoding

The Go record writer allocates each text field directly in a single-segment message. It writes the standard byte-list pointer, text, NUL and padding. Other arenas use `SetNewText`. The [encoding test](../../packages/core-go/capnpapi/record_test.go) compares the complete message bytes for both paths.

The [Linux load driver](load.md) uses persistent TLS 1.3, four Go processors, five-second deadlines and the same validated synthetic records on both sides. Gate authenticates once per session. Connect checks the bearer on every request. ConnectSession checks it on the first request of a dedicated connection. Parent uses [9dbb4d95](https://github.com/Hebilicious/acidcat/commit/9dbb4d95). The driver shuffles the clients in each of three rounds on one host. Each table gives medians. Times are in microseconds. CPU, heap and allocations include both peers. TCP/IP bytes include both directions. Closed-loop measurements and rare tail samples do not predict production latency.

## Reproduce

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/records.XXXXXX")
git archive 9dbb4d95 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/base" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --cases large steady list busy saturated stream32 small > "$work/records.jsonl"
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --compression --cases large steady > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/records.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```

## Uncompressed

In the [87 runs](rpc-records.jsonl), Gate leads both Connect controls in throughput for 64 records at 1, 32, 64 and 128 workers. At 64 workers, Gate serves 29,440 to 29,828 calls/s. Parent serves 19,064 to 19,442. ConnectSession serves 21,483 to 21,831. Gate p50 ranges from 2,014 to 2,039 µs and p99 from 4,191 to 4,371 µs. ConnectSession p50 ranges from 2,935 to 2,960 µs and p99 from 5,045 to 5,392 µs. Both Connect controls have lower median p99.9 and send fewer bytes in this case.

For 1,024 records, Gate serves 1,188 to 1,221 calls/s. ConnectSession serves 1,321 to 1,389. Gate uses less CPU than ConnectSession but allocates more heap bytes than Parent. The single-record case also loses a little throughput against Parent. Connect leads on streams of 256 events. GateTyped reads structs and Gate reads maps. Gate sends up to 32 events per batch. Connect sends fixed batches of 32.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Parent | 19248 | 44 | 97 | 149 | 355 | 69 | 8205 | 123 | 641 |
| small | Gate | 18921 | 46 | 97 | 149 | 364 | 71 | 8265 | 123 | 643 |
| small | Connect | 10663 | 89 | 152 | 248 | 487 | 128 | 16160 | 167 | 575 |
| small | ConnectSession | 10515 | 89 | 156 | 267 | 524 | 131 | 16113 | 165 | 574 |
| list | Parent | 7807 | 112 | 200 | 282 | 550 | 160 | 25900 | 131 | 10737 |
| list | Gate | 8693 | 99 | 181 | 275 | 478 | 146 | 26770 | 131 | 10732 |
| list | Connect | 7080 | 127 | 229 | 379 | 614 | 209 | 42814 | 491 | 8053 |
| list | ConnectSession | 7068 | 122 | 234 | 399 | 604 | 208 | 42791 | 489 | 8052 |
| large | Parent | 984 | 963 | 1396 | 1579 | 1882 | 1154 | 260388 | 202 | 172664 |
| large | Gate | 1195 | 779 | 1206 | 1336 | 1612 | 967 | 275721 | 202 | 172678 |
| large | Connect | 1372 | 699 | 1076 | 1262 | 1409 | 1092 | 406539 | 5312 | 121047 |
| large | ConnectSession | 1384 | 696 | 1053 | 1248 | 1497 | 1087 | 401496 | 5309 | 121049 |
| busy | Parent | 18389 | 1777 | 2184 | 2560 | 3592 | 141 | 24274 | 132 | 10755 |
| busy | Gate | 26325 | 1106 | 1792 | 2186 | 3108 | 112 | 26635 | 131 | 10732 |
| busy | Connect | 19581 | 1606 | 2512 | 2916 | 3312 | 166 | 43494 | 490 | 7862 |
| busy | ConnectSession | 19873 | 1603 | 2505 | 2993 | 3709 | 163 | 43368 | 488 | 7862 |
| saturated | Parent | 18584 | 6981 | 8403 | 10135 | 11508 | 141 | 24323 | 132 | 10754 |
| saturated | Gate | 26539 | 4514 | 7007 | 8409 | 9310 | 112 | 26928 | 131 | 10732 |
| saturated | Connect | 21059 | 6002 | 8910 | 10258 | 11290 | 157 | 43853 | 490 | 7842 |
| saturated | ConnectSession | 21481 | 5853 | 8827 | 9845 | 11060 | 153 | 43737 | 488 | 7841 |
| stream32 | Parent | 1410 | 674 | 1114 | 1552 | 2222 | 1567 | 367190 | 5434 | 80760 |
| stream32 | Gate | 1479 | 632 | 1098 | 1446 | 1863 | 1491 | 367081 | 5437 | 80778 |
| stream32 | Connect | 2484 | 387 | 674 | 878 | 1176 | 848 | 148122 | 2880 | 47517 |
| stream32 | ConnectSession | 2551 | 379 | 646 | 823 | 1179 | 834 | 147487 | 2875 | 47516 |
| stream32 | GateTyped | 1607 | 569 | 997 | 1408 | 2093 | 1359 | 285065 | 2631 | 80723 |
| steady | Parent | 19159 | 3398 | 4141 | 4865 | 6535 | 137 | 19936 | 134 | 10785 |
| steady | Gate | 29456 | 2016 | 3118 | 4219 | 6202 | 105 | 20404 | 134 | 10779 |
| steady | Connect | 21708 | 2940 | 4415 | 5130 | 6142 | 151 | 43253 | 489 | 7849 |
| steady | ConnectSession | 21691 | 2960 | 4409 | 5093 | 5912 | 151 | 43181 | 487 | 7849 |

## Compression controls

The [60 separate runs](rpc-records-compressed.jsonl) use the [compression settings](compression.md) and [word prediction](prediction.md). GateZstd leads both Connect gzip controls in median throughput for both sizes. With 1,024 records, Connect Zstandard has higher throughput and lower CPU cost. GateZstd sends the fewest bytes in this case. At 64 workers with 64 records, GateZstd leads in throughput but sends more bytes than either Connect compressor. Small differences between medians can come from host load.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| large | ParentZstd | 782 | 1207 | 1744 | 2031 | 2281 | 1366 | 295996 | 202 | 1376 |
| large | Gate | 1212 | 768 | 1187 | 1373 | 1469 | 951 | 275618 | 202 | 172676 |
| large | GatePacked | 821 | 1143 | 1720 | 1915 | 2155 | 1343 | 257285 | 203 | 127698 |
| large | GateZstd | 938 | 1030 | 1408 | 1651 | 1877 | 1148 | 304411 | 202 | 1370 |
| large | Connect | 1396 | 676 | 1045 | 1302 | 1450 | 1077 | 404138 | 5312 | 121049 |
| large | ConnectSession | 1367 | 709 | 1085 | 1277 | 1443 | 1095 | 405511 | 5310 | 121049 |
| large | ConnectGzip | 859 | 1104 | 1613 | 1910 | 2479 | 1369 | 419471 | 5348 | 5385 |
| large | ConnectSessionGzip | 906 | 1047 | 1571 | 1799 | 2172 | 1301 | 397343 | 5345 | 5384 |
| large | ConnectZstd | 1174 | 821 | 1203 | 1400 | 1637 | 999 | 489864 | 5301 | 4248 |
| large | ConnectSessionZstd | 1148 | 815 | 1215 | 1483 | 1906 | 1029 | 531500 | 5301 | 4247 |
| steady | ParentZstd | 19625 | 3197 | 4167 | 4965 | 6735 | 149 | 19879 | 134 | 852 |
| steady | Gate | 29157 | 2053 | 3196 | 4526 | 5938 | 106 | 20292 | 134 | 10777 |
| steady | GatePacked | 27979 | 2147 | 3275 | 4831 | 6023 | 121 | 20276 | 134 | 8144 |
| steady | GateZstd | 29563 | 2044 | 3028 | 4684 | 5913 | 120 | 20350 | 133 | 841 |
| steady | Connect | 21317 | 2969 | 4559 | 5410 | 6951 | 153 | 43222 | 489 | 7850 |
| steady | ConnectSession | 22004 | 2910 | 4354 | 5065 | 6027 | 149 | 43188 | 487 | 7849 |
| steady | ConnectGzip | 22701 | 2752 | 4173 | 4967 | 5918 | 154 | 47009 | 492 | 716 |
| steady | ConnectSessionGzip | 22481 | 2778 | 4208 | 4881 | 6184 | 156 | 46999 | 490 | 715 |
| steady | ConnectZstd | 25470 | 2387 | 3915 | 4824 | 6074 | 134 | 51887 | 491 | 675 |
| steady | ConnectSessionZstd | 25911 | 2348 | 3850 | 4713 | 6031 | 131 | 50337 | 489 | 674 |
