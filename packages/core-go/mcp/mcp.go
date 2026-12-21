package mcp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

type AttachmentsOptions struct {
	Store            acidcat.AttachmentStore
	MaximumReadBytes int64
}

func (a *AttachmentsOptions) maxReadBytes() int64 {
	if a != nil && a.MaximumReadBytes > 0 {
		return a.MaximumReadBytes
	}
	return facts.MCPAttachmentMaxReadBytes
}

func isAttachmentURI(uri string) bool {
	return strings.HasPrefix(uri, facts.MCPAttachmentScheme+"://")
}

func readAttachmentResource(ctx context.Context, uri string, store acidcat.AttachmentStore, owner string, maxReadBytes int64) (map[string]any, *rpcError) {
	notFound := func() *rpcError {
		return invalidParamsError(strings.ReplaceAll(facts.MCPResourceNotFound, "{uri}", uri))
	}
	handle, ok := acidcat.ParseAttachmentURI(uri)
	if !ok {
		return nil, notFound()
	}
	meta, err := store.Head(ctx, handle, owner)
	if err != nil {
		return nil, newRPCError(codeInternal, err.Error())
	}
	if meta == nil {
		return nil, notFound()
	}
	if meta.Size > maxReadBytes {
		return nil, newRPCError(
			codeResourceExhausted,
			fmt.Sprintf("Attachment size %d exceeds MCP inline read limit of %d bytes.", meta.Size, maxReadBytes),
		).withData(map[string]any{
			"limit": "attachmentBytes",
			"max":   maxReadBytes,
			"size":  meta.Size,
		})
	}
	attachment, err := store.Get(ctx, handle, owner)
	if err != nil {
		return nil, newRPCError(codeInternal, err.Error())
	}
	if attachment == nil {
		return nil, notFound()
	}
	data, err := attachment.ReadAll()
	if err != nil {
		return nil, newRPCError(codeInternal, err.Error())
	}
	actualSize := int64(len(data))
	if actualSize > maxReadBytes {
		return nil, newRPCError(
			codeResourceExhausted,
			fmt.Sprintf("Attachment size %d exceeds MCP inline read limit of %d bytes.", actualSize, maxReadBytes),
		).withData(map[string]any{
			"limit": "attachmentBytes",
			"max":   maxReadBytes,
			"size":  actualSize,
		})
	}
	content := map[string]any{
		"uri":      uri,
		"mimeType": attachment.MediaType,
	}
	if acidcat.IsTextAttachmentMediaType(attachment.MediaType) && utf8.Valid(data) {
		content["text"] = string(data)
	} else {
		content["blob"] = base64.StdEncoding.EncodeToString(data)
	}
	return map[string]any{"contents": []any{content}}, nil
}

const (
	ProtocolVersion = facts.MCPProtocolVersion
	protocolVerKey  = facts.MCPProtocolVersionKey
	subIDKey        = facts.MCPSubscriptionID
	serverInfoKey   = "io.modelcontextprotocol/serverInfo"
	eventsExtension = facts.MCPEventsExtension
)

var HandshakeVersions = []string{"2025-11-25", "2025-06-18"}

const (
	codeMethodNotFound    int64 = -32601
	codeHeaderMismatch    int64 = facts.MCPHeaderMismatch
	codeUnknownTool       int64 = facts.MCPUnknownTool
	codeNotFound          int64 = facts.EventErrorNotFound
	codeForbidden         int64 = facts.EventErrorForbidden
	codeResourceExhausted int64 = facts.EventErrorResourceExhausted
	codeUnsupported       int64 = facts.EventErrorUnsupported
	codeCallbackEndpoint  int64 = facts.EventErrorCallbackEndpoint
	codeInvalidParams     int64 = facts.EventErrorInvalidParams
	codeInternal          int64 = facts.EventErrorInternal
)

type rpcError struct {
	code    int64
	message string
	data    any
}

func newRPCError(code int64, message string) *rpcError {
	return &rpcError{code: code, message: message}
}

func (e *rpcError) withData(data any) *rpcError {
	e.data = data
	return e
}

func invalidParamsError(message string) *rpcError {
	return &rpcError{code: codeInvalidParams, message: message}
}

func unsupportedWebhookError() *rpcError {
	return newRPCError(codeUnsupported, "Unsupported").withData(map[string]any{
		"feature": "deliveryMode",
		"value":   "webhook",
	})
}

func (e *rpcError) toJSON() map[string]any {
	out := map[string]any{
		"code":    e.code,
		"message": e.message,
	}
	if e.data != nil {
		out["data"] = e.data
	}
	return out
}

func rpcResponse(id any, result any, err *rpcError) map[string]any {
	if err != nil {
		return map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"error":   err.toJSON(),
		}
	}
	return map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  result,
	}
}

func serverInfoMeta(name, version string) map[string]any {
	return map[string]any{
		serverInfoKey: map[string]any{
			"name":    name,
			"version": version,
		},
	}
}

type openSessionFunc[C any] func() *acidcat.Session[C]

type keyGateEntry struct {
	mu      sync.Mutex
	holders int
}

type keyGates struct {
	mu    sync.Mutex
	gates map[string]*keyGateEntry
}

func newKeyGates() *keyGates {
	return &keyGates{gates: map[string]*keyGateEntry{}}
}

func (g *keyGates) lock(key string) func() {
	g.mu.Lock()
	entry, ok := g.gates[key]
	if !ok {
		entry = &keyGateEntry{}
		g.gates[key] = entry
	}
	entry.holders++
	g.mu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		g.mu.Lock()
		entry.holders--
		if entry.holders == 0 {
			delete(g.gates, key)
		}
		g.mu.Unlock()
	}
}

func defsOf(catalog map[string]any) map[string]map[string]any {
	defs := map[string]map[string]any{}
	if rawDefs, ok := catalog["$defs"].(map[string]any); ok {
		for k, v := range rawDefs {
			if m, ok := v.(map[string]any); ok {
				defs[k] = m
			}
		}
	}
	return defs
}

func toolInputSchema(capObj map[string]any, defs map[string]map[string]any) map[string]any {
	if in, ok := capObj["input"].(map[string]any); ok {
		return acidcat.Bundle(in, defs)
	}
	return map[string]any{"type": "object"}
}

func toolName(id string) string {
	return strings.ReplaceAll(id, ".", "_")
}

func capabilityIDByToolName[C any](session *acidcat.Session[C], name string) (string, bool) {
	if strings.Contains(name, ".") || !strings.Contains(name, "_") {
		return "", false
	}
	id := strings.ReplaceAll(name, "_", ".")
	if _, ok := session.Availability(id); !ok {
		return "", false
	}
	return id, true
}

func listTools[C any](session *acidcat.Session[C], textOnly bool) []any {
	catalog := session.Catalog()
	defs := defsOf(catalog)
	caps, _ := catalog["capabilities"].(map[string]any)
	tools := make([]any, 0)
	for _, id := range session.CapabilityIDs() {
		avail, ok := session.Availability(id)
		if !ok || !avail.Available {
			continue
		}
		capObj, ok := caps[id].(map[string]any)
		if !ok {
			continue
		}
		tool := map[string]any{
			"name":        toolName(id),
			"description": capObj["description"],
			"inputSchema": toolInputSchema(capObj, defs),
		}
		if !textOnly {
			if out, ok := capObj["output"].(map[string]any); ok {
				bundled := acidcat.Bundle(out, defs)
				if bundled["type"] == "object" {
					tool["outputSchema"] = bundled
				}
			}
		}
		readOnly, _ := capObj["readOnly"].(bool)
		annotations := map[string]any{"readOnlyHint": readOnly}
		if destructive, exists := capObj["destructive"]; exists {
			annotations["destructiveHint"] = destructive
		}
		if idempotent, exists := capObj["idempotent"]; exists {
			annotations["idempotentHint"] = idempotent
		}
		tool["annotations"] = annotations
		tools = append(tools, tool)
	}
	return tools
}

func inputSchemaFor[C any](session *acidcat.Session[C], method string, params map[string]any) map[string]any {
	name, ok := params["name"].(string)
	if !ok {
		return nil
	}
	catalog := session.Catalog()
	defs := defsOf(catalog)
	if method == "tools/call" {
		id, ok := capabilityIDByToolName(session, name)
		if !ok {
			return nil
		}
		avail, ok := session.Availability(id)
		if !ok || !avail.Available {
			return nil
		}
		caps, _ := catalog["capabilities"].(map[string]any)
		capObj, ok := caps[id].(map[string]any)
		if !ok {
			return nil
		}
		return toolInputSchema(capObj, defs)
	}
	if !strings.HasPrefix(method, "events/") || !servesEvents(session) {
		return nil
	}
	evs, _ := catalog["events"].(map[string]any)
	evObj, ok := evs[name].(map[string]any)
	if !ok {
		return nil
	}
	in, ok := evObj["input"].(map[string]any)
	if !ok {
		return nil
	}
	return acidcat.Bundle(in, defs)
}

func hasObjectOutput[C any](session *acidcat.Session[C], id string) bool {
	catalog := session.Catalog()
	defs := defsOf(catalog)
	caps, _ := catalog["capabilities"].(map[string]any)
	capObj, ok := caps[id].(map[string]any)
	if !ok {
		return false
	}
	out, ok := capObj["output"].(map[string]any)
	if !ok {
		return false
	}
	bundled := acidcat.Bundle(out, defs)
	return bundled["type"] == "object"
}

func toolResult(outcome acidcat.Outcome, hasOutputSchema bool) map[string]any {
	textContent := func(v any) []any {
		raw, _ := json.Marshal(v)
		return []any{map[string]any{"type": "text", "text": string(raw)}}
	}
	switch outcome.Kind {
	case acidcat.OutcomeCallFailure:
		return map[string]any{
			"content": textContent(outcome.CallFailure.ToJSON()),
			"isError": true,
		}
	case acidcat.OutcomeFailure:
		return map[string]any{
			"content": textContent(map[string]any{"ok": false, "error": outcome.Failure}),
			"isError": true,
		}
	case acidcat.OutcomeValue:
		result := map[string]any{"content": textContent(outcome.Value)}
		if hasOutputSchema {
			result["structuredContent"] = outcome.Value
		}
		if outcome.Negative {
			result["isError"] = true
		}
		return result
	default:
		return map[string]any{
			"content": textContent(map[string]any{"kind": "internal", "message": "The capability failed."}),
			"isError": true,
		}
	}
}

func callTool[C any](ctx context.Context, session *acidcat.Session[C], params map[string]any, textOnly bool) (map[string]any, *rpcError) {
	name, _ := params["name"].(string)
	id, ok := capabilityIDByToolName(session, name)
	if !ok {
		return nil, newRPCError(codeUnknownTool, fmt.Sprintf("Tool '%s' not found", name))
	}
	avail, ok := session.Availability(id)
	if !ok || !avail.Available {
		return nil, newRPCError(codeUnknownTool, fmt.Sprintf("Tool '%s' not found", name))
	}
	var input any = map[string]any{}
	if args, exists := params["arguments"]; exists {
		input = args
	}
	outcome := session.Invoke(ctx, id, input)
	return toolResult(outcome, !textOnly && hasObjectOutput(session, id)), nil
}

func servesEvents[C any](session *acidcat.Session[C]) bool {
	return len(session.EventIDs()) > 0
}

func serverCapabilities[C any](session *acidcat.Session[C], skills []*acidcat.ServedSkill, listChanged bool, attachments bool) map[string]any {
	caps := map[string]any{
		"tools": map[string]any{"listChanged": listChanged},
	}
	extensions := map[string]any{}
	if servesEvents(session) {
		extensions[eventsExtension] = map[string]any{}
	}
	if servesSkills(skills) {
		caps["resources"] = map[string]any{}
		extensions[facts.MCPSkillsExtension] = map[string]any{}
	}
	if attachments {
		caps["resources"] = map[string]any{}
	}
	if len(extensions) > 0 {
		caps["extensions"] = extensions
	}
	return caps
}

func listEvents[C any](session *acidcat.Session[C], webhook bool) []any {
	catalog := session.Catalog()
	defs := defsOf(catalog)
	evs, _ := catalog["events"].(map[string]any)
	delivery := []string{"push", "poll"}
	if webhook {
		delivery = []string{"push", "poll", "webhook"}
	}
	list := make([]any, 0)
	for _, id := range session.EventIDs() {
		evObj, ok := evs[id].(map[string]any)
		if !ok {
			continue
		}
		inSchema := map[string]any{"type": "object"}
		if in, ok := evObj["input"].(map[string]any); ok {
			inSchema = acidcat.Bundle(in, defs)
		}
		payloadSchema := map[string]any{"type": "object"}
		if pl, ok := evObj["payload"].(map[string]any); ok {
			payloadSchema = acidcat.Bundle(pl, defs)
		}
		list = append(list, map[string]any{
			"name":          id,
			"description":   evObj["description"],
			"delivery":      delivery,
			"inputSchema":   inSchema,
			"payloadSchema": payloadSchema,
		})
	}
	return list
}

type maxAgeKind int

const (
	maxAgeAbsent maxAgeKind = iota
	maxAgeValid
	maxAgeInvalid
)

type maxAge struct {
	kind  maxAgeKind
	value uint64
}

func readMaxAge(raw any, exists bool) maxAge {
	if !exists || raw == nil {
		return maxAge{kind: maxAgeAbsent}
	}
	num, ok := raw.(float64)
	if !ok {
		return maxAge{kind: maxAgeInvalid}
	}
	if !math.IsNaN(num) && !math.IsInf(num, 0) && num >= 0 && math.Trunc(num) == num && num <= 9007199254740991.0 {
		return maxAge{kind: maxAgeValid, value: uint64(num)}
	}
	return maxAge{kind: maxAgeInvalid}
}

func (m maxAge) subscribeOption() *float64 {
	switch m.kind {
	case maxAgeValid:
		v := float64(m.value)
		return &v
	case maxAgeInvalid:
		v := math.NaN()
		return &v
	default:
		return nil
	}
}

type subscriptionParams struct {
	name      string
	input     any
	cursor    string
	hasCursor bool
	maxAge    maxAge
}

func parseSubscriptionParams(params map[string]any) (*subscriptionParams, *rpcError) {
	var cursor string
	hasCursor := false
	if rawCursor, exists := params["cursor"]; exists && rawCursor != nil {
		s, ok := rawCursor.(string)
		if !ok {
			return nil, invalidParamsError("cursor must be a string or null.")
		}
		cursor = s
		hasCursor = true
	}
	rawMaxAge, hasMaxAge := params["maxAgeMs"]
	ma := readMaxAge(rawMaxAge, hasMaxAge)

	name, _ := params["name"].(string)
	var input any = map[string]any{}
	if args, exists := params["arguments"]; exists {
		input = args
	}
	return &subscriptionParams{
		name:      name,
		input:     input,
		cursor:    cursor,
		hasCursor: hasCursor,
		maxAge:    ma,
	}, nil
}

func heartbeatGrant(params map[string]any, deployment time.Duration) (time.Duration, *rpcError) {
	const maxSafeInt = 9007199254740991.0
	raw, exists := params["heartbeatMs"]
	if !exists || raw == nil {
		return deployment, nil
	}
	num, ok := raw.(float64)
	if !ok || math.IsNaN(num) || math.IsInf(num, 0) || num < 1 || math.Trunc(num) != num || num > maxSafeInt {
		return 0, invalidParamsError("heartbeatMs must be a positive integer or null.")
	}
	ms := uint64(num)
	if ms < facts.MCPHeartbeatMinMs {
		ms = facts.MCPHeartbeatMinMs
	}
	if ms > facts.MCPHeartbeatMaxMs {
		ms = facts.MCPHeartbeatMaxMs
	}
	return time.Duration(ms) * time.Millisecond, nil
}

func subscribeError(failure *acidcat.CallFailure) *rpcError {
	retryData := func(kind string) map[string]any {
		data := map[string]any{"kind": kind}
		if seconds, ok := failure.EffectiveRetryAfterSeconds(); ok {
			data["retryAfterSeconds"] = seconds
		}
		return data
	}
	switch failure.Kind {
	case acidcat.KindUnknownCapability:
		return newRPCError(codeNotFound, failure.Message).withData(map[string]any{"kind": "event"})
	case acidcat.KindUnauthenticated:
		return newRPCError(codeForbidden, failure.Message).withData(map[string]any{"kind": "unauthenticated"})
	case acidcat.KindForbidden:
		return newRPCError(codeForbidden, failure.Message).withData(map[string]any{"kind": "forbidden"})
	case acidcat.KindRateLimited:
		return newRPCError(codeResourceExhausted, failure.Message).withData(retryData("rate-limited"))
	case acidcat.KindUnavailable:
		return newRPCError(codeInternal, failure.Message).withData(retryData("unavailable"))
	case acidcat.KindInvalidInput:
		return invalidParamsError(failure.Message)
	default:
		return newRPCError(codeInternal, failure.Message)
	}
}

type eventStreamState uint8

const (
	eventStreamStart eventStreamState = iota
	eventStreamOpen
	eventStreamEnded
)

type eventStream struct {
	occurrences *acidcat.Occurrences
	id          any
	resultMeta  map[string]any
	heartbeat   time.Duration
	state       eventStreamState
	lastCursor  *string
}

func startEventStream[C any](ctx context.Context, session *acidcat.Session[C], id any, params map[string]any, resultMeta map[string]any, defaultHeartbeat time.Duration) (*eventStream, *rpcError) {
	read, err := parseSubscriptionParams(params)
	if err != nil {
		return nil, err
	}
	hb, err := heartbeatGrant(params, defaultHeartbeat)
	if err != nil {
		return nil, err
	}
	occ, cf := session.OpenSubscription(ctx, read.name, read.input, acidcat.SubscribeOptions{
		Cursor:   read.cursor,
		MaxAgeMs: read.maxAge.subscribeOption(),
	})
	if cf != nil {
		return nil, subscribeError(cf)
	}
	return &eventStream{
		occurrences: occ,
		id:          id,
		resultMeta:  resultMeta,
		heartbeat:   hb,
		state:       eventStreamStart,
	}, nil
}

func (s *eventStream) close() {
	if s.occurrences != nil {
		s.occurrences.Cancel()
	}
}

func (s *eventStream) heartbeatMs() int64 {
	return s.heartbeat.Milliseconds()
}

func (s *eventStream) notification(method string, members map[string]any) map[string]any {
	members["_meta"] = map[string]any{subIDKey: s.id}
	return map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/events/" + method,
		"params":  members,
	}
}

func (s *eventStream) completeResult() map[string]any {
	meta := acidcat.DeepCopyMap(s.resultMeta)
	if meta == nil {
		meta = map[string]any{}
	}
	meta[subIDKey] = s.id
	return map[string]any{
		"jsonrpc": "2.0",
		"id":      s.id,
		"result": map[string]any{
			"resultType": "complete",
			"_meta":      meta,
		},
	}
}

type activeNotificationParams struct {
	Truncated   bool           `json:"truncated"`
	HeartbeatMs int64          `json:"heartbeatMs"`
	Cursor      string         `json:"cursor,omitempty"`
	Meta        map[string]any `json:"_meta"`
}

func (s *eventStream) activeNotification(truncated bool, cursor string) map[string]any {
	return map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/events/active",
		"params": activeNotificationParams{
			Truncated:   truncated,
			HeartbeatMs: s.heartbeatMs(),
			Cursor:      cursor,
			Meta:        map[string]any{subIDKey: s.id},
		},
	}
}

func (s *eventStream) next(ctx context.Context) ([]map[string]any, bool) {
	if s.state == eventStreamEnded {
		return nil, false
	}
	if s.state == eventStreamStart {
		s.state = eventStreamOpen
		return []map[string]any{s.activeNotification(false, "")}, true
	}

	hbCtx, hbCancel := context.WithTimeout(ctx, s.heartbeat)
	defer hbCancel()

	occ, ok, err := s.occurrences.Next(hbCtx)
	if ctx.Err() != nil {
		s.state = eventStreamEnded
		return nil, false
	}
	if !ok && err == nil && hbCtx.Err() == context.DeadlineExceeded {
		var cursor any
		if s.lastCursor != nil {
			cursor = *s.lastCursor
		}
		return []map[string]any{
			s.notification("heartbeat", map[string]any{"cursor": cursor}),
		}, true
	}
	if err != nil {
		s.state = eventStreamEnded
		msg := err.Error()
		if cf, isCF := err.(*acidcat.CallFailure); isCF {
			msg = cf.Message
		}
		terminated := s.notification("terminated", map[string]any{
			"error": map[string]any{
				"code":    codeInternal,
				"message": msg,
			},
		})
		return []map[string]any{terminated, s.completeResult()}, true
	}
	if !ok {
		s.state = eventStreamEnded
		return []map[string]any{s.completeResult()}, true
	}
	if occ.Cursor != "" {
		c := occ.Cursor
		s.lastCursor = &c
	}
	params := occ.ToJSONWithoutTruncated()
	params["_meta"] = map[string]any{subIDKey: s.id}
	ev := map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/events/event",
		"params":  params,
	}
	if !occ.Truncated {
		return []map[string]any{ev}, true
	}
	return []map[string]any{s.activeNotification(true, occ.Cursor), ev}, true
}

func canonicalJSON(value any) string {
	var b strings.Builder
	writeCanonical(&b, value)
	return b.String()
}

func writeCanonical(b *strings.Builder, value any) {
	switch v := value.(type) {
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		b.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			kb, _ := json.Marshal(k)
			b.Write(kb)
			b.WriteByte(':')
			writeCanonical(b, v[k])
		}
		b.WriteByte('}')
	case []any:
		b.WriteByte('[')
		for i, item := range v {
			if i > 0 {
				b.WriteByte(',')
			}
			writeCanonical(b, item)
		}
		b.WriteByte(']')
	default:
		raw, _ := json.Marshal(v)
		b.Write(raw)
	}
}
