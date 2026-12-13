# Go RPC under load

The [driver](load.py) runs the [shipment](load_linux_test.go) and [tracking](stream_linux_test.go) tests in separate Linux network namespaces. The client and server share one Go process with `GOMAXPROCS=4`. A worker sends the next request after the reply. Latency includes queueing on the shared connection. A slow response reduces the arrival rate. These closed-loop tests cannot predict the backlog at a fixed arrival rate.

## Reproduce

Use Linux with Go, Python 3, util-linux, iproute2, unprivileged user and network namespaces, and the netem queue discipline. From the repository root, compile both test programs with the same benchmark source. The parent uses the Go core from [346ec129](https://github.com/Hebilicious/acidcat/commit/346ec129). The network rules apply only to the new namespaces.

```sh
mkdir -p .tmp
work=$(mktemp -d "$PWD/.tmp/load.XXXXXX")
git archive 346ec129 packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
cp benchmarks/capnp/gate_test.go benchmarks/capnp/*_linux_test.go "$work/benchmarks/capnp/"
cp benchmarks/capnp/proto/parcel.pb.go "$work/benchmarks/capnp/proto/"
go -C "$work/benchmarks/capnp" test -c -o "$work/parent" .
go -C benchmarks/capnp test -c -o "$work/head" .
python3 benchmarks/capnp/load.py "$work/head" --parent "$work/parent" > "$work/results.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/results.jsonl"
```

Use `--cases small busy` to select cases. Each round shuffles the clients with a fixed random seed. The driver fails on an unexpected RPC error. It gives each operation a five-second deadline. The warm-up checks the entire result outside the timer. Timed calls check success and record count. Timed streams check every cursor, the event count and truncation.

## Workloads

All cases use TCP and TLS 1.3 on loopback. The server validates the input and result for each successful shipment call. Each server returns the same prebuilt synthetic data. Gate verifies the bearer at authentication. Connect uses Protobuf over HTTP/2 and verifies the bearer per request. ConnectSession verifies it on the first request of a dedicated connection. No client compresses data except in the two explicit variants below.

| Case | Records | Workers | Operations per run | Condition |
| --- | ---: | ---: | ---: | --- |
| small | 1 | 1 | 10000 | Warm connection |
| list | 64 | 1 | 5000 | Warm connection |
| large | 1024 | 1 | 1000 | Warm connection |
| parallel | 1 | 32 | 20000 | Shared connection |
| busy | 64 | 32 | 16000 | Shared connection |
| saturated | 64 | 128 | 16000 | Shared connection |
| steady | 64 | 64 | 100000 | Sustained load on one connection |
| cold | 1 | 1 | 1000 | New TCP connection, TLS handshake, authentication, call and teardown per operation |
| delay | 64 | 16 | 1024 | 10 ms delay each way |
| loss | 64 | 16 | 1024 | 2 ms delay each way and 0.5% random loss |
| limited | 64 | 4 | 1000 | 20 Mbit/s shared between directions |
| stream1 | 256 | 1 | 1000 | One update per message |
| stream32 | 256 | 1 | 1000 | Up to 32 updates per message |
| finish | 1 | 1 | 5000 | Successful call with a handle |
| cancel | 1 | 1 | 5000 | Cancel after the handler starts |
| final | 1 | 1 | 5000 | Cancel and receive a final result |

The three network cases use a 1500-byte MTU and Linux netem on loopback. TCP handles retransmissions. The seed changes each round. Packet timing and segmentation can differ between runs. These tests simulate an impaired path on one host. They exclude a physical network and competing traffic. GatePacked uses Cap'n Proto packing. ConnectGzip enables gzip responses. The shipment list repeats names and destinations, which compress well.

Each tracking operation delivers 256 updates with the same metadata and optional fields. Connect checks the event id, payload and status and sends fixed batches. Gate validates the catalog and delivers individual occurrences through a bounded queue. For stream1 the client omits the batch method. For stream32 Gate sends the available events immediately, so it can send more messages than Connect. Latency covers the complete stream. Divide heap, CPU and traffic by 256 for the cost per event.

The cancel case signals the caller when the handler starts. It waits for the client to report cancellation and the handler to observe it. The final case also requires the result. Gate keeps a handle for capabilities with `finishAfterCancel`. Connect has no equivalent final result after cancellation.

## Results

Linux amd64, Intel Core Ultra 9 185H, Go 1.27.2. Each cell is the median of three runs. Latency percentiles use nearest ranks in microseconds. For 1,000 operations p99.9 is the second slowest observation. Treat extreme percentiles as estimates. CPU is process user plus system time per operation. Heap bytes and allocation counts cover both peers. TCP/IP bytes use the loopback transmit counter in both directions, including framing, handshakes in cold runs, and control traffic. They can include delayed acknowledgements and exclude traffic after the timer stops.

The [run summaries](rpc-load.jsonl) contain one line per client, workload and round. Use `python3 benchmarks/capnp/load.py --summary benchmarks/capnp/rpc-load.jsonl` to reproduce the table. The first pass measured the shipment cases. A separate pass measured steady load and repeated both stream cases after reducing the map capacity for optional fields. The table uses all three rounds of that pass for these three cases. The parent and both Connect controls ran in the same pass as each reported Gate case.

- With 32 callers and one record, Gate served 65,266 calls/s. Connect served 32,609. At 64 records with 64 callers, Gate improved from 14,391 to 17,590 calls/s. Connect served 23,740. Gate spent 146 CPU µs per call across both peers, equivalent to 2.57 CPU cores on average. Connect used 140 CPU µs per call and 3.32 cores. These are combined client and server measurements.
- At 1,024 records, storing short strings in bounded blocks and reusing validator field indexes cut allocations from 3,210 to 219. Gate still used more CPU and sent more bytes than Connect. The client owns all decoded strings after the message is released.
- A new TLS connection dominated the cold case. Gate and Connect differed by one call/s in the median. At 20 Mbit/s, Connect transferred fewer bytes and completed more requests. Gzip benefited from the repeated data. Packing alone did not close the gap.
- The bounded event queue reuses storage. The server skips default id and clock generation for events with explicit metadata. Maps reserve space for required fields. These changes reduced heap use per batched stream from 675,085 to 481,141 bytes. Connect used 147,878 bytes. Gate also spent more CPU at both batch sizes.
- The single-RPC cancellation path returned sooner than Connect in this fixture. Keeping the handle to receive a final value cost 112 µs at p50. The comparison does not imply that Connect can return that value after cancellation.

Host load varied. Small differences and the direction of rare outliers can change between runs. See [typed echo](crosscore/README.md) for the separate four-core test.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | Parent | 18893 | 46 | 103 | 168 | 405 | 72 | 8405 | 130 | 649 |
| small | Gate | 21175 | 41 | 82 | 125 | 307 | 63 | 8480 | 128 | 634 |
| small | Connect | 11177 | 87 | 137 | 229 | 397 | 123 | 16160 | 166 | 575 |
| small | ConnectSession | 10475 | 92 | 146 | 229 | 417 | 134 | 16115 | 165 | 574 |
| list | Parent | 6768 | 131 | 234 | 294 | 530 | 199 | 26409 | 330 | 12290 |
| list | Gate | 6914 | 146 | 218 | 271 | 516 | 186 | 24990 | 148 | 12086 |
| list | Connect | 6145 | 152 | 248 | 376 | 526 | 237 | 42842 | 491 | 8053 |
| list | ConnectSession | 6967 | 139 | 224 | 352 | 478 | 216 | 42744 | 489 | 8052 |
| large | Parent | 820 | 1113 | 1655 | 1846 | 2107 | 1397 | 255412 | 3210 | 194076 |
| large | Gate | 861 | 1048 | 1562 | 1755 | 2117 | 1329 | 240790 | 219 | 194068 |
| large | Connect | 1290 | 782 | 1093 | 1293 | 1655 | 1181 | 405711 | 5312 | 121052 |
| large | ConnectSession | 1275 | 780 | 1164 | 1291 | 1835 | 1191 | 406979 | 5310 | 121053 |
| parallel | Parent | 61519 | 436 | 1056 | 1697 | 2214 | 54 | 8957 | 126 | 601 |
| parallel | Gate | 65266 | 423 | 949 | 1377 | 1885 | 50 | 9099 | 125 | 593 |
| parallel | Connect | 32609 | 926 | 1635 | 1904 | 2156 | 92 | 16375 | 166 | 358 |
| parallel | ConnectSession | 32735 | 919 | 1669 | 1962 | 2261 | 92 | 16343 | 164 | 357 |
| busy | Parent | 15070 | 2097 | 2478 | 3195 | 3921 | 167 | 24035 | 329 | 12281 |
| busy | Gate | 16936 | 1910 | 2294 | 2863 | 4021 | 155 | 23621 | 148 | 12103 |
| busy | Connect | 19687 | 1606 | 2501 | 2991 | 3571 | 167 | 43439 | 490 | 7863 |
| busy | ConnectSession | 18422 | 1724 | 2710 | 3184 | 3949 | 178 | 43405 | 488 | 7862 |
| saturated | Parent | 15089 | 8417 | 9901 | 11016 | 11830 | 170 | 24028 | 329 | 12280 |
| saturated | Gate | 16251 | 7892 | 9202 | 10420 | 12629 | 161 | 23404 | 148 | 12105 |
| saturated | Connect | 23080 | 5392 | 8467 | 10196 | 11185 | 145 | 43983 | 490 | 7842 |
| saturated | ConnectSession | 20933 | 6036 | 9137 | 10348 | 11687 | 160 | 43678 | 488 | 7841 |
| cold | Parent | 484 | 1768 | 3109 | 3416 | 4813 | 2379 | 181965 | 1488 | 6658 |
| cold | Gate | 495 | 1698 | 3195 | 3535 | 3761 | 2311 | 171462 | 1474 | 6658 |
| cold | Connect | 494 | 1712 | 3126 | 3468 | 3692 | 2344 | 170352 | 1217 | 6001 |
| delay | Parent | 754 | 20274 | 20406 | 56365 | 78395 | 341 | 23789 | 330 | 12305 |
| delay | Gate | 756 | 20229 | 20390 | 56379 | 78338 | 346 | 22960 | 149 | 12165 |
| delay | Connect | 745 | 20570 | 21106 | 60075 | 69345 | 359 | 43591 | 492 | 7966 |
| delay | ConnectSession | 747 | 20515 | 20906 | 59990 | 69235 | 371 | 43429 | 490 | 7996 |
| loss | Parent | 3201 | 4298 | 8469 | 13138 | 15916 | 226 | 32612 | 330 | 12112 |
| loss | Gate | 3211 | 4284 | 8484 | 12839 | 15551 | 219 | 32022 | 149 | 12047 |
| loss | Connect | 2614 | 4560 | 12953 | 13568 | 16248 | 259 | 44070 | 492 | 7911 |
| loss | ConnectSession | 2643 | 4551 | 10044 | 16933 | 17331 | 294 | 44049 | 490 | 7912 |
| limited | Parent | 193 | 20710 | 20797 | 20865 | 21141 | 476 | 21683 | 331 | 12424 |
| limited | Gate | 196 | 20452 | 20543 | 20617 | 25399 | 389 | 20821 | 150 | 12184 |
| limited | GatePacked | 260 | 15410 | 15509 | 15571 | 19888 | 402 | 21107 | 150 | 9167 |
| limited | Connect | 294 | 13602 | 13733 | 16738 | 17004 | 402 | 43107 | 492 | 8058 |
| limited | ConnectSession | 294 | 13601 | 13735 | 16791 | 20064 | 392 | 42974 | 490 | 8057 |
| limited | ConnectGzip | 2514 | 1593 | 1673 | 1815 | 2063 | 322 | 46583 | 493 | 915 |
| stream1 | Parent | 285 | 2840 | 7670 | 12078 | 15494 | 11144 | 2078729 | 33053 | 185856 |
| stream1 | Gate | 291 | 2827 | 7486 | 11412 | 17347 | 10849 | 1887450 | 31550 | 185716 |
| stream1 | Connect | 498 | 2125 | 2645 | 2966 | 3619 | 4015 | 170340 | 4281 | 74040 |
| stream1 | ConnectSession | 437 | 2316 | 2752 | 3105 | 3451 | 4614 | 169783 | 4276 | 73979 |
| stream32 | Parent | 971 | 995 | 1648 | 2113 | 2587 | 2565 | 675085 | 10089 | 93011 |
| stream32 | Gate | 1051 | 923 | 1447 | 1941 | 2377 | 2195 | 481141 | 8531 | 91531 |
| stream32 | Connect | 2738 | 362 | 571 | 764 | 887 | 781 | 147878 | 2879 | 47518 |
| stream32 | ConnectSession | 2520 | 393 | 611 | 823 | 1027 | 852 | 147602 | 2874 | 47519 |
| finish | Parent | 9813 | 99 | 161 | 215 | 435 | 167 | 19245 | 311 | 1292 |
| finish | Gate | 10041 | 92 | 161 | 211 | 430 | 162 | 19403 | 311 | 1286 |
| cancel | Parent | 16722 | 61 | 91 | 160 | 276 | 76 | 7748 | 134 | 602 |
| cancel | Gate | 16355 | 61 | 91 | 153 | 289 | 78 | 7775 | 134 | 602 |
| cancel | Connect | 11019 | 89 | 143 | 218 | 381 | 116 | 13396 | 158 | 339 |
| cancel | ConnectSession | 11242 | 88 | 133 | 215 | 415 | 113 | 13350 | 156 | 337 |
| final | Parent | 7394 | 127 | 215 | 298 | 552 | 235 | 24954 | 406 | 1756 |
| final | Gate | 7916 | 112 | 211 | 267 | 542 | 215 | 25120 | 405 | 1745 |
| steady | Parent | 14391 | 4208 | 6377 | 9868 | 18785 | 171 | 21306 | 329 | 12302 |
| steady | Gate | 17590 | 3784 | 4316 | 5307 | 7075 | 146 | 20528 | 149 | 12130 |
| steady | Connect | 23740 | 2672 | 4078 | 5115 | 6309 | 140 | 43210 | 489 | 7850 |
| steady | ConnectSession | 23105 | 2725 | 4263 | 5029 | 6243 | 143 | 43138 | 487 | 7848 |
