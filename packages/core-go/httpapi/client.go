package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

const maximumAnswerBytes = 64 * 1024 * 1024

type EventTransport int

const (
	EventTransportSSE EventTransport = iota
	EventTransportWebSocket
)

type Client struct {
	base                string
	headers             []remote.Header
	dynamicHeaders      func(context.Context) http.Header
	onUnauthorized      func(context.Context, string) bool
	onResponse          func(context.Context, int, http.Header)
	trustedCertificates []string
	unixSocket          string
	events              EventTransport
	wsPool              *wsPool
	capnpBindings       *capnpapi.Bindings
	capnpLimits         capnpapi.Limits
	httpClient          func() *http.Client
}

func NewClient(base string) (*Client, error) {
	trimmed := strings.TrimRight(base, "/")
	if err := rejectCredentials(trimmed); err != nil {
		return nil, err
	}
	if strings.ContainsAny(trimmed, "?#") {
		return nil, fmt.Errorf("%s has a query or a fragment.", trimmed)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("%s is not a URL.", trimmed)
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("%s is not an http or https URL.", trimmed)
	}
	client := &Client{
		base:   trimmed,
		wsPool: &wsPool{},
	}
	return client.withTransport(), nil
}

func rejectCredentials(base string) error {
	rest := base
	if _, after, ok := strings.Cut(base, "://"); ok {
		rest = after
	}
	authority, _, _ := strings.Cut(rest, "/")
	if strings.Contains(authority, "@") {
		return errors.New("The URL has a user name or a password. Give a token in a header instead.")
	}
	return nil
}

func (c *Client) cloneConfig() *Client {
	copied := *c
	copied.headers = append([]remote.Header{}, c.headers...)
	copied.trustedCertificates = append([]string{}, c.trustedCertificates...)
	copied.wsPool = &wsPool{}
	return &copied
}

func (c *Client) Events(transport EventTransport) *Client {
	copied := c.cloneConfig()
	copied.events = transport
	return copied
}

func (c *Client) Header(name, value string) (*Client, error) {
	if !isValidHeaderName(name) {
		return nil, fmt.Errorf("%s is not a header name.", name)
	}
	if !isValidHeaderValue(value) {
		return nil, fmt.Errorf("The value of the header %s is not valid.", name)
	}
	copied := c.cloneConfig()
	copied.headers = append(copied.headers, remote.Header{Name: name, Value: value})
	return copied, nil
}

func (c *Client) DynamicHeaders(fn func(context.Context) http.Header) *Client {
	copied := c.cloneConfig()
	copied.dynamicHeaders = fn
	return copied
}

func (c *Client) OnUnauthorized(fn func(context.Context, string) bool) *Client {
	copied := c.cloneConfig()
	copied.onUnauthorized = fn
	return copied
}

func (c *Client) OnResponse(fn func(context.Context, int, http.Header)) *Client {
	copied := c.cloneConfig()
	copied.onResponse = fn
	return copied
}

func (c *Client) TrustCertificate(pem string) *Client {
	copied := c.cloneConfig()
	copied.trustedCertificates = append(copied.trustedCertificates, pem)
	return copied.withTransport()
}

func (c *Client) UnixSocket(path string) *Client {
	copied := c.cloneConfig()
	copied.unixSocket = path
	return copied.withTransport()
}

func (c *Client) CapnpBindings(bindings *capnpapi.Bindings) *Client {
	copied := c.cloneConfig()
	copied.capnpBindings = bindings
	return copied
}

func (c *Client) CapnpLimits(limits capnpapi.Limits) *Client {
	copied := c.cloneConfig()
	copied.capnpLimits = limits
	return copied
}

func (c *Client) Base() string {
	return c.base
}

func (c *Client) AttachmentStore() acidcat.AttachmentStore {
	return &httpClientAttachmentStore{client: c}
}

func (c *Client) Attachments() *acidcat.SessionAttachments {
	return acidcat.NewSessionAttachments(c.AttachmentStore(), "default")
}

type httpClientAttachmentStore struct {
	client *Client
}

func (s *httpClientAttachmentStore) Put(ctx context.Context, input acidcat.StorePutInput) (acidcat.AttachmentMeta, error) {
	body := input.Body
	if body == nil {
		body = bytes.NewReader(nil)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.client.base+"/attachments", body)
	if err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	req.Header.Set("Content-Type", acidcat.NormalizeAttachmentMediaType(input.MediaType))
	req.Header.Set(facts.AttachmentNameHeader, acidcat.SanitizeAttachmentName(input.Name))
	if input.ExpectedSHA256 != "" {
		req.Header.Set(facts.AttachmentSHA256Header, input.ExpectedSHA256)
	}
	if input.Size != nil {
		req.ContentLength = *input.Size
	}
	for _, h := range s.client.headers {
		req.Header.Add(h.Name, h.Value)
	}
	resp, err := s.client.httpClient().Do(req)
	if err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusRequestEntityTooLarge {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorTooLarge, "Attachment exceeds server size limit.")
	}
	if resp.StatusCode == http.StatusBadRequest {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorSHA256Mismatch, "Attachment upload rejected by server.")
	}
	if resp.StatusCode != http.StatusCreated {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, fmt.Sprintf("Attachment upload failed with status %d.", resp.StatusCode))
	}
	var meta acidcat.AttachmentMeta
	if err := json.NewDecoder(resp.Body).Decode(&meta); err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, "Invalid attachment upload response.")
	}
	return meta, nil
}

func (s *httpClientAttachmentStore) Get(ctx context.Context, handle, _ string) (*acidcat.Attachment, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.client.base+"/attachments/"+pathSegment(handle), nil)
	if err != nil {
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	for _, h := range s.client.headers {
		req.Header.Add(h.Name, h.Value)
	}
	resp, err := s.client.httpClient().Do(req)
	if err != nil {
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	if resp.StatusCode == http.StatusNotFound {
		_ = resp.Body.Close()
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, fmt.Sprintf("Attachment download failed with status %d.", resp.StatusCode))
	}
	return &acidcat.Attachment{
		AttachmentMeta: metaFromHeaders(handle, resp.Header),
		Body:           resp.Body,
	}, nil
}

func (s *httpClientAttachmentStore) Head(ctx context.Context, handle, _ string) (*acidcat.AttachmentMeta, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, s.client.base+"/attachments/"+pathSegment(handle), nil)
	if err != nil {
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	for _, h := range s.client.headers {
		req.Header.Add(h.Name, h.Value)
	}
	resp, err := s.client.httpClient().Do(req)
	if err != nil {
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, fmt.Sprintf("Attachment head failed with status %d.", resp.StatusCode))
	}
	meta := metaFromHeaders(handle, resp.Header)
	return &meta, nil
}

func (s *httpClientAttachmentStore) Keep(_ context.Context, _, _ string) (bool, error) {
	return false, nil
}

func (s *httpClientAttachmentStore) Delete(ctx context.Context, handle, _ string, _ bool) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, s.client.base+"/attachments/"+pathSegment(handle), nil)
	if err != nil {
		return acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	for _, h := range s.client.headers {
		req.Header.Add(h.Name, h.Value)
	}
	resp, err := s.client.httpClient().Do(req)
	if err != nil {
		return acidcat.NewAttachmentError(acidcat.AttachmentErrorStore, err.Error())
	}
	defer resp.Body.Close()
	return nil
}

func metaFromHeaders(handle string, h http.Header) acidcat.AttachmentMeta {
	name := acidcat.SanitizeAttachmentName(acidcat.ParseContentDispositionFilename(h.Get("Content-Disposition")))
	mediaType := acidcat.NormalizeAttachmentMediaType(h.Get("Content-Type"))
	var size int64
	if cl := strings.TrimSpace(h.Get("Content-Length")); cl != "" {
		if n, err := strconv.ParseInt(cl, 10, 64); err == nil && n >= 0 {
			size = n
		}
	}
	return acidcat.AttachmentMeta{
		Handle:    handle,
		Name:      name,
		MediaType: mediaType,
		Size:      size,
		ETag:      h.Get("ETag"),
		SHA256:    h.Get(facts.AttachmentSHA256Header),
	}
}

func (c *Client) withTransport() *Client {
	c.httpClient = sync.OnceValue(c.newHTTPClient)
	return c
}

func (c *Client) newHTTPClient() *http.Client {
	transport := &http.Transport{
		IdleConnTimeout: 90 * time.Second,
		TLSClientConfig: remote.TLSConfig(c.trustedCertificates),
	}
	if c.unixSocket != "" {
		socketPath := c.unixSocket
		transport.DialContext = func(_ context.Context, _, _ string) (net.Conn, error) {
			return remote.DialUnix(socketPath)
		}
	} else {
		transport.DialContext = remote.DialContextFiltered(nil)
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (c *Client) resolveHeaders(ctx context.Context) ([]remote.Header, *acidcat.CallFailure) {
	resolved := append([]remote.Header{}, c.headers...)
	if c.dynamicHeaders != nil {
		for name, values := range c.dynamicHeaders(ctx) {
			if !isValidHeaderName(name) {
				return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "The header name is not valid.")
			}
			for _, value := range values {
				if !isValidHeaderValue(value) {
					return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("The value of the header %s is not valid.", name))
				}
				resolved = append(resolved, remote.Header{Name: name, Value: value})
			}
		}
	}
	return resolved, nil
}

func (c *Client) sendWithMedia(ctx context.Context, method, path string, body []byte, contentType, accept, lastEventID string) (*http.Response, *acidcat.CallFailure) {
	if lastEventID != "" && !isValidHeaderValue(lastEventID) {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "The cursor must contain only visible ASCII characters, spaces and tabs.")
	}
	unreachable := func() *acidcat.CallFailure {
		return acidcat.NewCallFailure(acidcat.KindUnavailable, fmt.Sprintf("The server at %s does not answer.", c.base))
	}
	headers, cf := c.resolveHeaders(ctx)
	if cf != nil {
		return nil, cf
	}
	fullURL := c.base + path
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, reader)
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("%s is not a path.", path))
	}
	if accept == "" {
		accept = "application/json, " + facts.SSEMediaType
	}
	req.Header.Set("Accept", accept)
	if body != nil {
		if contentType == "" {
			contentType = "application/json"
		}
		req.Header.Set("Content-Type", contentType)
	}
	if lastEventID != "" {
		req.Header.Set("Last-Event-ID", lastEventID)
	}
	for _, h := range headers {
		req.Header.Add(h.Name, h.Value)
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, acidcat.CancelledCallFailure()
		}
		return nil, unreachable()
	}
	if c.onResponse != nil {
		c.onResponse(ctx, resp.StatusCode, resp.Header.Clone())
	}
	return resp, nil
}

func (c *Client) send(ctx context.Context, method, path string, body []byte, lastEventID string) (*http.Response, *acidcat.CallFailure) {
	return c.sendWithMedia(ctx, method, path, body, "application/json", "", lastEventID)
}

func parseCapabilityList(body any) ([]acidcat.CapabilityAvailability, *acidcat.CallFailure) {
	items, ok := body.([]any)
	if !ok {
		return nil, notAnAnswer()
	}
	out := make([]acidcat.CapabilityAvailability, 0, len(items))
	for _, raw := range items {
		item, ok := raw.(map[string]any)
		if !ok {
			return nil, notAnAnswer()
		}
		id, okID := item["id"].(string)
		avail, okAvail := item["available"].(bool)
		if !okID || !okAvail {
			return nil, notAnAnswer()
		}
		if avail {
			out = append(out, acidcat.CapabilityAvailability{ID: id, Availability: acidcat.Available()})
		} else {
			reason, okReason := item["reason"].(string)
			if !okReason {
				return nil, notAnAnswer()
			}
			out = append(out, acidcat.CapabilityAvailability{ID: id, Availability: acidcat.Unavailable(reason)})
		}
	}
	return out, nil
}

func parseCapabilityUpdate(data string) (acidcat.CapabilityUpdate, *acidcat.CallFailure) {
	var raw any
	if err := json.Unmarshal([]byte(data), &raw); err != nil {
		return acidcat.CapabilityUpdate{}, notAnAnswer()
	}
	obj, ok := raw.(map[string]any)
	if !ok {
		return acidcat.CapabilityUpdate{}, notAnAnswer()
	}
	updateType, _ := obj["type"].(string)
	if updateType == facts.HTTPCapabilityUpdateTypes[0] {
		caps, cf := parseCapabilityList(obj["capabilities"])
		if cf != nil {
			return acidcat.CapabilityUpdate{}, cf
		}
		return acidcat.CapabilityUpdate{Type: updateType, Capabilities: caps}, nil
	}
	if updateType == facts.HTTPCapabilityUpdateTypes[1] {
		id, okID := obj["id"].(string)
		value, hasValue := obj["value"]
		if !okID || !hasValue {
			return acidcat.CapabilityUpdate{}, notAnAnswer()
		}
		return acidcat.CapabilityUpdate{Type: updateType, ID: id, Value: value}, nil
	}
	return acidcat.CapabilityUpdate{}, notAnAnswer()
}

func (c *Client) Capabilities(ctx context.Context) ([]acidcat.CapabilityAvailability, *acidcat.CallFailure) {
	if ctx.Err() != nil {
		return nil, acidcat.CancelledCallFailure()
	}
	resp, cf := c.send(ctx, http.MethodGet, "/capabilities", nil, "")
	if cf != nil {
		return nil, cf
	}
	defer resp.Body.Close()

	status, body, cf := readJSONResponse(ctx, resp)
	if cf != nil {
		return nil, cf
	}
	if status != http.StatusOK {
		return nil, parseCallFailure(body, resp.Header.Get("Retry-After"))
	}
	return parseCapabilityList(body)
}

func (c *Client) StateValue(ctx context.Context, id string) (any, *acidcat.CallFailure) {
	if ctx.Err() != nil {
		return nil, acidcat.CancelledCallFailure()
	}
	resp, cf := c.send(ctx, http.MethodGet, "/capabilities/"+pathSegment(id)+facts.HTTPCapabilityStateSuffix, nil, "")
	if cf != nil {
		return nil, cf
	}
	defer resp.Body.Close()

	status, body, cf := readJSONResponse(ctx, resp)
	if cf != nil {
		return nil, cf
	}
	if status != http.StatusOK {
		return nil, parseCallFailure(body, resp.Header.Get("Retry-After"))
	}
	return body, nil
}

func (c *Client) openSSE(ctx context.Context, method, path string, body []byte, lastEventID string) (*http.Response, context.Context, context.CancelFunc, *acidcat.CallFailure) {
	streamCtx, streamCancel := context.WithCancel(ctx)
	resp, cf := c.send(streamCtx, method, path, body, lastEventID)
	if cf != nil {
		streamCancel()
		return nil, nil, nil, cf
	}
	if resp.StatusCode != http.StatusOK {
		defer resp.Body.Close()
		_, parsed, rcf := readJSONResponse(streamCtx, resp)
		streamCancel()
		if rcf != nil {
			return nil, nil, nil, rcf
		}
		return nil, nil, nil, parseCallFailure(parsed, resp.Header.Get("Retry-After"))
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), facts.SSEMediaType) {
		_ = resp.Body.Close()
		streamCancel()
		return nil, nil, nil, notAnAnswer()
	}
	return resp, streamCtx, streamCancel, nil
}

func (c *Client) Observe(ctx context.Context) (*acidcat.CapabilityUpdates, *acidcat.CallFailure) {
	if ctx.Err() != nil {
		return nil, acidcat.CancelledCallFailure()
	}
	resp, streamCtx, streamCancel, cf := c.openSSE(ctx, http.MethodGet, facts.HTTPCapabilitiesStreamPath, nil, "")
	if cf != nil {
		return nil, cf
	}
	updates, push, end := acidcat.NewCapabilityUpdates(func() {
		streamCancel()
		_ = resp.Body.Close()
	})
	go func() {
		defer resp.Body.Close()
		defer streamCancel()
		readSSEMessages(streamCtx, resp.Body, func(data string) *acidcat.CallFailure {
			update, ucf := parseCapabilityUpdate(data)
			if ucf != nil {
				return ucf
			}
			push(update)
			return nil
		}, end)
	}()
	return updates, nil
}

func (c *Client) Invoke(ctx context.Context, id string, input any) acidcat.Outcome {
	if ctx.Err() != nil {
		return acidcat.CallFailureOutcome(acidcat.CancelledCallFailure())
	}
	useCapnp := c.capnpBindings != nil && c.capnpBindings.HasCapability(id)
	var rawBody []byte
	contentType := "application/json"
	accept := ""
	if useCapnp {
		accept = facts.HTTPCapnpMediaType + ", application/json;q=0.5"
		normalized := input
		if normalized == nil {
			normalized = map[string]any{}
		}
		if encoded, err := c.capnpBindings.EncodeHTTPInput(id, normalized); err == nil {
			rawBody = encoded
			contentType = facts.HTTPCapnpMediaType
		}
	}
	if rawBody == nil {
		var err error
		rawBody, err = json.Marshal(input)
		if err != nil {
			return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error()))
		}
	}
	path := "/capabilities/" + pathSegment(id)
	resp, cf := c.sendWithMedia(ctx, http.MethodPost, path, rawBody, contentType, accept, "")
	if cf == nil && resp.StatusCode == http.StatusUnauthorized && c.onUnauthorized != nil && ctx.Err() == nil && c.onUnauthorized(ctx, id) {
		resp.Body.Close()
		if ctx.Err() != nil {
			return acidcat.CallFailureOutcome(acidcat.CancelledCallFailure())
		}
		resp, cf = c.sendWithMedia(ctx, http.MethodPost, path, rawBody, contentType, accept, "")
	}
	if cf != nil {
		return acidcat.CallFailureOutcome(cf)
	}
	defer resp.Body.Close()

	if useCapnp && remote.ParseMediaType(resp.Header.Get("Content-Type")) == facts.HTTPCapnpMediaType {
		data, cf := readBoundedResponse(ctx, resp, min(maximumAnswerBytes, c.capnpLimits.EffectiveMaxMessageBytes()))
		if cf != nil {
			return acidcat.CallFailureOutcome(cf)
		}
		if resp.StatusCode != http.StatusOK {
			decoded, err := capnpapi.DecodeHTTPCallFailure(data, c.capnpLimits)
			if err != nil {
				return acidcat.CallFailureOutcome(notAnAnswer())
			}
			if decoded.RetryAfterSeconds == nil {
				if parsed, ok := parseRetryAfterHeader(resp.Header.Get("Retry-After")); ok && decoded.Kind.SupportsRetryAfter() {
					decoded = decoded.WithRetryAfterSeconds(parsed)
				}
			}
			return acidcat.CallFailureOutcome(decoded)
		}
		negative := strings.EqualFold(strings.TrimSpace(resp.Header.Get(facts.HTTPVerdictHeader)), "negative")
		return c.capnpBindings.DecodeHTTPOutcome(id, data, negative, c.capnpLimits)
	}

	status, body, cf := readJSONResponse(ctx, resp)
	if cf != nil {
		return acidcat.CallFailureOutcome(cf)
	}
	if status != http.StatusOK {
		return acidcat.CallFailureOutcome(parseCallFailure(body, resp.Header.Get("Retry-After")))
	}
	obj, ok := body.(map[string]any)
	if !ok {
		return acidcat.CallFailureOutcome(notAnAnswer())
	}
	okFlag, isBool := obj["ok"].(bool)
	verdict, marked := obj["verdict"]
	if !isBool || marked && (!okFlag || verdict != "negative") {
		return acidcat.CallFailureOutcome(notAnAnswer())
	}
	if okFlag {
		val, exists := obj["value"]
		if !exists {
			return acidcat.CallFailureOutcome(notAnAnswer())
		}
		return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: val, Negative: marked}
	}
	errVal, exists := obj["error"]
	if !exists {
		return acidcat.CallFailureOutcome(notAnAnswer())
	}
	return acidcat.FailureOutcome(errVal)
}

func (c *Client) Subscribe(ctx context.Context, id string, input any, options acidcat.SubscribeOptions) (*acidcat.Occurrences, *acidcat.CallFailure) {
	if ctx.Err() != nil {
		return nil, subscriptionCancelled()
	}
	var maxAgeMs *uint64
	if options.MaxAgeMs != nil {
		v := *options.MaxAgeMs
		if v < 0 || v != float64(int64(v)) || v > 9007199254740991.0 {
			return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "maxAgeMs must be an integer that is 0 or more.")
		}
		u := uint64(v)
		maxAgeMs = &u
	}
	if c.events == EventTransportWebSocket {
		return c.subscribeWS(ctx, id, input, options.Cursor, maxAgeMs)
	}
	path := "/events/" + pathSegment(id)
	if maxAgeMs != nil {
		path += "?maxAgeMs=" + strconv.FormatUint(*maxAgeMs, 10)
	}
	rawBody, err := json.Marshal(input)
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
	}
	resp, streamCtx, streamCancel, cf := c.openSSE(ctx, http.MethodPost, path, rawBody, options.Cursor)
	if cf != nil {
		return nil, cf
	}

	occ, push, end, markEnded := acidcat.NewOccurrencesFromForward(func() {
		streamCancel()
		_ = resp.Body.Close()
	})

	go func() {
		defer markEnded()
		defer resp.Body.Close()
		defer streamCancel()
		readSSEStream(streamCtx, resp.Body, push, end)
	}()

	return occ, nil
}

func parseOccurrence(raw any) (acidcat.Occurrence, bool) {
	obj, ok := raw.(map[string]any)
	if !ok {
		return acidcat.Occurrence{}, false
	}
	for k := range obj {
		switch k {
		case "eventId", "name", "timestamp", "data", "cursor", "truncated":
		default:
			return acidcat.Occurrence{}, false
		}
	}
	eventID, ok := obj["eventId"].(string)
	if !ok || eventID == "" {
		return acidcat.Occurrence{}, false
	}
	name, ok := obj["name"].(string)
	if !ok || name == "" {
		return acidcat.Occurrence{}, false
	}
	timestamp, ok := obj["timestamp"].(string)
	if !ok || timestamp == "" {
		return acidcat.Occurrence{}, false
	}
	data, ok := obj["data"].(map[string]any)
	if !ok {
		return acidcat.Occurrence{}, false
	}
	occ := acidcat.Occurrence{
		EventID:   eventID,
		Name:      name,
		Timestamp: timestamp,
		Data:      data,
	}
	if rawCursor, hasCursor := obj["cursor"]; hasCursor {
		cursor, ok := rawCursor.(string)
		if !ok {
			return acidcat.Occurrence{}, false
		}
		occ.Cursor = cursor
	}
	if rawTruncated, hasTruncated := obj["truncated"]; hasTruncated {
		truncated, ok := rawTruncated.(bool)
		if !ok {
			return acidcat.Occurrence{}, false
		}
		occ.Truncated = truncated
	}
	return occ, true
}

func readSSEStream(ctx context.Context, body io.Reader, push func(acidcat.Occurrence, int), end func(*acidcat.CallFailure)) {
	const limit = 1 << 20
	readSSEMessages(ctx, body, func(data string) *acidcat.CallFailure {
		var raw any
		if err := json.Unmarshal([]byte(data), &raw); err != nil {
			return notAnAnswer()
		}
		occ, ok := parseOccurrence(raw)
		if !ok {
			return notAnAnswer()
		}
		push(occ, limit)
		return nil
	}, end)
}

func readSSEMessages(ctx context.Context, body io.Reader, onNext func(string) *acidcat.CallFailure, end func(*acidcat.CallFailure)) {
	var buf []byte
	var eventName string
	var dataLines []string
	ended := false

	dispatch := func() {
		ev := eventName
		data := strings.Join(dataLines, "\n")
		eventName = ""
		dataLines = nil
		switch ev {
		case "next":
			if cf := onNext(data); cf != nil {
				end(cf)
				ended = true
			}
		case "complete":
			end(nil)
			ended = true
		case "error":
			var raw any
			if err := json.Unmarshal([]byte(data), &raw); err != nil {
				end(notAnAnswer())
			} else {
				end(parseCallFailure(raw, ""))
			}
			ended = true
		}
	}

	processLines := func(eof bool) {
		for !ended {
			idx := bytes.IndexAny(buf, "\r\n")
			if idx == -1 {
				return
			}
			term := 1
			if buf[idx] == '\r' {
				if idx+1 >= len(buf) {
					if !eof {
						return
					}
				} else if buf[idx+1] == '\n' {
					term = 2
				}
			}
			line := string(buf[:idx])
			buf = buf[idx+term:]
			if line == "" {
				dispatch()
			} else {
				field, val, _ := strings.Cut(line, ":")
				val = strings.TrimPrefix(val, " ")
				switch field {
				case "event":
					eventName = val
				case "data":
					dataLines = append(dataLines, val)
				}
			}
		}
	}

	tmp := make([]byte, 4096)
	for !ended {
		n, err := body.Read(tmp)
		if n > 0 {
			buf = append(buf, tmp[:n]...)
			processLines(false)
		}
		if err != nil {
			if len(buf) > 0 && buf[len(buf)-1] == '\r' {
				processLines(true)
			}
			if !ended {
				if ctx.Err() != nil {
					end(nil)
				} else {
					end(brokenConnection())
				}
			}
			return
		}
	}
}

type wsPool struct {
	connectMu sync.Mutex
	mu        sync.Mutex
	current   *wsClientConn
}

type wsClientSubscriber struct {
	startOnce sync.Once
	startCh   chan *acidcat.CallFailure
	push      func(acidcat.Occurrence, int)
	end       func(*acidcat.CallFailure)
}

func (s *wsClientSubscriber) markStarted() {
	s.startOnce.Do(func() {
		s.startCh <- nil
	})
}

func (s *wsClientSubscriber) fail(cf *acidcat.CallFailure) {
	started := true
	s.startOnce.Do(func() {
		started = false
		s.startCh <- cf
	})
	if started {
		s.end(cf)
	}
}

type wsClientConn struct {
	conn        *websocket.Conn
	outCh       chan wsOutbound
	writerDone  chan struct{}
	mu          sync.Mutex
	nextID      uint64
	pendingOpen int
	closed      bool
	subscribers map[string]*wsClientSubscriber
}

func (p *wsPool) detach(conn *wsClientConn) {
	p.mu.Lock()
	if p.current == conn {
		p.current = nil
	}
	p.mu.Unlock()
}

func (p *wsPool) closeIfIdle(conn *wsClientConn) bool {
	conn.mu.Lock()
	idle := !conn.closed && len(conn.subscribers) == 0 && conn.pendingOpen == 0
	if idle {
		conn.closed = true
	}
	conn.mu.Unlock()
	if idle {
		p.detach(conn)
		select {
		case conn.outCh <- wsOutbound{close: true, closeCode: websocket.StatusNormalClosure}:
		case <-conn.writerDone:
		}
	}
	return idle
}

func (c *Client) acquireWS(ctx context.Context) (*wsClientConn, *acidcat.CallFailure) {
	c.wsPool.connectMu.Lock()
	defer c.wsPool.connectMu.Unlock()

	c.wsPool.mu.Lock()
	existing := c.wsPool.current
	c.wsPool.mu.Unlock()
	if existing != nil {
		existing.mu.Lock()
		if !existing.closed {
			existing.pendingOpen++
			existing.mu.Unlock()
			return existing, nil
		}
		existing.mu.Unlock()
	}

	unreachable := func() *acidcat.CallFailure {
		return acidcat.NewCallFailure(acidcat.KindUnavailable, fmt.Sprintf("The server at %s does not answer.", c.base))
	}

	var wsURL string
	if rest, ok := strings.CutPrefix(c.base, "https://"); ok {
		wsURL = "wss://" + rest + "/events"
	} else if rest, ok := strings.CutPrefix(c.base, "http://"); ok {
		wsURL = "ws://" + rest + "/events"
	} else {
		return nil, unreachable()
	}

	resolvedHeaders, cf := c.resolveHeaders(ctx)
	if cf != nil {
		return nil, cf
	}
	headers := http.Header{}
	for _, h := range resolvedHeaders {
		headers.Add(h.Name, h.Value)
	}
	dialOpts := &websocket.DialOptions{
		HTTPClient:   c.httpClient(),
		HTTPHeader:   headers,
		Subprotocols: []string{facts.HTTPWSSubprotocol},
	}
	conn, _, err := websocket.Dial(ctx, wsURL, dialOpts)
	if err != nil {
		if ctx.Err() != nil {
			return nil, subscriptionCancelled()
		}
		return nil, unreachable()
	}
	conn.SetReadLimit(maximumAnswerBytes)

	initMsg := map[string]any{"type": "connection_init"}
	if len(resolvedHeaders) > 0 {
		hdrMap := map[string]string{}
		for _, h := range resolvedHeaders {
			hdrMap[strings.ToLower(h.Name)] = h.Value
		}
		initMsg["headers"] = hdrMap
	}
	initBytes, _ := json.Marshal(initMsg)
	if err := conn.Write(ctx, websocket.MessageText, initBytes); err != nil {
		_ = conn.CloseNow()
		if ctx.Err() != nil {
			return nil, subscriptionCancelled()
		}
		return nil, brokenConnection()
	}

	for {
		mt, data, err := conn.Read(ctx)
		if err != nil {
			_ = conn.CloseNow()
			if ctx.Err() != nil {
				return nil, subscriptionCancelled()
			}
			return nil, wsCloseRefusal(err)
		}
		if mt != websocket.MessageText {
			_ = conn.CloseNow()
			return nil, notAnAnswer()
		}
		var msg map[string]any
		if err := json.Unmarshal(data, &msg); err != nil {
			_ = conn.CloseNow()
			return nil, notAnAnswer()
		}
		switch msg["type"] {
		case "connection_ack":
			goto acked
		case "ping":
			if err := conn.Write(ctx, websocket.MessageText, []byte(facts.HTTPWSPong)); err != nil {
				_ = conn.CloseNow()
				if ctx.Err() != nil {
					return nil, subscriptionCancelled()
				}
				return nil, brokenConnection()
			}
		case "pong":
		default:
			_ = conn.CloseNow()
			return nil, notAnAnswer()
		}
	}

acked:
	outCh := make(chan wsOutbound, 128)
	writerDone := make(chan struct{})
	clientConn := &wsClientConn{
		conn:        conn,
		outCh:       outCh,
		writerDone:  writerDone,
		pendingOpen: 1,
		subscribers: map[string]*wsClientSubscriber{},
	}

	c.wsPool.mu.Lock()
	c.wsPool.current = clientConn
	c.wsPool.mu.Unlock()

	go func() {
		defer close(writerDone)
		for msg := range outCh {
			if msg.close {
				_ = conn.Close(msg.closeCode, msg.reason)
				return
			}
			if err := conn.Write(context.Background(), websocket.MessageText, []byte(msg.text)); err != nil {
				return
			}
		}
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	go func() {
		failAll := brokenConnection()
		for {
			mt, data, err := conn.Read(context.Background())
			if err != nil {
				break
			}
			if mt != websocket.MessageText {
				failAll = notAnAnswer()
				break
			}
			var raw map[string]any
			if err := json.Unmarshal(data, &raw); err != nil {
				failAll = notAnAnswer()
				break
			}
			msgType, _ := raw["type"].(string)
			switch msgType {
			case "ping":
				select {
				case outCh <- wsOutbound{text: facts.HTTPWSPong}:
				case <-writerDone:
				}
			case "pong", "connection_ack":
			case "subscribed":
				id, _ := raw["id"].(string)
				if id == "" {
					failAll = notAnAnswer()
					goto done
				}
				clientConn.mu.Lock()
				sub := clientConn.subscribers[id]
				clientConn.mu.Unlock()
				if sub != nil {
					sub.markStarted()
				}
			case "next":
				id, _ := raw["id"].(string)
				if id == "" {
					failAll = notAnAnswer()
					goto done
				}
				occ, ok := parseOccurrence(raw["payload"])
				if !ok {
					failAll = notAnAnswer()
					goto done
				}
				clientConn.mu.Lock()
				sub := clientConn.subscribers[id]
				clientConn.mu.Unlock()
				if sub != nil {
					sub.markStarted()
					sub.push(occ, 1<<20)
				}
			case "complete":
				id, _ := raw["id"].(string)
				if id == "" {
					failAll = notAnAnswer()
					goto done
				}
				clientConn.mu.Lock()
				sub := clientConn.subscribers[id]
				delete(clientConn.subscribers, id)
				clientConn.mu.Unlock()
				if sub != nil {
					sub.markStarted()
					sub.end(nil)
				}
				if c.wsPool.closeIfIdle(clientConn) {
					goto done
				}
			case "error":
				id, _ := raw["id"].(string)
				if id == "" {
					failAll = notAnAnswer()
					goto done
				}
				cf := parseCallFailure(raw["payload"], "")
				clientConn.mu.Lock()
				sub := clientConn.subscribers[id]
				delete(clientConn.subscribers, id)
				clientConn.mu.Unlock()
				if sub != nil {
					sub.fail(cf)
				}
				if c.wsPool.closeIfIdle(clientConn) {
					goto done
				}
			default:
				failAll = notAnAnswer()
				goto done
			}
		}

	done:
		clientConn.mu.Lock()
		clientConn.closed = true
		for id, sub := range clientConn.subscribers {
			delete(clientConn.subscribers, id)
			sub.fail(failAll)
		}
		clientConn.mu.Unlock()
		c.wsPool.detach(clientConn)
		select {
		case outCh <- wsOutbound{close: true, closeCode: websocket.StatusNormalClosure}:
		case <-writerDone:
		}
		<-writerDone
	}()

	return clientConn, nil
}

func (c *Client) subscribeWS(ctx context.Context, event string, input any, cursor string, maxAgeMs *uint64) (*acidcat.Occurrences, *acidcat.CallFailure) {
	conn, cf := c.acquireWS(ctx)
	if cf != nil {
		return nil, cf
	}

	var subID string
	var cancelOnce sync.Once
	var occ *acidcat.Occurrences
	var push func(acidcat.Occurrence, int)
	var end func(*acidcat.CallFailure)
	var markEnded func()

	occ, push, end, markEnded = acidcat.NewOccurrencesFromForward(func() {
		cancelOnce.Do(func() {
			conn.mu.Lock()
			_, existed := conn.subscribers[subID]
			delete(conn.subscribers, subID)
			conn.mu.Unlock()
			if existed {
				select {
				case conn.outCh <- wsOutbound{text: completeFrame(subID)}:
				case <-conn.writerDone:
				}
				c.wsPool.closeIfIdle(conn)
			}
			markEnded()
		})
	})

	startCh := make(chan *acidcat.CallFailure, 1)
	sub := &wsClientSubscriber{
		startCh: startCh,
		push:    push,
		end: func(cf *acidcat.CallFailure) {
			end(cf)
			cancelOnce.Do(markEnded)
		},
	}

	conn.mu.Lock()
	if conn.pendingOpen > 0 {
		conn.pendingOpen--
	}
	if conn.closed {
		conn.mu.Unlock()
		return nil, brokenConnection()
	}
	conn.nextID++
	subID = strconv.FormatUint(conn.nextID, 10)
	conn.subscribers[subID] = sub
	conn.mu.Unlock()

	reqMap := map[string]any{
		"type":  "subscribe",
		"id":    subID,
		"event": event,
		"input": input,
	}
	if cursor != "" {
		reqMap["cursor"] = cursor
	}
	if maxAgeMs != nil {
		reqMap["maxAgeMs"] = *maxAgeMs
	}
	reqBytes, _ := json.Marshal(reqMap)
	select {
	case conn.outCh <- wsOutbound{text: string(reqBytes)}:
	case <-conn.writerDone:
		return nil, brokenConnection()
	}

	select {
	case <-ctx.Done():
		occ.Cancel()
		return nil, subscriptionCancelled()
	case startFail := <-startCh:
		if startFail != nil {
			occ.Cancel()
			return nil, startFail
		}
		return occ, nil
	}
}

func wsCloseRefusal(err error) *acidcat.CallFailure {
	var ce websocket.CloseError
	if errors.As(err, &ce) && ce.Code >= 4400 && ce.Code <= 4599 {
		reason := ce.Reason
		if reason == "" {
			reason = "The server refused the WebSocket connection."
		}
		return acidcat.NewCallFailure(acidcat.KindInternal, reason)
	}
	return brokenConnection()
}

func pathSegment(id string) string {
	var b strings.Builder
	for i := 0; i < len(id); i++ {
		ch := id[i]
		if (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ||
			ch == '-' || ch == '.' || ch == '_' || ch == '~' {
			b.WriteByte(ch)
		} else {
			fmt.Fprintf(&b, "%%%02X", ch)
		}
	}
	return b.String()
}

func readBoundedResponse(ctx context.Context, resp *http.Response, limit int) ([]byte, *acidcat.CallFailure) {
	data, err := io.ReadAll(io.LimitReader(resp.Body, int64(limit)+1))
	if err != nil {
		if ctx.Err() != nil {
			return nil, acidcat.CancelledCallFailure()
		}
		return nil, brokenConnection()
	}
	if len(data) > limit {
		return nil, notAnAnswer()
	}
	return data, nil
}

func readJSONResponse(ctx context.Context, resp *http.Response) (int, any, *acidcat.CallFailure) {
	data, cf := readBoundedResponse(ctx, resp, maximumAnswerBytes)
	if cf != nil {
		return 0, nil, cf
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		return 0, nil, notAnAnswer()
	}
	return resp.StatusCode, out, nil
}

func parseRetryAfterHeader(value string) (uint64, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || !allASCIIDigits(trimmed) {
		return 0, false
	}
	n, err := strconv.ParseUint(trimmed, 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}

func parseCallFailure(body any, retryAfterHeader string) *acidcat.CallFailure {
	obj, ok := body.(map[string]any)
	if !ok {
		return notAnAnswer()
	}
	kindStr, okK := obj["kind"].(string)
	msg, okM := obj["message"].(string)
	if !okK || !okM {
		return notAnAnswer()
	}
	kind := acidcat.Kind(kindStr)
	switch kind {
	case acidcat.KindCancelled,
		acidcat.KindUnknownCapability,
		acidcat.KindUnavailable,
		acidcat.KindInvalidInput,
		acidcat.KindUnauthenticated,
		acidcat.KindForbidden,
		acidcat.KindRateLimited,
		acidcat.KindInternal:
		cf := acidcat.NewCallFailure(kind, msg)
		if rawRetry, exists := obj["retryAfterSeconds"]; exists && rawRetry != nil {
			num, okNum := rawRetry.(float64)
			if !okNum || math.IsNaN(num) || math.IsInf(num, 0) || num < 0 || math.Trunc(num) != num || num > 9007199254740991.0 {
				return notAnAnswer()
			}
			cf.WithRetryAfterSeconds(uint64(num))
		} else if kind.SupportsRetryAfter() {
			if seconds, okHdr := parseRetryAfterHeader(retryAfterHeader); okHdr {
				cf.WithRetryAfterSeconds(seconds)
			}
		}
		return cf
	default:
		return notAnAnswer()
	}
}

func notAnAnswer() *acidcat.CallFailure {
	return acidcat.NewCallFailure(acidcat.KindInternal, "The server gave an answer that the HTTP surface does not give.")
}

func brokenConnection() *acidcat.CallFailure {
	return acidcat.NewCallFailure(acidcat.KindInternal, "The connection to the server broke.")
}

func subscriptionCancelled() *acidcat.CallFailure {
	return acidcat.NewCallFailure(acidcat.KindCancelled, "The subscription was cancelled.")
}
