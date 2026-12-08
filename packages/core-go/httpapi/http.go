package httpapi

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

const DefaultInitTimeout = time.Duration(facts.HTTPWSInitTimeoutMs) * time.Millisecond

type Options struct {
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
	app     *acidcat.Application[C]
	context remote.Contexts[C]
	options Options
}

func NewSurface[C any](app *acidcat.Application[C], appCtx C, options Options) *Surface[C] {
	return &Surface[C]{
		app:     app,
		context: remote.SharedContext(appCtx),
		options: normalizeOptions(options),
	}
}

func WithRequestContext[C any](app *acidcat.Application[C], makeCtx remote.RequestContextFunc[C], options Options) *Surface[C] {
	return &Surface[C]{
		app:     app,
		context: remote.PerRequestContext(makeCtx),
		options: normalizeOptions(options),
	}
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

	if remote.HandleCORSPreflight(w, r, s.options.AllowedOrigins, facts.HTTPCORSAllowMethods, facts.HTTPCORSDefaultAllowHeaders) {
		return
	}
	remote.ApplyCORSHeaders(w, r, s.options.AllowedOrigins)

	text, rej := remote.ReadRequest(r, rules)
	if rej != remote.RejectionNone {
		writeRejected(w, rej)
		return
	}
	rawPath := r.URL.EscapedPath()
	path := stripBase(rawPath, s.options.Base)

	appCtx, refusal := s.context.Open(r)
	if refusal != nil {
		refusal.Write(w)
		return
	}

	session := acidcat.OpenSession(s.app, s.options.Target, appCtx, acidcat.WithBufferLimit(s.options.BufferLimit))
	defer session.Close()

	if r.Method == http.MethodGet {
		switch path {
		case "/capabilities":
			ids := session.CapabilityIDs()
			entries := make([]map[string]any, 0, len(ids))
			for _, id := range ids {
				entry := map[string]any{"id": id}
				if avail, ok := session.Availability(id); ok {
					for k, v := range avail.Members() {
						entry[k] = v
					}
				}
				entries = append(entries, entry)
			}
			remote.WriteJSON(w, http.StatusOK, entries)
		case "/events":
			ids := session.EventIDs()
			entries := make([]map[string]any, 0, len(ids))
			for _, id := range ids {
				entries = append(entries, map[string]any{"id": id})
			}
			remote.WriteJSON(w, http.StatusOK, entries)
		case "/catalog":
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

	var input any
	if text == "" {
		input = map[string]any{}
	} else {
		if err := json.Unmarshal([]byte(text), &input); err != nil {
			writeFailure(w, notJSONFailure(session, kind == routeEvent, id))
			return
		}
	}

	if kind == routeCapability {
		outcome := session.Invoke(r.Context(), id, input)
		if outcome.Kind == acidcat.OutcomeCallFailure {
			writeFailure(w, outcome.CallFailure)
			return
		}
		remote.WriteJSON(w, http.StatusOK, outcome.ToJSON())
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

	w.Header().Set("Content-Type", facts.SSEMediaType)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	if flusher != nil {
		flusher.Flush()
	}

	type nextItem struct {
		occ acidcat.Occurrence
		ok  bool
		err error
	}

	reqCtx := r.Context()
	keepalive := s.options.Keepalive
	for {
		itemCh := make(chan nextItem, 1)
		nextCtx, nextCancel := func() (c any, f func()) { return nil, nil }()
		_ = nextCtx
		_ = nextCancel

		go func() {
			occ, ok, err := occurrences.Next(reqCtx)
			itemCh <- nextItem{occ: occ, ok: ok, err: err}
		}()

		var timer *time.Timer
		var timerCh <-chan time.Time
		if !s.options.DisableKeepalive && keepalive > 0 {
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
					raw, _ := json.Marshal(item.occ.ToJSON())
					msg = remote.SSEMessage("next", item.occ.Cursor, string(raw))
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

func notJSONFailure[C any](session *acidcat.Session[C], isEvent bool, id string) *acidcat.CallFailure {
	if isEvent {
		if !session.HasEvent(id) {
			return acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no event %s.", id))
		}
		return acidcat.NewCallFailure(acidcat.KindInvalidInput, "The request body is not JSON.")
	}
	avail, ok := session.Availability(id)
	if !ok {
		return acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no capability %s.", id))
	}
	if !avail.Available {
		return acidcat.NewCallFailure(acidcat.KindUnavailable, avail.Reason)
	}
	return acidcat.NewCallFailure(acidcat.KindInvalidInput, "The request body is not JSON.")
}

func writeFailure(w http.ResponseWriter, failure *acidcat.CallFailure) {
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
