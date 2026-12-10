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
	observatorypb "github.com/Hebilicious/acidcat/benchmarks/capnp/proto"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
)

type equatorialJSON struct {
	Declination    float64 `json:"declination"`
	RightAscension float64 `json:"rightAscension"`
}

type horizontalJSON struct {
	Altitude float64 `json:"altitude"`
	Azimuth  float64 `json:"azimuth"`
}

type geographicJSON struct {
	Elevation float64 `json:"elevation"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

type mountCapabilitiesJSON struct {
	SupportsAxisRate             bool `json:"supportsAxisRate"`
	SupportsEquatorialCoordinate bool `json:"supportsEquatorialCoordinate"`
	SupportsGuideRate            bool `json:"supportsGuideRate"`
	SupportsHoming               bool `json:"supportsHoming"`
	SupportsHorizontalCoordinate bool `json:"supportsHorizontalCoordinate"`
	SupportsLimits               bool `json:"supportsLimits"`
	SupportsParking              bool `json:"supportsParking"`
	SupportsPierSide             bool `json:"supportsPierSide"`
	SupportsPointingModel        bool `json:"supportsPointingModel"`
	SupportsPulseGuiding         bool `json:"supportsPulseGuiding"`
	SupportsSlewByEquatorial     bool `json:"supportsSlewByEquatorial"`
	SupportsSlewByHorizontal     bool `json:"supportsSlewByHorizontal"`
	SupportsSlewToEquatorial     bool `json:"supportsSlewToEquatorial"`
	SupportsSlewToHorizontal     bool `json:"supportsSlewToHorizontal"`
	SupportsSyncToEquatorial     bool `json:"supportsSyncToEquatorial"`
	SupportsSyncToHorizontal     bool `json:"supportsSyncToHorizontal"`
	SupportsTrackingRates        bool `json:"supportsTrackingRates"`
}

type mountLimitsJSON struct {
	MaximumAltitude float64 `json:"maximumAltitude"`
	MinimumAltitude float64 `json:"minimumAltitude"`
}

type mountStatusJSON struct {
	AlignmentMode string                `json:"alignmentMode"`
	Capabilities  mountCapabilitiesJSON `json:"capabilities"`
	Connected     bool                  `json:"connected"`
	Equatorial    equatorialJSON        `json:"equatorial"`
	Geographic    geographicJSON        `json:"geographic"`
	Horizontal    horizontalJSON        `json:"horizontal"`
	Limits        mountLimitsJSON       `json:"limits"`
	Parked        bool                  `json:"parked"`
	PierSide      string                `json:"pierSide"`
	Slewing       bool                  `json:"slewing"`
	State         string                `json:"state"`
	Timestamp     int64                 `json:"timestamp"`
	Tracking      bool                  `json:"tracking"`
	TrackingRate  string                `json:"trackingRate"`
	UID           string                `json:"uid"`
}

type mountStatusGetInput struct {
	UID string `json:"uid"`
}

type observationJSON struct {
	Dec  float64 `json:"dec"`
	Name string  `json:"name"`
	RA   float64 `json:"ra"`
}

type taskJSON struct {
	Duration    int64           `json:"duration"`
	ExecuteAt   int64           `json:"executeAt"`
	Filter      string          `json:"filter"`
	Name        string          `json:"name"`
	Observation observationJSON `json:"observation"`
	UID         string          `json:"uid"`
}

type taskEnqueueInput struct {
	Priority string   `json:"priority"`
	Task     taskJSON `json:"task"`
	Topic    string   `json:"topic"`
}

type stepJSON struct {
	CompletedAt *int64  `json:"completedAt,omitempty"`
	CreatedAt   int64   `json:"createdAt"`
	Error       *string `json:"error,omitempty"`
	Name        string  `json:"name"`
	OnAttempt   int64   `json:"onAttempt"`
	ParentUID   string  `json:"parentUid"`
	StartedAt   *int64  `json:"startedAt,omitempty"`
	Status      string  `json:"status"`
	UID         string  `json:"uid"`
	UpdatedAt   int64   `json:"updatedAt"`
}

type stepChangedInput struct {
	ParentUID string `json:"parentUid"`
}

type authInput struct {
	Token string `json:"token"`
}

type authOutput struct {
	SessionToken string `json:"sessionToken"`
}

func int64Ptr(v int64) *int64 { return &v }

var (
	sampleMountJSON = mountStatusJSON{
		AlignmentMode: "germanPolar",
		Capabilities: mountCapabilitiesJSON{
			SupportsAxisRate:             true,
			SupportsEquatorialCoordinate: true,
			SupportsGuideRate:            true,
			SupportsHoming:               true,
			SupportsHorizontalCoordinate: true,
			SupportsLimits:               true,
			SupportsParking:              true,
			SupportsPierSide:             true,
			SupportsPointingModel:        true,
			SupportsPulseGuiding:         true,
			SupportsSlewByEquatorial:     true,
			SupportsSlewByHorizontal:     true,
			SupportsSlewToEquatorial:     true,
			SupportsSlewToHorizontal:     true,
			SupportsSyncToEquatorial:     true,
			SupportsSyncToHorizontal:     true,
			SupportsTrackingRates:        true,
		},
		Connected: true,
		Equatorial: equatorialJSON{
			Declination:    41.26875,
			RightAscension: 10.684708,
		},
		Geographic: geographicJSON{
			Elevation: 4205.0,
			Latitude:  19.820667,
			Longitude: -155.468056,
		},
		Horizontal: horizontalJSON{
			Altitude: 64.8125,
			Azimuth:  112.4375,
		},
		Limits: mountLimitsJSON{
			MaximumAltitude: 89.5,
			MinimumAltitude: 15.0,
		},
		Parked:       false,
		PierSide:     "east",
		Slewing:      false,
		State:        "ready",
		Timestamp:    1765411200000,
		Tracking:     true,
		TrackingRate: "sidereal",
		UID:          "mount-maunakea-01",
	}

	sampleMountPB = &observatorypb.MountStatus{
		Uid:           "mount-maunakea-01",
		State:         observatorypb.DeviceState_DEVICE_STATE_READY,
		Connected:     true,
		Slewing:       false,
		Tracking:      true,
		Parked:        false,
		PierSide:      observatorypb.PierSide_PIER_SIDE_EAST,
		TrackingRate:  observatorypb.TrackingRate_TRACKING_RATE_SIDEREAL,
		AlignmentMode: observatorypb.AlignmentMode_ALIGNMENT_MODE_GERMAN_POLAR,
		Equatorial: &observatorypb.EquatorialCoordinate{
			RightAscension: 10.684708,
			Declination:    41.26875,
		},
		Horizontal: &observatorypb.HorizontalCoordinate{
			Azimuth:  112.4375,
			Altitude: 64.8125,
		},
		Geographic: &observatorypb.GeographicCoordinate{
			Latitude:  19.820667,
			Longitude: -155.468056,
			Elevation: 4205.0,
		},
		Capabilities: &observatorypb.MountCapabilities{
			SupportsEquatorialCoordinate: true,
			SupportsHorizontalCoordinate: true,
			SupportsSlewToEquatorial:     true,
			SupportsSlewByEquatorial:     true,
			SupportsSlewToHorizontal:     true,
			SupportsSlewByHorizontal:     true,
			SupportsSyncToEquatorial:     true,
			SupportsSyncToHorizontal:     true,
			SupportsPierSide:             true,
			SupportsParking:              true,
			SupportsHoming:               true,
			SupportsPulseGuiding:         true,
			SupportsGuideRate:            true,
			SupportsTrackingRates:        true,
			SupportsAxisRate:             true,
			SupportsLimits:               true,
			SupportsPointingModel:        true,
		},
		Limits: &observatorypb.MountLimits{
			MinimumAltitude: 15.0,
			MaximumAltitude: 89.5,
		},
		Timestamp: 1765411200000,
	}

	sampleTaskJSON = taskEnqueueInput{
		Priority: "high",
		Topic:    "default",
		Task: taskJSON{
			Duration:  300,
			ExecuteAt: 1765411500000,
			Filter:    "Ha",
			Name:      "M31 H-alpha luminance stack",
			Observation: observationJSON{
				Dec:  41.26875,
				Name: "Messier 31",
				RA:   10.684708,
			},
			UID: "task-01945a2f-8b3d-7d2a-b541-9c1284ef1102",
		},
	}

	sampleTaskPB = &observatorypb.EnqueueTaskRequest{
		Priority: observatorypb.Priority_PRIORITY_HIGH,
		Topic:    observatorypb.Topic_TOPIC_DEFAULT,
		Task: &observatorypb.Task{
			Name: "M31 H-alpha luminance stack",
			Uid:  "task-01945a2f-8b3d-7d2a-b541-9c1284ef1102",
			Observation: &observatorypb.Observation{
				Name: "Messier 31",
				Ra:   10.684708,
				Dec:  41.26875,
			},
			ExecuteAt: 1765411500000,
			Duration:  300,
			Filter:    observatorypb.Filter_FILTER_HA,
		},
	}

	sampleStepJSON = stepJSON{
		CreatedAt: 1765411200000,
		Name:      "slew-to-target",
		OnAttempt: 1,
		ParentUID: "task-01945a2f-8b3d-7d2a-b541-9c1284ef1102",
		StartedAt: int64Ptr(1765411200120),
		Status:    "inProgress",
		UID:       "step-01945a2f-9100-7a40-8112-3f9b201c9001",
		UpdatedAt: 1765411200550,
	}

	sampleStepPB = &observatorypb.Step{
		Uid:       "step-01945a2f-9100-7a40-8112-3f9b201c9001",
		ParentUid: "task-01945a2f-8b3d-7d2a-b541-9c1284ef1102",
		Name:      "slew-to-target",
		Status:    observatorypb.StepStatus_STEP_STATUS_IN_PROGRESS,
		OnAttempt: 1,
		StartedAt: int64Ptr(1765411200120),
		CreatedAt: 1765411200000,
		UpdatedAt: 1765411200550,
	}
)

func populateMountStatusCapnp(ms capnpgen.MountStatus) error {
	ms.SetAlignmentMode(capnpgen.AlignmentMode_germanPolar)
	ms.SetConnected(true)
	ms.SetParked(false)
	ms.SetPierSide(capnpgen.PierSide_east)
	ms.SetSlewing(false)
	ms.SetState(capnpgen.DeviceState_ready)
	ms.SetTimestamp(1765411200000)
	ms.SetTracking(true)
	ms.SetTrackingRate(capnpgen.TrackingRate_sidereal)
	if err := ms.SetUid("mount-maunakea-01"); err != nil {
		return err
	}
	eq, err := ms.NewEquatorial()
	if err != nil {
		return err
	}
	eq.SetDeclination(41.26875)
	eq.SetRightAscension(10.684708)
	hz, err := ms.NewHorizontal()
	if err != nil {
		return err
	}
	hz.SetAltitude(64.8125)
	hz.SetAzimuth(112.4375)
	geo, err := ms.NewGeographic()
	if err != nil {
		return err
	}
	geo.SetElevation(4205.0)
	geo.SetLatitude(19.820667)
	geo.SetLongitude(-155.468056)
	caps, err := ms.NewCapabilities()
	if err != nil {
		return err
	}
	caps.SetSupportsAxisRate(true)
	caps.SetSupportsEquatorialCoordinate(true)
	caps.SetSupportsGuideRate(true)
	caps.SetSupportsHoming(true)
	caps.SetSupportsHorizontalCoordinate(true)
	caps.SetSupportsLimits(true)
	caps.SetSupportsParking(true)
	caps.SetSupportsPierSide(true)
	caps.SetSupportsPointingModel(true)
	caps.SetSupportsPulseGuiding(true)
	caps.SetSupportsSlewByEquatorial(true)
	caps.SetSupportsSlewByHorizontal(true)
	caps.SetSupportsSlewToEquatorial(true)
	caps.SetSupportsSlewToHorizontal(true)
	caps.SetSupportsSyncToEquatorial(true)
	caps.SetSupportsSyncToHorizontal(true)
	caps.SetSupportsTrackingRates(true)
	lim, err := ms.NewLimits()
	if err != nil {
		return err
	}
	lim.SetMaximumAltitude(89.5)
	lim.SetMinimumAltitude(15.0)
	return nil
}

func populateTaskEnqueueCapnp(req capnpgen.TaskEnqueueInput) error {
	req.SetPriority(capnpgen.Priority_high)
	req.SetTopic(capnpgen.Topic_default)
	task, err := req.NewTask()
	if err != nil {
		return err
	}
	task.SetDuration(300)
	task.SetExecuteAt(1765411500000)
	task.SetFilter(capnpgen.Filter_ha)
	if err := task.SetName("M31 H-alpha luminance stack"); err != nil {
		return err
	}
	if err := task.SetUid("task-01945a2f-8b3d-7d2a-b541-9c1284ef1102"); err != nil {
		return err
	}
	obs, err := task.NewObservation()
	if err != nil {
		return err
	}
	obs.SetDec(41.26875)
	obs.SetRa(10.684708)
	return obs.SetName("Messier 31")
}

func populateStepCapnp(st capnpgen.Step) error {
	st.SetCreatedAt(1765411200000)
	if err := st.SetName("slew-to-target"); err != nil {
		return err
	}
	st.SetOnAttempt(1)
	if err := st.SetParentUid("task-01945a2f-8b3d-7d2a-b541-9c1284ef1102"); err != nil {
		return err
	}
	st.SetStartedAt(1765411200120)
	st.SetHasStartedAt(true)
	st.SetStatus(capnpgen.StepStatus_inProgress)
	if err := st.SetUid("step-01945a2f-9100-7a40-8112-3f9b201c9001"); err != nil {
		return err
	}
	st.SetUpdatedAt(1765411200550)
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
	pbMount, err := proto.Marshal(sampleMountPB)
	if err != nil {
		t.Fatal(err)
	}
	jsonMount, err := json.Marshal(sampleMountJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2MountRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		ms, err := capnpgen.NewRootMountStatus(seg)
		if err != nil {
			return err
		}
		return populateMountStatusCapnp(ms)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2MountPacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		ms, err := capnpgen.NewRootMountStatus(seg)
		if err != nil {
			return err
		}
		return populateMountStatusCapnp(ms)
	})
	if err != nil {
		t.Fatal(err)
	}

	pbTask, err := proto.Marshal(sampleTaskPB)
	if err != nil {
		t.Fatal(err)
	}
	jsonTask, err := json.Marshal(sampleTaskJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2TaskRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		req, err := capnpgen.NewRootTaskEnqueueInput(seg)
		if err != nil {
			return err
		}
		return populateTaskEnqueueCapnp(req)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2TaskPacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		req, err := capnpgen.NewRootTaskEnqueueInput(seg)
		if err != nil {
			return err
		}
		return populateTaskEnqueueCapnp(req)
	})
	if err != nil {
		t.Fatal(err)
	}

	pbStep, err := proto.Marshal(sampleStepPB)
	if err != nil {
		t.Fatal(err)
	}
	jsonStep, err := json.Marshal(sampleStepJSON)
	if err != nil {
		t.Fatal(err)
	}
	capnpL2StepRaw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
		st, err := capnpgen.NewRootStep(seg)
		if err != nil {
			return err
		}
		return populateStepCapnp(st)
	})
	if err != nil {
		t.Fatal(err)
	}
	capnpL2StepPacked, err := marshalCapnp(true, func(seg *capnp.Segment) error {
		st, err := capnpgen.NewRootStep(seg)
		if err != nil {
			return err
		}
		return populateStepCapnp(st)
	})
	if err != nil {
		t.Fatal(err)
	}

	t.Logf("\nWire payload sizes (bytes):\n"+
		"| Payload | Protobuf | AcidCat JSON | Cap'n Proto L2 (unpacked) | Cap'n Proto L2 (packed) |\n"+
		"| --- | ---: | ---: | ---: | ---: |\n"+
		"| MountStatus | %d | %d | %d | %d |\n"+
		"| EnqueueTaskRequest | %d | %d | %d | %d |\n"+
		"| Step | %d | %d | %d | %d |",
		len(pbMount), len(jsonMount), len(capnpL2MountRaw), len(capnpL2MountPacked),
		len(pbTask), len(jsonTask), len(capnpL2TaskRaw), len(capnpL2TaskPacked),
		len(pbStep), len(jsonStep), len(capnpL2StepRaw), len(capnpL2StepPacked),
	)
}

func BenchmarkSerialize_MountStatus_Protobuf(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := proto.Marshal(sampleMountPB)
		if err != nil {
			b.Fatal(err)
		}
		var out observatorypb.MountStatus
		if err := proto.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.GetEquatorial().GetRightAscension() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_MountStatus_JSON(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := json.Marshal(sampleMountJSON)
		if err != nil {
			b.Fatal(err)
		}
		var out mountStatusJSON
		if err := json.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.Equatorial.RightAscension == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_MountStatus_CapnpL2_Unpacked(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
			ms, err := capnpgen.NewRootMountStatus(seg)
			if err != nil {
				return err
			}
			return populateMountStatusCapnp(ms)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.Unmarshal(raw)
		if err != nil {
			b.Fatal(err)
		}
		ms, err := capnpgen.ReadRootMountStatus(msg)
		if err != nil {
			b.Fatal(err)
		}
		eq, err := ms.Equatorial()
		if err != nil || eq.RightAscension() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_MountStatus_CapnpL2_Packed(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(true, func(seg *capnp.Segment) error {
			ms, err := capnpgen.NewRootMountStatus(seg)
			if err != nil {
				return err
			}
			return populateMountStatusCapnp(ms)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.UnmarshalPacked(raw)
		if err != nil {
			b.Fatal(err)
		}
		ms, err := capnpgen.ReadRootMountStatus(msg)
		if err != nil {
			b.Fatal(err)
		}
		eq, err := ms.Equatorial()
		if err != nil || eq.RightAscension() == 0 {
			b.Fatal("unexpected zero")
		}
	}
}

func BenchmarkSerialize_Step_Protobuf(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := proto.Marshal(sampleStepPB)
		if err != nil {
			b.Fatal(err)
		}
		var out observatorypb.Step
		if err := proto.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.GetOnAttempt() != 1 {
			b.Fatal("bad step")
		}
	}
}

func BenchmarkSerialize_Step_JSON(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := json.Marshal(sampleStepJSON)
		if err != nil {
			b.Fatal(err)
		}
		var out stepJSON
		if err := json.Unmarshal(raw, &out); err != nil {
			b.Fatal(err)
		}
		if out.OnAttempt != 1 {
			b.Fatal("bad step")
		}
	}
}

func BenchmarkSerialize_Step_CapnpL2_Unpacked(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		raw, err := marshalCapnp(false, func(seg *capnp.Segment) error {
			st, err := capnpgen.NewRootStep(seg)
			if err != nil {
				return err
			}
			return populateStepCapnp(st)
		})
		if err != nil {
			b.Fatal(err)
		}
		msg, err := capnp.Unmarshal(raw)
		if err != nil {
			b.Fatal(err)
		}
		st, err := capnpgen.ReadRootStep(msg)
		if err != nil || st.OnAttempt() != 1 {
			b.Fatal("bad step")
		}
	}
}

func buildObservatoryApp(streamCount int) *acidcat.Application[struct{}] {
	app, err := acidcat.NewApp[struct{}]().
		Title("Observatory benchmark").
		Target("api", "http", "capnp").
		Capability(
			acidcat.NewCapability[struct{}, authInput, authOutput, acidcat.NoFailure](
				"auth.session", "Authenticate a session.",
			).Audience("api").Run(func(_ context.Context, _ authInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (authOutput, error) {
				return authOutput{SessionToken: "ok-session"}, nil
			}),
		).
		Capability(
			acidcat.NewCapability[struct{}, mountStatusGetInput, mountStatusJSON, acidcat.NoFailure](
				"mount.status.get", "Read the current status snapshot of a telescope mount.",
			).Audience("api").Run(func(_ context.Context, _ mountStatusGetInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (mountStatusJSON, error) {
				return sampleMountJSON, nil
			}),
		).
		Event(
			acidcat.NewEvent[struct{}, stepChangedInput, stepJSON](
				"step.changed", "A step changed status or metadata.",
			).Audience("api").Subscribe(func(ctx context.Context, _ stepChangedInput, _ *acidcat.Subscription[struct{}], emit func(acidcat.Emitted[stepJSON]) error) error {
				for i := range streamCount {
					if ctx.Err() != nil {
						return nil
					}
					cursor := fmt.Sprintf("%d", i+1)
					if err := emit(acidcat.Emitted[stepJSON]{
						Data:      sampleStepJSON,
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
	mux.Handle("/observatory.v1.ObservatoryService/Authenticate", connect.NewUnaryHandler(
		"/observatory.v1.ObservatoryService/Authenticate",
		func(_ context.Context, _ *connect.Request[observatorypb.AuthenticateRequest]) (*connect.Response[observatorypb.AuthenticateResponse], error) {
			return connect.NewResponse(&observatorypb.AuthenticateResponse{SessionToken: "ok-session"}), nil
		},
	))
	mux.Handle("/observatory.v1.ObservatoryService/GetMountStatus", connect.NewUnaryHandler(
		"/observatory.v1.ObservatoryService/GetMountStatus",
		func(_ context.Context, _ *connect.Request[observatorypb.GetMountStatusRequest]) (*connect.Response[observatorypb.MountStatus], error) {
			return connect.NewResponse(sampleMountPB), nil
		},
	))
	mux.Handle("/observatory.v1.ObservatoryService/WatchSteps", connect.NewServerStreamHandler(
		"/observatory.v1.ObservatoryService/WatchSteps",
		func(_ context.Context, _ *connect.Request[observatorypb.WatchStepsRequest], stream *connect.ServerStream[observatorypb.Step]) error {
			for range streamCount {
				if err := stream.Send(sampleStepPB); err != nil {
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

type typedMountCallServer struct{}

func (typedMountCallServer) Wait(_ context.Context, call capnpgen.MountStatusGetCall_wait) error {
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
	return populateMountStatusCapnp(ms)
}

func (typedMountCallServer) Cancel(_ context.Context, _ capnpgen.MountStatusGetCall_cancel) error {
	return nil
}

type typedSubHandle struct{}

func (typedSubHandle) Cancel(_ context.Context, _ capnpgen.AcidCatSubscriptionHandle_cancel) error {
	return nil
}

type typedApiServer struct {
	streamCount int
}

func (typedApiServer) MountStatusGet(_ context.Context, call capnpgen.ApiService_mountStatusGet) error {
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	return res.SetCall(capnpgen.MountStatusGetCall_ServerToClient(typedMountCallServer{}))
}

func (typedApiServer) TaskEnqueue(_ context.Context, _ capnpgen.ApiService_taskEnqueue) error {
	return nil
}

func (s typedApiServer) SubscribeStepChanged(_ context.Context, call capnpgen.ApiService_subscribeStepChanged) error {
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
			err := sink.Occurrence(bg, func(p capnpgen.StepChangedSink_occurrence_Params) error {
				occ, err := p.NewOccurrence()
				if err != nil {
					return err
				}
				if err := occ.SetEventId(fmt.Sprintf("%d", i+1)); err != nil {
					return err
				}
				if err := occ.SetName("step.changed"); err != nil {
					return err
				}
				st, err := occ.NewData()
				if err != nil {
					return err
				}
				return populateStepCapnp(st)
			})
			if err != nil {
				return
			}
		}
		_ = sink.WaitStreaming()
		f, rel := sink.End(bg, func(p capnpgen.StepChangedSink_end_Params) error {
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

func BenchmarkUnaryRPC_MountStatus_ConnectRPC_HTTP1(b *testing.B) {
	url, hc, stop := startConnectServer(b, 0, false)
	defer stop()
	client := connect.NewClient[observatorypb.GetMountStatusRequest, observatorypb.MountStatus](
		hc, url+"/observatory.v1.ObservatoryService/GetMountStatus",
	)
	ctx := context.Background()
	req := connect.NewRequest(&observatorypb.GetMountStatusRequest{Uid: "mount-maunakea-01"})
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		resp, err := client.CallUnary(ctx, req)
		if err != nil || resp.Msg.GetUid() == "" {
			b.Fatal(err)
		}
	}
}

func BenchmarkUnaryRPC_MountStatus_ConnectRPC_H2C(b *testing.B) {
	url, hc, stop := startConnectServer(b, 0, true)
	defer stop()
	client := connect.NewClient[observatorypb.GetMountStatusRequest, observatorypb.MountStatus](
		hc, url+"/observatory.v1.ObservatoryService/GetMountStatus",
	)
	ctx := context.Background()
	req := connect.NewRequest(&observatorypb.GetMountStatusRequest{Uid: "mount-maunakea-01"})
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		resp, err := client.CallUnary(ctx, req)
		if err != nil || resp.Msg.GetUid() == "" {
			b.Fatal(err)
		}
	}
}

func BenchmarkUnaryRPC_MountStatus_AcidCat_HTTP_JSON(b *testing.B) {
	app := buildObservatoryApp(0)
	surf := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	srv := httptest.NewServer(surf)
	defer srv.Close()
	client, err := httpapi.NewClient(srv.URL)
	if err != nil {
		b.Fatal(err)
	}
	ctx := context.Background()
	in := map[string]any{"uid": "mount-maunakea-01"}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		out := client.Invoke(ctx, "mount.status.get", in)
		if out.Kind != acidcat.OutcomeValue {
			b.Fatalf("unexpected outcome: %+v", out)
		}
	}
}

func BenchmarkUnaryRPC_MountStatus_AcidCat_Capnp_Layer1(b *testing.B) {
	app := buildObservatoryApp(0)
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
	in := map[string]any{"uid": "mount-maunakea-01"}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		out := client.Invoke(ctx, "mount.status.get", in)
		if out.Kind != acidcat.OutcomeValue {
			b.Fatalf("unexpected outcome: %+v", out)
		}
	}
}

func BenchmarkUnaryRPC_MountStatus_AcidCat_Capnp_Layer2_Typed(b *testing.B) {
	client, stop := startTypedCapnpServer(b, 0)
	defer stop()
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		callFut, relCall := client.MountStatusGet(ctx, func(p capnpgen.ApiService_mountStatusGet_Params) error {
			in, err := p.NewInput()
			if err != nil {
				return err
			}
			return in.SetUid("mount-maunakea-01")
		})
		waitFut, relWait := callFut.Call().Wait(ctx, nil)
		res, err := waitFut.Struct()
		if err != nil {
			b.Fatal(err)
		}
		out, err := res.Outcome()
		if err != nil || out.Which() != capnpgen.MountStatusGetOutcome_Which_value {
			b.Fatal(err)
		}
		relWait()
		relCall()
	}
}

type typedStepSink struct {
	count int
	done  chan struct{}
	once  sync.Once
}

func (s *typedStepSink) Occurrence(_ context.Context, call capnpgen.StepChangedSink_occurrence) error {
	occ, err := call.Args().Occurrence()
	if err != nil {
		return err
	}
	st, err := occ.Data()
	if err != nil {
		return err
	}
	if st.OnAttempt() == 1 {
		s.count++
	}
	return nil
}

func (s *typedStepSink) End(_ context.Context, _ capnpgen.StepChangedSink_end) error {
	s.once.Do(func() { close(s.done) })
	return nil
}

func BenchmarkStream1000_ConnectRPC_Protobuf_H2C(b *testing.B) {
	const N = 1000
	url, hc, stop := startConnectServer(b, N, true)
	defer stop()
	client := connect.NewClient[observatorypb.WatchStepsRequest, observatorypb.Step](
		hc, url+"/observatory.v1.ObservatoryService/WatchSteps",
	)
	ctx := context.Background()
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		stream, err := client.CallServerStream(ctx, connect.NewRequest(&observatorypb.WatchStepsRequest{ParentUid: "task-1"}))
		if err != nil {
			b.Fatal(err)
		}
		got := 0
		for stream.Receive() {
			if stream.Msg().GetOnAttempt() == 1 {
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
	app := buildObservatoryApp(N)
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
		occs, cf := client.Subscribe(ctx, "step.changed", map[string]any{"parentUid": "task-1"}, acidcat.SubscribeOptions{})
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
	app := buildObservatoryApp(N)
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
		sub, cf := client.Subscribe(ctx, "step.changed", map[string]any{"parentUid": "task-1"}, acidcat.SubscribeOptions{})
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
		sinkImpl := &typedStepSink{done: make(chan struct{})}
		sink := capnpgen.StepChangedSink_ServerToClient(sinkImpl)
		f, rel := client.SubscribeStepChanged(ctx, func(p capnpgen.ApiService_subscribeStepChanged_Params) error {
			in, err := p.NewInput()
			if err != nil {
				return err
			}
			if err := in.SetParentUid("task-1"); err != nil {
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
	authConnect := connect.NewClient[observatorypb.AuthenticateRequest, observatorypb.AuthenticateResponse](
		h2Client, "http://"+connectProxy+"/observatory.v1.ObservatoryService/Authenticate",
	)
	statusConnect := connect.NewClient[observatorypb.GetMountStatusRequest, observatorypb.MountStatus](
		h2Client, "http://"+connectProxy+"/observatory.v1.ObservatoryService/GetMountStatus",
	)
	if _, err := authConnect.CallUnary(ctx, connect.NewRequest(&observatorypb.AuthenticateRequest{Token: "secret"})); err != nil {
		t.Fatal(err)
	}
	var connectTotal time.Duration
	for range trials {
		start := time.Now()
		if _, err := authConnect.CallUnary(ctx, connect.NewRequest(&observatorypb.AuthenticateRequest{Token: "secret"})); err != nil {
			t.Fatal(err)
		}
		if _, err := statusConnect.CallUnary(ctx, connect.NewRequest(&observatorypb.GetMountStatusRequest{Uid: "mount-maunakea-01"})); err != nil {
			t.Fatal(err)
		}
		connectTotal += time.Since(start)
	}

	app := buildObservatoryApp(0)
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
		if out := acidHTTP.Invoke(ctx, "mount.status.get", map[string]any{"uid": "mount-maunakea-01"}); out.Kind != acidcat.OutcomeValue {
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
		out := c.Invoke(ctx, "mount.status.get", map[string]any{"uid": "mount-maunakea-01"})
		elapsed := time.Since(start)
		_ = c.Close(ctx)
		if out.Kind != acidcat.OutcomeValue {
			t.Fatalf("capnp pipelined call failed: %+v", out)
		}
		capnpTotal += elapsed
	}

	t.Logf("\n2-step Auth + GetMountStatus latency over simulated %v RTT (avg of %d trials):\n"+
		"  Connect-RPC (Protobuf H2C, 2 RTT):      %v\n"+
		"  AcidCat HTTP/JSON (2 RTT):              %v\n"+
		"  AcidCat Cap'n Proto Gate (1 RTT pipe):  %v",
		2*oneWay, trials,
		connectTotal/trials,
		httpTotal/trials,
		capnpTotal/trials,
	)
}
