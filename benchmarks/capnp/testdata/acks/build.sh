set -eu
work=$1
dir=benchmarks/capnp/testdata/acks
git archive HEAD packages/core-go packages/catalog/go benchmarks/capnp | tar -x -C "$work"
go -C "$work/benchmarks/capnp" test -c -o "$work/stock" .
cp -R "$(go -C benchmarks/capnp list -m -f '{{.Dir}}' capnproto.org/go/capnp/v3)" "$work/capnp"
chmod u+w "$work/capnp/rpc"
cp "$dir"/*.go "$work/capnp/rpc/"
(cd "$work" && git apply --unidiff-zero --no-index -p1) < "$dir/acks.patch"
for module in benchmarks/capnp packages/core-go; do
  go -C "$work/$module" mod edit -replace="capnproto.org/go/capnp/v3=$work/capnp"
done
go -C "$work/benchmarks/capnp" test -c -o "$work/acks" .
