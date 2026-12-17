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
	items := field("items", 1, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.Shipment", false)
	items.Label = descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum()
	updates := field("items", 1, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.TrackingOccurrence", false)
	updates.Label = descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum()
	fdp := &descriptorpb.FileDescriptorProto{
		Name:    strPtr("parcel.proto"),
		Package: strPtr("parcel.v1"),
		Syntax:  strPtr("proto3"),
		Options: &descriptorpb.FileOptions{
			GoPackage: strPtr("github.com/Hebilicious/acidcat/benchmarks/capnp/proto;parcelpb"),
		},
		EnumType: []*descriptorpb.EnumDescriptorProto{
			enumDef("SortMode", "SORT_MODE_UNSPECIFIED", "SORT_MODE_ZONE", "SORT_MODE_CARRIER", "SORT_MODE_POSTAL_CODE"),
			enumDef("SorterState", "SORTER_STATE_UNSPECIFIED", "SORTER_STATE_OFFLINE", "SORTER_STATE_ONLINE", "SORTER_STATE_SORTING", "SORTER_STATE_JAMMED"),
			enumDef("FeedSide", "FEED_SIDE_UNSPECIFIED", "FEED_SIDE_LEFT", "FEED_SIDE_RIGHT"),
			enumDef("ServiceClass", "SERVICE_CLASS_UNSPECIFIED", "SERVICE_CLASS_EXPRESS", "SERVICE_CLASS_ECONOMY", "SERVICE_CLASS_FREIGHT", "SERVICE_CLASS_RETURNS"),
			enumDef("Packaging", "PACKAGING_UNSPECIFIED", "PACKAGING_BAG", "PACKAGING_TUBE", "PACKAGING_PALLET", "PACKAGING_CRATE", "PACKAGING_CARTON", "PACKAGING_POUCH", "PACKAGING_ENVELOPE", "PACKAGING_CASE"),
			enumDef("Urgency", "URGENCY_UNSPECIFIED", "URGENCY_OVERNIGHT", "URGENCY_RUSH", "URGENCY_STANDARD", "URGENCY_DEFERRED"),
			enumDef("Network", "NETWORK_UNSPECIFIED", "NETWORK_DOMESTIC"),
			enumDef("TrackingUpdateStatus", "TRACKING_UPDATE_STATUS_UNSPECIFIED", "TRACKING_UPDATE_STATUS_REGISTERED", "TRACKING_UPDATE_STATUS_IN_TRANSIT", "TRACKING_UPDATE_STATUS_RETURNED", "TRACKING_UPDATE_STATUS_DELIVERED", "TRACKING_UPDATE_STATUS_LOST"),
		},
		MessageType: []*descriptorpb.DescriptorProto{
			{Name: strPtr("ShipmentList"), Field: []*descriptorpb.FieldDescriptorProto{items}},
			{
				Name: strPtr("BeltMetrics"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("speed_mps", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("loadKg", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("ScaleMetrics"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("grossKg", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("tareKg", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("ParcelSize"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("lengthCm", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("widthCm", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("heightCm", 3, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("SorterCapabilities"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("supports_batch_sort", 1, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_bulk_mail", 2, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_damage_scan", 3, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_cold_chain", 4, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_dimension_scan", 5, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_customs", 6, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_double_feed_check", 7, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_fragile_goods", 8, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_bagging", 9, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_labelPrint", 10, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_binAlerts", 11, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_manual_sort", 12, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_barcode_scan", 13, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_heavy_goods", 14, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_auto_feed", 15, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_weightRange", 16, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("supports_reject_lane", 17, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
				},
			},
			{
				Name: strPtr("SorterWeightRange"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("minimum_kg", 1, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("maximum_kg", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("SorterStatus"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("state", 2, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.SorterState", false),
					field("online", 3, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("diverting", 4, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("scanning", 5, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("paused", 6, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
					field("feed_side", 7, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.FeedSide", false),
					field("service_class", 8, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.ServiceClass", false),
					field("sort_mode", 9, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.SortMode", false),
					field("belt", 10, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.BeltMetrics", false),
					field("scale", 11, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.ScaleMetrics", false),
					field("size", 12, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.ParcelSize", false),
					field("capabilities", 13, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.SorterCapabilities", false),
					field("weightRange", 14, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.SorterWeightRange", false),
					field("timestamp", 15, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
				},
			},
			{
				Name: strPtr("GetSorterStatusRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("Destination"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("name", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("x_km", 2, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
					field("y_km", 3, descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, "", false),
				},
			},
			{
				Name: strPtr("Shipment"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("name", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("uid", 2, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("destination", 3, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.Destination", false),
					field("pickup_at", 4, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("distanceKm", 5, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("packaging", 6, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.Packaging", false),
				},
			},
			{
				Name: strPtr("RouteShipmentRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("shipment", 1, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.Shipment", false),
					field("urgency", 2, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.Urgency", false),
					field("network", 3, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.Network", false),
				},
			},
			{
				Name: strPtr("RouteShipmentResponse"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
				},
			},
			{
				Name: strPtr("TrackingUpdate"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("shipment_uid", 2, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("name", 3, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("status", 4, descriptorpb.FieldDescriptorProto_TYPE_ENUM, ".parcel.v1.TrackingUpdateStatus", false),
					field("scan_number", 5, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					{
						Name:           strPtr("departed_at"),
						Number:         int32Ptr(6),
						Label:          descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
						Type:           descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						OneofIndex:     int32Ptr(0),
						Proto3Optional: boolPtr(true),
					},
					{
						Name:           strPtr("delivered_at"),
						Number:         int32Ptr(7),
						Label:          descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
						Type:           descriptorpb.FieldDescriptorProto_TYPE_INT64.Enum(),
						OneofIndex:     int32Ptr(1),
						Proto3Optional: boolPtr(true),
					},
					field("scanned_at", 8, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
					field("reported_at", 9, descriptorpb.FieldDescriptorProto_TYPE_INT64, "", false),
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
					{Name: strPtr("_departed_at")},
					{Name: strPtr("_delivered_at")},
					{Name: strPtr("_error")},
				},
			},
			{
				Name: strPtr("WatchTrackingRequest"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("shipment_uid", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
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
			{
				Name: strPtr("TrackingOccurrence"),
				Field: []*descriptorpb.FieldDescriptorProto{
					field("event_id", 1, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("name", 2, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("timestamp", 3, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("data", 4, descriptorpb.FieldDescriptorProto_TYPE_MESSAGE, ".parcel.v1.TrackingUpdate", false),
					field("cursor", 5, descriptorpb.FieldDescriptorProto_TYPE_STRING, "", false),
					field("truncated", 6, descriptorpb.FieldDescriptorProto_TYPE_BOOL, "", false),
				},
			},
			{Name: strPtr("TrackingBatch"), Field: []*descriptorpb.FieldDescriptorProto{updates}},
		},
	}

	req := &pluginpb.CodeGeneratorRequest{
		FileToGenerate: []string{"parcel.proto"},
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
		fmt.Fprintf(os.Stderr, "protoc-gen-go lost: %v\n%s\n", err, errBuf.String())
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
