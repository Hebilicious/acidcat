package capnpapi

import (
	"bytes"
	"errors"
	"fmt"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
)

func (l Limits) EffectiveMaxMessageBytes() int {
	return l.resolved().MaxMessageBytes
}

func (b *Bindings) HasCapability(id string) bool {
	if b == nil {
		return false
	}
	_, ok := b.caps[id]
	return ok
}

func decodeHTTPMessage(data []byte, limits Limits) (*capnp.Message, capnp.Ptr, error) {
	res := limits.resolved()
	if len(data) > res.MaxMessageBytes {
		return nil, capnp.Ptr{}, errors.New("Cap'n Proto message exceeds limit")
	}
	reader := bytes.NewReader(data)
	dec := capnp.NewDecoder(reader)
	dec.MaxMessageSize = uint64(res.MaxMessageBytes)
	msg, err := dec.Decode()
	if err != nil {
		return nil, capnp.Ptr{}, err
	}
	if reader.Len() != 0 {
		return nil, capnp.Ptr{}, errors.New("trailing bytes in Cap'n Proto message")
	}
	msg.DepthLimit = uint(res.NestingLimit)
	msg.TraverseLimit = uint64(res.TraversalLimitWords) * 8
	msg.ResetReadLimit(msg.TraverseLimit)
	root, err := msg.Root()
	if err != nil {
		return nil, capnp.Ptr{}, err
	}
	if root.IsValid() && !root.Struct().IsValid() {
		return nil, capnp.Ptr{}, errors.New("root pointer is not a struct")
	}
	return msg, root, nil
}

func (b *Bindings) inputLayout(capEntry capabilityBinding) (layout, bool) {
	if capEntry.Input == "" {
		return layout{}, false
	}
	if l, ok := b.types[capEntry.Input]; ok {
		return l, true
	}
	l, ok := b.types["AcidCatJsonValue"]
	return l, ok
}

func (b *Bindings) DecodeHTTPInput(id string, data []byte, limits Limits) (any, error) {
	capEntry, ok := b.caps[id]
	if !ok {
		return nil, fmt.Errorf("no Cap'n Proto binding for %q", id)
	}
	if len(data) == 0 {
		return map[string]any{}, nil
	}
	_, root, err := decodeHTTPMessage(data, limits)
	if err != nil {
		return nil, err
	}
	st := root.Struct()
	if capEntry.Input == "" {
		if root.IsValid() {
			sz := st.Size()
			if sz.DataSize != 0 || sz.PointerCount != 0 {
				return nil, errors.New("expected empty input")
			}
		}
		return map[string]any{}, nil
	}
	l, ok := b.inputLayout(capEntry)
	if !ok {
		return nil, fmt.Errorf("missing input layout for %q", id)
	}
	return b.readStruct(st, l)
}

func (b *Bindings) EncodeHTTPInput(id string, input any) ([]byte, error) {
	capEntry, ok := b.caps[id]
	if !ok {
		return nil, fmt.Errorf("no Cap'n Proto binding for %q", id)
	}
	msg, seg, err := capnp.NewMessage(capnp.SingleSegment(nil))
	if err != nil {
		return nil, err
	}
	if capEntry.Input == "" {
		if input != nil {
			obj, isObj := input.(map[string]any)
			if !isObj || len(obj) > 0 {
				return nil, errors.New("expected empty input")
			}
		}
		if _, err := capnp.NewRootStruct(seg, capnp.ObjectSize{}); err != nil {
			return nil, err
		}
		return msg.Marshal()
	}
	l, ok := b.inputLayout(capEntry)
	if !ok {
		return nil, fmt.Errorf("missing input layout for %q", id)
	}
	root, err := capnp.NewRootStruct(seg, l.size())
	if err != nil {
		return nil, err
	}
	if err := b.writeStruct(root, l, input); err != nil {
		return nil, err
	}
	return msg.Marshal()
}

func (b *Bindings) EncodeHTTPOutcome(id string, outcome acidcat.Outcome) ([]byte, bool, error) {
	capEntry, ok := b.caps[id]
	if !ok {
		return nil, false, fmt.Errorf("no Cap'n Proto binding for %q", id)
	}
	l, ok := b.types[capEntry.Result]
	if !ok {
		return nil, false, fmt.Errorf("missing outcome layout %q", capEntry.Result)
	}
	msg, seg, err := capnp.NewMessage(capnp.SingleSegment(nil))
	if err != nil {
		return nil, false, err
	}
	root, err := capnp.NewRootStruct(seg, l.size())
	if err != nil {
		return nil, false, err
	}
	var payload map[string]any
	negative := false
	switch outcome.Kind {
	case acidcat.OutcomeValue:
		payload = map[string]any{"value": outcome.Value}
		negative = outcome.Negative
	case acidcat.OutcomeFailure:
		payload = map[string]any{"failure": outcome.Failure}
	default:
		payload = map[string]any{"callFailure": outcome.CallFailure}
	}
	if err := b.writeStruct(root, l, payload); err != nil {
		return nil, false, err
	}
	raw, err := msg.Marshal()
	if err != nil {
		return nil, false, err
	}
	return raw, negative, nil
}

func (b *Bindings) DecodeHTTPOutcome(id string, data []byte, negative bool, limits Limits) acidcat.Outcome {
	invalidOutcome := func() acidcat.Outcome {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "The server gave an invalid Cap'n Proto outcome."))
	}
	capEntry, ok := b.caps[id]
	if !ok {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "Unknown capability binding."))
	}
	l, ok := b.types[capEntry.Result]
	if !ok {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "Missing outcome layout."))
	}
	_, root, err := decodeHTTPMessage(data, limits)
	if err != nil {
		return invalidOutcome()
	}
	v, err := b.readStruct(root.Struct(), l)
	if err != nil {
		return invalidOutcome()
	}
	obj, _ := v.(map[string]any)
	if value, ok := obj["value"]; ok {
		return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: value, Negative: negative}
	}
	if fail, ok := obj["failure"]; ok {
		return acidcat.FailureOutcome(fail)
	}
	if cf, ok := obj["callFailure"].(*acidcat.CallFailure); ok && cf != nil {
		return acidcat.CallFailureOutcome(cf)
	}
	return invalidOutcome()
}

func EncodeHTTPCallFailure(cf *acidcat.CallFailure) ([]byte, error) {
	msg, seg, err := capnp.NewMessage(capnp.SingleSegment(nil))
	if err != nil {
		return nil, err
	}
	dst, err := proto.NewRootCallFailure(seg)
	if err != nil {
		return nil, err
	}
	writeCallFailure(dst, cf)
	return msg.Marshal()
}

func DecodeHTTPCallFailure(data []byte, limits Limits) (*acidcat.CallFailure, error) {
	_, root, err := decodeHTTPMessage(data, limits)
	if err != nil {
		return nil, err
	}
	cf := readCallFailure(proto.CallFailure(root.Struct()))
	if cf == nil {
		return nil, errors.New("invalid Cap'n Proto call failure")
	}
	return cf, nil
}
