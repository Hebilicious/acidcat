package capnpbench_test

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"capnproto.org/go/capnp/v3"
	"capnproto.org/go/capnp/v3/rpc"
	"connectrpc.com/connect"
	"golang.org/x/net/http2"
	"golang.org/x/net/http2/h2c"
	"google.golang.org/protobuf/proto"

	"github.com/Hebilicious/acidcat/benchmarks/capnp/capnpgen"
	parcelpb "github.com/Hebilicious/acidcat/benchmarks/capnp/proto"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
)

type beltJSON struct {
	LoadKg   float64 `json:"loadKg"`
	SpeedMps float64 `json:"speedMps"`
}

type scaleJSON struct {
	TareKg  float64 `json:"tareKg"`
	GrossKg float64 `json:"grossKg"`
}

type sizeJSON struct {
	HeightCm float64 `json:"heightCm"`
	LengthCm float64 `json:"lengthCm"`
	WidthCm  float64 `json:"widthCm"`
}

type sorterCapabilitiesJSON struct {
	SupportsAutoFeed        bool `json:"supportsAutoFeed"`
	SupportsBatchSort       bool `json:"supportsBatchSort"`
	SupportsBarcodeScan     bool `json:"supportsBarcodeScan"`
	SupportsBinAlerts       bool `json:"supportsBinAlerts"`
	SupportsBulkMail        bool `json:"supportsBulkMail"`
	SupportsWeightRange     bool `json:"supportsWeightRange"`
	SupportsLabelPrint      bool `json:"supportsLabelPrint"`
	SupportsBagging         bool `json:"supportsBagging"`
	SupportsRejectLane      bool `json:"supportsRejectLane"`
	SupportsManualSort      bool `json:"supportsManualSort"`
	SupportsColdChain       bool `json:"supportsColdChain"`
	SupportsCustoms         bool `json:"supportsCustoms"`
	SupportsDamageScan      bool `json:"supportsDamageScan"`
	SupportsDimensionScan   bool `json:"supportsDimensionScan"`
	SupportsDoubleFeedCheck bool `json:"supportsDoubleFeedCheck"`
	SupportsFragileGoods    bool `json:"supportsFragileGoods"`
	SupportsHeavyGoods      bool `json:"supportsHeavyGoods"`
}

type sorterWeightRangeJSON struct {
	MaximumKg float64 `json:"maximumKg"`
	MinimumKg float64 `json:"minimumKg"`
}

type sorterStatusJSON struct {
	SortMode     string                 `json:"sortMode"`
	Capabilities sorterCapabilitiesJSON `json:"capabilities"`
	Online       bool                   `json:"online"`
	Belt         beltJSON               `json:"belt"`
	Size         sizeJSON               `json:"size"`
	Scale        scaleJSON              `json:"scale"`
	WeightRange  sorterWeightRangeJSON  `json:"weightRange"`
	Paused       bool                   `json:"paused"`
	FeedSide     string                 `json:"feedSide"`
	Diverting    bool                   `json:"diverting"`
	State        string                 `json:"state"`
	Timestamp    int64                  `json:"timestamp"`
	Scanning     bool                   `json:"scanning"`
	ServiceClass string                 `json:"serviceClass"`
	UID          string                 `json:"uid"`
}

type sorterStatusGetInput struct {
	UID string `json:"uid"`
}

type destinationJSON struct {
	YKm  float64 `json:"yKm"`
	Name string  `json:"name"`
	XKm  float64 `json:"xKm"`
}

type shipmentJSON struct {
	DistanceKm  int64           `json:"distanceKm"`
	PickupAt    int64           `json:"pickupAt"`
	Packaging   string          `json:"packaging"`
	Name        string          `json:"name"`
	Destination destinationJSON `json:"destination"`
	UID         string          `json:"uid"`
}

type shipmentRouteInput struct {
	Urgency  string       `json:"urgency"`
	Shipment shipmentJSON `json:"shipment"`
	Network  string       `json:"network"`
}

type trackingUpdateJSON struct {
	DeliveredAt *int64  `json:"deliveredAt,omitempty"`
	ScannedAt   int64   `json:"scannedAt"`
	Error       *string `json:"error,omitempty"`
	Name        string  `json:"name"`
	ScanNumber  int64   `json:"scanNumber"`
	ShipmentUID string  `json:"shipmentUid"`
	DepartedAt  *int64  `json:"departedAt,omitempty"`
	Status      string  `json:"status"`
	UID         string  `json:"uid"`
	ReportedAt  int64   `json:"reportedAt"`
}

type trackingUpdatedInput struct {
	ShipmentUID string `json:"shipmentUid"`
}

type authInput struct {
	Token string `json:"token"`
}

type authOutput struct {
	SessionToken string `json:"sessionToken"`
}

func int64Ptr(v int64) *int64 { return &v }

var (
	sampleSorterJSON = sorterStatusJSON{
		SortMode: "postalCode",
		Capabilities: sorterCapabilitiesJSON{
			SupportsAutoFeed:        true,
			SupportsBatchSort:       true,
			SupportsBarcodeScan:     true,
			SupportsBinAlerts:       true,
			SupportsBulkMail:        true,
			SupportsWeightRange:     true,
			SupportsLabelPrint:      true,
			SupportsBagging:         true,
			SupportsRejectLane:      true,
			SupportsManualSort:      true,
			SupportsColdChain:       true,
			SupportsCustoms:         true,
			SupportsDamageScan:      true,
			SupportsDimensionScan:   true,
			SupportsDoubleFeedCheck: true,
			SupportsFragileGoods:    true,
			SupportsHeavyGoods:      true,
		},
		Online: true,
		Belt: beltJSON{
			LoadKg:   8.625,
			SpeedMps: 2.125,
		},
		Size: sizeJSON{
			HeightCm: 32.25,
			LengthCm: 54.75,
			WidthCm:  43.125,
		},
		Scale: scaleJSON{
			TareKg:  0.125,
			GrossKg: 8.75,
		},
		WeightRange: sorterWeightRangeJSON{
			MaximumKg: 35.5,
			MinimumKg: 0.05,
		},
		Paused:       false,
		FeedSide:     "left",
		Diverting:    false,
		State:        "sorting",
		Timestamp:    1838764800000,
		Scanning:     true,
		ServiceClass: "express",
		UID:          "sorter-hub-007",
	}

	sampleSorterPB = &parcelpb.SorterStatus{
		Uid:          "sorter-hub-007",
		State:        parcelpb.SorterState_SORTER_STATE_SORTING,
		Online:       true,
		Diverting:    false,
		Scanning:     true,
		Paused:       false,
		FeedSide:     parcelpb.FeedSide_FEED_SIDE_LEFT,
		ServiceClass: parcelpb.ServiceClass_SERVICE_CLASS_EXPRESS,
		SortMode:     parcelpb.SortMode_SORT_MODE_POSTAL_CODE,
		Belt: &parcelpb.BeltMetrics{
			SpeedMps: 2.125,
			LoadKg:   8.625,
		},
		Scale: &parcelpb.ScaleMetrics{
			GrossKg: 8.75,
			TareKg:  0.125,
		},
		Size: &parcelpb.ParcelSize{
			LengthCm: 54.75,
			WidthCm:  43.125,
			HeightCm: 32.25,
		},
		Capabilities: &parcelpb.SorterCapabilities{
			SupportsBatchSort:       true,
			SupportsBulkMail:        true,
			SupportsDamageScan:      true,
			SupportsColdChain:       true,
			SupportsDimensionScan:   true,
			SupportsCustoms:         true,
			SupportsDoubleFeedCheck: true,
			SupportsFragileGoods:    true,
			SupportsBagging:         true,
			SupportsLabelPrint:      true,
			SupportsBinAlerts:       true,
			SupportsManualSort:      true,
			SupportsBarcodeScan:     true,
			SupportsHeavyGoods:      true,
			SupportsAutoFeed:        true,
			SupportsWeightRange:     true,
			SupportsRejectLane:      true,
		},
		WeightRange: &parcelpb.SorterWeightRange{
			MinimumKg: 0.05,
			MaximumKg: 35.5,
		},
		Timestamp: 1838764800000,
	}

	sampleShipmentJSON = shipmentRouteInput{
		Urgency: "rush",
		Network: "domestic",
		Shipment: shipmentJSON{
			DistanceKm: 275,
			PickupAt:   1838769000000,
			Packaging:  "carton",
			Name:       "Carton of recycled notebooks",
			Destination: destinationJSON{
				YKm:  8.625,
				Name: "Hub Seven",
				XKm:  2.125,
			},
			UID: "shipment-2028-0407-NORTH-00000000926",
		},
	}

	sampleShipmentPB = &parcelpb.RouteShipmentRequest{
		Urgency: parcelpb.Urgency_URGENCY_RUSH,
		Network: parcelpb.Network_NETWORK_DOMESTIC,
		Shipment: &parcelpb.Shipment{
			Name: "Carton of recycled notebooks",
			Uid:  "shipment-2028-0407-NORTH-00000000926",
			Destination: &parcelpb.Destination{
				Name: "Hub Seven",
				XKm:  2.125,
				YKm:  8.625,
			},
			PickupAt:   1838769000000,
			DistanceKm: 275,
			Packaging:  parcelpb.Packaging_PACKAGING_CARTON,
		},
	}

	sampleTrackingUpdateJSON = trackingUpdateJSON{
		ScannedAt:   1838764800000,
		Name:        "departed-hub",
		ScanNumber:  1,
		ShipmentUID: "shipment-2028-0407-NORTH-00000000926",
		DepartedAt:  int64Ptr(1838764800120),
		Status:      "inTransit",
		UID:         "scan-2028-0407-NORTH-00000000926-002",
		ReportedAt:  1838764800550,
	}

	sampleTrackingUpdatePB = &parcelpb.TrackingUpdate{
		Uid:         "scan-2028-0407-NORTH-00000000926-002",
		ShipmentUid: "shipment-2028-0407-NORTH-00000000926",
		Name:        "departed-hub",
		Status:      parcelpb.TrackingUpdateStatus_TRACKING_UPDATE_STATUS_IN_TRANSIT,
		ScanNumber:  1,
		DepartedAt:  int64Ptr(1838764800120),
		ScannedAt:   1838764800000,
		ReportedAt:  1838764800550,
	}
)

func populateSorterStatusCapnp(ms capnpgen.SorterStatus) error {
	ms.SetSortMode(capnpgen.SortMode_postalCode)
	ms.SetOnline(true)
	ms.SetPaused(false)
	ms.SetFeedSide(capnpgen.FeedSide_left)
	ms.SetDiverting(false)
	ms.SetState(capnpgen.SorterState_sorting)
	ms.SetTimestamp(1838764800000)
	ms.SetScanning(true)
	ms.SetServiceClass(capnpgen.ServiceClass_express)
	if err := ms.SetUid("sorter-hub-007"); err != nil {
		return err
	}
	belt, err := ms.NewBelt()
	if err != nil {
		return err
	}
	belt.SetLoadKg(8.625)
	belt.SetSpeedMps(2.125)
	scale, err := ms.NewScale()
	if err != nil {
		return err
	}
	scale.SetTareKg(0.125)
	scale.SetGrossKg(8.75)
	size, err := ms.NewSize()
	if err != nil {
		return err
	}
	size.SetHeightCm(32.25)
	size.SetLengthCm(54.75)
	size.SetWidthCm(43.125)
	caps, err := ms.NewCapabilities()
	if err != nil {
		return err
	}
	caps.SetSupportsAutoFeed(true)
	caps.SetSupportsBatchSort(true)
	caps.SetSupportsBarcodeScan(true)
	caps.SetSupportsBinAlerts(true)
	caps.SetSupportsBulkMail(true)
	caps.SetSupportsWeightRange(true)
	caps.SetSupportsLabelPrint(true)
	caps.SetSupportsBagging(true)
	caps.SetSupportsRejectLane(true)
	caps.SetSupportsManualSort(true)
	caps.SetSupportsColdChain(true)
	caps.SetSupportsCustoms(true)
	caps.SetSupportsDamageScan(true)
	caps.SetSupportsDimensionScan(true)
	caps.SetSupportsDoubleFeedCheck(true)
	caps.SetSupportsFragileGoods(true)
	caps.SetSupportsHeavyGoods(true)
	lim, err := ms.NewWeightRange()
	if err != nil {
		return err
	}
	lim.SetMaximumKg(35.5)
	lim.SetMinimumKg(0.05)
	return nil
}

func populateShipmentRouteCapnp(req capnpgen.ShipmentRouteInput) error {
	req.SetUrgency(capnpgen.Urgency_rush)
	req.SetNetwork(capnpgen.Network_domestic)
	shipment, err := req.NewShipment()
	if err != nil {
		return err
	}
	shipment.SetDistanceKm(275)
	shipment.SetPickupAt(1838769000000)
	shipment.SetPackaging(capnpgen.Packaging_carton)
	if err := shipment.SetName("Carton of recycled notebooks"); err != nil {
		return err
	}
	if err := shipment.SetUid("shipment-2028-0407-NORTH-00000000926"); err != nil {
		return err
	}
	dest, err := shipment.NewDestination()
	if err != nil {
		return err
	}
	dest.SetYKm(8.625)
	dest.SetXKm(2.125)
	return dest.SetName("Hub Seven")
}

func populateTrackingUpdateCapnp(st capnpgen.TrackingUpdate) error {
	st.SetScannedAt(1838764800000)
	if err := st.SetName("departed-hub"); err != nil {
		return err
	}
	st.SetScanNumber(1)
	if err := st.SetShipmentUid("shipment-2028-0407-NORTH-00000000926"); err != nil {
		return err
	}
	st.SetDepartedAt(1838764800120)
	st.SetHasDepartedAt(true)
	st.SetStatus(capnpgen.TrackingUpdateStatus_inTransit)
	if err := st.SetUid("scan-2028-0407-NORTH-00000000926-002"); err != nil {
		return err
	}
	st.SetReportedAt(1838764800550)
	return nil
}

func marshalCapnp(packed bool, build func(*capnp.Segment) error) ([]byte, error) {
	msg, seg, err := capnp.NewMessage(capnp.SingleSegment(nil))
	if err != nil {
		return nil, err
	}
	if err := build(seg); err != nil {
		return nil, err
	}
	if packed {
		return msg.MarshalPacked()
	}
	return msg.Marshal()
}

func TestWireSizes(t *testing.T) {
	pbSorter, err := proto.Marshal(sampleSorterPB)
	if err != nil {
		t.Fatal(err)
	}
	jsonSorter, err := json.Marshal(sampleSorterJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2SorterRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		ms, err := capnpgen.NewRootSorterStatus(seg)
		if err != nil {
			return err
		}
		return populateSorterStatusCapnp(ms)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2SorterPacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		ms, err := capnpgen.NewRootSorterStatus(seg)
		if err != nil {
			return err
		}
		return populateSorterStatusCapnp(ms)
	})
	if err != nil {
		t.Fatal(err)
	}

	pbShipment, err := proto.Marshal(sampleShipmentPB)
	if err != nil {
		t.Fatal(err)
	}
	jsonShipment, err := json.Marshal(sampleShipmentJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2ShipmentRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		req, err := capnpgen.NewRootShipmentRouteInput(seg)
		if err != nil {
			return err
		}
		return populateShipmentRouteCapnp(req)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2ShipmentPacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		req, err := capnpgen.NewRootShipmentRouteInput(seg)
		if err != nil {
			return err
		}
		return populateShipmentRouteCapnp(req)
	})
	if err != nil {
		t.Fatal(err)
	}

	pbTrackingUpdate, err := proto.Marshal(sampleTrackingUpdatePB)
	if err != nil {
		t.Fatal(err)
	}
	jsonTrackingUpdate, err := json.Marshal(sampleTrackingUpdateJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2TrackingUpdateRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		st, err := capnpgen.NewRootTrackingUpdate(seg)
		if err != nil {
			return err
		}
		return populateTrackingUpdateCapnp(st)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2TrackingUpdatePacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		st, err := capnpgen.NewRootTrackingUpdate(seg)
		if err != nil {
			return err
		}
		return populateTrackingUpdateCapnp(st)
	})
	if err != nil {
		t.Fatal(err)
	}

	t.Logf("\nWire payload sizes (bytes):\n"+
		"| Payload | Protobuf | AcidCat JSON | Cap'n Proto L2 (unpacked) | Cap'n Proto L2 (packed) |\n"+
		"| --- | ---: | ---: | ---: | ---: |\n"+
		"| SorterStatus | %d | %d | %d | %d |\n"+
		"| RouteShipmentRequest | %d | %d | %d | %d |\n"+
		"| TrackingUpdate | %d | %d | %d | %d |",
		len(pbSorter), len(jsonSorter), len(capnpL2SorterRaw), len(capnpL2SorterPacked),
		len(pbShipment), len(jsonShipment), len(capnpL2ShipmentRaw), len(capnpL2ShipmentPacked),
		len(pbTrackingUpdate), len(jsonTrackingUpdate), len(capnpL2TrackingUpdateRaw), len(capnpL2TrackingUpdatePacked),
	)
}

func BenchmarkSerialize_SorterStatus_Protobuf(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := proto.Marshal(sampleSorterPB)
		if err != nil {
			b.Fatal(err)
		}
		var out parcelpb.SorterStatus
		if err := proto.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.GetBelt().GetSpeedMps() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_SorterStatus_JSON(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := json.Marshal(sampleSorterJSON)
		if err != nil {
			b.Fatal(err)
		}
		var out sorterStatusJSON
		if err := json.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.Belt.SpeedMps == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_SorterStatus_CapnpL2_Unpacked(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
			ms, err := capnpgen.NewRootSorterStatus(seg)
			if err != nil {
				return err
			}
			return populateSorterStatusCapnp(ms)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.Unmarshal(raw)
		if err != nil {
			b.Fatal(err)
		}
		ms, err := capnpgen.ReadRootSorterStatus(msg)
		if err != nil {
			b.Fatal(err)
		}
		belt, err := ms.Belt()
		if err != nil || belt.SpeedMps() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_SorterStatus_CapnpL2_Packed(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(true, func(seg *capnp.Segment) error {
			ms, err := capnpgen.NewRootSorterStatus(seg)
			if err != nil {
				return err
			}
			return populateSorterStatusCapnp(ms)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.UnmarshalPacked(raw)
		if err != nil {
			b.Fatal(err)
		}
		ms, err := capnpgen.ReadRootSorterStatus(msg)
		if err != nil {
			b.Fatal(err)
		}
		belt, err := ms.Belt()
		if err != nil || belt.SpeedMps() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_TrackingUpdate_Protobuf(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := proto.Marshal(sampleTrackingUpdatePB)
		if err != nil {
			b.Fatal(err)
		}
		var out parcelpb.TrackingUpdate
		if err := proto.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.GetScanNumber() != 1 {
			b.Fatal("bad tracking update")
		}
	}
}

func BenchmarkSerialize_TrackingUpdate_JSON(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := json.Marshal(sampleTrackingUpdateJSON)
		if err != nil {
			b.Fatal(err)
		}
		var out trackingUpdateJSON
		if err := json.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.ScanNumber != 1 {
			b.Fatal("bad tracking update")
		}
	}
}

func BenchmarkSerialize_TrackingUpdate_CapnpL2_Unpacked(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
			st, err := capnpgen.NewRootTrackingUpdate(seg)
			if err != nil {
				return err
			}
			return populateTrackingUpdateCapnp(st)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.Unmarshal(raw)
		if err != nil {
			b.Fatal(err)
		}
		st, err := capnpgen.ReadRootTrackingUpdate(msg)
		if err != nil || st.ScanNumber() != 1 {
			b.Fatal("bad tracking update")
		}
	}
}

func buildParcelApp(streamCount int) *acidcat.Application[struct{}] {
	app, err := acidcat.NewApp[struct{}]().
		Title("Parcel benchmark").
		Target("api", "http", "capnp").
		Capability(
			acidcat.NewCapability[struct{}, authInput, authOutput, acidcat.NoFailure](
				"auth.session", "Authenticate a session.",
			).Audience("api").Run(func(_ context.Context, _ authInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (authOutput, error) {
				return authOutput{SessionToken: "ok-session"}, nil
			}),
		).
		Capability(
			acidcat.NewCapability[struct{}, sorterStatusGetInput, sorterStatusJSON, acidcat.NoFailure](
				"sorter.status.get", "Read the status of a parcel sorter.",
			).Audience("api").Run(func(_ context.Context, _ sorterStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (sorterStatusJSON, error) {
				return sampleSorterJSON, nil
			}),
		).
		Event(
			acidcat.NewEvent[struct{}, trackingUpdatedInput, trackingUpdateJSON](
				"tracking.updated", "A tracking update arrives when a shipment is scanned.",
			).Audience("api").Subscribe(func(ctx context.Context, _ trackingUpdatedInput, _ *acidcat.Subscription[struct{}], emit func(acidcat.Emitted[trackingUpdateJSON]) error) error {
				for i := range streamCount {
					if ctx.Err() != nil {
						return nil
					}
					cursor := fmt.Sprintf("%d", i+1)
					if err := emit(acidcat.Emitted[trackingUpdateJSON]{
						Data:      sampleTrackingUpdateJSON,
						CursorVal: &cursor,
					}); err != nil {
						return err
					}
				}
				return nil
			}),
		).
		Build()
	if err != nil {
		panic(err)
	}
	return app
}

func startConnectServer(tb testing.TB, streamCount int, useH2C bool) (string, *http.Client, func()) {
	tb.Helper()
	mux := http.NewServeMux()
	mux.Handle("/parcel.v1.ParcelService/Authenticate", connect.NewUnaryHandler(
		"/parcel.v1.ParcelService/Authenticate",
		func(_ context.Context, _ *connect.Request[parcelpb.AuthenticateRequest]) (*connect.Response[parcelpb.AuthenticateResponse], error) {
			return connect.NewResponse(&parcelpb.AuthenticateResponse{SessionToken: "ok-session"}), nil
		},
	))
	mux.Handle("/parcel.v1.ParcelService/GetSorterStatus", connect.NewUnaryHandler(
		"/parcel.v1.ParcelService/GetSorterStatus",
		func(_ context.Context, _ *connect.Request[parcelpb.GetSorterStatusRequest]) (*connect.Response[parcelpb.SorterStatus], error) {
			return connect.NewResponse(sampleSorterPB), nil
		},
	))
	mux.Handle("/parcel.v1.ParcelService/WatchTracking", connect.NewServerStreamHandler(
		"/parcel.v1.ParcelService/WatchTracking",
		func(_ context.Context, _ *connect.Request[parcelpb.WatchTrackingRequest], stream *connect.ServerStream[parcelpb.TrackingUpdate]) error {
			for range streamCount {
				if err := stream.Send(sampleTrackingUpdatePB); err != nil {
					return err
				}
			}
			return nil
		},
	))

	var handler http.Handler = mux
	if useH2C {
		handler = h2c.NewHandler(mux, &http2.Server{})
	}
	srv := httptest.NewServer(handler)
	var httpClient *http.Client
	if useH2C {
		httpClient = &http.Client{
			Transport: &http2.Transport{
				AllowHTTP: true,
				DialTLSContext: func(ctx context.Context, network, addr string, _ *tls.Config) (net.Conn, error) {
					var d net.Dialer
					return d.DialContext(ctx, network, addr)
				},
			},
		}
	} else {
		httpClient = srv.Client()
	}
	return srv.URL, httpClient, srv.Close
}

type typedSorterCallServer struct{}

func (typedSorterCallServer) Wait(_ context.Context, call capnpgen.SorterStatusGetCall_wait) error {
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	out, err := res.NewOutcome()
	if err != nil {
		return err
	}
	ms, err := out.NewValue()
	if err != nil {
		return err
	}
	return populateSorterStatusCapnp(ms)
}

func (typedSorterCallServer) Cancel(_ context.Context, _ capnpgen.SorterStatusGetCall_cancel) error {
	return nil
}

type typedSubHandle struct{}

func (typedSubHandle) Cancel(_ context.Context, _ capnpgen.AcidCatSubscriptionHandle_cancel) error {
	return nil
}

type typedApiServer struct {
	streamCount int
}

func (typedApiServer) SorterStatusGet(_ context.Context, call capnpgen.ApiService_sorterStatusGet) error {
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	return res.SetCall(capnpgen.SorterStatusGetCall_ServerToClient(typedSorterCallServer{}))
}

func (typedApiServer) ShipmentRoute(_ context.Context, _ capnpgen.ApiService_shipmentRoute) error {
	return nil
}

func (s typedApiServer) SubscribeTrackingUpdated(_ context.Context, call capnpgen.ApiService_subscribeTrackingUpdated) error {
	sink := call.Args().Sink().AddRef()
	res, err := call.AllocResults()
	if err != nil {
		sink.Release()
		return err
	}
	sr, err := res.NewResult()
	if err != nil {
		sink.Release()
		return err
	}
	if err := sr.SetHandle(capnpgen.AcidCatSubscriptionHandle_ServerToClient(typedSubHandle{})); err != nil {
		sink.Release()
		return err
	}
	go func() {
		defer sink.Release()
		bg := context.Background()
		for i := range s.streamCount {
			err := sink.Occurrence(bg, func(p capnpgen.TrackingUpdatedSink_occurrence_Params) error {
				occ, err := p.NewOccurrence()
				if err != nil {
					return err
				}
				if err := occ.SetEventId(fmt.Sprintf("%d", i+1)); err != nil {
					return err
				}
				if err := occ.SetName("tracking.updated"); err != nil {
					return err
				}
				st, err := occ.NewData()
				if err != nil {
					return err
				}
				return populateTrackingUpdateCapnp(st)
			})
			if err != nil {
				return
			}
		}
		_ = sink.WaitStreaming()
		f, rel := sink.End(bg, func(p capnpgen.TrackingUpdatedSink_end_Params) error {
			end, err := p.NewResult()
			if err != nil {
				return err
			}
			end.SetComplete()
			return nil
		})
		_, _ = f.Struct()
		rel()
	}()
	return nil
}

func startTypedCapnpServer(tb testing.TB, streamCount int) (capnpgen.ApiService, func()) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatal(err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			srv := capnpgen.ApiService_ServerToClient(typedApiServer{streamCount: streamCount})
			conn := rpc.NewConn(rpc.NewStreamTransport(c), &rpc.Options{
				BootstrapClient: capnp.Client(srv),
			})
			go func() {
				<-conn.Done()
			}()
		}
	}()
	dialConn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		_ = ln.Close()
		tb.Fatal(err)
	}
	rpcConn := rpc.NewConn(rpc.NewStreamTransport(dialConn), nil)
	client := capnpgen.ApiService(rpcConn.Bootstrap(context.Background()))
	return client, func() {
		client.Release()
		_ = rpcConn.Close()
		_ = ln.Close()
	}
}

func BenchmarkUnaryRPC_SorterStatus_ConnectRPC_HTTP1(b *testing.B) {
	url, hc, stop := startConnectServer(b, 0, false)
	defer stop()
	client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.SorterStatus](
		hc, url+"/parcel.v1.ParcelService/GetSorterStatus",
	)
	ctx := context.Background()
	req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "sorter-hub-007"})
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		resp, err := client.CallUnary(ctx, req)
		if err != nil || resp.Msg.GetUid() == "" {
			b.Fatal(err)
		}
	}
}

func BenchmarkUnaryRPC_SorterStatus_ConnectRPC_H2C(b *testing.B) {
	url, hc, stop := startConnectServer(b, 0, true)
	defer stop()
	client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.SorterStatus](
		hc, url+"/parcel.v1.ParcelService/GetSorterStatus",
	)
	ctx := context.Background()
	req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "sorter-hub-007"})
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		resp, err := client.CallUnary(ctx, req)
		if err != nil || resp.Msg.GetUid() == "" {
			b.Fatal(err)
		}
	}
}

func BenchmarkUnaryRPC_SorterStatus_AcidCat_HTTP_JSON(b *testing.B) {
	app := buildParcelApp(0)
	surf := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	srv := httptest.NewServer(surf)
	defer srv.Close()
	client, err := httpapi.NewClient(srv.URL)
	if err != nil {
		b.Fatal(err)
	}
	ctx := context.Background()
	in := map[string]any{"uid": "sorter-hub-007"}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		out := client.Invoke(ctx, "sorter.status.get", in)
		if out.Kind != acidcat.OutcomeValue {
			b.Fatalf("unexpected outcome: %+v", out)
		}
	}
}

func BenchmarkUnaryRPC_SorterStatus_AcidCat_Capnp_Layer1(b *testing.B) {
	app := buildParcelApp(0)
	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target:  "api",
		Context: struct{}{},
	})
	served, err := capnpapi.Serve(srv, capnpapi.ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = served.Close(context.Background()) }()
	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{Address: served.Address})
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = client.Close(context.Background()) }()
	ctx := context.Background()
	in := map[string]any{"uid": "sorter-hub-007"}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		out := client.Invoke(ctx, "sorter.status.get", in)
		if out.Kind != acidcat.OutcomeValue {
			b.Fatalf("unexpected outcome: %+v", out)
		}
	}
}

func BenchmarkUnaryRPC_SorterStatus_AcidCat_Capnp_Layer2_Typed(b *testing.B) {
	client, stop := startTypedCapnpServer(b, 0)
	defer stop()
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		callFut, relCall := client.SorterStatusGet(ctx, func(p capnpgen.ApiService_sorterStatusGet_Params) error {
			in, err := p.NewInput()
			if err != nil {
				return err
			}
			return in.SetUid("sorter-hub-007")
		})
		waitFut, relWait := callFut.Call().Wait(ctx, nil)
		res, err := waitFut.Struct()
		if err != nil {
			b.Fatal(err)
		}
		out, err := res.Outcome()
		if err != nil || out.Which() != capnpgen.SorterStatusGetOutcome_Which_value {
			b.Fatal(err)
		}
		relWait()
		relCall()
	}
}

type typedTrackingUpdateSink struct {
	count int
	done  chan struct{}
	once  sync.Once
}

func (s *typedTrackingUpdateSink) Occurrence(_ context.Context, call capnpgen.TrackingUpdatedSink_occurrence) error {
	occ, err := call.Args().Occurrence()
	if err != nil {
		return err
	}
	st, err := occ.Data()
	if err != nil {
		return err
	}
	if st.ScanNumber() == 1 {
		s.count++
	}
	return nil
}

func (s *typedTrackingUpdateSink) End(_ context.Context, _ capnpgen.TrackingUpdatedSink_end) error {
	s.once.Do(func() { close(s.done) })
	return nil
}

func BenchmarkStream1000_ConnectRPC_Protobuf_H2C(b *testing.B) {
	const N = 1000
	url, hc, stop := startConnectServer(b, N, true)
	defer stop()
	client := connect.NewClient[parcelpb.WatchTrackingRequest, parcelpb.TrackingUpdate](
		hc, url+"/parcel.v1.ParcelService/WatchTracking",
	)
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		stream, err := client.CallServerStream(ctx, connect.NewRequest(&parcelpb.WatchTrackingRequest{ShipmentUid: "shipment-2028-0407-NORTH-00000000926"}))
		if err != nil {
			b.Fatal(err)
		}
		got := 0
		for stream.Receive() {
			if stream.Msg().GetScanNumber() == 1 {
				got++
			}
		}
		if err := stream.Err(); err != nil {
			b.Fatal(err)
		}
		_ = stream.Close()
		if got != N {
			b.Fatalf("expected %d, got %d", N, got)
		}
	}
}

func BenchmarkStream1000_AcidCat_HTTP_WebSocket_JSON(b *testing.B) {
	const N = 1000
	app := buildParcelApp(N)
	surf := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	srv := httptest.NewServer(surf)
	defer srv.Close()
	client, err := httpapi.NewClient(srv.URL)
	if err != nil {
		b.Fatal(err)
	}
	client = client.Events(httpapi.EventTransportWebSocket)
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		occs, cf := client.Subscribe(ctx, "tracking.updated", map[string]any{"shipmentUid": "shipment-2028-0407-NORTH-00000000926"}, acidcat.SubscribeOptions{})
		if cf != nil {
			b.Fatalf("subscribe failed: %+v", cf)
		}
		got := 0
		for {
			_, ok, err := occs.Next(ctx)
			if err != nil {
				b.Fatal(err)
			}
			if !ok {
				break
			}
			got++
		}
		if got != N {
			b.Fatalf("expected %d, got %d", N, got)
		}
	}
}

func BenchmarkStream1000_AcidCat_Capnp_Layer1_EventSink(b *testing.B) {
	const N = 1000
	app := buildParcelApp(N)
	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target:      "api",
		Context:     struct{}{},
		BufferLimit: 2048,
	})
	served, err := capnpapi.Serve(srv, capnpapi.ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = served.Close(context.Background()) }()
	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{Address: served.Address})
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = client.Close(context.Background()) }()
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		sub, cf := client.Subscribe(ctx, "tracking.updated", map[string]any{"shipmentUid": "shipment-2028-0407-NORTH-00000000926"}, acidcat.SubscribeOptions{})
		if cf != nil {
			b.Fatalf("subscribe failed: %+v", cf)
		}
		got := 0
		for {
			_, ok := sub.Next(ctx)
			if !ok {
				break
			}
			got++
		}
		if err := sub.Err(); err != nil {
			b.Fatal(err)
		}
		if got != N {
			b.Fatalf("expected %d, got %d", N, got)
		}
	}
}

func BenchmarkStream1000_AcidCat_Capnp_Layer2_TypedSink(b *testing.B) {
	const N = 1000
	client, stop := startTypedCapnpServer(b, N)
	defer stop()
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		sinkImpl := &typedTrackingUpdateSink{done: make(chan struct{})}
		sink := capnpgen.TrackingUpdatedSink_ServerToClient(sinkImpl)
		f, rel := client.SubscribeTrackingUpdated(ctx, func(p capnpgen.ApiService_subscribeTrackingUpdated_Params) error {
			in, err := p.NewInput()
			if err != nil {
				return err
			}
			if err := in.SetShipmentUid("shipment-2028-0407-NORTH-00000000926"); err != nil {
				return err
			}
			return p.SetSink(sink)
		})
		res, err := f.Struct()
		if err != nil {
			rel()
			b.Fatal(err)
		}
		sr, err := res.Result()
		if err != nil || sr.Which() != capnpgen.AcidCatSubscribeResult_Which_handle {
			rel()
			b.Fatal(err)
		}
		<-sinkImpl.done
		rel()
		if sinkImpl.count != N {
			b.Fatalf("expected %d, got %d", N, sinkImpl.count)
		}
	}
}

func startLatencyProxy(tb testing.TB, targetAddr string, oneWay time.Duration) (string, func()) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatal(err)
	}
	type delayedChunk struct {
		data      []byte
		deliverAt time.Time
	}
	delayCopy := func(dst io.Writer, src io.Reader) {
		ch := make(chan delayedChunk, 256)
		go func() {
			for item := range ch {
				if wait := time.Until(item.deliverAt); wait > 0 {
					time.Sleep(wait)
				}
				if _, werr := dst.Write(item.data); werr != nil {
					return
				}
			}
		}()
		defer close(ch)
		buf := make([]byte, 32*1024)
		for {
			n, err := src.Read(buf)
			if n > 0 {
				ch <- delayedChunk{
					data:      bytes.Clone(buf[:n]),
					deliverAt: time.Now().Add(oneWay),
				}
			}
			if err != nil {
				return
			}
		}
	}
	go func() {
		for {
			clientConn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(cc net.Conn) {
				defer func() { _ = cc.Close() }()
				upstream, err := net.Dial("tcp", targetAddr)
				if err != nil {
					return
				}
				defer func() { _ = upstream.Close() }()
				var wg sync.WaitGroup
				wg.Add(2)
				go func() {
					defer wg.Done()
					delayCopy(upstream, cc)
				}()
				go func() {
					defer wg.Done()
					delayCopy(cc, upstream)
				}()
				wg.Wait()
			}(clientConn)
		}
	}()
	return ln.Addr().String(), func() { _ = ln.Close() }
}

func TestPipeliningLatency(t *testing.T) {
	const oneWay = 5 * time.Millisecond
	const trials = 5
	ctx := context.Background()

	connectURL, _, stopConnect := startConnectServer(t, 0, true)
	defer stopConnect()
	connectTarget := connectURL[len("http://"):]
	connectProxy, stopConnectProxy := startLatencyProxy(t, connectTarget, oneWay)
	defer stopConnectProxy()
	h2Client := &http.Client{
		Transport: &http2.Transport{
			AllowHTTP: true,
			DialTLSContext: func(ctx context.Context, network, addr string, _ *tls.Config) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, network, addr)
			},
		},
	}
	authConnect := connect.NewClient[parcelpb.AuthenticateRequest, parcelpb.AuthenticateResponse](
		h2Client, "http://"+connectProxy+"/parcel.v1.ParcelService/Authenticate",
	)
	statusConnect := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.SorterStatus](
		h2Client, "http://"+connectProxy+"/parcel.v1.ParcelService/GetSorterStatus",
	)
	if _, err := authConnect.CallUnary(ctx, connect.NewRequest(&parcelpb.AuthenticateRequest{Token: "secret"})); err != nil {
		t.Fatal(err)
	}
	var connectTotal time.Duration
	for range trials {
		start := time.Now()
		if _, err := authConnect.CallUnary(ctx, connect.NewRequest(&parcelpb.AuthenticateRequest{Token: "secret"})); err != nil {
			t.Fatal(err)
		}
		if _, err := statusConnect.CallUnary(ctx, connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: "sorter-hub-007"})); err != nil {
			t.Fatal(err)
		}
		connectTotal += time.Since(start)
	}

	app := buildParcelApp(0)
	httpSurf := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	httpSrv := httptest.NewServer(httpSurf)
	defer httpSrv.Close()
	httpProxy, stopHTTPProxy := startLatencyProxy(t, httpSrv.URL[len("http://"):], oneWay)
	defer stopHTTPProxy()
	acidHTTP, err := httpapi.NewClient("http://" + httpProxy)
	if err != nil {
		t.Fatal(err)
	}
	_ = acidHTTP.Invoke(ctx, "auth.session", map[string]any{"token": "secret"})
	var httpTotal time.Duration
	for range trials {
		start := time.Now()
		if out := acidHTTP.Invoke(ctx, "auth.session", map[string]any{"token": "secret"}); out.Kind != acidcat.OutcomeValue {
			t.Fatalf("http auth failed: %+v", out)
		}
		if out := acidHTTP.Invoke(ctx, "sorter.status.get", map[string]any{"uid": "sorter-hub-007"}); out.Kind != acidcat.OutcomeValue {
			t.Fatalf("http status failed: %+v", out)
		}
		httpTotal += time.Since(start)
	}

	capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target: "api",
		Mode:   capnpapi.ModeGate,
		Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (struct{}, *capnpapi.AuthRefusal, error) {
			if req.BearerToken == "secret" {
				return struct{}{}, nil, nil
			}
			return struct{}{}, &capnpapi.AuthRefusal{Status: 401, Message: "denied"}, nil
		},
	})
	served, err := capnpapi.Serve(capnpSrv, capnpapi.ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = served.Close(context.Background()) }()
	capnpProxy, stopCapnpProxy := startLatencyProxy(t, served.Address, oneWay)
	defer stopCapnpProxy()

	var capnpTotal time.Duration
	for range trials {
		c, err := capnpapi.Dial(ctx, capnpapi.DialOptions{
			Address:     capnpProxy,
			Mode:        capnpapi.ModeGate,
			BearerToken: "secret",
		})
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		out := c.Invoke(ctx, "sorter.status.get", map[string]any{"uid": "sorter-hub-007"})
		elapsed := time.Since(start)
		_ = c.Close(ctx)
		if out.Kind != acidcat.OutcomeValue {
			t.Fatalf("capnp pipelined call failed: %+v", out)
		}
		capnpTotal += elapsed
	}

	t.Logf("\nTwo-call Auth + GetSorterStatus latency over simulated %v RTT (avg of %d trials):\n"+
		"  Connect-RPC (Protobuf H2C, 2 RTT):      %v\n"+
		"  AcidCat HTTP/JSON (2 RTT):              %v\n"+
		"  AcidCat Cap'n Proto Gate (1 RTT pipe):  %v",
		2*oneWay, trials,
		connectTotal/trials,
		httpTotal/trials,
		capnpTotal/trials,
	)
}
