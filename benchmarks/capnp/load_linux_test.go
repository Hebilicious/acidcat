package capnpbench_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"connectrpc.com/connect"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"google.golang.org/protobuf/proto"
)

func loopbackBytes(t *testing.T) uint64 {
	data, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(data)) {
		fields := strings.Fields(line)
		if len(fields) > 9 && fields[0] == "lo:" {
			n, err := strconv.ParseUint(fields[9], 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			return n
		}
	}
	t.Fatal("no loopback interface")
	return 0
}

func processCPU(t *testing.T) int64 {
	var r syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &r); err != nil {
		t.Fatal(err)
	}
	return r.Utime.Nano() + r.Stime.Nano()
}

func measureLoad(t *testing.T, count, workers int, call func() error) {
	t.Helper()
	if workers < 1 || count < workers {
		t.Fatal("invalid sample or worker count")
	}
	samples := make([]time.Duration, count)
	start := make(chan struct{})
	var ready, done sync.WaitGroup
	ready.Add(workers)
	for w := range workers {
		done.Go(func() {
			ready.Done()
			<-start
			for i := w; i < count; i += workers {
				before := time.Now()
				err := call()
				samples[i] = time.Since(before)
				if err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	ready.Wait()
	runtime.GC()
	var a, b runtime.MemStats
	wire := loopbackBytes(t)
	runtime.ReadMemStats(&a)
	cpu := processCPU(t)
	begin := time.Now()
	close(start)
	done.Wait()
	elapsed := time.Since(begin)
	cpu = processCPU(t) - cpu
	runtime.ReadMemStats(&b)
	wire = loopbackBytes(t) - wire
	if t.Failed() {
		return
	}
	slices.Sort(samples)
	percentile := func(permille int) float64 { return float64(samples[(count*permille-1)/1000]) / 1000 }
	n := float64(count)
	data, err := json.Marshal(map[string]any{
		"count": count, "workers": workers, "ops_s": n / elapsed.Seconds(), "cpu_us": float64(cpu) / 1000 / n,
		"p50_us": percentile(500), "p95_us": percentile(950), "p99_us": percentile(990), "p999_us": percentile(999),
		"heap_B": float64(b.TotalAlloc-a.TotalAlloc) / n, "allocs": float64(b.Mallocs-a.Mallocs) / n, "lo_B": float64(wire) / n,
	})
	if err != nil {
		t.Fatal(err)
	}
	fmt.Printf("LOAD %s\n", data)
}

func TestShipmentLoad(t *testing.T) {
	var config struct {
		Client                  string
		Records, Count, Workers int
		Cold, Finish, Cancel    bool
	}
	raw := os.Getenv("SHIPMENT_LOAD")
	if raw == "" {
		t.Skip("set SHIPMENT_LOAD to measure RPCs")
	}
	if err := json.Unmarshal([]byte(raw), &config); err != nil {
		t.Fatal(err)
	}
	list, pb := shipments(config.Records)
	if config.Records < 1 || (config.Cold || config.Cancel) && config.Workers != 1 {
		t.Fatal("invalid fixture")
	}
	session := strings.HasPrefix(config.Client, "ConnectSession")

	var call func(context.Context, bool) error
	var probe *cancelProbe
	if config.Cancel {
		probe = &cancelProbe{make(chan struct{}), make(chan struct{}, 1)}
	}
	server, connectCall := shipmentEndpoint(t, pb, session, config.Client, probe)
	switch config.Client {
	case "Connect", "ConnectSession", "ConnectGzip", "ConnectSessionGzip", "ConnectZstd", "ConnectSessionZstd", "ConnectRawLitZstd", "ConnectSessionRawLitZstd":
		if config.Finish {
			t.Fatal("Connect has no final response on cancellation")
		}
		call = func(ctx context.Context, check bool) error {
			if config.Cold {
				defer server.Client().CloseIdleConnections()
			}
			got, err := connectCall(ctx, config.Cold || check || !session)
			if config.Cancel {
				if connect.CodeOf(err) != connect.CodeCanceled {
					return fmt.Errorf("expected cancellation: %v", err)
				}
				return nil
			}
			if err != nil {
				return err
			}
			if len(got.Items) != config.Records || check && !proto.Equal(got, pb) {
				return fmt.Errorf("wrong protobuf result")
			}
			return nil
		}
	case "Gate", "GatePacked", "GateZstd", "GateZstdStream":
		dial := shipmentDialer(t, server, list, config.Finish, config.Client, probe)
		var client *capnpapi.Client
		if !config.Cold {
			var err error
			client, err = dial(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = client.Close(context.Background()) })
		}
		call = func(ctx context.Context, check bool) error {
			c := client
			if config.Cold {
				var err error
				c, err = dial(ctx)
				if err != nil {
					return err
				}
				defer c.Close(ctx)
			}
			var got shipmentList
			out := c.InvokeInto(ctx, "shipment.list", sorterStatusGetInput{UID: "hub"}, &got)
			if config.Cancel && !config.Finish {
				if out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindCancelled {
					return fmt.Errorf("expected cancellation: %+v", out)
				}
				return nil
			}
			if out.Kind != acidcat.OutcomeValue || len(got.Items) != config.Records || check && !reflect.DeepEqual(got, list) {
				return fmt.Errorf("wrong Gate result: %+v", out.CallFailure)
			}
			return nil
		}
	default:
		t.Fatal("unknown client")
	}
	run := func(check bool) error {
		ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
		defer stop()
		if config.Cancel {
			go func() {
				select {
				case <-probe.entered:
					stop()
				case <-ctx.Done():
				}
			}()
		}
		err := call(ctx, check)
		if err != nil {
			return err
		}
		if config.Cancel {
			if ctx.Err() != context.Canceled {
				return fmt.Errorf("cancellation signal missed")
			}
			select {
			case <-probe.stopped:
			case <-t.Context().Done():
				return t.Context().Err()
			}
		}
		return nil
	}
	if err := run(true); err != nil {
		t.Fatal(err)
	}
	measureLoad(t, config.Count, config.Workers, func() error { return run(false) })
}
