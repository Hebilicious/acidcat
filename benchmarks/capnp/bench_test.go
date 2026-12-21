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
	"connectrpc.com/connect"
	"golang.org/x/net/http2"
	"golang.org/x/net/http2/h2c"
	"google.golang.org/protobuf/proto"
	"os"
	"strconv"
	"sync/atomic"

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
	UID string `json:"uid" acidcat:"minLength=1"`
}

type destinationJSON struct {
	YKm  float64 `json:"yKm"`
	Name string  `json:"name"`
	XKm  float64 `json:"xKm"`
}

type shipmentJSON struct {
	DistanceKm  int64           `json:"distanceKm"`
	PickupAt    int64           `json:"pickupAt"`
	Packaging   string          `json:"packaging" acidcat:"enum=bag|tube|pallet|crate|carton|pouch|envelope|case"`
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
	return populateShipment(shipment, sampleShipmentJSON.Shipment)
}

func populateShipment(shipment capnpgen.Shipment, src shipmentJSON) error {
	shipment.SetDistanceKm(src.DistanceKm)
	shipment.SetPickupAt(src.PickupAt)
	shipment.SetPackaging(capnpgen.PackagingFromString(src.Packaging))
	if err := shipment.SetName(src.Name); err != nil {
		return err
	}
	if err := shipment.SetUid(src.UID); err != nil {
		return err
	}
	dest, err := shipment.NewDestination()
	if err != nil {
		return err
	}
	dest.SetYKm(src.Destination.YKm)
	dest.SetXKm(src.Destination.XKm)
	return dest.SetName(src.Destination.Name)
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

func TestShipmentWireSizes(t *testing.T) {
	for _, n := range []int{1, 64, 1024} {
		list, pb := shipments(n)
		data, err := marshalCapnp(false, func(seg *capnp.Segment) error {
			root, err := capnpgen.NewRootShipmentListOutput(seg)
			if err != nil {
				return err
			}
			items, err := root.NewItems(int32(len(list.Items)))
			if err != nil {
				return err
			}
			for i, src := range list.Items {
				if err := populateShipment(items.At(i), src); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%d records: unpacked %d B, protobuf %d B", n, len(data), proto.Size(pb))
	}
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

func buildParcelApp(streamCount int, calls *atomic.Int64) *acidcat.Application[struct{}] {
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
			).Audience("api").Run(func(_ context.Context, in sorterStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (sorterStatusJSON, error) {
				if calls != nil {
					calls.Add(1)
				}
				status := sampleSorterJSON
				status.UID = in.UID
				return status, nil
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

func benchmarkConnections(b *testing.B, transport string, events int, setup func(*testing.B, bool) func()) {
	for _, mode := range []string{"Fresh", "Persistent"} {
		persistent := mode == "Persistent"
		if persistent && events != 0 && transport == "HTTP" {
			continue
		}
		b.Run(mode+"/"+transport, func(b *testing.B) {
			run := setup(b, persistent)
			run()
			for b.Loop() {
				run()
			}
			rate := float64(b.N) / b.Elapsed().Seconds()
			if events == 0 {
				b.ReportMetric(rate, "calls/s")
			} else {
				b.ReportMetric(rate*float64(events), "events/s")
			}
		})
	}
}

func BenchmarkUnaryRPC_SorterStatus_ConnectRPC(b *testing.B) {
	for _, transport := range []string{"HTTP1", "H2C"} {
		benchmarkConnections(b, transport, 0, func(b *testing.B, persistent bool) func() {
			url, hc, stop := startConnectServer(b, 0, transport == "H2C")
			b.Cleanup(stop)
			b.Cleanup(hc.CloseIdleConnections)
			client := connect.NewClient[parcelpb.GetSorterStatusRequest, parcelpb.SorterStatus](hc, url+"/parcel.v1.ParcelService/GetSorterStatus")
			ctx := context.Background()
			req := connect.NewRequest(&parcelpb.GetSorterStatusRequest{Uid: sampleSorterJSON.UID})
			return func() {
				resp, err := client.CallUnary(ctx, req)
				if !persistent {
					hc.CloseIdleConnections()
				}
				if err != nil {
					b.Fatal(err)
				}
				if resp.Msg.GetUid() != sampleSorterJSON.UID {
					b.Fatal("wrong sorter")
				}
			}
		})
	}
}

const eventCount = 1000

var transports = []string{"HTTP", "CapnpGeneric", "CapnpTyped", "CapnpTypedActiveCall"}

type parcelClient struct {
	invoke func(context.Context, string, any) acidcat.Outcome
	stream func(context.Context, func(acidcat.Occurrence))
}

func startParcelServer(tb testing.TB, transport string, app *acidcat.Application[struct{}], persistent bool) parcelClient {
	tb.Helper()
	input := map[string]any{"shipmentUid": sampleTrackingUpdateJSON.ShipmentUID}
	if transport == "HTTP" {
		srv := httptest.NewServer(httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api", BufferLimit: eventCount}))
		srv.Config.SetKeepAlivesEnabled(persistent)
		tb.Cleanup(srv.Close)
		client, err := httpapi.NewClient(srv.URL)
		if err != nil {
			tb.Fatal(err)
		}
		return parcelClient{client.Invoke, func(ctx context.Context, receive func(acidcat.Occurrence)) {
			sub, cf := client.Events(httpapi.EventTransportWebSocket).Subscribe(ctx, "tracking.updated", input, acidcat.SubscribeOptions{})
			if cf != nil {
				tb.Fatal(cf)
			}
			for {
				occ, ok, err := sub.Next(ctx)
				if err != nil {
					tb.Fatal(err)
				}
				if !ok {
					return
				}
				receive(occ)
			}
		}}
	}
	var bindings *capnpapi.Bindings
	if transport == "CapnpTyped" || transport == "CapnpTypedActiveCall" {
		data, err := os.ReadFile("acidcatgen/parcel.bindings.json")
		if err != nil {
			tb.Fatal(err)
		}
		bindings, err = capnpapi.ParseBindings(data, "api")
		if err != nil {
			tb.Fatal(err)
		}
	}
	server := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target: "api", Mode: capnpapi.ModeDirect, Bindings: bindings, BufferLimit: eventCount,
	})
	served, err := capnpapi.Serve(server, capnpapi.ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = served.Close(context.Background()) })
	dial := func(ctx context.Context) *capnpapi.Client {
		c, err := capnpapi.Dial(ctx, capnpapi.DialOptions{Address: served.Address, Mode: capnpapi.ModeDirect, Bindings: bindings})
		if err != nil {
			tb.Fatal(err)
		}
		return c
	}
	var shared *capnpapi.Client
	if persistent {
		shared = dial(tb.Context())
		tb.Cleanup(func() { _ = shared.Close(context.Background()) })
	}
	acquire := func(ctx context.Context) (*capnpapi.Client, func()) {
		if shared != nil {
			return shared, func() {}
		}
		c := dial(ctx)
		return c, func() { _ = c.Close(ctx) }
	}
	return parcelClient{
		invoke: func(ctx context.Context, id string, input any) acidcat.Outcome {
			c, release := acquire(ctx)
			defer release()
			if transport == "CapnpTypedActiveCall" {
				ctx = tb.Context()
			}
			return c.Invoke(ctx, id, input)
		},
		stream: func(ctx context.Context, receive func(acidcat.Occurrence)) {
			c, release := acquire(ctx)
			defer release()
			sub, cf := c.Subscribe(ctx, "tracking.updated", input, acidcat.SubscribeOptions{})
			if cf != nil {
				tb.Fatal(cf)
			}
			defer sub.Cancel(ctx)
			for {
				occ, ok := sub.Next(ctx)
				if !ok {
					break
				}
				receive(occ)
			}
			if err := sub.Err(); err != nil {
				tb.Fatal(err)
			}
		},
	}
}

func payload(t *testing.T, want any) []byte {
	t.Helper()
	expected, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	var value any
	if err := json.Unmarshal(expected, &value); err != nil {
		t.Fatal(err)
	}
	canonical, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return canonical
}

func checkPayload(t *testing.T, got any, want []byte) {
	t.Helper()
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(raw, want) {
		t.Fatalf("got %s, want %s", raw, want)
	}
}

func TestParcelDispatch(t *testing.T) {
	for _, transport := range transports {
		t.Run(transport, func(t *testing.T) {
			var calls atomic.Int64
			client := startParcelServer(t, transport, buildParcelApp(eventCount, &calls), true)
			ctx := context.Background()
			bad := client.invoke(ctx, "sorter.status.get", map[string]any{"uid": ""})
			if bad.Kind != acidcat.OutcomeCallFailure || bad.CallFailure.Kind != acidcat.KindInvalidInput || calls.Load() != 0 {
				t.Fatalf("invalid request: %+v, calls %d", bad, calls.Load())
			}
			want := sampleSorterJSON
			want.UID = "sorter-test-42"
			out := client.invoke(ctx, "sorter.status.get", map[string]any{"uid": want.UID})
			if out.Kind != acidcat.OutcomeValue || calls.Load() != 1 {
				t.Fatalf("valid request: %+v, calls %d", out, calls.Load())
			}
			checkPayload(t, out.Value, payload(t, want))
			if transport == "CapnpTypedActiveCall" {
				return
			}
			update := payload(t, sampleTrackingUpdateJSON)
			count := 0
			client.stream(ctx, func(occ acidcat.Occurrence) {
				count++
				if occ.Name != "tracking.updated" || occ.Truncated || occ.Cursor != strconv.Itoa(count) {
					t.Fatalf("event %d: %+v", count, occ)
				}
				checkPayload(t, occ.Data, update)
			})
			if count != eventCount {
				t.Fatalf("got %d events, want %d", count, eventCount)
			}
		})
	}
}

func BenchmarkUnaryRPC_SorterStatus_AcidCat(b *testing.B) {
	for _, transport := range transports {
		benchmarkConnections(b, transport, 0, func(b *testing.B, persistent bool) func() {
			client := startParcelServer(b, transport, buildParcelApp(0, nil), persistent)
			input := map[string]any{"uid": sampleSorterJSON.UID}
			ctx := context.Background()
			return func() {
				out := client.invoke(ctx, "sorter.status.get", input)
				if out.Kind != acidcat.OutcomeValue {
					b.Fatal(out.CallFailure)
				}
				if value, ok := out.Value.(map[string]any); !ok || value["uid"] != sampleSorterJSON.UID {
					b.Fatal("wrong sorter")
				}
			}
		})
	}
}

func BenchmarkStream1000_AcidCat(b *testing.B) {
	for _, transport := range transports {
		if transport == "CapnpTypedActiveCall" {
			continue
		}
		benchmarkConnections(b, transport, eventCount, func(b *testing.B, persistent bool) func() {
			client := startParcelServer(b, transport, buildParcelApp(eventCount, nil), persistent)
			ctx := b.Context()
			return func() {
				got := 0
				client.stream(ctx, func(occ acidcat.Occurrence) {
					if occ.Truncated {
						b.Fatal("truncated stream")
					}
					got++
				})
				if got != eventCount {
					b.Fatalf("got %d events, want %d", got, eventCount)
				}
			}
		})
	}
}

func BenchmarkStream1000_ConnectRPC_Protobuf_H2C(b *testing.B) {
	benchmarkConnections(b, "H2C", eventCount, func(b *testing.B, persistent bool) func() {
		url, hc, stop := startConnectServer(b, eventCount, true)
		b.Cleanup(stop)
		b.Cleanup(hc.CloseIdleConnections)
		client := connect.NewClient[parcelpb.WatchTrackingRequest, parcelpb.TrackingUpdate](
			hc, url+"/parcel.v1.ParcelService/WatchTracking",
		)
		ctx := b.Context()
		return func() {
			stream, err := client.CallServerStream(ctx, connect.NewRequest(&parcelpb.WatchTrackingRequest{ShipmentUid: sampleTrackingUpdateJSON.ShipmentUID}))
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
			if !persistent {
				hc.CloseIdleConnections()
			}
			if got != eventCount {
				b.Fatalf("expected %d, got %d", eventCount, got)
			}
		}
	})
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

	app := buildParcelApp(0, nil)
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
