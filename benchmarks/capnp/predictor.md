# Go word prediction cost

The Go [word predictor](prediction.md) keeps both the word and the position for each slot. The extra 64 words cost 512 bytes per active filter. This removes a load at a variable offset into the message. An empty slot contains zero. A zero word never changes the stride. The sender and receiver still use the [same wire format](../../spec/surfaces/capnp.md#zstandard-framing).

## Reproduce

Use the [reader setup](fields.md#reproduce) through the build of the reader binary. Use `641caa19` as the parent in the first archive command. The Gate rows use stock capnproto-go. Only the Reader rows use the local experiment. Run these commands from the repository root.

```sh
python3 benchmarks/capnp/load.py "$work/stock" --parent "$work/parent" --reader "$work/reader" --typed-parent --compression --cases large list stream32 > "$work/prediction.jsonl"
python3 benchmarks/capnp/load.py --summary "$work/prediction.jsonl"
cp packages/core-go/capnpapi/zstd_test.go "$work/base/packages/core-go/capnpapi/"
go -C "$work/base/packages/core-go" test -c -o "$work/base.test" ./capnpapi
go -C packages/core-go test -c -o "$work/stock.test" ./capnpapi
for variant in base stock stock base base stock
do
  GOMAXPROCS=4 "$work/$variant.test" -test.run '^$' -test.bench '^BenchmarkWordPrediction$'
done
```

## Results

The isolated benchmark encodes and decodes 128 KiB. Repeated words take 105,451 to 106,098 ns per round trip. Parent takes 121,189 to 125,229 ns. Random words take 45,775 to 47,752 ns. Parent takes 65,858 to 66,885 ns. All timed loops allocate zero bytes.

The [111 RPC runs](rpc-predictor.jsonl) use the [same controls](buffers.md#method), [compression settings](compression.md#modes), persistent TLS 1.3 and three shuffled rounds on one host. Each cell gives a median. Times are in microseconds. Costs include both peers. Each stream delivers 256 events.

The end-to-end gains are smaller. GateZstd serves 944 to 978 large calls/s with p50 from 984 to 996 µs and p99 from 1,603 to 1,744 µs. ParentZstd serves 935 to 949 calls/s. Both Connect gzip controls trail GateZstd on large calls. Both Connect Zstandard controls lead GateZstd and ReaderZstd on large calls. GateZstd leads the compressed controls from Connect on 64 records at the median.

The [earlier batch throughput lead over gzip](buffers.md#compression-comparison) does not repeat here. GateTypedZstd serves 1,293 to 1,427 streams/s. ConnectGzip serves 1,362 to 1,479. The ranges overlap. Both Connect gzip medians exceed GateTypedZstd. Connect Zstandard leads all compressed stream modes. The typed Gate client uses fewer allocations but sends more bytes.

| Case | Client | Ops/s | p50 | p95 | p99 | p99.9 | CPU µs | Heap B | Allocs | TCP/IP B |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| list | ParentZstd | 6417 | 137 | 245 | 328 | 609 | 193 | 26119 | 125 | 825 |
| list | ReaderZstd | 7015 | 125 | 227 | 310 | 617 | 178 | 26782 | 125 | 820 |
| list | Gate | 8391 | 103 | 190 | 260 | 575 | 152 | 27681 | 124 | 10735 |
| list | GatePacked | 6746 | 132 | 226 | 313 | 581 | 185 | 26142 | 124 | 8120 |
| list | GateZstd | 6447 | 138 | 238 | 313 | 690 | 191 | 26049 | 125 | 824 |
| list | Connect | 6817 | 133 | 243 | 398 | 590 | 217 | 42821 | 491 | 8053 |
| list | ConnectSession | 7133 | 121 | 231 | 378 | 604 | 208 | 42781 | 489 | 8052 |
| list | ConnectGzip | 5020 | 193 | 297 | 457 | 780 | 262 | 46265 | 493 | 947 |
| list | ConnectSessionGzip | 4774 | 204 | 304 | 469 | 772 | 275 | 46281 | 491 | 946 |
| list | ConnectZstd | 6121 | 144 | 258 | 436 | 850 | 215 | 51621 | 492 | 906 |
| list | ConnectSessionZstd | 5843 | 164 | 259 | 428 | 812 | 225 | 50109 | 490 | 905 |
| large | ParentZstd | 948 | 1004 | 1507 | 1698 | 1885 | 1134 | 307119 | 128 | 1368 |
| large | ReaderZstd | 1088 | 850 | 1307 | 1468 | 1738 | 995 | 321632 | 128 | 1361 |
| large | Gate | 1235 | 767 | 1148 | 1320 | 1508 | 935 | 277778 | 128 | 172676 |
| large | GatePacked | 825 | 1134 | 1687 | 1876 | 2111 | 1341 | 259122 | 129 | 127700 |
| large | GateZstd | 961 | 989 | 1415 | 1674 | 1898 | 1122 | 310340 | 128 | 1368 |
| large | Connect | 1365 | 697 | 1074 | 1289 | 1431 | 1093 | 406763 | 5312 | 121047 |
| large | ConnectSession | 1305 | 743 | 1158 | 1379 | 1888 | 1149 | 405455 | 5310 | 121046 |
| large | ConnectGzip | 862 | 1101 | 1633 | 1875 | 2264 | 1355 | 409757 | 5347 | 5385 |
| large | ConnectSessionGzip | 869 | 1087 | 1595 | 1827 | 2148 | 1342 | 391303 | 5345 | 5384 |
| large | ConnectZstd | 1133 | 838 | 1205 | 1534 | 2133 | 1038 | 503916 | 5302 | 4248 |
| large | ConnectSessionZstd | 1172 | 784 | 1195 | 1508 | 2091 | 1000 | 499277 | 5300 | 4247 |
| stream32 | ParentZstd | 1267 | 765 | 1186 | 1541 | 1953 | 1786 | 316374 | 5182 | 10848 |
| stream32 | ParentTypedZstd | 1373 | 703 | 1077 | 1433 | 1756 | 1612 | 234011 | 2377 | 10795 |
| stream32 | ReaderTypedZstd | 1432 | 681 | 1020 | 1389 | 1727 | 1565 | 234421 | 2374 | 10749 |
| stream32 | Gate | 1487 | 605 | 1124 | 1451 | 1785 | 1453 | 318855 | 5182 | 80782 |
| stream32 | GatePacked | 1347 | 693 | 1231 | 1673 | 1974 | 1673 | 319034 | 5185 | 57533 |
| stream32 | GateZstd | 1309 | 740 | 1111 | 1502 | 1757 | 1714 | 316628 | 5183 | 10852 |
| stream32 | Connect | 2551 | 376 | 639 | 815 | 1107 | 828 | 148200 | 2880 | 47515 |
| stream32 | ConnectSession | 2468 | 389 | 678 | 939 | 1243 | 846 | 147660 | 2874 | 47507 |
| stream32 | ConnectGzip | 1438 | 679 | 1003 | 1318 | 2050 | 1206 | 219041 | 2879 | 5670 |
| stream32 | ConnectSessionGzip | 1434 | 696 | 980 | 1351 | 1988 | 1212 | 216843 | 2871 | 5668 |
| stream32 | ConnectZstd | 1998 | 481 | 756 | 1150 | 2193 | 943 | 233857 | 2867 | 4475 |
| stream32 | ConnectSessionZstd | 1974 | 488 | 759 | 1183 | 2048 | 961 | 239752 | 2859 | 4475 |
| stream32 | GateTyped | 1682 | 557 | 939 | 1261 | 1673 | 1283 | 236755 | 2370 | 80691 |
| stream32 | GateTypedPacked | 1466 | 652 | 1070 | 1440 | 2104 | 1535 | 236233 | 2375 | 57477 |
| stream32 | GateTypedZstd | 1393 | 706 | 1048 | 1439 | 2192 | 1607 | 234211 | 2378 | 10809 |
