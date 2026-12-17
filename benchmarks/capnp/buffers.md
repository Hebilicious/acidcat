# Go RPC and event buffers

The Go decoder groups text from a record list into blocks of up to 16 KiB. A string can keep its block alive. A larger string gets its own copy. The reader still uses Cap'n Proto pointer, depth and traversal checks. The writer uses the [single-segment text writer](records.md) for event metadata. The server clears queue entries before it returns storage to a pool. It pools only arrays with the default buffer capacity. The queue limit, truncation rules and acknowledgement of delivery stay the same.

## Reproduce

Use the [Linux setup and workloads](load.md). Parent uses [db91adbe](https://github.com/Hebilicious/acidcat/commit/db91adbe). The same Go tests run on both revisions. Use `--typed-parent` only for revisions with `SubscribeAs`. It adds the typed stream control for the parent.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/buffers.XXXXXX")
git archive db91adbe packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/base" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --typed-parent > "$work/runs.jsonl"
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/base" --typed-parent --compression > "$work/compressed.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/runs.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/compressed.jsonl"
```

## Method

Each cell gives the median of three shuffled runs on one host. The client and server share four Go processors. They use TLS 1.3 and a persistent connection except in the cold case. Gate verifies the bearer once per session. Connect checks each request. ConnectSession verifies the first request on a dedicated connection. Each operation has a five-second deadline. Warm-up checks all values. Timed calls check the result and record count. Timed streams check every cursor, truncation, error and count.

One operation is a complete call or a stream of 256 events. GateTyped and ParentTyped decode Go structs. Gate and Parent decode event maps. Gate sends available events up to the batch limit. Connect sends fixed batches. The servers do different work. Gate validates against the catalog and manages a bounded queue. The Connect handler checks event IDs, payload presence and status before it sends prebuilt Protobuf messages.

Latency and CPU time are in microseconds. CPU, heap and allocations include both peers. TCP/IP bytes include both directions. The load is closed loop. Network impairments use Linux netem on loopback. Small differences and rare percentiles can change with host load. On 1,000 operations p99.9 is the second slowest sample.

## Primary comparison

The [195 runs](rpc-buffers.jsonl) include uncompressed Gate and Connect. The limited case also retains packed and gzip controls. Compare Gate with Connect and ConnectSession for uncompressed throughput. Compare GateTyped with the same two controls for typed streams.

- Gate leads both Connect controls for warm calls with one or 64 records, including concurrent calls, and for cancellation, delay and loss. At 64 workers, Gate serves 25,122 to 28,014 calls/s. ConnectSession serves 20,369 to 20,917. Gate p50 ranges from 2,153 to 2,432 µs and p99 from 4,594 to 5,015 µs. ConnectSession p50 ranges from 3,019 to 3,129 µs and p99 from 5,487 to 5,756 µs.
- Connect leads for cold connections, 1,024 records, the 20 Mbit/s link and both stream sizes. For 1,024 records, Gate reduces allocations from 202 to 128 against Parent. Throughput stays close to Parent. Gate uses less CPU than Connect but sends more bytes. The [unpacked size limit](segments.md) still applies.
- With batches of up to 32, GateTyped serves 1,645 to 1,668 streams/s. ParentTyped serves 769 to 1,448. Connect serves 989 to 2,481. The wide ranges include slow runs for both ParentTyped and Connect. GateTyped uses fewer allocations than Connect but more heap bytes and CPU. Its p50 ranges from 566 to 573 µs and p99 from 1,280 to 1,335 µs. The map client has lower median throughput than Parent in both stream cases.
- Parent leads Gate in several other cases, including small, busy and cancel. The larger text blocks increase heap bytes for 64 records. Connect has no equivalent for the handle and post-cancellation result tests.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Parent | 18866 | 46 | 97 | 144 | 333 | 71 | 8221 | 122 | 637 |
| small | Gate | 17211 | 51 | 105 | 154 | 458 | 77 | 8133 | 123 | 648 |
| small | Connect | 9970 | 94 | 164 | 286 | 651 | 137 | 16165 | 167 | 575 |
| small | ConnectSession | 10140 | 92 | 158 | 271 | 573 | 135 | 16115 | 165 | 574 |
| list | Parent | 8004 | 110 | 195 | 267 | 623 | 157 | 26081 | 131 | 10735 |
| list | Gate | 8050 | 110 | 197 | 265 | 648 | 157 | 27383 | 124 | 10738 |
| list | Connect | 6435 | 145 | 254 | 438 | 684 | 228 | 42796 | 491 | 8053 |
| list | ConnectSession | 6446 | 148 | 251 | 386 | 713 | 229 | 42766 | 489 | 8052 |
| large | Parent | 1175 | 792 | 1230 | 1462 | 1761 | 981 | 272877 | 202 | 172679 |
| large | Gate | 1176 | 795 | 1208 | 1387 | 1627 | 979 | 273587 | 128 | 172682 |
| large | Connect | 1293 | 764 | 1119 | 1325 | 1638 | 1168 | 406689 | 5312 | 121051 |
| large | ConnectSession | 1255 | 782 | 1187 | 1364 | 1771 | 1190 | 404253 | 5309 | 121047 |
| parallel | Parent | 63841 | 432 | 956 | 1449 | 1973 | 51 | 8735 | 120 | 598 |
| parallel | Gate | 63233 | 418 | 1015 | 1573 | 2626 | 51 | 8784 | 120 | 595 |
| parallel | Connect | 32243 | 927 | 1684 | 2065 | 2668 | 91 | 16395 | 166 | 358 |
| parallel | ConnectSession | 30671 | 957 | 1823 | 2178 | 2880 | 96 | 16356 | 164 | 358 |
| busy | Parent | 25188 | 1193 | 1899 | 2288 | 2916 | 116 | 26441 | 131 | 10734 |
| busy | Gate | 24596 | 1227 | 1920 | 2466 | 3042 | 120 | 27377 | 124 | 10736 |
| busy | Connect | 19113 | 1659 | 2574 | 2981 | 3693 | 169 | 43462 | 490 | 7863 |
| busy | ConnectSession | 18771 | 1672 | 2684 | 3172 | 3737 | 172 | 43391 | 488 | 7863 |
| saturated | Parent | 25405 | 4695 | 7165 | 8392 | 11626 | 117 | 26328 | 131 | 10734 |
| saturated | Gate | 25340 | 4810 | 7378 | 8456 | 10148 | 118 | 27444 | 124 | 10732 |
| saturated | Connect | 19977 | 6294 | 9538 | 10672 | 12090 | 165 | 43869 | 490 | 7841 |
| saturated | ConnectSession | 20673 | 6066 | 9110 | 10531 | 11978 | 161 | 43712 | 488 | 7841 |
| cold | Parent | 511 | 1711 | 3128 | 3455 | 3732 | 2255 | 171190 | 1457 | 6657 |
| cold | Gate | 510 | 1709 | 3158 | 3585 | 3828 | 2248 | 171089 | 1457 | 6657 |
| cold | Connect | 577 | 1501 | 2940 | 3201 | 3753 | 2005 | 170418 | 1218 | 5999 |
| delay | Parent | 756 | 20233 | 20582 | 54680 | 74969 | 320 | 23019 | 134 | 10819 |
| delay | Gate | 757 | 20215 | 20491 | 54685 | 75102 | 316 | 24005 | 127 | 10821 |
| delay | Connect | 742 | 20587 | 21452 | 63764 | 69491 | 364 | 43478 | 492 | 7960 |
| delay | ConnectSession | 744 | 20606 | 21455 | 63490 | 69240 | 370 | 43462 | 490 | 7950 |
| loss | Parent | 3153 | 4276 | 8528 | 11768 | 14969 | 197 | 33394 | 129 | 10698 |
| loss | Gate | 3201 | 4286 | 8426 | 11678 | 14693 | 184 | 35139 | 122 | 10697 |
| loss | Connect | 2533 | 4552 | 12348 | 13451 | 14242 | 263 | 44160 | 492 | 7914 |
| loss | ConnectSession | 2479 | 4665 | 12367 | 14069 | 16754 | 274 | 44073 | 490 | 7912 |
| limited | Parent | 220 | 18193 | 18307 | 18477 | 22566 | 390 | 20414 | 135 | 10838 |
| limited | Gate | 220 | 18189 | 18321 | 18455 | 22225 | 406 | 21411 | 128 | 10839 |
| limited | GatePacked | 291 | 13764 | 13883 | 14046 | 16980 | 420 | 21818 | 127 | 8202 |
| limited | Connect | 294 | 13602 | 13895 | 16898 | 23038 | 481 | 43105 | 492 | 8058 |
| limited | ConnectSession | 294 | 13602 | 13943 | 16851 | 19969 | 464 | 43023 | 490 | 8057 |
| limited | ConnectGzip | 2507 | 1591 | 1725 | 2006 | 2437 | 316 | 50004 | 494 | 915 |
| stream1 | Parent | 291 | 2827 | 7784 | 13347 | 17852 | 10810 | 1717807 | 28075 | 184986 |
| stream1 | ParentTyped | 295 | 2797 | 7534 | 12850 | 17052 | 10639 | 1639328 | 26019 | 185116 |
| stream1 | Gate | 289 | 2849 | 8012 | 13252 | 18117 | 10931 | 1674252 | 27816 | 184222 |
| stream1 | Connect | 471 | 2199 | 2671 | 3043 | 3427 | 4157 | 170363 | 4281 | 73641 |
| stream1 | ConnectSession | 458 | 2237 | 2863 | 3354 | 4189 | 4210 | 169875 | 4276 | 73291 |
| stream1 | GateTyped | 298 | 2759 | 7409 | 13043 | 17078 | 10567 | 1591399 | 25781 | 185009 |
| stream32 | Parent | 1391 | 668 | 1179 | 1578 | 1993 | 1581 | 366612 | 5441 | 80806 |
| stream32 | ParentTyped | 1396 | 652 | 1242 | 1709 | 3069 | 1538 | 284945 | 2639 | 80788 |
| stream32 | Gate | 1311 | 719 | 1298 | 1660 | 2135 | 1666 | 318366 | 5190 | 80872 |
| stream32 | Connect | 2459 | 394 | 684 | 904 | 1194 | 856 | 148149 | 2880 | 47492 |
| stream32 | ConnectSession | 2348 | 404 | 748 | 970 | 1152 | 876 | 147739 | 2875 | 47510 |
| stream32 | GateTyped | 1648 | 568 | 953 | 1330 | 1609 | 1302 | 236490 | 2369 | 80683 |
| finish | Parent | 9765 | 93 | 171 | 260 | 728 | 162 | 18776 | 299 | 1296 |
| finish | Gate | 9474 | 97 | 178 | 291 | 732 | 171 | 18816 | 299 | 1300 |
| cancel | Parent | 15958 | 59 | 107 | 175 | 484 | 78 | 7593 | 128 | 602 |
| cancel | Gate | 15242 | 63 | 106 | 162 | 373 | 83 | 7588 | 128 | 602 |
| cancel | Connect | 10244 | 92 | 160 | 257 | 521 | 121 | 13404 | 158 | 339 |
| cancel | ConnectSession | 10717 | 89 | 154 | 244 | 532 | 116 | 13349 | 156 | 338 |
| final | Parent | 6745 | 138 | 240 | 374 | 769 | 253 | 24146 | 387 | 1764 |
| final | Gate | 6830 | 136 | 242 | 368 | 718 | 249 | 24222 | 388 | 1769 |
| steady | Parent | 26882 | 2243 | 3487 | 4690 | 6503 | 114 | 20244 | 134 | 10780 |
| steady | Gate | 27725 | 2181 | 3346 | 4620 | 6592 | 111 | 21270 | 127 | 10780 |
| steady | Connect | 20534 | 3101 | 4731 | 5631 | 7020 | 159 | 43242 | 489 | 7850 |
| steady | ConnectSession | 20861 | 3048 | 4717 | 5503 | 7215 | 157 | 43198 | 488 | 7849 |

## Compression comparison

The [234 separate runs](rpc-buffers-compressed.jsonl) use the [compression modes](compression.md#modes) and [word prediction](prediction.md). ParentZstd and ParentTypedZstd use the parent build. GateZstd applies a size threshold and can send raw frames. Connect compresses responses only. Small messages can therefore measure different policies.

- GateZstd for calls and GateTypedZstd for streams lead both Connect gzip controls in median throughput in all seven cases. This result depends on the payload and metric. With batches of 32, GateTypedZstd serves 1,351 to 1,550 streams/s. ConnectSessionGzip serves 1,372 to 1,740. The ranges overlap. GateTypedZstd uses more CPU and sends more bytes.
- Connect Zstandard leads for 1,024 records and batches of 32. GateZstd serves 910 to 915 large calls/s with p50 from 1,040 to 1,044 µs. ConnectSessionZstd serves 1,103 to 1,171 with p50 from 811 to 871 µs. GateZstd sends fewer bytes for large calls. For single-event delivery GateTypedZstd has higher throughput but worse p99, traffic and allocations than both Connect compressors.
- At 20 Mbit/s GateZstd serves 3,035 to 3,048 calls/s with p99 from 1,745 to 1,787 µs. ConnectSessionZstd serves 2,609 to 2,666 with p99 from 1,743 to 1,886 µs. At 64 workers on loopback both Connect compressors send fewer bytes per call than GateZstd.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | ParentZstd | 17971 | 48 | 102 | 152 | 463 | 75 | 8173 | 123 | 665 |
| small | Gate | 17260 | 52 | 107 | 155 | 457 | 78 | 8144 | 123 | 646 |
| small | GatePacked | 17829 | 48 | 100 | 144 | 364 | 75 | 8195 | 123 | 425 |
| small | GateZstd | 17141 | 51 | 107 | 155 | 487 | 78 | 8128 | 123 | 668 |
| small | Connect | 10055 | 93 | 165 | 274 | 572 | 136 | 16156 | 166 | 575 |
| small | ConnectSession | 10143 | 92 | 159 | 271 | 524 | 135 | 16112 | 165 | 574 |
| small | ConnectGzip | 9013 | 105 | 178 | 283 | 618 | 149 | 21649 | 171 | 601 |
| small | ConnectSessionGzip | 8800 | 106 | 183 | 286 | 631 | 152 | 21658 | 169 | 600 |
| small | ConnectZstd | 8967 | 106 | 180 | 272 | 628 | 148 | 18190 | 170 | 584 |
| small | ConnectSessionZstd | 8574 | 108 | 188 | 302 | 655 | 154 | 18321 | 168 | 583 |
| list | ParentZstd | 5949 | 152 | 257 | 338 | 660 | 208 | 24557 | 132 | 832 |
| list | Gate | 8493 | 101 | 185 | 257 | 636 | 149 | 27499 | 124 | 10732 |
| list | GatePacked | 6596 | 133 | 234 | 302 | 631 | 190 | 26095 | 125 | 8122 |
| list | GateZstd | 6073 | 146 | 257 | 325 | 651 | 204 | 25769 | 125 | 831 |
| list | Connect | 6560 | 143 | 246 | 419 | 651 | 223 | 42798 | 491 | 8053 |
| list | ConnectSession | 6525 | 145 | 250 | 420 | 653 | 226 | 42757 | 489 | 8052 |
| list | ConnectGzip | 4507 | 215 | 324 | 517 | 803 | 288 | 45866 | 493 | 947 |
| list | ConnectSessionGzip | 4415 | 217 | 332 | 534 | 868 | 294 | 46870 | 491 | 946 |
| list | ConnectZstd | 5468 | 178 | 277 | 434 | 831 | 240 | 48329 | 492 | 906 |
| list | ConnectSessionZstd | 5575 | 174 | 276 | 459 | 879 | 236 | 48650 | 490 | 905 |
| large | ParentZstd | 917 | 1016 | 1539 | 1687 | 2262 | 1174 | 309465 | 202 | 1371 |
| large | Gate | 1161 | 797 | 1226 | 1412 | 1737 | 999 | 274793 | 128 | 172677 |
| large | GatePacked | 824 | 1155 | 1715 | 1846 | 2112 | 1343 | 260509 | 129 | 127700 |
| large | GateZstd | 910 | 1041 | 1523 | 1722 | 2099 | 1179 | 305557 | 128 | 1370 |
| large | Connect | 1329 | 736 | 1085 | 1272 | 1626 | 1130 | 403426 | 5311 | 121050 |
| large | ConnectSession | 1355 | 711 | 1099 | 1257 | 1455 | 1103 | 404557 | 5310 | 121047 |
| large | ConnectGzip | 854 | 1104 | 1648 | 2003 | 2373 | 1383 | 426856 | 5348 | 5385 |
| large | ConnectSessionGzip | 824 | 1149 | 1703 | 1908 | 2093 | 1413 | 417446 | 5345 | 5384 |
| large | ConnectZstd | 1107 | 864 | 1285 | 1610 | 2145 | 1065 | 518247 | 5302 | 4248 |
| large | ConnectSessionZstd | 1138 | 834 | 1270 | 1600 | 1992 | 1035 | 520227 | 5301 | 4247 |
| limited | ParentZstd | 3055 | 1230 | 1694 | 1749 | 2005 | 245 | 33995 | 129 | 781 |
| limited | Gate | 220 | 18197 | 18299 | 18418 | 18660 | 384 | 21478 | 128 | 10840 |
| limited | GatePacked | 291 | 13761 | 13858 | 13948 | 17065 | 379 | 21986 | 128 | 8200 |
| limited | GateZstd | 3042 | 1230 | 1699 | 1754 | 2184 | 252 | 35004 | 122 | 783 |
| limited | Connect | 294 | 13605 | 14028 | 16888 | 19975 | 469 | 43098 | 492 | 8059 |
| limited | ConnectSession | 294 | 13604 | 13840 | 16827 | 19867 | 445 | 43123 | 490 | 8058 |
| limited | ConnectGzip | 2542 | 1569 | 1736 | 1937 | 2335 | 309 | 49943 | 494 | 904 |
| limited | ConnectSessionGzip | 2507 | 1594 | 1670 | 1784 | 2010 | 274 | 48755 | 492 | 917 |
| limited | ConnectZstd | 2605 | 1530 | 1633 | 1911 | 2719 | 255 | 51136 | 492 | 878 |
| limited | ConnectSessionZstd | 2616 | 1525 | 1597 | 1851 | 2615 | 253 | 53047 | 491 | 874 |
| stream1 | ParentZstd | 304 | 2698 | 7254 | 12864 | 19252 | 10417 | 1721595 | 28071 | 190772 |
| stream1 | ParentTypedZstd | 306 | 2683 | 6993 | 12373 | 16750 | 10329 | 1642191 | 25996 | 190933 |
| stream1 | Gate | 298 | 2735 | 7826 | 13505 | 17707 | 10689 | 1671459 | 27836 | 184359 |
| stream1 | GatePacked | 290 | 2824 | 7849 | 12787 | 17868 | 11061 | 1680396 | 27843 | 124985 |
| stream1 | GateZstd | 300 | 2711 | 7610 | 12065 | 17422 | 10574 | 1673345 | 27830 | 190412 |
| stream1 | Connect | 485 | 2153 | 2662 | 2882 | 3348 | 4041 | 170437 | 4281 | 73703 |
| stream1 | ConnectSession | 479 | 2174 | 2643 | 2938 | 3383 | 4111 | 169931 | 4276 | 73700 |
| stream1 | ConnectGzip | 186 | 5459 | 6594 | 7188 | 8112 | 10326 | 1479992 | 5088 | 69118 |
| stream1 | ConnectSessionGzip | 186 | 5392 | 6619 | 7212 | 7838 | 10311 | 1463049 | 5080 | 69054 |
| stream1 | ConnectZstd | 235 | 4174 | 5456 | 6146 | 7864 | 7884 | 300179 | 4806 | 68711 |
| stream1 | ConnectSessionZstd | 229 | 4409 | 5543 | 6201 | 8234 | 8106 | 295415 | 4798 | 68648 |
| stream1 | GateTyped | 297 | 2739 | 7077 | 12175 | 16895 | 10628 | 1591589 | 25767 | 184602 |
| stream1 | GateTypedPacked | 297 | 2824 | 6903 | 13513 | 18793 | 10741 | 1591760 | 25779 | 125343 |
| stream1 | GateTypedZstd | 321 | 2554 | 6462 | 11798 | 18202 | 9876 | 1598846 | 25779 | 190402 |
| stream32 | ParentZstd | 1274 | 742 | 1199 | 1616 | 2060 | 1825 | 365871 | 5443 | 10840 |
| stream32 | ParentTypedZstd | 1409 | 663 | 1035 | 1573 | 2170 | 1632 | 284547 | 2639 | 10806 |
| stream32 | Gate | 1437 | 651 | 1095 | 1450 | 1595 | 1498 | 318981 | 5185 | 80812 |
| stream32 | GatePacked | 1375 | 676 | 1213 | 1537 | 1971 | 1651 | 318992 | 5185 | 57525 |
| stream32 | GateZstd | 1329 | 734 | 1128 | 1500 | 1811 | 1724 | 317314 | 5182 | 10839 |
| stream32 | Connect | 2459 | 391 | 679 | 872 | 1108 | 848 | 147953 | 2879 | 47485 |
| stream32 | ConnectSession | 2440 | 395 | 687 | 838 | 1355 | 859 | 147397 | 2875 | 47494 |
| stream32 | ConnectGzip | 1398 | 703 | 1024 | 1284 | 1766 | 1241 | 235394 | 2879 | 5669 |
| stream32 | ConnectSessionGzip | 1430 | 683 | 1020 | 1408 | 1938 | 1215 | 223324 | 2871 | 5668 |
| stream32 | ConnectZstd | 2112 | 451 | 731 | 1031 | 2155 | 909 | 236016 | 2867 | 4477 |
| stream32 | ConnectSessionZstd | 1911 | 510 | 788 | 1050 | 1934 | 988 | 240221 | 2859 | 4476 |
| stream32 | GateTyped | 1622 | 583 | 940 | 1263 | 1618 | 1319 | 236167 | 2371 | 80715 |
| stream32 | GateTypedPacked | 1537 | 625 | 948 | 1301 | 1865 | 1468 | 236403 | 2377 | 57473 |
| stream32 | GateTypedZstd | 1506 | 580 | 1004 | 1360 | 1804 | 1477 | 234734 | 2371 | 10725 |
| steady | ParentZstd | 28815 | 2100 | 3111 | 4757 | 6034 | 123 | 20287 | 134 | 842 |
| steady | Gate | 27976 | 2153 | 3297 | 4481 | 5865 | 110 | 21304 | 127 | 10780 |
| steady | GatePacked | 27364 | 2202 | 3447 | 4730 | 5918 | 124 | 21239 | 127 | 8144 |
| steady | GateZstd | 29221 | 2066 | 3123 | 4779 | 6005 | 122 | 21299 | 127 | 841 |
| steady | Connect | 21571 | 2960 | 4451 | 5128 | 6058 | 152 | 43256 | 490 | 7849 |
| steady | ConnectSession | 21487 | 2975 | 4429 | 5114 | 6103 | 153 | 43168 | 487 | 7849 |
| steady | ConnectGzip | 21901 | 2846 | 4318 | 5047 | 5963 | 160 | 46820 | 492 | 716 |
| steady | ConnectSessionGzip | 22560 | 2760 | 4230 | 4988 | 6218 | 155 | 47006 | 490 | 715 |
| steady | ConnectZstd | 25203 | 2415 | 3952 | 4833 | 6147 | 135 | 51294 | 491 | 675 |
| steady | ConnectSessionZstd | 25201 | 2423 | 3914 | 4805 | 5833 | 135 | 50930 | 489 | 674 |
