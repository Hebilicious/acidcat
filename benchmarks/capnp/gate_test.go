package capnpbench_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	parcelpb "github.com/Hebilicious/acidcat/benchmarks/capnp/proto"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"google.golang.org/protobuf/proto"
)

type shipmentList struct {
	Items []shipmentJSON `json:"items"`
}

const parcelToken = "parcel-client"

func shipments(n int) (shipmentList, *parcelpb.ShipmentList) {
	var list shipmentList
	pb := new(parcelpb.ShipmentList)
	for i := range n {
		item := sampleShipmentJSON.Shipment
		item.UID = fmt.Sprintf("%s-%d", item.UID, i)
		item.Destination.XKm += float64(i)
		list.Items = append(list.Items, item)
		msg := proto.CloneOf(sampleShipmentPB.Shipment)
		msg.Uid = item.UID
		msg.Destination.XKm = item.Destination.XKm
		pb.Items = append(pb.Items, msg)
	}
	return list, pb
}

type parcelAuthKey struct{}

type cancelProbe struct {
	entered chan struct{}
	stopped chan struct{}
}

func (p *cancelProbe) wait(ctx context.Context) {
	defer func() { p.stopped <- struct{}{} }()
	select {
	case p.entered <- struct{}{}:
		<-ctx.Done()
	case <-ctx.Done():
	}
}

func connectShipments(tb testing.TB, list *parcelpb.ShipmentList, session bool) (*httptest.Server, func(context.Context) *parcelpb.ShipmentList) {
	s, call := shipmentEndpoint(tb, list, session, "", nil)
	first := true
	return s, func(ctx context.Context) *parcelpb.ShipmentList {
		got, err := call(ctx, first || !session)
		first = false
		if err != nil {
			tb.Fatal(err)
		}
		return got
	}
}

func parcelAuth(ctx context.Context, header http.Header, session bool) error {
	var authenticated *atomic.Bool
	if session {
		authenticated = ctx.Value(parcelAuthKey{}).(*atomic.Bool)
	}
	if !session || !authenticated.Load() {
		if header.Get("Authorization") != "Bearer "+parcelToken {
			return connect.NewError(connect.CodeUnauthenticated, errors.New("invalid bearer"))
		}
		if session {
			authenticated.Store(true)
		}
	}
	return nil
}

func parcelTLS(tb testing.TB, handler http.Handler, session bool) *httptest.Server {
	s := httptest.NewUnstartedServer(handler)
	if session {
		s.Config.ConnContext = func(ctx context.Context, _ net.Conn) context.Context {
			return context.WithValue(ctx, parcelAuthKey{}, new(atomic.Bool))
		}
	}
	s.EnableHTTP2 = true
	s.TLS = &tls.Config{MinVersion: tls.VersionTLS13}
	s.StartTLS()
	tb.Cleanup(s.Close)
	return s
}

func shipmentEndpoint(tb testing.TB, list *parcelpb.ShipmentList, session bool, compression string, probe *cancelProbe) (*httptest.Server, func(context.Context, bool) (*parcelpb.ShipmentList, error)) {
	const route = "/parcel.v1.ParcelService/ListShipments"
	handlers, options := responseCompression(compression)
	handler := connect.NewUnaryHandler(route, func(ctx context.Context, req *connect.Request[parcelpb.GetSorterStatusRequest]) (*connect.Response[parcelpb.ShipmentList], error) {
		if err := parcelAuth(ctx, req.Header(), session); err != nil {
			return nil, err
		}
		if req.Msg.Uid == "" {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("empty uid"))
		}
		if probe != nil {
			probe.wait(ctx)
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		for _, x := range list.Items {
			d := x.GetDestination()
			if d == nil || math.IsNaN(d.XKm) || math.IsNaN(d.YKm) || math.IsInf(d.XKm, 0) || math.IsInf(d.YKm, 0) || x.Packaging < 1 || x.Packaging > 8 {
				return nil, connect.NewError(connect.CodeInternal, errors.New("invalid shipment"))
			}
		}
		return connect.NewResponse(list), nil
	}, handlers...)
	s := parcelTLS(tb, handler, session)
	client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.ShipmentList](s.Client(), s.URL+route, options...)
	return s, func(ctx context.Context, auth bool) (*parcelpb.ShipmentList, error) {
		req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "hub"})
		if auth {
			req.Header().Set("Authorization", "Bearer "+parcelToken)
		}
		res, err := client.CallUnary(ctx, req)
		if err != nil {
			return nil, err
		}
		return res.Msg, nil
	}
}

func gateShipments(tb testing.TB, cert *httptest.Server, list shipmentList) *capnpapi.Client {
	client, err := shipmentDialer(tb, cert, list, false, "", nil)(tb.Context())
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = client.Close(context.Background()) })
	return client
}

func shipmentDialer(tb testing.TB, cert *httptest.Server, list shipmentList, finish bool, framing string, probe *cancelProbe) func(context.Context) (*capnpapi.Client, error) {
	data, err := os.ReadFile("acidcatgen/parcel.bindings.json")
	if err != nil {
		tb.Fatal(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		tb.Fatal(err)
	}
	capability := acidcat.NewCapability[struct{}, sorterStatusGetInput, shipmentList, acidcat.NoFailure]("shipment.list", "List shipments for a sorter.").Audience("api")
	if finish {
		capability.FinishAfterCancel()
	}
	appBuilder := acidcat.NewApp[struct{}]().Title("Parcel").Target("api", "capnp").Capability(
		capability.Run(func(ctx context.Context, _ sorterStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (shipmentList, error) {
			if probe != nil {
				probe.wait(ctx)
				return list, nil
			}
			return list, ctx.Err()
		}))
	appBuilder.Capability(acidcat.NewCapability[struct{}, shipmentRouteInput, sorterStatusGetInput, acidcat.NoFailure]("shipment.route", "Route a shipment to its destination.").Audience("api").Run(func(_ context.Context, in shipmentRouteInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (sorterStatusGetInput, error) {
		return sorterStatusGetInput{UID: fmt.Sprint(in.Shipment.DistanceKm)}, nil
	}))
	app, err := appBuilder.Build()
	if err != nil {
		tb.Fatal(err)
	}
	return parcelDialer(tb, cert, app, bindings, 0, 0, framing)
}

func parcelDialer(tb testing.TB, cert *httptest.Server, app *acidcat.Application[struct{}], bindings *capnpapi.Bindings, buffer, batch int, framing string) func(context.Context) (*capnpapi.Client, error) {
	server := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{BufferLimit: buffer, BatchLimit: batch, Bindings: bindings, Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (struct{}, *capnpapi.AuthRefusal, error) {
		if req.BearerToken != parcelToken {
			return struct{}{}, &capnpapi.AuthRefusal{Status: 401, Message: "invalid bearer"}, nil
		}
		return struct{}{}, nil, nil
	}})
	served, err := capnpapi.Serve(server, capnpapi.ServeOptions{Packed: framing == "GatePacked", Zstd: framing == "GateZstd", ZstdStream: framing == "GateZstdStream", Address: "127.0.0.1:0", TLSConfig: &tls.Config{Certificates: cert.TLS.Certificates, MinVersion: tls.VersionTLS13}})
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = served.Close(context.Background()) })
	pool := x509.NewCertPool()
	pool.AddCert(cert.Certificate())
	opts := capnpapi.DialOptions{Packed: framing == "GatePacked", Zstd: framing == "GateZstd", ZstdStream: framing == "GateZstdStream", Address: served.Address, Bindings: bindings, BearerToken: parcelToken, TLSConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13}}
	return func(ctx context.Context) (*capnpapi.Client, error) {
		client, err := capnpapi.Dial(ctx, opts)
		if err != nil {
			return nil, err
		}
		if status, err := client.Authenticate(ctx); err != nil || status.Refused {
			_ = client.Close(ctx)
			return nil, fmt.Errorf("gate: %v %v", status, err)
		}
		return client, nil
	}
}

func BenchmarkGate(b *testing.B) {
	for _, n := range []int{1, 64} {
		for _, name := range []string{"Connect", "ConnectSession", "AcidCat"} {
			b.Run(fmt.Sprintf("%s/%d", name, n), func(b *testing.B) {
				list, pb := shipments(n)
				server, call := connectShipments(b, pb, name == "ConnectSession")
				var run func(context.Context)
				if name != "AcidCat" {
					if !proto.Equal(call(b.Context()), pb) {
						b.Fatal("wrong Connect response")
					}
					run = func(ctx context.Context) { call(ctx) }
				} else {
					client := gateShipments(b, server, list)
					invoke := func(ctx context.Context) shipmentList {
						var result shipmentList
						out := client.InvokeInto(ctx, "shipment.list", sorterStatusGetInput{UID: "hub"}, &result)
						if out.Kind != acidcat.OutcomeValue {
							b.Fatal(out.CallFailure)
						}
						return result
					}
					if got := invoke(b.Context()); !reflect.DeepEqual(got, list) {
						b.Fatalf("wrong typed response: %+v", got)
					}
					run = func(ctx context.Context) { invoke(ctx) }
				}
				b.ReportAllocs()
				for b.Loop() {
					ctx, cancel := context.WithTimeout(b.Context(), time.Second)
					run(ctx)
					cancel()
				}
			})
		}
	}
}

func TestGateRecords(t *testing.T) {
	list, pb := shipments(64)
	server, _ := connectShipments(t, pb, false)
	list.Items[63].DistanceKm = 1<<54 + 1
	client := gateShipments(t, server, list)
	route := sampleShipmentJSON
	route.Shipment.DistanceKm = 1<<54 + 1
	var routed sorterStatusGetInput
	if out := client.InvokeInto(t.Context(), "shipment.route", route, &routed); out.Kind != acidcat.OutcomeValue || routed.UID != fmt.Sprint(route.Shipment.DistanceKm) {
		t.Fatalf("lost nested input: %+v %+v", out, routed)
	}
	route.Shipment.Packaging = "invalid"
	if out := client.Invoke(t.Context(), "shipment.route", route); out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindInvalidInput {
		t.Fatalf("invalid nested enum: %+v", out)
	}
	var got shipmentList
	invoke := func(uid string) acidcat.Outcome {
		return client.InvokeInto(t.Context(), "shipment.list", sorterStatusGetInput{UID: uid}, &got)
	}
	if out := invoke("hub"); out.Kind != acidcat.OutcomeValue || out.Value != &got || !reflect.DeepEqual(got, list) {
		t.Fatalf("lost typed values: %+v", out)
	}
	if out := invoke(""); out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindInvalidInput {
		t.Fatalf("invalid input: %+v", out)
	}
	for _, bad := range []shipmentList{{}, {Items: []shipmentJSON{{Packaging: "invalid"}}}} {
		invalid := gateShipments(t, server, bad)
		out := invalid.InvokeInto(context.Background(), "shipment.list", sorterStatusGetInput{UID: "hub"}, &got)
		if out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindInternal || !reflect.DeepEqual(got, list) {
			t.Fatalf("invalid output: %+v", out)
		}
	}
}
