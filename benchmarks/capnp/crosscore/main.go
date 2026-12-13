package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"connectrpc.com/connect"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"google.golang.org/protobuf/types/known/wrapperspb"
)

const (
	token        = "conform-token"
	route        = "/fixture.v1.Fixture/Echo"
	bindingsPath = ".tmp/crossbench/fixture.bindings.json"
)

type echo struct {
	Text string `json:"text"`
}
type authKey struct{}

func protocols() *http.Protocols {
	p := new(http.Protocols)
	p.SetUnencryptedHTTP2(true)
	return p
}

func serveConnect() error {
	var starts atomic.Uint64
	handler := connect.NewUnaryHandler(route, func(ctx context.Context, req *connect.Request[wrapperspb.StringValue]) (*connect.Response[wrapperspb.StringValue], error) {
		authenticated := ctx.Value(authKey{}).(*atomic.Bool)
		if !authenticated.Load() {
			if req.Header().Get("Authorization") != "Bearer "+token {
				return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("invalid bearer"))
			}
			authenticated.Store(true)
		}
		starts.Add(1)
		return connect.NewResponse(req.Msg), ctx.Err()
	})
	srv := http.Server{Handler: handler, Protocols: protocols(), ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
		return context.WithValue(ctx, authKey{}, new(atomic.Bool))
	}}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	fmt.Println(ln.Addr())
	return srv.Serve(ln)
}

type invoke func(context.Context, string) (string, error)

func start(ctx context.Context, core string) *exec.Cmd {
	switch core {
	case "Connect":
		return exec.CommandContext(ctx, os.Args[0], "-serve")
	case "Go":
		return exec.CommandContext(ctx, ".tmp/crossbench/go-fixture", "serve-capnp", "--bindings", bindingsPath)
	case "Rust":
		return exec.CommandContext(ctx, "packages/core-rust/target/release/examples/fixture", "serve-capnp", "--bindings", bindingsPath)
	default:
		return exec.CommandContext(ctx, "node", "benchmarks/src/cross-core.ts", core, bindingsPath)
	}
}

func measure(core string, bindings *capnpapi.Bindings, calls, warmup int) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	cmd := start(ctx, core)
	cmd.Stderr = os.Stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil {
		return err
	}
	addr := strings.TrimPrefix(strings.TrimSpace(line), "capnp://")
	var call invoke
	if core == "Connect" {
		transport := &http.Transport{Protocols: protocols(), DisableCompression: true}
		defer transport.CloseIdleConnections()
		c := connect.NewClient[wrapperspb.StringValue, wrapperspb.StringValue](&http.Client{Transport: transport}, "http://"+addr+route, connect.WithAcceptCompression("gzip", nil, nil))
		first := true
		call = func(ctx context.Context, text string) (string, error) {
			req := connect.NewRequest(wrapperspb.String(text))
			if first {
				req.Header().Set("Authorization", "Bearer "+token)
				first = false
			}
			res, err := c.CallUnary(ctx, req)
			if err != nil {
				return "", err
			}
			return res.Msg.Value, nil
		}
	} else {
		c, err := capnpapi.Dial(ctx, capnpapi.DialOptions{Address: addr, BearerToken: token, Bindings: bindings})
		if err != nil {
			return err
		}
		defer c.Close(ctx)
		auth, err := c.Authenticate(ctx)
		if err != nil {
			return err
		}
		if auth.Refused {
			return errors.New("authentication refused")
		}
		call = func(ctx context.Context, text string) (string, error) {
			var result echo
			out := c.InvokeInto(ctx, "fixture.echo", echo{Text: text}, &result)
			if out.Kind != acidcat.OutcomeValue {
				return "", fmt.Errorf("echo failed: %+v", out)
			}
			return result.Text, nil
		}
	}
	return sample(ctx, core, call, calls, warmup)
}

func sample(ctx context.Context, core string, call invoke, calls, warmup int) error {
	values := make([]string, calls+warmup)
	for i := range values {
		values[i] = fmt.Sprintf("parcel-%08d", i)
	}
	latencies := make([]time.Duration, calls)
	var start time.Time
	for i, value := range values {
		if i == warmup {
			start = time.Now()
		}
		begin := time.Now()
		request, stop := context.WithTimeout(ctx, time.Second)
		got, err := call(request, value)
		stop()
		elapsed := time.Since(begin)
		if err != nil {
			return err
		}
		if got != value {
			return fmt.Errorf("got %q, expected %q", got, value)
		}
		if i >= warmup {
			latencies[i-warmup] = elapsed
		}
	}
	duration := time.Since(start)
	slices.Sort(latencies)
	us := func(permille int) float64 { return float64(latencies[(permille*calls+999)/1000-1]) / 1000 }
	fmt.Printf("%s,%d,%.1f,%.1f,%.1f,%.1f,%.1f\n", core, calls, float64(calls)/duration.Seconds(), us(500), us(950), us(990), us(999))
	return nil
}

func main() {
	server := flag.Bool("serve", false, "serve the Connect control")
	calls := flag.Int("calls", 10000, "measured calls per server per round")
	warmup := flag.Int("warmup", 1000, "untimed calls per server per round")
	flag.Parse()
	if *server {
		panic(serveConnect())
	}
	if *calls < 1 || *warmup < 1 {
		panic("calls and warmup must be positive")
	}
	data, err := os.ReadFile(bindingsPath)
	if err != nil {
		panic(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		panic(err)
	}
	order := []string{"Go", "Rust", "Connect", "TypeScript", "Effect"}
	fmt.Println("server,calls,calls_per_s,p50_us,p95_us,p99_us,p999_us")
	for range 2 {
		for _, core := range order {
			if err := measure(core, bindings, *calls, *warmup); err != nil {
				panic(fmt.Errorf("%s: %w", core, err))
			}
		}
		slices.Reverse(order)
	}
}
