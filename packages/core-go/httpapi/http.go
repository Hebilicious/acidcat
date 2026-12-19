package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

const DefaultInitTimeout = time.Duration(facts.HTTPWSInitTimeoutMs) * time.Millisecond

type AttachmentsOptions struct {
	Store        acidcat.AttachmentStore
	MaximumBytes int64
	Owner        func(*http.Request) string
}

func (a *AttachmentsOptions) maxBytes() int64 {
	if a != nil && a.MaximumBytes > 0 {
		return a.MaximumBytes
	}
	return facts.AttachmentMaxBytesDefault
}

func (s *Surface[C]) resolveOwner(r *http.Request, ctx C) string {
	if s.attachmentOwner != nil {
		if owner := s.attachmentOwner(ctx); owner != "" {
			return owner
		}
	} else if a := s.options.Attachments; a != nil && a.Owner != nil {
		if owner := a.Owner(r); owner != "" {
			return owner
		}
	}
	return "default"
}

type Options struct {
	CORS                  remote.CORS
	AllowedOrigins        []string
	Target                string
	Base                  string
	ServeCatalog          *bool
	MaximumBytes          int
	Keepalive             time.Duration
	DisableKeepalive      bool
	ConnectionInitTimeout time.Duration
	DisableInitTimeout    bool
	BufferLimit           int
	Attachments           *AttachmentsOptions
	CapnpBindings         *capnpapi.Bindings
	CapnpLimits           capnpapi.Limits
}

func DefaultOptions() Options {
	serveCatalog := true
	return Options{
		Target:                "api",
		ServeCatalog:          &serveCatalog,
		MaximumBytes:          remote.DefaultMaximumBytes,
		Keepalive:             remote.Keepalive,
		ConnectionInitTimeout: DefaultInitTimeout,
		BufferLimit:           acidcat.DefaultBufferLimit,
	}
}

func normalizeOptions(opts Options) Options {
	if opts.Target == "" {
		opts.Target = "api"
	}
	if opts.ServeCatalog == nil {
		serveCatalog := true
		opts.ServeCatalog = &serveCatalog
	}
	if opts.MaximumBytes <= 0 {
		opts.MaximumBytes = remote.DefaultMaximumBytes
	}
	if !opts.DisableKeepalive && opts.Keepalive <= 0 {
		opts.Keepalive = remote.Keepalive
	}
	if !opts.DisableInitTimeout && opts.ConnectionInitTimeout <= 0 {
		opts.ConnectionInitTimeout = DefaultInitTimeout
	}
	if opts.BufferLimit <= 0 {
		opts.BufferLimit = acidcat.DefaultBufferLimit
	}
	return opts
}

type Surface[C any] struct {
	app             *acidcat.Application[C]
	context         remote.Contexts[C]
	options         Options
	targetCaps      map[string]struct{}
	attachmentOwner func(C) string
	onResponse      remote.ResponseHook[C]
}

func targetCapSet[C any](app *acidcat.Application[C], target string) map[string]struct{} {
	ids := app.TargetCapabilityIDs(target)
	set := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		set[id] = struct{}{}
	}
	return set
}

func NewSurface[C any](app *acidcat.Application[C], appCtx C, options Options) *Surface[C] {
	opts := normalizeOptions(options)
	return &Surface[C]{
		app:        app,
		context:    remote.SharedContext(appCtx),
		options:    opts,
		targetCaps: targetCapSet(app, opts.Target),
	}
}

func WithRequestContext[C any](app *acidcat.Application[C], makeCtx remote.RequestContextFunc[C], options Options) *Surface[C] {
	opts := normalizeOptions(options)
	return &Surface[C]{
		app:        app,
		context:    remote.PerRequestContext(makeCtx),
		options:    opts,
		targetCaps: targetCapSet(app, opts.Target),
	}
}

func (s *Surface[C]) AttachmentOwnerFromContext(resolve func(C) string) *Surface[C] {
	copied := *s
	copied.attachmentOwner = resolve
	return &copied
}

func (s *Surface[C]) OnResponse(hook remote.ResponseHook[C]) *Surface[C] {
	copied := *s
	copied.onResponse = hook
	return &copied
}

func (s *Surface[C]) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rules := remote.Rules{
		Methods:        []string{http.MethodGet, http.MethodPost},
		AllowedOrigins: s.options.AllowedOrigins,
		MaximumBytes:   s.options.MaximumBytes,
	}
	if isWSUpgrade(r) {
		if rej := remote.Screen(r, rules); rej != remote.RejectionNone {
			writeRejected(w, rej)
			return
		}
		path := stripBase(r.URL.Path, s.options.Base)
		if path != "/events" {
			writeNoRoute(w)
			return
		}
		s.handleWSUpgrade(w, r)
		return
	}

	allowMethods := facts.HTTPCORSAllowMethods
	defaultAllowHeaders := facts.HTTPCORSDefaultAllowHeaders
	if s.options.Attachments != nil && s.options.Attachments.Store != nil {
		allowMethods = facts.HTTPAttachmentsCORSAllowMethods
		defaultAllowHeaders = facts.HTTPAttachmentsCORSDefaultAllowHeaders
	}
	if remote.HandleCORSPreflight(w, r, s.options.AllowedOrigins, allowMethods, defaultAllowHeaders, s.options.CORS) {
		return
	}
	remote.ApplyCORSHeaders(w, r, s.options.AllowedOrigins, s.options.CORS)

	rawPath := r.URL.EscapedPath()
	path := stripBase(rawPath, s.options.Base)
	if s.options.Attachments != nil && s.options.Attachments.Store != nil {
		if route, ok := matchAttachmentRoute(path); ok {
			s.handleAttachment(w, r, route)
			return
		}
	}

	isCapPost := r.Method == http.MethodPost && strings.HasPrefix(path, "/capabilities/")
	hasCapnp := false
	if isCapPost && s.options.CapnpBindings != nil {
		if encoded, ok := strings.CutPrefix(path, "/capabilities/"); ok && !strings.Contains(encoded, "/") {
			if capID, ok := percentDecode(encoded); ok {
				_, inTarget := s.targetCaps[capID]
				hasCapnp = !inTarget || s.options.CapnpBindings.HasCapability(capID)
			}
		}
	}
	allowedMedia := []string{"application/json"}
	if isCapPost && hasCapnp {
		allowedMedia = append(allowedMedia, facts.HTTPCapnpMediaType)
	}
	isCapnpReq := isCapPost && hasCapnp && remote.ParseMediaType(r.Header.Get("Content-Type")) == facts.HTTPCapnpMediaType
	effectiveMaxBytes := s.options.MaximumBytes
	if isCapnpReq {
		if capnpMax := s.options.CapnpLimits.EffectiveMaxMessageBytes(); capnpMax < effectiveMaxBytes {
			effectiveMaxBytes = capnpMax
		}
	}
	screenRules := rules
	screenRules.MaximumBytes = 0
	if rej := remote.ScreenMediaTypes(r, screenRules, allowedMedia...); rej != remote.RejectionNone {
		writeRejected(w, rej)
		return
	}
	responseFormat := "json"
	if isCapPost {
		negotiated, ok := remote.NegotiateHTTPCapabilityAccept(r.Header.Get("Accept"), hasCapnp)
		if !ok {
			w.Header().Set("Cache-Control", "no-store")
			remote.WriteEmpty(w, http.StatusNotAcceptable)
			return
		}
		responseFormat = negotiated
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		if cl := r.Header.Get("Content-Length"); cl != "" {
			if n, err := strconv.ParseInt(strings.TrimSpace(cl), 10, 64); err == nil && n > int64(effectiveMaxBytes) {
				writeRejected(w, remote.RejectionTooLarge)
				return
			}
		}
	}
	rawBytes, rej := remote.ReadBoundedBytes(r, effectiveMaxBytes)
	if rej != remote.RejectionNone {
		writeRejected(w, rej)
		return
	}
	var text string
	if !isCapnpReq {
		if !utf8.Valid(rawBytes) {
			writeRejected(w, remote.RejectionNotUTF8)
			return
		}
		text = string(rawBytes)
	}

	appCtx, release, refusal := s.context.Open(r)
	if refusal != nil {
		refusal.Write(w)
		return
	}
	defer release()
	w = remote.WrapResponseWriter(w, r, appCtx, s.onResponse, s.options.AllowedOrigins, s.options.CORS)

	sessionOpts := []acidcat.SessionOption{acidcat.WithBufferLimit(s.options.BufferLimit)}
	if s.options.Attachments != nil && s.options.Attachments.Store != nil {
		sessionOpts = append(
			sessionOpts,
			acidcat.WithAttachmentStore(s.options.Attachments.Store),
			acidcat.WithAttachmentOwner(s.resolveOwner(r, appCtx)),
			acidcat.WithReleaseAttachmentsOnClose(false),
		)
	}
	session := acidcat.OpenSession(s.app, s.options.Target, appCtx, sessionOpts...)
	defer session.Close()

	if r.Method == http.MethodGet {
		switch {
		case path == "/capabilities":
			listed, cf := session.Capabilities(r.Context())
			if cf != nil {
				writeFailure(w, cf)
				return
			}
			remote.WriteJSON(w, http.StatusOK, listedCapabilitiesJSON(listed))
		case path == facts.HTTPCapabilitiesStreamPath:
			remote.CloseWithServer(r.Context(), session)
			updates, cf := session.Observe(r.Context())
			if cf != nil {
				writeFailure(w, cf)
				return
			}
			defer updates.Cancel()
			writeSSEStream(w, r, s.options.Keepalive, s.options.DisableKeepalive, updates.Next, formatCapabilityUpdate)
		case strings.HasPrefix(path, "/capabilities/") && strings.HasSuffix(path, facts.HTTPCapabilityStateSuffix):
			encoded := strings.TrimSuffix(strings.TrimPrefix(path, "/capabilities/"), facts.HTTPCapabilityStateSuffix)
			id, ok := percentDecode(encoded)
			if !ok {
				writeNoRoute(w)
				return
			}
			value, cf := session.StateValue(r.Context(), id)
			if cf != nil {
				writeFailure(w, cf)
				return
			}
			remote.WriteJSON(w, http.StatusOK, value)
		case path == "/events":
			ids := session.EventIDs()
			entries := make([]map[string]any, 0, len(ids))
			for _, id := range ids {
				entries = append(entries, map[string]any{"id": id})
			}
			remote.WriteJSON(w, http.StatusOK, entries)
		case path == "/catalog":
			if *s.options.ServeCatalog {
				remote.WriteJSON(w, http.StatusOK, session.Catalog())
			} else {
				writeNoRoute(w)
			}
		default:
			writeNoRoute(w)
		}
		return
	}

	type routeKind int
	const (
		routeCapability routeKind = iota
		routeEvent
	)
	var kind routeKind
	var encoded string
	if id, ok := strings.CutPrefix(path, "/capabilities/"); ok {
		kind = routeCapability
		encoded = id
	} else if id, ok := strings.CutPrefix(path, "/events/"); ok {
		kind = routeEvent
		encoded = id
	} else {
		writeNoRoute(w)
		return
	}
	id, ok := percentDecode(encoded)
	if !ok {
		writeNoRoute(w)
		return
	}

	if kind == routeCapability {
		writeCapFailure := func(cf *acidcat.CallFailure, format string) {
			if format == "capnp" && s.options.CapnpBindings != nil {
				writeCapnpFailure(w, cf)
				return
			}
			writeFailure(w, cf)
		}
		var input any
		if isCapnpReq {
			if cf := beforeBodyDecode(session, false, id); cf != nil {
				writeCapFailure(cf, responseFormat)
				return
			}
			decoded, err := s.options.CapnpBindings.DecodeHTTPInput(id, rawBytes, s.options.CapnpLimits)
			if err != nil {
				writeCapFailure(acidcat.NewCallFailure(acidcat.KindInvalidInput, "The request body is not valid Cap'n Proto."), responseFormat)
				return
			}
			input = decoded
		} else if text == "" {
			input = map[string]any{}
		} else if err := json.Unmarshal([]byte(text), &input); err != nil {
			writeCapFailure(notJSONFailure(session, false, id), responseFormat)
			return
		}
		outcome := session.Invoke(r.Context(), id, input)
		if outcome.Kind == acidcat.OutcomeCallFailure {
			writeCapFailure(outcome.CallFailure, responseFormat)
			return
		}
		if responseFormat == "capnp" && s.options.CapnpBindings != nil {
			encoded, negative, err := s.options.CapnpBindings.EncodeHTTPOutcome(id, outcome)
			if err != nil {
				writeCapnpFailure(w, acidcat.NewCallFailure(acidcat.KindInternal, "Failed to encode Cap'n Proto outcome."))
				return
			}
			w.Header().Set("Content-Type", facts.HTTPCapnpMediaType)
			if negative {
				w.Header().Set(facts.HTTPVerdictHeader, "negative")
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(encoded)
			return
		}
		remote.WriteJSON(w, http.StatusOK, outcome.ToJSON())
		return
	}

	var input any
	if text == "" {
		input = map[string]any{}
	} else if err := json.Unmarshal([]byte(text), &input); err != nil {
		writeFailure(w, notJSONFailure(session, true, id))
		return
	}

	var maxAgeMs *float64
	if rawQuery := r.URL.RawQuery; rawQuery != "" {
		for pair := range strings.SplitSeq(rawQuery, "&") {
			if rawVal, found := strings.CutPrefix(pair, "maxAgeMs="); found {
				v := math.NaN()
				if rawVal != "" && allASCIIDigits(rawVal) {
					if parsed, err := strconv.ParseFloat(rawVal, 64); err == nil {
						v = parsed
					}
				}
				maxAgeMs = &v
				break
			}
		}
	}
	cursor := r.Header.Get("Last-Event-ID")
	remote.CloseWithServer(r.Context(), session)

	occurrences, cf := session.OpenSubscription(r.Context(), id, input, acidcat.SubscribeOptions{
		Cursor:   cursor,
		MaxAgeMs: maxAgeMs,
	})
	if cf != nil {
		writeFailure(w, cf)
		return
	}
	defer occurrences.Cancel()
	writeSSEStream(w, r, s.options.Keepalive, s.options.DisableKeepalive, occurrences.Next, func(occ acidcat.Occurrence) string {
		raw, _ := json.Marshal(occ.ToJSON())
		return remote.SSEMessage("next", occ.Cursor, string(raw))
	})
}

func listedCapabilitiesJSON(listed []acidcat.CapabilityAvailability) []map[string]any {
	entries := make([]map[string]any, 0, len(listed))
	for _, item := range listed {
		entry := map[string]any{"id": item.ID}
		for k, v := range item.Availability.Members() {
			entry[k] = v
		}
		entries = append(entries, entry)
	}
	return entries
}

func formatCapabilityUpdate(update acidcat.CapabilityUpdate) string {
	var payload map[string]any
	if update.Type == facts.HTTPCapabilityUpdateTypes[0] {
		payload = map[string]any{
			"type":         facts.HTTPCapabilityUpdateTypes[0],
			"capabilities": listedCapabilitiesJSON(update.Capabilities),
		}
	} else {
		payload = map[string]any{
			"type":  facts.HTTPCapabilityUpdateTypes[1],
			"id":    update.ID,
			"value": update.Value,
		}
	}
	raw, _ := json.Marshal(payload)
	return remote.SSEMessage("next", "", string(raw))
}

func writeSSEStream[T any](
	w http.ResponseWriter,
	r *http.Request,
	keepalive time.Duration,
	disableKeepalive bool,
	nextFn func(context.Context) (T, bool, error),
	formatFn func(T) string,
) {
	w.Header().Set("Content-Type", facts.SSEMediaType)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}

	type nextItem struct {
		val T
		ok  bool
		err error
	}

	reqCtx := r.Context()
	for {
		itemCh := make(chan nextItem, 1)
		go func() {
			val, ok, err := nextFn(reqCtx)
			itemCh <- nextItem{val: val, ok: ok, err: err}
		}()

		var timer *time.Timer
		var timerCh <-chan time.Time
		if !disableKeepalive && keepalive > 0 {
			timer = time.NewTimer(keepalive)
			timerCh = timer.C
		}

		waiting := true
		for waiting {
			select {
			case <-reqCtx.Done():
				if timer != nil {
					timer.Stop()
				}
				return
			case <-timerCh:
				if _, err := w.Write([]byte(":\n\n")); err != nil {
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
				timer.Reset(keepalive)
			case item := <-itemCh:
				if timer != nil {
					timer.Stop()
				}
				waiting = false
				var msg string
				var last bool
				if item.err != nil {
					var cf *acidcat.CallFailure
					if asCF, ok := item.err.(*acidcat.CallFailure); ok {
						cf = asCF
					} else {
						cf = acidcat.NewCallFailure(acidcat.KindInternal, item.err.Error())
					}
					raw, _ := json.Marshal(cf.ToJSON())
					msg = remote.SSEMessage("error", "", string(raw))
					last = true
				} else if !item.ok {
					msg = remote.SSEMessage("complete", "", "")
					last = true
				} else {
					msg = formatFn(item.val)
					last = false
				}
				if _, err := w.Write([]byte(msg)); err != nil {
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
				if last {
					return
				}
			}
		}
	}
}

type attachmentRoute struct {
	isUpload  bool
	handle    string
	hasHandle bool
}

func matchAttachmentRoute(path string) (attachmentRoute, bool) {
	if path == "/attachments" {
		return attachmentRoute{isUpload: true}, true
	}
	if raw, ok := strings.CutPrefix(path, "/attachments/"); ok {
		decoded, decOK := percentDecode(raw)
		if decOK && acidcat.IsAttachmentHandle(decoded) && !strings.Contains(decoded, "/") {
			return attachmentRoute{handle: decoded, hasHandle: true}, true
		}
		return attachmentRoute{}, true
	}
	return attachmentRoute{}, false
}

func (s *Surface[C]) handleAttachment(w http.ResponseWriter, r *http.Request, route attachmentRoute) {
	att := s.options.Attachments
	allowedMethods := []string{http.MethodGet, http.MethodHead, http.MethodDelete}
	allowHeader := "GET, HEAD, DELETE"
	if route.isUpload {
		allowedMethods = []string{http.MethodPost}
		allowHeader = "POST"
	}
	if !slices.Contains(allowedMethods, r.Method) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Allow", allowHeader)
		remote.WriteEmpty(w, http.StatusMethodNotAllowed)
		return
	}
	if origins := r.Header.Values("Origin"); len(origins) > 0 {
		if len(origins) != 1 || !slices.Contains(s.options.AllowedOrigins, origins[0]) {
			w.Header().Set("Cache-Control", "no-store")
			remote.WriteEmpty(w, http.StatusForbidden)
			return
		}
	}
	maxBytes := att.maxBytes()
	if route.isUpload {
		if cl := strings.TrimSpace(r.Header.Get("Content-Length")); cl != "" {
			if n, err := strconv.ParseInt(cl, 10, 64); err == nil && n > maxBytes {
				w.Header().Set("Cache-Control", "no-store")
				remote.WriteEmpty(w, http.StatusRequestEntityTooLarge)
				return
			}
		}
	}
	appCtx, release, refusal := s.context.Open(r)
	if refusal != nil {
		refusal.Write(w)
		return
	}
	defer release()
	owner := s.resolveOwner(r, appCtx)

	if route.isUpload {
		expectedSHA := strings.TrimSpace(r.Header.Get(facts.AttachmentSHA256Header))
		if expectedSHA != "" && !acidcat.IsSHA256Hex(expectedSHA) {
			w.Header().Set("Cache-Control", "no-store")
			remote.WriteJSON(w, http.StatusBadRequest, acidcat.NewCallFailure(
				acidcat.KindInvalidInput,
				fmt.Sprintf("%s must be 64 hexadecimal digits.", facts.AttachmentSHA256Header),
			).ToJSON())
			return
		}
		rawName := r.Header.Get(facts.AttachmentNameHeader)
		if rawName == "" {
			rawName = acidcat.ParseContentDispositionFilename(r.Header.Get("Content-Disposition"))
		}
		name := acidcat.SanitizeAttachmentName(rawName)
		mediaType := acidcat.NormalizeAttachmentMediaType(r.Header.Get("Content-Type"))
		var sizeHint *int64
		if cl := strings.TrimSpace(r.Header.Get("Content-Length")); cl != "" {
			if n, err := strconv.ParseInt(cl, 10, 64); err == nil && n >= 0 {
				sizeHint = &n
			}
		}
		meta, err := att.Store.Put(r.Context(), acidcat.StorePutInput{
			Owner:          owner,
			Retained:       false,
			Name:           name,
			MediaType:      mediaType,
			Body:           r.Body,
			Size:           sizeHint,
			MaxBytes:       &maxBytes,
			ExpectedSHA256: strings.ToLower(expectedSHA),
		})
		if err != nil {
			w.Header().Set("Cache-Control", "no-store")
			var attErr *acidcat.AttachmentError
			if errors.As(err, &attErr) {
				if attErr.Kind == acidcat.AttachmentErrorTooLarge {
					remote.WriteEmpty(w, http.StatusRequestEntityTooLarge)
					return
				}
				if attErr.Kind == acidcat.AttachmentErrorSHA256Mismatch {
					remote.WriteJSON(w, http.StatusBadRequest, acidcat.NewCallFailure(
						acidcat.KindInvalidInput,
						attErr.Message,
					).ToJSON())
					return
				}
			}
			remote.WriteJSON(w, http.StatusInternalServerError, acidcat.NewCallFailure(
				acidcat.KindInternal,
				"Failed to store attachment.",
			).ToJSON())
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		remote.WriteJSON(w, http.StatusCreated, meta)
		return
	}

	switch r.Method {
	case http.MethodDelete:
		if route.hasHandle {
			_ = att.Store.Delete(r.Context(), route.handle, owner, false)
		}
		w.Header().Set("Cache-Control", "no-store")
		remote.WriteEmpty(w, http.StatusNoContent)
	case http.MethodHead:
		if !route.hasHandle {
			writeAttachmentNotFound(w, true)
			return
		}
		meta, err := att.Store.Head(r.Context(), route.handle, owner)
		if err != nil {
			remote.WriteEmpty(w, http.StatusInternalServerError)
			return
		}
		if meta == nil {
			writeAttachmentNotFound(w, true)
			return
		}
		writeAttachmentHeaders(w.Header(), *meta)
		remote.WriteEmpty(w, http.StatusOK)
	case http.MethodGet:
		if !route.hasHandle {
			writeAttachmentNotFound(w, false)
			return
		}
		attachment, err := att.Store.Get(r.Context(), route.handle, owner)
		if err != nil {
			w.Header().Set("Cache-Control", "no-store")
			remote.WriteJSON(w, http.StatusInternalServerError, acidcat.NewCallFailure(
				acidcat.KindInternal,
				"Failed to read attachment.",
			).ToJSON())
			return
		}
		if attachment == nil {
			writeAttachmentNotFound(w, false)
			return
		}
		defer attachment.Body.Close()
		writeAttachmentHeaders(w.Header(), attachment.AttachmentMeta)
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, attachment.Body)
	}
}

func writeAttachmentNotFound(w http.ResponseWriter, head bool) {
	w.Header().Set("Cache-Control", "no-store")
	if head {
		w.Header().Set("Content-Type", "application/json")
		remote.WriteEmpty(w, http.StatusNotFound)
		return
	}
	remote.WriteJSON(w, http.StatusNotFound, acidcat.NewCallFailure(
		acidcat.KindUnknownCapability,
		"Attachment not found.",
	).ToJSON())
}

func writeAttachmentHeaders(h http.Header, meta acidcat.AttachmentMeta) {
	h.Set("Content-Type", meta.MediaType)
	h.Set("Content-Length", strconv.FormatInt(meta.Size, 10))
	h.Set("Content-Disposition", acidcat.AttachmentContentDisposition(meta.Name))
	h.Set("Cache-Control", "no-store")
	if meta.ETag != "" {
		h.Set("ETag", meta.ETag)
	}
	if meta.SHA256 != "" {
		h.Set(facts.AttachmentSHA256Header, meta.SHA256)
	}
}

func stripBase(path, base string) string {
	if base == "" {
		return path
	}
	rest, ok := strings.CutPrefix(path, base)
	if !ok {
		return ""
	}
	return rest
}

func beforeBodyDecode[C any](session *acidcat.Session[C], isEvent bool, id string) *acidcat.CallFailure {
	if isEvent {
		if !session.HasEvent(id) {
			return acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no event %s.", id))
		}
		return nil
	}
	avail, ok := session.Availability(id)
	if !ok {
		return acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no capability %s.", id))
	}
	if !avail.Available {
		return acidcat.NewCallFailure(acidcat.KindUnavailable, avail.Reason)
	}
	return nil
}

func notJSONFailure[C any](session *acidcat.Session[C], isEvent bool, id string) *acidcat.CallFailure {
	if cf := beforeBodyDecode(session, isEvent, id); cf != nil {
		return cf
	}
	return acidcat.NewCallFailure(acidcat.KindInvalidInput, "The request body is not JSON.")
}

func writeCapnpFailure(w http.ResponseWriter, failure *acidcat.CallFailure) {
	if seconds, ok := failure.EffectiveRetryAfterSeconds(); ok {
		w.Header().Set("Retry-After", strconv.FormatUint(seconds, 10))
	}
	encoded, err := capnpapi.EncodeHTTPCallFailure(failure)
	if err != nil {
		remote.WriteEmpty(w, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", facts.HTTPCapnpMediaType)
	w.WriteHeader(failure.Kind.HTTPStatus())
	_, _ = w.Write(encoded)
}

func writeFailure(w http.ResponseWriter, failure *acidcat.CallFailure) {
	if seconds, ok := failure.EffectiveRetryAfterSeconds(); ok {
		w.Header().Set("Retry-After", strconv.FormatUint(seconds, 10))
	}
	remote.WriteJSON(w, failure.Kind.HTTPStatus(), failure.ToJSON())
}

func writeNoRoute(w http.ResponseWriter) {
	writeFailure(w, acidcat.NewCallFailure(acidcat.KindUnknownCapability, "There is no such route."))
}

func writeRejected(w http.ResponseWriter, rej remote.Rejection) {
	w.Header().Set("Cache-Control", "no-store")
	if rej == remote.RejectionMethod {
		w.Header().Set("Allow", "GET, POST")
	}
	remote.WriteEmpty(w, rej.Status())
}

func percentDecode(s string) (string, bool) {
	var out []byte
	for i := 0; i < len(s); i++ {
		if s[i] == '%' {
			if i+2 >= len(s) {
				return "", false
			}
			v, err := strconv.ParseUint(s[i+1:i+3], 16, 8)
			if err != nil {
				return "", false
			}
			out = append(out, byte(v))
			i += 2
		} else {
			out = append(out, s[i])
		}
	}
	return string(out), true
}

func allASCIIDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}
