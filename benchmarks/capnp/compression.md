# Go RPC with compression

Use the [Linux setup and workloads](load.md#reproduce). The [189 run summaries](rpc-compression.jsonl) cover three rounds in shuffled order. Each run uses a new process. Both peers share four Go processors and a persistent TLS 1.3 connection. The driver uses the same synthetic shipments and tracking events, validation, deadlines and correctness checks across modes. Gate checks the bearer at authentication. Connect checks each request. ConnectSession checks the first request on a dedicated connection.

## Reproduce

Use [2537f3b7](https://github.com/Hebilicious/acidcat/commit/2537f3b7) for the measurements without word prediction. See [word prediction](prediction.md) for a comparison with the same controls. From the repository root, run these commands.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/compression.XXXXXX")
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --compression > "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary benchmarks/capnp/rpc-compression.jsonl
```

## Modes

- Gate and Connect are the uncompressed controls. GatePacked uses standard Cap'n Proto packing.
- GateZstd applies [Zstandard framing](../../spec/surfaces/capnp.md) to both directions. It sends messages below 512 bytes raw. It also sends the raw message if compression does not reduce its size. Each message has an eight-byte header. There is no shared dictionary or history.
- ConnectGzip uses Connect's gzip response compression. ConnectZstd uses the same Go Zstandard library and default speed as Gate through Connect's streaming compressor interface. Both leave requests uncompressed. The Session variants change only authentication.
- The compression policies differ on small messages. A fast GateZstd result for one shipment includes the raw fallback. It does not measure the speed of the compressor alone.
- Each stream delivers 256 events. Gate sends up to the batch limit as events become available. Connect sends fixed batches. The same limit can give different numbers of messages.

## Results

Each cell is the median of three runs. Latencies are in microseconds. CPU, heap allocation and allocation count include both peers. TCP/IP bytes include both directions on loopback. One operation is one call or one complete stream. These closed-loop runs measure one host. Small differences and rare tails can change with scheduling.

GateZstd serves 5,982 single-worker calls/s for 64 records. ConnectSessionGzip serves 4,644 and ConnectSessionZstd serves 5,428. GateZstd also leads these controls in throughput for one record and single-event delivery. Single-event delivery uses more CPU and bytes and has worse p99 latency. Both compressed Connect controls lead for 1,024 records, 64 workers, the 20 Mbit/s link and streams with batches of 32. On the limited link GateZstd uses 1,087 bytes per call and ConnectSessionGzip uses 908.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Gate | 18154 | 48 | 102 | 146 | 447 | 74 | 8192 | 123 | 643 |
| small | GatePacked | 19609 | 44 | 86 | 139 | 352 | 67 | 8276 | 122 | 415 |
| small | GateZstd | 18339 | 47 | 101 | 148 | 376 | 73 | 8222 | 123 | 664 |
| small | Connect | 10666 | 88 | 151 | 257 | 559 | 128 | 16161 | 167 | 574 |
| small | ConnectSession | 9663 | 95 | 164 | 298 | 595 | 142 | 16110 | 165 | 573 |
| small | ConnectGzip | 9288 | 103 | 173 | 255 | 587 | 144 | 21289 | 171 | 601 |
| small | ConnectSessionGzip | 9202 | 103 | 170 | 258 | 552 | 145 | 21343 | 169 | 600 |
| small | ConnectZstd | 8314 | 112 | 196 | 320 | 796 | 159 | 19259 | 170 | 584 |
| small | ConnectSessionZstd | 8986 | 105 | 179 | 287 | 607 | 146 | 18320 | 168 | 583 |
| list | Gate | 7672 | 113 | 205 | 267 | 504 | 164 | 26044 | 131 | 10736 |
| list | GatePacked | 5759 | 160 | 251 | 335 | 661 | 215 | 24424 | 132 | 8125 |
| list | GateZstd | 5982 | 150 | 254 | 330 | 598 | 206 | 24708 | 132 | 1118 |
| list | Connect | 6865 | 132 | 240 | 415 | 618 | 215 | 42801 | 491 | 8053 |
| list | ConnectSession | 6896 | 139 | 225 | 378 | 639 | 215 | 42778 | 489 | 8052 |
| list | ConnectGzip | 4343 | 221 | 322 | 490 | 784 | 301 | 45856 | 493 | 947 |
| list | ConnectSessionGzip | 4644 | 209 | 309 | 488 | 769 | 282 | 47801 | 491 | 946 |
| list | ConnectZstd | 5377 | 177 | 279 | 476 | 978 | 243 | 50914 | 492 | 906 |
| list | ConnectSessionZstd | 5428 | 179 | 270 | 447 | 815 | 243 | 49730 | 490 | 905 |
| large | Gate | 967 | 970 | 1417 | 1563 | 1687 | 1180 | 259485 | 203 | 172674 |
| large | GatePacked | 763 | 1266 | 1638 | 1962 | 2471 | 1435 | 251425 | 203 | 127703 |
| large | GateZstd | 692 | 1423 | 1839 | 2239 | 2473 | 1537 | 288798 | 203 | 9163 |
| large | Connect | 1386 | 687 | 1070 | 1300 | 1628 | 1084 | 403811 | 5311 | 121047 |
| large | ConnectSession | 1359 | 707 | 1096 | 1256 | 1492 | 1107 | 403087 | 5309 | 121046 |
| large | ConnectGzip | 867 | 1093 | 1633 | 1849 | 2308 | 1348 | 387040 | 5346 | 5385 |
| large | ConnectSessionGzip | 820 | 1162 | 1677 | 1889 | 2209 | 1428 | 410643 | 5345 | 5384 |
| large | ConnectZstd | 1189 | 788 | 1208 | 1501 | 1967 | 995 | 506076 | 5302 | 4248 |
| large | ConnectSessionZstd | 1156 | 832 | 1200 | 1652 | 1957 | 1019 | 512117 | 5300 | 4247 |
| limited | Gate | 220 | 18194 | 18326 | 18474 | 18724 | 394 | 20382 | 135 | 10839 |
| limited | GatePacked | 291 | 13763 | 13870 | 13992 | 14143 | 410 | 20900 | 135 | 8201 |
| limited | GateZstd | 2208 | 1720 | 2059 | 2180 | 2595 | 281 | 30278 | 131 | 1087 |
| limited | Connect | 294 | 13607 | 13936 | 16876 | 20125 | 441 | 43136 | 492 | 8059 |
| limited | ConnectSession | 294 | 13603 | 13844 | 16835 | 20056 | 430 | 43068 | 490 | 8058 |
| limited | ConnectGzip | 2515 | 1587 | 1669 | 1849 | 2327 | 267 | 47697 | 493 | 915 |
| limited | ConnectSessionGzip | 2527 | 1576 | 1720 | 1905 | 2218 | 299 | 47652 | 492 | 908 |
| limited | ConnectZstd | 2616 | 1524 | 1625 | 1881 | 2596 | 260 | 54795 | 493 | 875 |
| limited | ConnectSessionZstd | 2643 | 1511 | 1615 | 1838 | 2565 | 256 | 52893 | 490 | 867 |
| stream1 | Gate | 269 | 3051 | 8243 | 15126 | 20501 | 11462 | 1775981 | 29948 | 185985 |
| stream1 | GatePacked | 274 | 3009 | 8399 | 13183 | 17823 | 11488 | 1772512 | 29945 | 126068 |
| stream1 | GateZstd | 281 | 2930 | 7720 | 14829 | 16618 | 11043 | 1771343 | 29944 | 192275 |
| stream1 | Connect | 502 | 2080 | 2599 | 2963 | 3440 | 3890 | 170460 | 4281 | 73642 |
| stream1 | ConnectSession | 481 | 2144 | 2745 | 3188 | 3995 | 4026 | 169946 | 4276 | 73504 |
| stream1 | ConnectGzip | 192 | 5186 | 6564 | 7842 | 9355 | 9993 | 1460896 | 5088 | 69092 |
| stream1 | ConnectSessionGzip | 191 | 5263 | 6534 | 7312 | 8245 | 10032 | 1480375 | 5080 | 69092 |
| stream1 | ConnectZstd | 238 | 4187 | 5347 | 5738 | 6593 | 7758 | 305425 | 4806 | 68673 |
| stream1 | ConnectSessionZstd | 227 | 4419 | 5497 | 6281 | 7413 | 8100 | 291755 | 4797 | 68593 |
| stream32 | Gate | 1150 | 820 | 1431 | 1855 | 2353 | 1987 | 418178 | 8324 | 81416 |
| stream32 | GatePacked | 1061 | 892 | 1532 | 1914 | 2768 | 2205 | 418482 | 8326 | 57974 |
| stream32 | GateZstd | 1098 | 863 | 1445 | 1916 | 2362 | 2138 | 417263 | 8327 | 11896 |
| stream32 | Connect | 2451 | 385 | 700 | 883 | 1302 | 845 | 148080 | 2880 | 47483 |
| stream32 | ConnectSession | 2447 | 396 | 696 | 906 | 1129 | 860 | 147705 | 2875 | 47475 |
| stream32 | ConnectGzip | 1398 | 705 | 1066 | 1324 | 2169 | 1233 | 217951 | 2879 | 5668 |
| stream32 | ConnectSessionGzip | 1416 | 706 | 1007 | 1322 | 1961 | 1233 | 221225 | 2871 | 5667 |
| stream32 | ConnectZstd | 1912 | 505 | 780 | 1186 | 2289 | 985 | 229330 | 2867 | 4476 |
| stream32 | ConnectSessionZstd | 1922 | 497 | 798 | 1218 | 3379 | 977 | 239893 | 2859 | 4475 |
| steady | Gate | 19129 | 3412 | 4119 | 4922 | 6720 | 137 | 19944 | 134 | 10785 |
| steady | GatePacked | 19246 | 3257 | 4186 | 5048 | 6756 | 149 | 19849 | 134 | 8151 |
| steady | GateZstd | 19872 | 3145 | 4232 | 5271 | 7034 | 151 | 19901 | 134 | 1155 |
| steady | Connect | 20786 | 3049 | 4676 | 5454 | 6339 | 156 | 43265 | 490 | 7850 |
| steady | ConnectSession | 21411 | 2962 | 4531 | 5517 | 6797 | 153 | 43187 | 487 | 7849 |
| steady | ConnectGzip | 21229 | 2939 | 4546 | 5367 | 6480 | 164 | 46842 | 492 | 716 |
| steady | ConnectSessionGzip | 22186 | 2817 | 4300 | 5028 | 6030 | 157 | 47127 | 490 | 715 |
| steady | ConnectZstd | 24935 | 2435 | 3983 | 4973 | 6607 | 136 | 50971 | 491 | 675 |
| steady | ConnectSessionZstd | 25246 | 2425 | 3920 | 4817 | 6290 | 135 | 51469 | 489 | 674 |
