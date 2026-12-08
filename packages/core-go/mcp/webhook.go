package mcp

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type AllowFunc func(*url.URL) bool

type WebhookOptions struct {
	Allow                AllowFunc
	AllowPrivateNetworks bool
	TrustedCertificates  []string
	MaxTTL               time.Duration
	MinTTL               time.Duration
	MaxSubscriptions     int
	Attempts             uint32
	RetryWindow          time.Duration
	Timeout              time.Duration
	RotationGrace        time.Duration
	RetryDelay           func(attempt uint32) time.Duration
	SigningKeys          []map[string]any
	EgressIPRanges       []string
}

func DefaultWebhookOptions() WebhookOptions {
	return WebhookOptions{
		MaxTTL:           3600 * time.Second,
		MinTTL:           60 * time.Second,
		MaxSubscriptions: 100,
		Attempts:         5,
		RetryWindow:      900 * time.Second,
		Timeout:          5 * time.Second,
		RotationGrace:    300 * time.Second,
		RetryDelay: func(attempt uint32) time.Duration {
			pow := uint64(1)
			for i := uint32(1); i < attempt; i++ {
				pow *= 3
			}
			return time.Duration(10*pow) * time.Second
		},
	}
}

func normalizeWebhookOptions(opts WebhookOptions) WebhookOptions {
	def := DefaultWebhookOptions()
	if opts.MaxTTL <= 0 {
		opts.MaxTTL = def.MaxTTL
	}
	if opts.MinTTL <= 0 {
		opts.MinTTL = def.MinTTL
	}
	if opts.MaxSubscriptions <= 0 {
		opts.MaxSubscriptions = def.MaxSubscriptions
	}
	if opts.Attempts == 0 {
		opts.Attempts = def.Attempts
	}
	if opts.RetryWindow <= 0 {
		opts.RetryWindow = def.RetryWindow
	}
	if opts.Timeout <= 0 {
		opts.Timeout = def.Timeout
	}
	if opts.RotationGrace <= 0 {
		opts.RotationGrace = def.RotationGrace
	}
	if opts.RetryDelay == nil {
		opts.RetryDelay = def.RetryDelay
	}
	return opts
}

type webhookSigner struct {
	kid string
	key ed25519.PrivateKey
}

func parseSigningKey(jwk map[string]any) (*webhookSigner, bool) {
	kty, _ := jwk["kty"].(string)
	crv, _ := jwk["crv"].(string)
	kid, _ := jwk["kid"].(string)
	d, _ := jwk["d"].(string)
	if kty != "OKP" || crv != "Ed25519" || kid == "" || d == "" {
		return nil, false
	}
	seed, err := base64.RawURLEncoding.DecodeString(d)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, false
	}
	return &webhookSigner{
		kid: kid,
		key: ed25519.NewKeyFromSeed(seed),
	}, true
}

func (s *webhookSigner) publicJWK() map[string]any {
	pub := s.key.Public().(ed25519.PublicKey)
	return map[string]any{
		"kty": "OKP",
		"crv": "Ed25519",
		"kid": s.kid,
		"x":   base64.RawURLEncoding.EncodeToString(pub),
	}
}

func readSigningKeys(jwks []map[string]any) []*webhookSigner {
	kids := map[string]struct{}{}
	signers := make([]*webhookSigner, 0, len(jwks))
	for i, jwk := range jwks {
		signer, ok := parseSigningKey(jwk)
		if !ok {
			panic(fmt.Sprintf("webhooks.SigningKeys[%d] must be a private Ed25519 JWK: kty \"OKP\", crv \"Ed25519\", a kid that is not empty, and d, the base64url of 32 bytes with no padding", i))
		}
		if _, dup := kids[signer.kid]; dup {
			panic(fmt.Sprintf("webhooks.SigningKeys has the kid %s more than one time", signer.kid))
		}
		kids[signer.kid] = struct{}{}
		signers = append(signers, signer)
	}
	return signers
}

func isValidCIDR(text string) bool {
	addrStr, prefixStr, ok := strings.Cut(text, "/")
	if !ok || prefixStr == "" || !allDigits(prefixStr) {
		return false
	}
	if prefixStr != "0" && strings.HasPrefix(prefixStr, "0") {
		return false
	}
	bits, err := strconv.Atoi(prefixStr)
	if err != nil {
		return false
	}
	addr, err := netip.ParseAddr(addrStr)
	if err != nil {
		return false
	}
	if addr.Is4() {
		return bits >= 0 && bits <= 32
	}
	if addr.Is6() {
		return bits >= 0 && bits <= 128
	}
	return false
}

type webhookSub struct {
	id           string
	key          string
	principal    string
	url          *url.URL
	ended        chan struct{}
	endOnce      sync.Once
	mu           sync.Mutex
	secret       string
	prevSecret   string
	prevUntil    time.Time
	expiresAt    time.Time
	deadline     time.Time
	watermark    *string
	lastDelivery *string
	lastError    *string
}

func (s *webhookSub) stop() {
	s.endOnce.Do(func() {
		close(s.ended)
	})
}

func (s *webhookSub) isEnded() bool {
	select {
	case <-s.ended:
		return true
	default:
		return false
	}
}

func (s *webhookSub) secrets() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := []string{s.secret}
	if s.prevSecret != "" && time.Now().Before(s.prevUntil) {
		list = append(list, s.prevSecret)
	}
	return list
}

type webhooks struct {
	options       WebhookOptions
	signers       []*webhookSigner
	httpClient    *http.Client
	mu            sync.Mutex
	subscriptions map[string]*webhookSub
	admitted      map[string]int
	verified      map[string]struct{}
	starting      *keyGates
	closed        chan struct{}
	closeOnce     sync.Once
	pumps         sync.WaitGroup
}

func newWebhooks(opts WebhookOptions) *webhooks {
	opts = normalizeWebhookOptions(opts)
	signers := readSigningKeys(opts.SigningKeys)
	for _, r := range opts.EgressIPRanges {
		if !isValidCIDR(r) {
			panic(fmt.Sprintf("webhooks.EgressIPRanges has %q, which is not CIDR text", r))
		}
	}
	accepts := func(ip netip.Addr) bool {
		return opts.AllowPrivateNetworks || remote.IsGloballyRoutable(ip)
	}
	transport := &http.Transport{
		TLSClientConfig: remote.TLSConfig(opts.TrustedCertificates),
		DialContext:     remote.DialContextFiltered(accepts),
	}
	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return &webhooks{
		options:       opts,
		signers:       signers,
		httpClient:    client,
		subscriptions: map[string]*webhookSub{},
		admitted:      map[string]int{},
		verified:      map[string]struct{}{},
		starting:      newKeyGates(),
		closed:        make(chan struct{}),
	}
}

func (w *webhooks) isClosed() bool {
	select {
	case <-w.closed:
		return true
	default:
		return false
	}
}

func (w *webhooks) cardInfo() map[string]any {
	info := map[string]any{}
	if len(w.signers) > 0 {
		keys := make([]any, 0, len(w.signers))
		for _, s := range w.signers {
			keys = append(keys, s.publicJWK())
		}
		info["signingKeys"] = map[string]any{"keys": keys}
	}
	if len(w.options.EgressIPRanges) > 0 {
		info["egressIpRanges"] = append([]string{}, w.options.EgressIPRanges...)
	}
	if len(info) == 0 {
		return nil
	}
	return info
}

func (w *webhooks) close() {
	w.closeOnce.Do(func() {
		close(w.closed)
		w.mu.Lock()
		all := make([]*webhookSub, 0, len(w.subscriptions))
		for k, s := range w.subscriptions {
			all = append(all, s)
			delete(w.subscriptions, k)
		}
		w.mu.Unlock()
		for _, s := range all {
			s.stop()
		}
		w.pumps.Wait()
	})
}

func (w *webhooks) endSub(sub *webhookSub) {
	sub.stop()
	w.mu.Lock()
	if cur, ok := w.subscriptions[sub.key]; ok && cur == sub {
		delete(w.subscriptions, sub.key)
	}
	w.mu.Unlock()
}

func (w *webhooks) admit(principal string) (func(key string, sub *webhookSub), func(), bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	count := w.admitted[principal]
	for _, sub := range w.subscriptions {
		if sub.principal == principal {
			count++
		}
	}
	if count >= w.options.MaxSubscriptions {
		return nil, nil, false
	}
	w.admitted[principal]++
	released := false
	release := func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		if released {
			return
		}
		released = true
		w.admitted[principal]--
		if w.admitted[principal] <= 0 {
			delete(w.admitted, principal)
		}
	}
	commit := func(key string, sub *webhookSub) {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.subscriptions[key] = sub
		if !released {
			released = true
			w.admitted[principal]--
			if w.admitted[principal] <= 0 {
				delete(w.admitted, principal)
			}
		}
	}
	return commit, release, true
}

func grantedLifetime(ttlMs *float64, minTTL, maxTTL time.Duration) time.Duration {
	if ttlMs == nil {
		return maxTTL
	}
	minMs := float64(minTTL) / float64(time.Millisecond)
	maxMs := float64(maxTTL) / float64(time.Millisecond)
	clamped := math.Min(math.Max(*ttlMs, minMs), maxMs)
	return time.Duration(clamped * float64(time.Millisecond))
}

func (w *webhooks) grant(sub *webhookSub, ttlMs *float64) {
	lifetime := grantedLifetime(ttlMs, w.options.MinTTL, w.options.MaxTTL)
	now := time.Now()
	sub.mu.Lock()
	sub.expiresAt = now.Add(lifetime)
	sub.deadline = now.Add(lifetime)
	sub.mu.Unlock()
}

func (w *webhooks) subscribe(ctx context.Context, principal string, params map[string]any, open func() (pollSession, func())) (map[string]any, *rpcError) {
	read, err := parseSubscriptionParams(params)
	if err != nil {
		return nil, err
	}
	delivery, _ := params["delivery"].(map[string]any)
	if delivery == nil || delivery["mode"] != "webhook" {
		return nil, invalidParamsError(`delivery must be { mode: "webhook", url, secret }.`)
	}
	rawURL, _ := delivery["url"].(string)
	parsedURL, parseErr := url.Parse(rawURL)
	if parseErr != nil || parsedURL.Scheme != "https" || parsedURL.Host == "" {
		return nil, invalidParamsError("delivery.url must be an https URL.")
	}
	secret, _ := delivery["secret"].(string)
	if secretBytes(secret) == nil {
		return nil, invalidParamsError("delivery.secret must be whsec_ and the base64 of 24 to 64 bytes.")
	}
	var ttlMs *float64
	if rawTTL, exists := params["ttlMs"]; exists && rawTTL != nil {
		f, ok := rawTTL.(float64)
		if !ok || math.IsNaN(f) || math.IsInf(f, 0) || f < 0 {
			return nil, invalidParamsError("ttlMs must be a number of milliseconds or null.")
		}
		ttlMs = &f
	}

	key := canonicalJSON([]any{principal, rawURL, read.name, read.input})
	unlock := w.starting.lock(key)
	defer unlock()

	w.mu.Lock()
	existing := w.subscriptions[key]
	w.mu.Unlock()

	if existing != nil {
		if read.maxAge.kind == maxAgeInvalid {
			return nil, invalidParamsError("maxAgeMs must be an integer that is 0 or more.")
		}
		existing.mu.Lock()
		if existing.secret != secret {
			existing.prevSecret = existing.secret
			existing.prevUntil = time.Now().Add(w.options.RotationGrace)
			existing.secret = secret
		}
		existing.mu.Unlock()
		w.grant(existing, ttlMs)
		return webhookResultOf(existing), nil
	}

	commit, release, admitted := w.admit(principal)
	if !admitted {
		return nil, newRPCError(codeResourceExhausted, "Too many webhook subscriptions.").withData(map[string]any{
			"limit": "subscriptions",
			"max":   w.options.MaxSubscriptions,
		})
	}
	defer release()

	sum := sha256.Sum256([]byte(key))
	id := "sub_" + hex.EncodeToString(sum[:8])

	sess, closeSess := open()
	occurrences, cf := sess.OpenSubscription(ctx, read.name, read.input, acidcat.SubscribeOptions{
		Cursor:   read.cursor,
		MaxAgeMs: read.maxAge.subscribeOption(),
	})
	if cf != nil {
		closeSess()
		return nil, subscribeError(cf)
	}

	var verifyErr string
	if w.isClosed() {
		verifyErr = "connection_refused"
	} else {
		verifyErr = w.verify(principal, rawURL, parsedURL, id, secret)
		if verifyErr == "" && w.isClosed() {
			verifyErr = "connection_refused"
		}
	}
	if verifyErr != "" {
		occurrences.Cancel()
		closeSess()
		return nil, newRPCError(codeCallbackEndpoint, "The callback endpoint did not agree to get deliveries.").withData(map[string]any{
			"reason": verifyErr,
		})
	}

	sub := &webhookSub{
		id:        id,
		key:       key,
		principal: principal,
		url:       parsedURL,
		ended:     make(chan struct{}),
		secret:    secret,
	}
	commit(key, sub)
	w.grant(sub, ttlMs)

	go func() {
		for {
			sub.mu.Lock()
			wait := time.Until(sub.deadline)
			sub.mu.Unlock()
			if wait <= 0 {
				w.endSub(sub)
				return
			}
			timer := time.NewTimer(wait)
			select {
			case <-sub.ended:
				timer.Stop()
				return
			case <-timer.C:
			}
			sub.mu.Lock()
			expired := !time.Now().Before(sub.deadline)
			sub.mu.Unlock()
			if expired {
				w.endSub(sub)
				return
			}
		}
	}()

	w.pumps.Add(1)
	go func() {
		defer w.pumps.Done()
		defer closeSess()
		defer occurrences.Cancel()
		defer w.endSub(sub)
		w.pump(sub, occurrences)
	}()

	return webhookResultOf(sub), nil
}

func (w *webhooks) unsubscribe(principal string, params map[string]any) (map[string]any, *rpcError) {
	name, okName := params["name"].(string)
	delivery, _ := params["delivery"].(map[string]any)
	rawURL, okURL := delivery["url"].(string)
	if !okName || !okURL {
		return nil, invalidParamsError("events/unsubscribe needs name and delivery.url.")
	}
	var input any = map[string]any{}
	if args, exists := params["arguments"]; exists {
		input = args
	}
	key := canonicalJSON([]any{principal, rawURL, name, input})
	w.mu.Lock()
	sub := w.subscriptions[key]
	w.mu.Unlock()
	if sub == nil {
		return nil, newRPCError(codeNotFound, "There is no such subscription.").withData(map[string]any{
			"kind": "subscription",
		})
	}
	w.endSub(sub)
	return map[string]any{}, nil
}

type sentResult int

const (
	sentDelivered sentResult = iota
	sentAbandoned
	sentStopped
)

func (w *webhooks) pump(sub *webhookSub, occurrences *acidcat.Occurrences) {
	readCtx, readCancel := context.WithCancel(context.Background())
	defer readCancel()
	go func() {
		select {
		case <-sub.ended:
			readCancel()
		case <-readCtx.Done():
		}
	}()

	for {
		occ, ok, err := occurrences.Next(readCtx)
		if sub.isEnded() {
			return
		}
		if err != nil {
			msg := err.Error()
			if cf, isCF := err.(*acidcat.CallFailure); isCF {
				msg = cf.Message
			}
			body, _ := json.Marshal(map[string]any{
				"type": "terminated",
				"error": map[string]any{
					"code":    codeInternal,
					"message": msg,
				},
			})
			_ = w.deliver(sub, newWebhookID("terminated"), string(body))
			return
		}
		if !ok {
			return
		}

		sub.mu.Lock()
		watermark := sub.watermark
		sub.mu.Unlock()

		if occ.Truncated {
			var wm any
			if watermark != nil {
				wm = *watermark
			}
			gap, _ := json.Marshal(struct {
				Type   string `json:"type"`
				Cursor any    `json:"cursor"`
			}{
				Type:   "gap",
				Cursor: wm,
			})
			if w.deliver(sub, newWebhookID("gap"), string(gap)) == sentStopped {
				return
			}
		}

		var cursor *string
		if occ.Cursor != "" {
			c := occ.Cursor
			cursor = &c
		} else {
			cursor = watermark
		}

		bodyObj := occ.ToJSONWithoutTruncated()
		if cursor != nil {
			bodyObj["cursor"] = *cursor
		} else {
			delete(bodyObj, "cursor")
		}
		rawBody, _ := json.Marshal(bodyObj)
		if w.deliver(sub, newWebhookID(""), string(rawBody)) == sentStopped {
			return
		}
		sub.mu.Lock()
		sub.watermark = cursor
		sub.mu.Unlock()
	}
}

func (w *webhooks) deliver(sub *webhookSub, webhookID, body string) sentResult {
	start := time.Now()
	for attempt := uint32(1); ; attempt++ {
		if sub.isEnded() {
			return sentStopped
		}
		hdrs := webhookHeaders(sub.id, sub.secrets(), w.signers, webhookID, body)
		status, _, postErr := w.post(sub.url, hdrs, body)
		if postErr == "" && status >= 200 && status < 300 {
			now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
			sub.mu.Lock()
			sub.lastDelivery = &now
			sub.lastError = nil
			sub.mu.Unlock()
			return sentDelivered
		}
		if postErr == "" {
			errCode := statusError(status)
			sub.mu.Lock()
			sub.lastError = &errCode
			sub.mu.Unlock()
			if status == 410 || status == 413 {
				return sentAbandoned
			}
		} else {
			errCode := postErr
			sub.mu.Lock()
			sub.lastError = &errCode
			sub.mu.Unlock()
		}
		delay := w.options.RetryDelay(attempt)
		if attempt >= w.options.Attempts || time.Since(start)+delay > w.options.RetryWindow {
			return sentAbandoned
		}
		timer := time.NewTimer(delay)
		select {
		case <-sub.ended:
			timer.Stop()
			return sentStopped
		case <-timer.C:
		}
	}
}

func (w *webhooks) verify(principal, rawURL string, parsedURL *url.URL, id, secret string) string {
	pair := canonicalJSON([]any{principal, rawURL})
	w.mu.Lock()
	_, alreadyVerified := w.verified[pair]
	w.mu.Unlock()
	if alreadyVerified || (w.options.Allow != nil && w.options.Allow(parsedURL)) {
		return ""
	}
	var challengeBytes [24]byte
	_, _ = rand.Read(challengeBytes[:])
	challenge := base64.RawURLEncoding.EncodeToString(challengeBytes[:])
	bodyBytes, _ := json.Marshal(map[string]any{
		"type":      "verification",
		"challenge": challenge,
	})
	body := string(bodyBytes)
	hdrs := webhookHeaders(id, []string{secret}, w.signers, newWebhookID("verification"), body)
	status, text, postErr := w.post(parsedURL, hdrs, body)
	if postErr != "" {
		return postErr
	}
	if status >= 300 && status < 400 {
		return "challenge_failed"
	}
	if status < 200 || status >= 300 {
		return statusError(status)
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(text), &parsed); err != nil {
		return "challenge_failed"
	}
	answered, ok := parsed["challenge"].(string)
	if !ok || subtle.ConstantTimeCompare([]byte(answered), []byte(challenge)) != 1 {
		return "challenge_failed"
	}
	w.mu.Lock()
	w.verified[pair] = struct{}{}
	w.mu.Unlock()
	return ""
}

func (w *webhooks) post(target *url.URL, hdrs []remote.Header, body string) (int, string, string) {
	ctx, cancel := context.WithTimeout(context.Background(), w.options.Timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), strings.NewReader(body))
	if err != nil {
		return 0, "", "connection_refused"
	}
	req.ContentLength = int64(len(body))
	for _, h := range hdrs {
		req.Header.Set(h.Name, h.Value)
	}
	resp, err := w.httpClient.Do(req)
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded || isTimeoutErr(err) {
			return 0, "", "timeout"
		}
		if isTLSErr(err) {
			return 0, "", "tls_error"
		}
		return 0, "", "connection_refused"
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 65536))
	return resp.StatusCode, string(data), ""
}

func isTimeoutErr(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func isTLSErr(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "tls") || strings.Contains(msg, "x509") || strings.Contains(msg, "certificate")
}

func webhookResultOf(sub *webhookSub) map[string]any {
	sub.mu.Lock()
	defer sub.mu.Unlock()
	var cursor any
	if sub.watermark != nil {
		cursor = *sub.watermark
	}
	var lastDelivery any
	if sub.lastDelivery != nil {
		lastDelivery = *sub.lastDelivery
	}
	var lastErr any
	if sub.lastError != nil {
		lastErr = *sub.lastError
	}
	return map[string]any{
		"id":            sub.id,
		"refreshBefore": sub.expiresAt.UTC().Format("2006-01-02T15:04:05.000Z"),
		"cursor":        cursor,
		"truncated":     false,
		"deliveryStatus": map[string]any{
			"active":         true,
			"lastDeliveryAt": lastDelivery,
			"lastError":      lastErr,
		},
	}
}

func webhookHeaders(subID string, secrets []string, signers []*webhookSigner, webhookID, body string) []remote.Header {
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	signed := webhookID + "." + ts + "." + body
	var sigs []string
	for _, secret := range secrets {
		keyBytes := secretBytes(secret)
		if keyBytes == nil {
			continue
		}
		mac := hmac.New(sha256.New, keyBytes)
		mac.Write([]byte(signed))
		sigs = append(sigs, "v1,"+base64.StdEncoding.EncodeToString(mac.Sum(nil)))
	}
	for _, signer := range signers {
		sig := ed25519.Sign(signer.key, []byte(signed))
		sigs = append(sigs, "v1a,"+base64.StdEncoding.EncodeToString(sig))
	}
	return []remote.Header{
		{Name: "Content-Type", Value: "application/json"},
		{Name: "webhook-id", Value: webhookID},
		{Name: "webhook-timestamp", Value: ts},
		{Name: "webhook-signature", Value: strings.Join(sigs, " ")},
		{Name: "X-MCP-Subscription-Id", Value: subID},
	}
}

func secretBytes(secret string) []byte {
	encoded, ok := strings.CutPrefix(secret, "whsec_")
	if !ok {
		return nil
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) < 24 || len(raw) > 64 {
		return nil
	}
	return raw
}

func newWebhookID(control string) string {
	const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	var b bytes.Buffer
	b.WriteString("msg_")
	if control != "" {
		b.WriteString(control)
		b.WriteByte('_')
	}
	max := big.NewInt(int64(len(chars)))
	for range 24 {
		n, _ := rand.Int(rand.Reader, max)
		b.WriteByte(chars[n.Int64()])
	}
	return b.String()
}

func statusError(status int) string {
	if status >= 500 {
		return "http_5xx"
	}
	return "http_4xx"
}
