package main

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/pluginpb"
)

func strPtr(s string) *string { return &s }
func int32Ptr(v int32) *int32 { return &v }
func boolPtr(v bool) *bool    { return &v }

func field(name string, num int32, typ descriptorpb.FieldDescriptorProto_Type, typeName string, optional bool) *descriptorpb.FieldDescriptorProto {
	f := &descriptorpb.FieldDescriptorProto{
		Name:     strPtr(name),
		Number:   int32Ptr(num),
		Label:    descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
		Type:     typ.Enum(),
		JsonName: strPtr(name),
	}
	if typeName != "" {
		f.TypeName = strPtr(typeName)
	}
	if optional {
		f.Proto3Optional = boolPtr(true)
	}
	return f
}

func enumDef(name string, values ...string) *descriptorpb.EnumDescriptorProto {
	e := &descriptorpb.EnumDescriptorProto{Name: strPtr(name)}
	for i, v := range values {
		e.Value = append(e.Value, &descriptorpb.EnumValueDescriptorProto{
			Name:   strPtr(v),
			Number: int32Ptr(int32(i)),
		})
	}
	return e
}

func main() {
	fdp := &descriptorpb.FileDescriptorProto{
		Name:    strPtr("observatory.proto"),
		Package: strPtr("observatory.v1"),
		Syntax:  strPtr("proto3"),
		Options: &descriptorpb.FileOptions{
			GoPackage: strPtr("github.com/Hebilicious/acidcat/benchmarks/capnp/proto;observatorypb"),
		},
		EnumType: []*descriptorpb.EnumDescriptorProto{
			enumDef("AlignmentMode", "ALIGNMENT_MODE_UNSPECIFIED", "ALIGNMENT_MODE_ALT_AZ", "ALIGNMENT_MODE_POLAR", "ALIGNMENT_MODE_GERMAN_POLAR"),
			enumDef("DeviceState", "DEVICE_STATE_UNSPECIFIED", "DEVICE_STATE_DISCONNECTED", "DEVICE_STATE_CONNECTED", "DEVICE_STATE_READY", "DEVICE_STATE_FAULTED"),
			enumDef("PierSide", "PIER_SIDE_UNSPECIFIED", "PIER_SIDE_EAST", "PIER_SIDE_WEST"),
			enumDef("TrackingRate", "TRACKING_RATE_UNSPECIFIED", "TRACKING_RATE_SIDEREAL", "TRACKING_RATE_SOLAR", "TRACKING_RATE_LUNAR", "TRACKING_RATE_KING"),
			enumDef("Filter", "FILTER_UNSPECIFIED", "FILTER_L", "FILTER_R", "FILTER_G", "FILTER_B", "FILTER_HA", "FILTER_HB", "FILTER_SII", "FILTER_OIII"),
			enumDef("Priority", "PRIORITY_UNSPECIFIED", "PRIORITY_CRITICAL", "PRIORITY_HIGH", "PRIORITY_NORMAL", "PRIORITY_LOW"),
			enumDef("Topic", "TOPIC_UNSPECIFIED", "TOPIC_DEFAULT"),
			enumDef("StepStatus", "STEP_STATUS_UNSPECIFIED", "STEP_STATUS_PENDING", "STEP_STATUS_IN_PROGRESS", "STEP_STATUS_CANCELLED", "STEP_STATUS_COMPLETED", "STEP_STATUS_FAILED"),
		},
		MessageType: []*descriptorpb.DescriptorProto{
			{
				Name: strPtr("EquatorialCoordinate"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("right_ascension", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("declination", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("HorizontalCoordinate"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("azimuth", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("altitude", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("GeographicCoordinate"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("latitude", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("longitude", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("elevation", 3, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("MountCapabilities"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("supports_equatorial_coordinate", 1, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_horizontal_coordinate", 2, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_slew_to_equatorial", 3, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_slew_by_equatorial", 4, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_slew_to_horizontal", 5, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_slew_by_horizontal", 6, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_sync_to_equatorial", 7, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_sync_to_horizontal", 8, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_pier_side", 9, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_parking", 10, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_homing", 11, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_pulse_guiding", 12, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_guide_rate", 13, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_tracking_rates", 14, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_axis_rate", 15, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_limits", 16, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_pointing_model", 17, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
				},
			},
			{
				Name: strPtr("MountLimits"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("minimum_altitude", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("maximum_altitude", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("MountStatus"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("state", 2, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.DeviceState", false),
					field("connected", 3, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("slewing", 4, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("tracking", 5, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("parked", 6, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("pier_side", 7, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.PierSide", false),
					field("tracking_rate", 8, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.TrackingRate", false),
					field("alignment_mode", 9, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.AlignmentMode", false),
					field("equatorial", 10, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.EquatorialCoordinate", false),
					field("horizontal", 11, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.HorizontalCoordinate", false),
					field("geographic", 12, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.GeographicCoordinate", false),
					field("capabilities", 13, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.MountCapabilities", false),
					field("limits", 14, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.MountLimits", false),
					field("timestamp", 15, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
				},
			},
			{
				Name: strPtr("GetMountStatusRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("Observation"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("name", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("ra", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("dec", 3, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("Task"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("name", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("uid", 2, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("observation", 3, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.Observation", false),
					field("execute_at", 4, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("duration", 5, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("filter", 6, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.Filter", false),
				},
			},
			{
				Name: strPtr("EnqueueTaskRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("task", 1, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".observatory.v1.Task", false),
					field("priority", 2, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.Priority", false),
					field("topic", 3, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.Topic", false),
				},
			},
			{
				Name: strPtr("EnqueueTaskResponse"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("Step"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("parent_uid", 2, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("name", 3, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("status", 4, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".observatory.v1.StepStatus", false),
					field("on_attempt", 5, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					{
						Name:           strPtr("started_at"),
						Number:         int32Ptr(6),
						Label:          descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
						Type:           descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						OneofIndex:     int32Ptr(0),
						Proto3Optional: boolPtr(true),
					},
					{
						Name:           strPtr("completed_at"),
						Number:         int32Ptr(7),
						Label:          descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
						Type:           descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						OneofIndex:     int32Ptr(1),
						Proto3Optional: boolPtr(true),
					},
					field("created_at", 8, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("updated_at", 9, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					{
						Name:           strPtr("error"),
						Number:         int32Ptr(10),
						Label:          descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
						Type:           descriptorpb.FieldDescriptorProto_TYPE_STRING.Enum(),
						OneofIndex:     int32Ptr(2),
						Proto3Optional: boolPtr(true),
					},
				},
				OneofDecl: []*descriptorpb.OneofDescriptorProto{
					{Name: strPtr("_started_at")},
					{Name: strPtr("_completed_at")},
					{Name: strPtr("_error")},
				},
			},
			{
				Name: strPtr("WatchStepsRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("parent_uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("AuthenticateRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("token", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("AuthenticateResponse"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("session_token", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
		},
	}

	req := &pluginpb.CodeGeneratorRequest{
		FileToGenerate: []string{"observatory.proto"},
		ProtoFile:      []*descriptorpb.FileDescriptorProto{fdp},
		Parameter:      strPtr("paths=source_relative"),
	}
	inBytes, err := proto.Marshal(req)
	if err != nil {
		panic(err)
	}

	cmd := exec.Command("go", "run", "google.golang.org/protobuf/cmd/protoc-gen-go")
	cmd.Stdin = bytes.NewReader(inBytes)
	var outBuf, errBuf bytes.Buffer
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		fmt.Fprintf(os.Stderr, "protoc-gen-go failed: %v\n%s\n", err, errBuf.String())
		os.Exit(1)
	}

	var resp pluginpb.CodeGeneratorResponse
	if err := proto.Unmarshal(outBuf.Bytes(), &resp); err != nil {
		panic(err)
	}
	if resp.Error != nil {
		fmt.Fprintf(os.Stderr, "protoc-gen-go error: %s\n", *resp.Error)
		os.Exit(1)
	}
	outDir := filepath.Join("proto")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		panic(err)
	}
	for _, f := range resp.File {
		dest := filepath.Join(outDir, f.GetName())
		if err := os.WriteFile(dest, []byte(f.GetContent()), 0o644); err != nil {
			panic(err)
		}
		fmt.Println("wrote", dest)
	}
}
