set -eu
work=$1
dir=benchmarks/capnp/testdata
sh "$dir/acks/build.sh" "$work"
git archive HEAD packages/cli/conformance | tar -x -C "$work"
chmod u+w "$work/capnp"
cp "$dir/reader/"*.go "$work/capnp/"
cp "$dir/delivery/"*.go "$work/capnp/rpc/"
for patch in reader/record delivery/delivery; do
  (cd "$work" && git apply --unidiff-zero --no-index -p1) < "$dir/$patch.patch"
done
go -C "$work/benchmarks/capnp" test -c -o "$work/delivery" .
