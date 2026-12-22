# Parcel logistics benchmarks

The [catalog](acidcatgen/parcel.acidcat.json) describes a synthetic sorting hub. The sorter status has 17 feature flags, four enums, belt and scale readings, parcel dimensions and a weight range. The routing request includes a shipment and its destination. Each tracking update has a scan number and optional departure, delivery and error fields.

## Summary: Go Cap'n Proto vs Connect (TLS 1.3)

For 256 events in batches of up to 32, typed Gate with streaming Zstandard sent **2,255 TCP/IP bytes per stream**. Connect Zstandard sent **4,451 bytes**. Streaming Gate used **49% fewer bytes** and completed 2,558 streams/s. With a limit of 128, it used 1,782 bytes per stream and completed 3,607 streams/s.

The [load driver](load.py) shuffles clients in each of five rounds on a shared Linux host (`taskset -c 1,3,6,8`, `GOMAXPROCS=4`). Each run has its own network namespace. Gate checks the bearer once per session. Connect checks it per request or once per dedicated connection (`ConnectSession`). Each operation has a five-second deadline. Both clients check the full warm-up result. Each timed stream checks order, truncation and count.

- `small`, `list` and `large` return 1, 64 and 1,024 shipments on a warm connection. `cold` opens a new TLS connection for each one-record call. `limited` runs four callers with 64 records and a 20 Mbit/s limit.
- `stream1`, `stream32` and `stream128` deliver 256 events per subscription. Both protocols use the same batch limit of 1, 32 or 128. Gate can send a smaller batch when fewer events are ready. Both clients deliver individual events.

Each cell gives median **operations/s (higher is better) / TCP/IP bytes per operation (lower is better)**. An operation is a call or a complete subscription. Bytes include both directions on loopback. The summary uses `Gate` for calls and `GateTyped` for subscriptions. Host load affects throughput.

### Uncompressed workloads

| Workload | Gate | Connect | ConnectSession |
| --- | ---: | ---: | ---: |
| `small` | 23,738 / 612 | 14,840 / 574 | 14,291 / 573 |
| `list` | 14,629 / 10,678 | 8,296 / 8,053 | 9,190 / 8,052 |
| `large` | 2,513 / 172,647 | 1,538 / 121,028 | 1,702 / 121,036 |
| `cold` | 641 / 6,158 | 657 / 5,999 | — |
| `limited` | 220 / 10,847 | 294 / 8,059 | 294 / 8,060 |
| `stream1` | 1,072 / 115,862 | 702 / 70,842 | 720 / 70,903 |
| `stream32` | 3,775 / 64,945 | 2,946 / 47,408 | 2,819 / 47,440 |
| `stream128` | 4,054 / 63,415 | 3,224 / 45,936 | 3,139 / 45,922 |

### Zstandard workloads

The Go encoders use `SpeedDefault` with one worker. `GateZstd` compresses messages separately. `GateZstdStream` keeps up to 64 KiB of history per direction across calls and subscriptions on the same connection. The repeated fixture data favors this mode. Connect compresses responses separately. The `RawLitZstd` controls disable entropy compression of literals, as Gate does for short stateless frames.

| Workload | GateZstd | GateZstdStream | ConnectZstd | ConnectSessionZstd | ConnectRawLitZstd | ConnectSessionRawLitZstd |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `small` | 23,747 / 630 | 18,442 / 230 | 10,786 / 584 | 8,099 / 582 | 12,301 / 583 | 10,894 / 582 |
| `list` | 10,492 / 805 | 13,215 / 223 | 7,229 / 905 | 7,002 / 904 | 7,756 / 905 | 6,777 / 904 |
| `large` | 1,792 / 1,330 | 1,449 / 8,630 | 1,189 / 4,247 | 1,195 / 4,246 | 1,249 / 4,889 | 1,324 / 4,888 |
| `cold` | 694 / 6,220 | 663 / 5,667 | 682 / 6,016 | 697 / 6,015 | 668 / 6,019 | 680 / 6,014 |
| `limited` | 2,974 / 807 | 10,357 / 189 | 2,631 / 866 | 2,644 / 868 | 2,593 / 881 | 2,597 / 881 |
| `stream1` | 1,120 / 120,180 | 908 / 8,204 | 294 / 65,410 | 283 / 64,936 | 468 / 64,120 | 484 / 64,777 |
| `stream32` | 2,311 / 6,662 | 2,558 / 2,255 | 2,223 / 4,451 | 2,076 / 4,454 | 2,620 / 4,643 | 2,048 / 4,645 |
| `stream128` | 2,935 / 3,224 | 3,607 / 1,782 | 2,853 / 2,599 | 2,450 / 2,599 | 3,233 / 2,920 | 3,147 / 2,918 |

Streaming encoders and decoders are pooled across connections. On `cold`, both Gate peers together allocated 209 KB per call with streaming and 156 KB with stateless compression. On `large`, stateless word prediction reduced traffic to 1,330 bytes per call. Streaming used 8,630 bytes. Avoid [streaming compression](../../spec/surfaces/capnp.md#connection-scoped-streaming-zstandard) when secrets and untrusted input share a connection.

### Full five-round medians

Throughput is in operations/s (higher is better). All other columns are per operation (lower is better). Percentiles and CPU time are in microseconds. Heap bytes and allocations include both peers. The compression run includes the uncompressed controls again.

<details>
<summary>Uncompressed run and network controls</summary>

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Gate | 23738 | 37 | 68 | 91 | 374 | 52 | 7765 | 111 | 612 |
| small | Connect | 14840 | 61 | 99 | 180 | 470 | 86 | 16157 | 166 | 574 |
| small | ConnectSession | 14291 | 62 | 103 | 215 | 650 | 86 | 16113 | 165 | 573 |
| list | Gate | 14629 | 64 | 98 | 135 | 407 | 81 | 32239 | 111 | 10678 |
| list | Connect | 8296 | 105 | 190 | 358 | 1149 | 160 | 42818 | 491 | 8053 |
| list | ConnectSession | 9190 | 99 | 155 | 290 | 714 | 151 | 42741 | 489 | 8052 |
| large | Gate | 2513 | 387 | 482 | 621 | 904 | 483 | 358233 | 114 | 172647 |
| large | Connect | 1538 | 597 | 920 | 1389 | 2318 | 918 | 404911 | 5311 | 121028 |
| large | ConnectSession | 1702 | 552 | 781 | 927 | 1800 | 852 | 402482 | 5309 | 121036 |
| cold | Gate | 641 | 1458 | 2185 | 2680 | 4099 | 1724 | 154593 | 1328 | 6158 |
| cold | Connect | 657 | 1424 | 2249 | 2490 | 3512 | 1734 | 170351 | 1217 | 5999 |
| limited | Gate | 220 | 18216 | 18270 | 18326 | 18768 | 246 | 20711 | 116 | 10847 |
| limited | GatePacked | 291 | 13753 | 13817 | 14005 | 16995 | 243 | 21068 | 116 | 8196 |
| limited | Connect | 294 | 13606 | 13695 | 14499 | 20146 | 315 | 43045 | 492 | 8059 |
| limited | ConnectSession | 294 | 13605 | 13683 | 14703 | 16851 | 313 | 42993 | 490 | 8060 |
| limited | ConnectGzip | 2495 | 1600 | 1658 | 1763 | 2233 | 242 | 49921 | 494 | 920 |
| stream1 | Gate | 738 | 1192 | 1987 | 2549 | 3531 | 2927 | 922845 | 18088 | 117143 |
| stream1 | Connect | 702 | 1342 | 1864 | 2711 | 4472 | 2443 | 170833 | 4282 | 70842 |
| stream1 | ConnectSession | 720 | 1344 | 1747 | 2578 | 5425 | 2371 | 170476 | 4278 | 70903 |
| stream1 | GateTyped | 1072 | 783 | 1634 | 2355 | 3541 | 2085 | 474405 | 11097 | 115862 |
| stream32 | Gate | 2328 | 362 | 796 | 1358 | 2461 | 745 | 226743 | 4380 | 65033 |
| stream32 | Connect | 2946 | 301 | 583 | 750 | 1654 | 601 | 147132 | 2880 | 47408 |
| stream32 | ConnectSession | 2819 | 305 | 593 | 874 | 1941 | 604 | 146599 | 2875 | 47440 |
| stream32 | GateTyped | 3775 | 229 | 460 | 730 | 1445 | 473 | 104309 | 636 | 64945 |
| stream128 | Gate | 2388 | 359 | 745 | 1298 | 2755 | 698 | 209761 | 4053 | 63523 |
| stream128 | Connect | 3224 | 272 | 513 | 696 | 1595 | 490 | 161586 | 2774 | 45936 |
| stream128 | ConnectSession | 3139 | 278 | 552 | 961 | 1573 | 500 | 160365 | 2768 | 45922 |
| stream128 | GateTyped | 4054 | 216 | 447 | 1016 | 1894 | 382 | 93730 | 397 | 63415 |

</details>

<details>
<summary>Compression run with all Gate and Connect controls</summary>

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Gate | 20630 | 39 | 74 | 112 | 962 | 53 | 7617 | 112 | 621 |
| small | GatePacked | 19136 | 44 | 88 | 136 | 1064 | 64 | 7662 | 113 | 411 |
| small | GateZstd | 23747 | 38 | 68 | 98 | 947 | 52 | 7719 | 112 | 630 |
| small | GateZstdStream | 18442 | 48 | 90 | 124 | 974 | 65 | 7533 | 113 | 230 |
| small | Connect | 13773 | 64 | 102 | 219 | 1008 | 86 | 16165 | 167 | 574 |
| small | ConnectSession | 10870 | 81 | 132 | 262 | 1051 | 111 | 16120 | 165 | 573 |
| small | ConnectGzip | 9305 | 97 | 157 | 276 | 1444 | 120 | 21302 | 171 | 601 |
| small | ConnectSessionGzip | 11617 | 77 | 125 | 210 | 1091 | 101 | 21363 | 169 | 599 |
| small | ConnectZstd | 10786 | 83 | 145 | 263 | 907 | 111 | 18018 | 170 | 584 |
| small | ConnectSessionZstd | 8099 | 106 | 196 | 281 | 759 | 148 | 18321 | 168 | 582 |
| small | ConnectRawLitZstd | 12301 | 73 | 122 | 213 | 783 | 98 | 17830 | 170 | 583 |
| small | ConnectSessionRawLitZstd | 10894 | 81 | 149 | 251 | 1208 | 100 | 17428 | 168 | 582 |
| list | Gate | 13199 | 70 | 115 | 152 | 606 | 91 | 31025 | 112 | 10689 |
| list | GatePacked | 7738 | 97 | 190 | 233 | 826 | 144 | 28007 | 113 | 8099 |
| list | GateZstd | 10492 | 85 | 146 | 215 | 1064 | 113 | 28783 | 112 | 805 |
| list | GateZstdStream | 13215 | 70 | 109 | 149 | 439 | 92 | 30587 | 111 | 223 |
| list | Connect | 7023 | 111 | 223 | 478 | 1776 | 178 | 42791 | 491 | 8053 |
| list | ConnectSession | 6808 | 110 | 235 | 672 | 1807 | 174 | 42805 | 489 | 8052 |
| list | ConnectGzip | 4805 | 183 | 314 | 493 | 1915 | 236 | 42886 | 493 | 946 |
| list | ConnectSessionGzip | 6444 | 144 | 214 | 363 | 1059 | 183 | 44251 | 491 | 945 |
| list | ConnectZstd | 7229 | 121 | 213 | 358 | 1113 | 166 | 47681 | 492 | 905 |
| list | ConnectSessionZstd | 7002 | 127 | 206 | 349 | 1119 | 165 | 47932 | 490 | 904 |
| list | ConnectRawLitZstd | 7756 | 118 | 185 | 314 | 1008 | 157 | 48306 | 492 | 905 |
| list | ConnectSessionRawLitZstd | 6777 | 129 | 218 | 495 | 1584 | 161 | 48278 | 490 | 904 |
| large | Gate | 2286 | 413 | 574 | 864 | 1626 | 514 | 348114 | 115 | 172649 |
| large | GatePacked | 1233 | 780 | 1041 | 1231 | 1720 | 907 | 284113 | 117 | 127676 |
| large | GateZstd | 1792 | 531 | 749 | 915 | 1146 | 606 | 314636 | 114 | 1330 |
| large | GateZstdStream | 1449 | 653 | 935 | 1333 | 2196 | 734 | 289252 | 116 | 8630 |
| large | Connect | 1444 | 628 | 1045 | 1776 | 2640 | 960 | 402236 | 5311 | 121019 |
| large | ConnectSession | 1441 | 621 | 1090 | 1796 | 3016 | 941 | 404237 | 5309 | 121008 |
| large | ConnectGzip | 993 | 954 | 1375 | 1737 | 2330 | 1147 | 415111 | 5347 | 5385 |
| large | ConnectSessionGzip | 879 | 1013 | 1942 | 2495 | 4606 | 1262 | 427537 | 5346 | 5384 |
| large | ConnectZstd | 1189 | 755 | 1372 | 2086 | 3477 | 945 | 528115 | 5303 | 4247 |
| large | ConnectSessionZstd | 1195 | 742 | 1388 | 1940 | 2788 | 912 | 521890 | 5301 | 4246 |
| large | ConnectRawLitZstd | 1249 | 733 | 1256 | 1640 | 2431 | 918 | 526156 | 5306 | 4889 |
| large | ConnectSessionRawLitZstd | 1324 | 682 | 1173 | 1714 | 2305 | 868 | 525146 | 5304 | 4888 |
| cold | Gate | 655 | 1458 | 1888 | 2511 | 3670 | 1690 | 154531 | 1328 | 6161 |
| cold | GatePacked | 681 | 1417 | 1829 | 2175 | 2970 | 1638 | 154622 | 1330 | 5599 |
| cold | GateZstd | 694 | 1392 | 1746 | 2138 | 2985 | 1617 | 155512 | 1330 | 6220 |
| cold | GateZstdStream | 663 | 1464 | 1762 | 2322 | 2953 | 1653 | 209243 | 1341 | 5667 |
| cold | Connect | 679 | 1420 | 1826 | 2078 | 2371 | 1690 | 170408 | 1217 | 5995 |
| cold | ConnectSession | 677 | 1410 | 1863 | 2498 | 2928 | 1673 | 170464 | 1219 | 5996 |
| cold | ConnectGzip | 672 | 1423 | 1973 | 2381 | 3340 | 1629 | 184148 | 1222 | 6028 |
| cold | ConnectSessionGzip | 671 | 1420 | 1901 | 2425 | 3190 | 1606 | 192218 | 1224 | 6026 |
| cold | ConnectZstd | 682 | 1413 | 1763 | 2376 | 3361 | 1615 | 176966 | 1221 | 6016 |
| cold | ConnectSessionZstd | 697 | 1402 | 1704 | 2218 | 2999 | 1595 | 189471 | 1223 | 6015 |
| cold | ConnectRawLitZstd | 668 | 1424 | 1956 | 2495 | 2938 | 1617 | 185844 | 1221 | 6019 |
| cold | ConnectSessionRawLitZstd | 680 | 1415 | 1795 | 2419 | 3183 | 1593 | 185904 | 1223 | 6014 |
| limited | Gate | 220 | 18203 | 18270 | 18332 | 18744 | 255 | 20740 | 116 | 10841 |
| limited | GatePacked | 291 | 13760 | 13831 | 13959 | 16943 | 292 | 21227 | 116 | 8200 |
| limited | GateZstd | 2974 | 1238 | 1744 | 1791 | 1826 | 162 | 33043 | 111 | 807 |
| limited | GateZstdStream | 10357 | 344 | 559 | 882 | 1738 | 110 | 36417 | 109 | 189 |
| limited | Connect | 294 | 13605 | 13798 | 16823 | 20078 | 399 | 43085 | 492 | 8060 |
| limited | ConnectSession | 294 | 13603 | 13711 | 16812 | 20011 | 364 | 43046 | 490 | 8059 |
| limited | ConnectGzip | 2524 | 1580 | 1662 | 1965 | 2908 | 259 | 49887 | 494 | 909 |
| limited | ConnectSessionGzip | 2504 | 1591 | 1671 | 2040 | 2336 | 256 | 53010 | 492 | 914 |
| limited | ConnectZstd | 2631 | 1504 | 1668 | 2314 | 3116 | 239 | 56710 | 493 | 866 |
| limited | ConnectSessionZstd | 2644 | 1513 | 1596 | 1830 | 2612 | 237 | 52993 | 490 | 868 |
| limited | ConnectRawLitZstd | 2593 | 1532 | 1612 | 2083 | 2649 | 228 | 52923 | 492 | 881 |
| limited | ConnectSessionRawLitZstd | 2597 | 1535 | 1608 | 1957 | 2654 | 221 | 53030 | 490 | 881 |
| stream1 | Gate | 597 | 1480 | 2912 | 4466 | 5785 | 3140 | 926739 | 18091 | 115505 |
| stream1 | GatePacked | 580 | 1559 | 2872 | 3564 | 4815 | 3306 | 927067 | 18098 | 62734 |
| stream1 | GateZstd | 654 | 1380 | 2289 | 2855 | 3589 | 3147 | 917135 | 18089 | 120503 |
| stream1 | GateZstdStream | 551 | 1605 | 3138 | 4383 | 6176 | 3472 | 896584 | 18055 | 11498 |
| stream1 | Connect | 548 | 1415 | 3053 | 4368 | 7195 | 2525 | 171202 | 4283 | 68559 |
| stream1 | ConnectSession | 594 | 1494 | 3047 | 4565 | 6913 | 2293 | 171093 | 4279 | 67276 |
| stream1 | ConnectGzip | 239 | 3989 | 5313 | 6886 | 8824 | 6834 | 1500045 | 5090 | 67273 |
| stream1 | ConnectSessionGzip | 198 | 4254 | 6400 | 7730 | 13203 | 7811 | 1521066 | 5084 | 66421 |
| stream1 | ConnectZstd | 294 | 3240 | 4665 | 6021 | 7623 | 5251 | 309103 | 4807 | 65410 |
| stream1 | ConnectSessionZstd | 283 | 3286 | 5122 | 6096 | 7770 | 5114 | 300998 | 4800 | 64936 |
| stream1 | ConnectRawLitZstd | 468 | 2029 | 2856 | 4479 | 5520 | 3453 | 275388 | 4807 | 64120 |
| stream1 | ConnectSessionRawLitZstd | 484 | 1994 | 2769 | 3948 | 5312 | 3488 | 281309 | 4799 | 64777 |
| stream1 | GateTyped | 1123 | 776 | 1479 | 1920 | 2583 | 2026 | 473129 | 11095 | 116141 |
| stream1 | GateTypedPacked | 816 | 1108 | 2138 | 2882 | 4163 | 2446 | 480202 | 11107 | 60902 |
| stream1 | GateTypedZstd | 1120 | 785 | 1417 | 1750 | 2554 | 2058 | 463473 | 11092 | 120180 |
| stream1 | GateTypedZstdStream | 908 | 1001 | 1758 | 2462 | 3958 | 2018 | 461878 | 11080 | 8204 |
| stream32 | Gate | 1639 | 467 | 1213 | 2312 | 3394 | 875 | 226723 | 4382 | 65045 |
| stream32 | GatePacked | 1487 | 559 | 1404 | 2153 | 2887 | 939 | 227667 | 4382 | 42604 |
| stream32 | GateZstd | 1660 | 526 | 1151 | 1937 | 3700 | 856 | 223598 | 4371 | 6731 |
| stream32 | GateZstdStream | 2074 | 430 | 738 | 1507 | 2916 | 761 | 221781 | 4376 | 2396 |
| stream32 | Connect | 2293 | 361 | 878 | 1539 | 2379 | 620 | 147020 | 2880 | 47389 |
| stream32 | ConnectSession | 2327 | 364 | 787 | 1316 | 2518 | 615 | 146693 | 2875 | 47396 |
| stream32 | ConnectGzip | 1496 | 605 | 1062 | 1793 | 2649 | 905 | 228028 | 2879 | 5653 |
| stream32 | ConnectSessionGzip | 1325 | 668 | 1347 | 2090 | 3514 | 938 | 223671 | 2872 | 5636 |
| stream32 | ConnectZstd | 2223 | 397 | 728 | 1477 | 2404 | 689 | 240196 | 2867 | 4451 |
| stream32 | ConnectSessionZstd | 2076 | 423 | 850 | 1440 | 2316 | 686 | 236953 | 2859 | 4454 |
| stream32 | ConnectRawLitZstd | 2620 | 333 | 650 | 1091 | 1970 | 598 | 217355 | 2867 | 4643 |
| stream32 | ConnectSessionRawLitZstd | 2048 | 430 | 716 | 1326 | 2818 | 663 | 233102 | 2859 | 4645 |
| stream32 | GateTyped | 3468 | 248 | 485 | 1198 | 2423 | 459 | 104628 | 637 | 64931 |
| stream32 | GateTypedPacked | 2311 | 373 | 722 | 1733 | 2661 | 617 | 104319 | 639 | 42547 |
| stream32 | GateTypedZstd | 2311 | 386 | 687 | 1515 | 3128 | 585 | 102272 | 630 | 6662 |
| stream32 | GateTypedZstdStream | 2558 | 338 | 649 | 1587 | 3080 | 551 | 101529 | 637 | 2255 |
| stream128 | Gate | 2438 | 350 | 752 | 1334 | 2327 | 710 | 209742 | 4053 | 63539 |
| stream128 | GatePacked | 1917 | 457 | 852 | 1561 | 2516 | 856 | 215094 | 4060 | 41998 |
| stream128 | GateZstd | 1894 | 467 | 833 | 1896 | 2773 | 733 | 207454 | 4053 | 3258 |
| stream128 | GateZstdStream | 2361 | 388 | 615 | 1406 | 2326 | 647 | 204221 | 4049 | 1870 |
| stream128 | Connect | 3246 | 280 | 523 | 636 | 853 | 540 | 162018 | 2774 | 45887 |
| stream128 | ConnectSession | 2193 | 325 | 925 | 1429 | 2250 | 609 | 160728 | 2768 | 45925 |
| stream128 | ConnectGzip | 2198 | 431 | 626 | 819 | 1237 | 638 | 201900 | 2896 | 3932 |
| stream128 | ConnectSessionGzip | 2244 | 414 | 628 | 900 | 1905 | 605 | 199356 | 2887 | 3931 |
| stream128 | ConnectZstd | 2853 | 315 | 512 | 904 | 1624 | 515 | 232414 | 2773 | 2599 |
| stream128 | ConnectSessionZstd | 2450 | 362 | 661 | 1256 | 1797 | 559 | 233765 | 2765 | 2599 |
| stream128 | ConnectRawLitZstd | 3233 | 286 | 434 | 808 | 1977 | 448 | 226981 | 2773 | 2920 |
| stream128 | ConnectSessionRawLitZstd | 3147 | 291 | 452 | 805 | 1254 | 482 | 231195 | 2765 | 2918 |
| stream128 | GateTyped | 3477 | 233 | 448 | 1549 | 2949 | 416 | 94287 | 399 | 63443 |
| stream128 | GateTypedPacked | 2827 | 324 | 528 | 914 | 1663 | 546 | 96290 | 406 | 41982 |
| stream128 | GateTypedZstd | 2935 | 313 | 514 | 1113 | 2152 | 484 | 92474 | 402 | 3224 |
| stream128 | GateTypedZstdStream | 3607 | 255 | 408 | 885 | 1759 | 428 | 91291 | 398 | 1782 |

</details>

## Manual benchmark runs

Timing benchmarks do not run on normal CI pushes or pull requests so CI stays fast. `moon run benchmarks:capnp-test` runs in CI only to check wire sizes, dispatch validation and pipelining correctness.

- **GitHub Actions (manual trigger):** run [`.github/workflows/benchmark-capnp.yml`](../../.github/workflows/benchmark-capnp.yml) with `gh workflow run benchmark-capnp.yml` (optional inputs: `rounds`, `uncompressed_cases`, `compressed_cases`). The workflow writes the summary tables to the GitHub Actions job summary and uploads the raw JSONL files and `summary.md` as an artifact.
- **Local Linux:** run `moon run benchmarks:capnp-load` (configured in [`benchmarks/moon.yml`](../moon.yml) with `runInCI: false`).

## Upstream Cap'n Proto Go PRs

`packages/core-go/capnpapi` vendors a minimal internal copy of `capnproto.org/go/capnp/v3` (`v3.1.0-alpha.2`, MIT) under [`packages/core-go/capnpapi/internal/capnp`](../../packages/core-go/capnpapi/internal/capnp/README.md) so `packages/core-go` exposes no `capnp` or `rpc` types and ships these four fixes while waiting for upstream review and release:

- [capnproto/go-capnp#667](https://github.com/capnproto/go-capnp/pull/667) — decode single-segment messages with `SingleSegmentArena`
- [capnproto/go-capnp#668](https://github.com/capnproto/go-capnp/pull/668) — set `Return.noFinishNeeded` on empty capability-free returns
- [capnproto/go-capnp#669](https://github.com/capnproto/go-capnp/pull/669) — coalesce queued writes via optional `writeGroup` transport
- [capnproto/go-capnp#670](https://github.com/capnproto/go-capnp/pull/670) — avoid per-call goroutines in `SendStreamCall`

## Detailed reports

See [RPC under load](load.md) for concurrency, network limits, cancellation and matched streaming. See [unpacked RPC](segments.md) for the single-segment comparison and bandwidth limit. See [typed echo](crosscore/README.md) for the four-core comparison.
See [Go event payloads](events.md) for typed and map clients with the same event stream.
See [Go record text encoding](records.md) for concurrent calls and large responses.
See [Go RPC and event buffers](buffers.md) for the full matrix with typed stream controls on both revisions.
See [Go record fields](fields.md) for stock capnproto-go and a separate local reader experiment.
See [Go word prediction cost](predictor.md) for isolated filter timings and a repeat of the compressed stream comparison.
See [Go stream acknowledgements](acks.md) for a local RPC experiment with the stock dependency as a control.
See [Go event queue](queue.md) for isolated delivery costs and stock TLS stream comparisons.
See [Go stream delivery](delivery.md) for a local patch with single-event and batched controls.
See [Go batch queue](batches.md) for stock and patched clients on both revisions.
See [Go batch scheduling](scheduling.md) for default and fixed CPU placement.
See [short Zstandard frames](literals.md) for matching Connect literal settings on lists and batches.
See [Go stream pipeline](pipeline.md) for direct codecs, inline delivery, fused Zstandard word deltas and lazy session setup.
See [Go RPC with compression](compression.md) for gzip and Zstandard. See [word prediction](prediction.md) for the cost and size of the reversible filter.

## Reproduce

Run these commands at the repository root after `pnpm install`. Install Nushell and the Cap'n Proto compiler. The [generator](generate.nu) uses the Go plugins from [go.mod](go.mod). It adds Go package annotations to a temporary schema and writes the [Go types](capnpgen/parcel.capnp.go). The [Protobuf generator](tools/genpb/main.go) writes the [Protobuf types](proto/parcel.pb.go).

```nu
benchmarks/capnp/generate.nu
git diff --exit-code -- benchmarks/capnp
moon run benchmarks:capnp-test
go -C benchmarks/capnp test -v '-run=TestWireSizes|TestPipeliningLatency|TestParcelDispatch' .
for round in 1..5 { go -C benchmarks/capnp test '-run=^$' '-bench=Unary|Stream' -benchmem -count=1 . }
```

## Payload sizes

These sizes exclude RPC envelopes and transport headers.

| Payload | Protobuf bytes | JSON bytes | Cap'n Proto bytes | Packed bytes |
| --- | ---: | ---: | ---: | ---: |
| Sorter status | 162 | 847 | 184 | 95 |
| Shipment routing request | 117 | 257 | 192 | 125 |
| Tracking update | 115 | 237 | 192 | 138 |

The `BenchmarkSerialize` cases measure only encoding and decoding. Cap'n Proto reads one field from the message. JSON and Protobuf decode the whole object. The routing request is a size sample only.

## Session dispatch

HTTP/JSON, generic Cap'n Proto and typed Cap'n Proto use the same Go application and handlers. Both Cap'n Proto clients use direct mode and unpacked framing. The typed client and server use the [generated codec bindings](acidcatgen/parcel.bindings.json). The separate Connect reference serves Protobuf fixtures directly without AcidCat validation.

`TestParcelDispatch` sends an empty sorter ID and checks for `invalid-input` and zero handler calls. A valid request must reach the handler once and return the requested ID and the complete status. The test checks every tracking payload, cursor and event name. It rejects truncation and requires exactly 1,000 events.

Unary calls use a background context. The typed client calls the generated method that returns an outcome directly. The separate `CapnpTypedActiveCall` case uses a cancellable context and pipelines `wait` on the call handle. Both paths validate input and run the same handler. The typed stream uses the server batch limit (128 by default). The measurements below used a limit of 32. Connect sends one message per update. Both deliver individual events to the caller.

Each case runs one untimed warm-up operation. The timer excludes server startup and parsing the bindings. Each AcidCat server has space for 1,000 updates.

- **Fresh** opens a loopback TCP connection for each call or stream and includes client teardown. The benchmark disables HTTP keep-alive, closes idle Connect connections and dials Cap'n Proto for each operation.
- **Persistent** reuses the connection from the warm-up. Each stream opens a new subscription on that connection. The Go HTTP client reuses idle connections for calls. It closes an idle WebSocket after its last subscription, so WebSocket streams appear only in the fresh cases.

The separate pipelining test adds 5 ms in each direction and uses gate authentication.

### Sorter status

| Client | Connection | µs/call | Calls/s | Bytes/call | Allocations/call |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat HTTP/JSON | Fresh | 235.4 | 4,248 | 45,005 | 419 |
| AcidCat generic Cap'n Proto | Fresh | 389.3 | 2,569 | 79,295 | 935 |
| AcidCat typed Cap'n Proto | Fresh | 205.2 | 4,874 | 57,106 | 511 |
| AcidCat typed with `ActiveCall` | Fresh | 264.6 | 3,779 | 66,399 | 687 |
| Connect reference, HTTP/1.1 | Fresh | 180.9 | 5,528 | 82,213 | 204 |
| Connect reference, HTTP/2 h2c | Fresh | 303.1 | 3,300 | 196,475 | 433 |
| AcidCat HTTP/JSON | Persistent | 101.9 | 9,809 | 28,948 | 349 |
| AcidCat generic Cap'n Proto | Persistent | 137.4 | 7,277 | 30,226 | 516 |
| AcidCat typed Cap'n Proto | Persistent | 66.5 | 15,033 | 16,794 | 193 |
| AcidCat typed with `ActiveCall` | Persistent | 128.2 | 7,798 | 26,599 | 378 |
| Connect reference, HTTP/1.1 | Persistent | 82.9 | 12,063 | 41,591 | 138 |
| Connect reference, HTTP/2 h2c | Persistent | 140.7 | 7,106 | 63,689 | 167 |

### Tracking stream

One stream delivers 1,000 updates.

| Client | Connection | ms/stream | Events/s | Bytes/stream | Allocations/stream |
| --- | --- | ---: | ---: | ---: | ---: |
| AcidCat WebSocket JSON | Fresh | 8.15 | 122,632 | 5,917,720 | 95,136 |
| AcidCat generic Cap'n Proto | Fresh | 16.19 | 61,751 | 8,276,151 | 149,696 |
| AcidCat typed Cap'n Proto | Fresh | 3.53 | 282,996 | 2,605,111 | 40,711 |
| Connect reference, HTTP/2 h2c | Fresh | 13.42 | 74,534 | 8,105,805 | 14,648 |
| AcidCat generic Cap'n Proto | Persistent | 18.39 | 54,373 | 8,513,940 | 159,301 |
| AcidCat typed Cap'n Proto | Persistent | 3.14 | 318,575 | 2,533,261 | 40,675 |
| Connect reference, HTTP/2 h2c | Persistent | 13.62 | 73,436 | 7,943,397 | 14,377 |

Each column shows the median of five runs on a shared Linux amd64 host with an Intel Core Ultra 9 185H, Go 1.27.2, 22 logical processors, Cap'n Proto 1.5.0, capnp-go v3.1.0-alpha.2, Connect v1.21.1 and Protobuf v1.36.12. Bytes and allocations include both ends of the connection. Throughput is for one caller at a time. The measurements exclude TLS, concurrent clients and added network delay. Host load can change the ordering.

In a separate check with one warm-up and three measured operations, a trace of TCP connect calls showed one connection per persistent case and four per fresh case. The persistent typed call took 20% less time than Connect HTTP/1.1 and 53% less than Connect h2c. With a fresh connection it took 13% more time than HTTP/1.1 and 32% less than h2c. The persistent typed stream delivered 4.3 times as many events per second as Connect h2c. The typed client with a call handle took 128.2 µs per persistent call.

A second check alternated which client ran first in 12 pairs of 500 ms persistent calls. The typed call beat HTTP/1.1 in 10 pairs. Its median was 80.8 µs against 88.7 µs. The margin varied with host load.

## Authenticated shipment lists

`BenchmarkGate` uses one warm TLS 1.3 connection per client on loopback. Gate checks the bearer once per session. Connect checks the same bearer in each HTTP/2 request. Neither peer compresses messages. Each call has a one-second deadline. Both servers require a nonempty sorter id and validate each shipment, its packaging and its destination. The clients compare the full warm-up response with the fixture before timing. Heap counts include both peers. They do not measure traffic.

The Connect baseline uses the normal per-request bearer header. The Connect session control verifies the bearer on the first request and keeps the decision on that connection. This control uses a dedicated connection for one client. It measures the cost of sending and checking the bearer. The original Gate client returns a dynamic result. Both Go codec cases use `InvokeInto` with a Go struct. The first uses a call handle. In the second, Gate lists `shipment.list` in `cancellableInvokes`. The client uses one RPC and sends `Finish` if the deadline expires. The benchmark times successful calls. The interop tests cancel pending calls and check that the server stops the work.

Run from the repository root with the [original Gate](https://github.com/Hebilicious/acidcat/commit/7718d6e1) and [Go codec](https://github.com/Hebilicious/acidcat/commit/caba12f4) commits available locally. Build all binaries before timing. Each pair of rounds reverses the order.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/shipments.XXXXXX")
for b in 7718d6e1 caba12f4; do
  mkdir -p "$work/$b"
  git archive "$b" benchmarks/capnp packages/core-go packages/catalog/go | tar -x -C "$work/$b"
  go -C "$work/$b/benchmarks/capnp" test -c -o "$work/$b.test" .
done
go -C benchmarks/capnp test -c -o "$work/new.test" .
(
  cd benchmarks/capnp
  for pair in 7718d6e1:AcidCat new:Connect caba12f4:AcidCat new:ConnectSession new:AcidCat \
              new:AcidCat new:ConnectSession caba12f4:AcidCat new:Connect 7718d6e1:AcidCat \
              new:ConnectSession 7718d6e1:AcidCat new:AcidCat caba12f4:AcidCat new:Connect \
              new:Connect caba12f4:AcidCat new:AcidCat 7718d6e1:AcidCat new:ConnectSession \
              caba12f4:AcidCat new:AcidCat new:Connect new:ConnectSession 7718d6e1:AcidCat \
              7718d6e1:AcidCat new:ConnectSession new:Connect new:AcidCat caba12f4:AcidCat; do
    echo "$pair"
    "$work/${pair%:*}.test" -test.run '^$' -test.bench "^BenchmarkGate$/^${pair#*:}$" -test.benchmem -test.benchtime=1s
  done
)
rm -rf "$work"
```

Six runs on Linux amd64, Intel Core Ultra 9 185H. Each range covers all six per-run averages. The median is the middle of those averages.

| Client | Records | µs | Median µs | Heap bytes | Allocations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Connect | 1 | 119.4–131.9 | 124.2 | 16794–16839 | 167 |
| Connect session | 1 | 115.6–126.4 | 122.2 | 16741–16794 | 165 |
| Original Gate | 1 | 138.3–171.3 | 141.7 | 26473–26833 | 454–458 |
| Go codecs with handle | 1 | 92.9–118.0 | 100.7 | 18259–18511 | 316–317 |
| Go codecs with single RPC | 1 | 51.7–62.6 | 54.6 | 8017–8176 | 130–131 |
| Connect | 64 | 184.0–217.2 | 195.9 | 47054–47178 | 494 |
| Connect session | 64 | 182.9–196.1 | 188.0 | 46776–47342 | 492 |
| Original Gate | 64 | 664.0–717.3 | 700.7 | 359255–360668 | 6845–6847 |
| Go codecs with handle | 64 | 159.4–188.5 | 163.9 | 33172–34154 | 515–517 |
| Go codecs with single RPC | 64 | 128.2–160.2 | 141.1 | 23467–24286 | 328–329 |

The single RPC took less time, used fewer heap bytes and made fewer allocations than both Connect cases in every round. Against the session control, median time fell by 55% for one record and 25% for 64 records. The two Connect latency ranges overlap at each size. The session control saved two allocations per call.

Calls that need a final result after cancellation still use a handle. The handle case made more allocations than Connect at both sizes. These measurements exclude connection setup, the Gate reply with the list of ids, concurrent calls and network delay beyond loopback.
