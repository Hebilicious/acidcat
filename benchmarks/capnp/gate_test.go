package capnpbench_test

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http/httptest"
	"os"
	"reflect"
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

func connectShipments(tb testing.TB, list *parcelpb.ShipmentList) (*httptest.Server, func(context.Context) *parcelpb.ShipmentList) {
	const route = "/parcel.v1.ParcelService/ListShipments"
	handler := connect.NewUnaryHandler(route, func(ctx context.Context, req *connect.Request[parcelpb.GetSorterStatusRequest]) (*connect.Response[parcelpb.ShipmentList], error) {
		if req.Header().Get("Authorization") != "Bearer "+parcelToken {
			return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("invalid bearer"))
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
	s.EnableHTTP2 = true
	s.TLS = &tls.Config{MinVersion: tls.VersionTLS13}
	s.StartTLS()
	tb.Cleanup(s.Close)
	client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.ShipmentList](s.Client(), s.URL+route, connect.WithAcceptCompression("gzip", nil, nil))
	return s, func(ctx context.Context) *parcelpb.ShipmentList {
		req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "hub"})
		req.Header().Set("Authorization", "Bearer "+parcelToken)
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
	app, err := acidcat.NewApp[struct{}]().Title("Parcel").Target("api", "capnp").Capability(
		acidcat.NewCapability[struct{}, sorterStatusGetInput, shipmentList, acidcat.NoFailure]("shipment.list", "List shipments for a sorter.").Audience("api").Run(func(ctx context.Context, _ sorterStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (shipmentList, error) {
			return list, ctx.Err()
		})).Build()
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
		for _, name := range []string{"Connect", "AcidCat"} {
			b.Run(fmt.Sprintf("%s/%d", name, n), func(b *testing.B) {
				list, pb := shipments(n)
				server, call := connectShipments(b, pb)
				var run func(context.Context)
				if name == "Connect" {
					if !proto.Equal(call(b.Context()), pb) {
						b.Fatal("wrong Connect response")
					}
					run = func(ctx context.Context) { call(ctx) }
				} else {
					client := gateShipments(b, server, list)
					invoke := func(ctx context.Context) any {
						out := client.Invoke(ctx, "shipment.list", sorterStatusGetInput{UID: "hub"})
						if out.Kind != acidcat.OutcomeValue {
							b.Fatal(out.CallFailure)
						}
						return out.Value
					}
					raw, err := json.Marshal(invoke(b.Context()))
					var got shipmentList
					if err != nil || json.Unmarshal(raw, &got) != nil || !reflect.DeepEqual(got, list) {
						b.Fatalf("wrong typed response: %s", raw)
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
