package capnpbench_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	parcelpb "github.com/Hebilicious/acidcat/benchmarks/capnp/proto"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"google.golang.org/protobuf/proto"
)

const trackingCount = 256

type trackingRun func(context.Context, bool) error

func trackingEvents() ([]acidcat.Emitted[trackingUpdateJSON], []*parcelpb.TrackingOccurrence) {
	updates := make([]acidcat.Emitted[trackingUpdateJSON], trackingCount)
	messages := make([]*parcelpb.TrackingOccurrence, trackingCount)
	for i := range updates {
		id := strconv.Itoa(i + 1)
		ts := time.UnixMilli(sampleTrackingUpdateJSON.ScannedAt + int64(i)).UTC().Format("2006-01-02T15:04:05.000Z")
		update := sampleTrackingUpdateJSON
		update.ScanNumber = int64(i + 1)
		msg := proto.CloneOf(sampleTrackingUpdatePB)
		msg.ScanNumber = update.ScanNumber
		updates[i] = acidcat.Emit(update).EventID(id).Timestamp(ts).Cursor(id)
		messages[i] = &parcelpb.TrackingOccurrence{EventId: id, Name: "tracking.updated", Timestamp: ts, Cursor: id, Data: msg}
	}
	return updates, messages
}

func connectTracking[M any](t *testing.T, session bool, compression string, events []*parcelpb.TrackingOccurrence, batch int, pack func([]*parcelpb.TrackingOccurrence) *M) trackingRun {
	const route = "/parcel.v1.ParcelService/WatchTracking"
	handlers, options := responseCompression(compression)
	handler := connect.NewServerStreamHandler(route, func(ctx context.Context, req *connect.Request[parcelpb.WatchTrackingRequest], stream *connect.ServerStream[M]) error {
		if err := parcelAuth(ctx, req.Header(), session); err != nil {
			return err
		}
		for items := range slices.Chunk(events, batch) {
			for _, event := range items {
				if err := ctx.Err(); err != nil {
					return err
				}
				if event.EventId == "" || event.Data == nil || event.Data.Status < 1 || event.Data.Status > 5 {
					return errors.New("invalid tracking event")
				}
			}
			if err := stream.Send(pack(items)); err != nil {
				return err
			}
		}
		return nil
	}, handlers...)
	s := parcelTLS(t, handler, session)
	client := connect.NewClient[parcelpb.WatchTrackingRequest, M](s.Client(), s.URL+route, options...)
	return func(ctx context.Context, check bool) error {
		req := connect.NewRequest(&parcelpb.WatchTrackingRequest{ShipmentUid: sampleTrackingUpdatePB.ShipmentUid})
		if check || !session {
			req.Header().Set("Authorization", "Bearer "+parcelToken)
		}
		stream, err := client.CallServerStream(ctx, req)
		if err != nil {
			return err
		}
		defer stream.Close()
		n := 0
		for stream.Receive() {
			var items []*parcelpb.TrackingOccurrence
			switch msg := any(stream.Msg()).(type) {
			case *parcelpb.TrackingOccurrence:
				items = []*parcelpb.TrackingOccurrence{msg}
			case *parcelpb.TrackingBatch:
				items = msg.Items
			}
			if len(items) != batch {
				return fmt.Errorf("wrong tracking batch length %d", len(items))
			}
			for _, item := range items {
				if n >= len(events) || item.Cursor != events[n].Cursor || item.Truncated || check && !proto.Equal(item, events[n]) {
					return fmt.Errorf("wrong tracking event at %d", n)
				}
				n++
			}
		}
		if err := stream.Err(); err != nil {
			return err
		}
		if n != len(events) {
			return fmt.Errorf("got %d tracking events", n)
		}
		return nil
	}
}

func trackingBindings(t *testing.T, batch int) *capnpapi.Bindings {
	raw, err := os.ReadFile("acidcatgen/parcel.bindings.json")
	if err != nil {
		t.Fatal(err)
	}
	if batch == 1 {
		var doc map[string]any
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		api := doc["services"].(map[string]any)["api"].(map[string]any)
		methods := api["methods"].([]any)
		api["methods"] = slices.DeleteFunc(methods, func(m any) bool { return m.(map[string]any)["kind"] == "batch" })
		raw, err = json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
	}
	bindings, err := capnpapi.ParseBindings(raw, "api")
	if err != nil {
		t.Fatal(err)
	}
	return bindings
}

func gateTracking(t *testing.T, cert *httptest.Server, updates []acidcat.Emitted[trackingUpdateJSON], batch int, framing string) trackingRun {
	app, err := acidcat.NewApp[struct{}]().Title("Parcel").Target("api", "capnp").Event(
		acidcat.NewEvent[struct{}, trackingUpdatedInput, trackingUpdateJSON]("tracking.updated", "A tracking update arrives when a shipment is scanned.").Audience("api").Subscribe(func(ctx context.Context, _ trackingUpdatedInput, _ *acidcat.Subscription[struct{}], emit func(acidcat.Emitted[trackingUpdateJSON]) error) error {
			for _, event := range updates {
				if err := ctx.Err(); err != nil {
					return err
				}
				if err := emit(event); err != nil {
					return err
				}
			}
			return nil
		})).Build()
	if err != nil {
		t.Fatal(err)
	}
	mode, typed := strings.CutPrefix(framing, "GateTyped")
	if typed {
		framing = "Gate" + mode
	}
	dial := parcelDialer(t, cert, app, trackingBindings(t, batch), len(updates), batch, framing)
	client, err := dial(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close(context.Background()) })
	return func(ctx context.Context, check bool) error {
		input := trackingUpdatedInput{ShipmentUID: sampleTrackingUpdateJSON.ShipmentUID}
		var sub *capnpapi.Subscription
		var fail *acidcat.CallFailure
		if typed {
			sub, fail = capnpapi.SubscribeAs[trackingUpdateJSON](ctx, client, "tracking.updated", input, acidcat.SubscribeOptions{})
		} else {
			sub, fail = client.Subscribe(ctx, "tracking.updated", input, acidcat.SubscribeOptions{})
		}
		if fail != nil {
			return fail
		}
		defer sub.Cancel(ctx)
		n := 0
		for {
			item, ok := sub.Next(ctx)
			if !ok {
				break
			}
			if n >= len(updates) || item.Cursor != *updates[n].CursorVal || item.Truncated {
				return fmt.Errorf("wrong tracking event at %d", n)
			}
			if check {
				want := updates[n]
				if item.Name != "tracking.updated" || item.EventID != *want.EventIDVal || item.Timestamp != *want.TimestampVal {
					return fmt.Errorf("wrong tracking metadata at %d", n)
				}
				if typed {
					if !reflect.DeepEqual(item.Data, &want.Data) {
						return fmt.Errorf("wrong typed payload at %d", n)
					}
				} else {
					checkPayload(t, item.Data, payload(t, want.Data))
				}
			}
			n++
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := sub.Err(); err != nil {
			return err
		}
		if n != len(updates) {
			return fmt.Errorf("got %d tracking events", n)
		}
		return nil
	}
}

func TestTrackingLoad(t *testing.T) {
	var cfg struct {
		Client       string
		Batch, Count int
	}
	raw := os.Getenv("TRACKING_LOAD")
	if raw == "" {
		t.Skip("set TRACKING_LOAD to measure tracking streams")
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatal(err)
	}
	if cfg.Batch != 1 && cfg.Batch != 32 && cfg.Batch != 128 {
		t.Fatal("expected batch 1, 32 or 128")
	}
	updates, events := trackingEvents()
	var run trackingRun
	switch cfg.Client {
	case "Gate", "GateZstd", "GatePacked", "GateTyped", "GateTypedZstd", "GateTypedPacked", "GateZstdStream", "GateTypedZstdStream":
		run = gateTracking(t, parcelTLS(t, nil, false), updates, cfg.Batch, cfg.Client)
	case "Connect", "ConnectSession", "ConnectGzip", "ConnectSessionGzip", "ConnectZstd", "ConnectSessionZstd", "ConnectRawLitZstd", "ConnectSessionRawLitZstd":
		session := strings.HasPrefix(cfg.Client, "ConnectSession")
		if cfg.Batch == 1 {
			run = connectTracking(t, session, cfg.Client, events, 1, func(items []*parcelpb.TrackingOccurrence) *parcelpb.TrackingOccurrence { return items[0] })
		} else {
			run = connectTracking(t, session, cfg.Client, events, cfg.Batch, func(items []*parcelpb.TrackingOccurrence) *parcelpb.TrackingBatch {
				return &parcelpb.TrackingBatch{Items: items}
			})
		}
	default:
		t.Fatal("unknown tracking client")
	}
	call := func(check bool) error {
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		return run(ctx, check)
	}
	if err := call(true); err != nil {
		t.Fatal(err)
	}
	measureLoad(t, cfg.Count, 1, func() error { return call(false) })
}

func TestTrackingRecords(t *testing.T) {
	updates, _ := trackingEvents()
	empty := ""
	updates[0].Data.Error = &empty
	updates[0].Data.DepartedAt = nil
	updates[1].Data.DeliveredAt = int64Ptr(1<<54 + 1)
	updates[2].Data.DeliveredAt = int64Ptr(0)
	run := gateTracking(t, parcelTLS(t, nil, false), updates, 32, "GateTyped")
	if err := run(t.Context(), true); err != nil {
		t.Fatal(err)
	}
}
