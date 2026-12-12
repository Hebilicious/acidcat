package capnpbench_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"math"
	"net"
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

func connectShipments(tb testing.TB, list *parcelpb.ShipmentList, session bool) (*httptest.Server, func(context.Context) *parcelpb.ShipmentList) {
	const route = "/parcel.v1.ParcelService/ListShipments"
	handler := connect.NewUnaryHandler(route, func(ctx context.Context, req *connect.Request[parcelpb.GetSorterStatusRequest]) (*connect.Response[parcelpb.ShipmentList], error) {
		var authenticated *atomic.Bool
		if session {
			authenticated = ctx.Value(parcelAuthKey{}).(*atomic.Bool)
		}
		if !session || !authenticated.Load() {
			if req.Header().Get("Authorization") != "Bearer "+parcelToken {
				return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("invalid bearer"))
			}
			if session {
				authenticated.Store(true)
			}
		}
		if req.Msg.Uid == "" {
			return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("empty uid"))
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
	})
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
	client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.ShipmentList](s.Client(), s.URL+route, connect.WithAcceptCompression("gzip", nil, nil))
	first := true
	return s, func(ctx context.Context) *parcelpb.ShipmentList {
		req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "hub"})
		if first || !session {
			req.Header().Set("Authorization", "Bearer "+parcelToken)
			first = false
		}
		res, err := client.CallUnary(ctx, req)
		if err != nil {
			tb.Fatal(err)
		}
		return res.Msg
	}
}

func gateShipments(tb testing.TB, cert *httptest.Server, list shipmentList) *capnpapi.Client {
	data, err := os.ReadFile("parcel.bindings.json")
	if err != nil {
		tb.Fatal(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		tb.Fatal(err)
	}
	appBuilder := acidcat.NewApp[struct{}]().Title("Parcel").Target("api", "capnp").Capability(
		acidcat.NewCapability[struct{}, sorterStatusGetInput, shipmentList, acidcat.NoFailure]("shipment.list", "List shipments for a sorter.").Audience("api").Run(func(ctx context.Context, _ sorterStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (shipmentList, error) {
			return list, ctx.Err()
		}))
	appBuilder.Capability(acidcat.NewCapability[struct{}, shipmentRouteInput, sorterStatusGetInput, acidcat.NoFailure]("shipment.route", "Route a shipment to its destination.").Audience("api").Run(func(_ context.Context, in shipmentRouteInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (sorterStatusGetInput, error) {
		return sorterStatusGetInput{UID: fmt.Sprint(in.Shipment.DistanceKm)}, nil
	}))
	app, err := appBuilder.Build()
	if err != nil {
		tb.Fatal(err)
	}
	server := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{Bindings: bindings, Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (struct{}, *capnpapi.AuthRefusal, error) {
		if req.BearerToken != parcelToken {
			return struct{}{}, &capnpapi.AuthRefusal{Status: 401, Message: "invalid bearer"}, nil
		}
		return struct{}{}, nil, nil
	}})
	served, err := capnpapi.Serve(server, capnpapi.ServeOptions{Address: "127.0.0.1:0", TLSConfig: &tls.Config{Certificates: cert.TLS.Certificates, MinVersion: tls.VersionTLS13}})
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = served.Close(context.Background()) })
	pool := x509.NewCertPool()
	pool.AddCert(cert.Certificate())
	client, err := capnpapi.Dial(tb.Context(), capnpapi.DialOptions{Address: served.Address, Bindings: bindings, BearerToken: parcelToken, TLSConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13}})
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = client.Close(context.Background()) })
	if status, err := client.Authenticate(tb.Context()); err != nil || status.Refused {
		tb.Fatalf("gate: %v %v", status, err)
	}
	return client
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
