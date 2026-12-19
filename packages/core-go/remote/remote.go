package remote

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const (
	Keepalive           = time.Duration(facts.KeepaliveMs) * time.Millisecond
	DefaultMaximumBytes = 1048576
)

type Route struct {
	Prefix  string
	Handler http.Handler
}

type Rejection string

const (
	RejectionNone      Rejection = ""
	RejectionMethod    Rejection = "method"
	RejectionOrigin    Rejection = "origin"
	RejectionMediaType Rejection = "media-type"
	RejectionTooLarge  Rejection = "too-large"
	RejectionNotUTF8   Rejection = "not-utf8"
)

func (r Rejection) Status() int {
	if spec, ok := facts.MCPRejections[string(r)]; ok {
		return spec.Status
	}
	return 400
}

func (r Rejection) RPCCode() (int64, bool) {
	if spec, ok := facts.MCPRejections[string(r)]; ok && spec.HasCode {
		return spec.RPCCode, true
	}
	return 0, false
}

type Rules struct {
	Methods        []string
	AllowedOrigins []string
	MaximumBytes   int
}

func ParseMediaType(ct string) string {
	mediaType, _, _ := strings.Cut(ct, ";")
	return strings.ToLower(strings.TrimSpace(mediaType))
}

func parseQValue(raw string) (float64, bool) {
	s := strings.TrimSpace(raw)
	if len(s) == 0 {
		return 0, false
	}
	if s[0] != '0' && s[0] != '1' {
		return 0, false
	}
	if len(s) > 1 {
		if s[1] != '.' || len(s) > 5 {
			return 0, false
		}
		for i := 2; i < len(s); i++ {
			if s[i] < '0' || s[i] > '9' {
				return 0, false
			}
			if s[0] == '1' && s[i] != '0' {
				return 0, false
			}
		}
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v < 0 || v > 1 {
		return 0, false
	}
	return v, true
}

// NegotiateHTTPCapabilityAccept chooses "json" or "capnp" from an HTTP Accept header.
// Empty or absent Accept defaults to "json". Returns ("", false) when no offered type has q > 0 (406).
func NegotiateHTTPCapabilityAccept(accept string, allowCapnp bool) (string, bool) {
	if strings.TrimSpace(accept) == "" {
		return "json", true
	}
	jsonSpec, jsonQ := 0, -1.0
	capnpSpec, capnpQ := 0, -1.0

	consider := func(target string, spec int, q float64) {
		if target == "json" {
			if spec > jsonSpec || (spec == jsonSpec && q > jsonQ) {
				jsonSpec, jsonQ = spec, q
			}
		} else if spec > capnpSpec || (spec == capnpSpec && q > capnpQ) {
			capnpSpec, capnpQ = spec, q
		}
	}

	for part := range strings.SplitSeq(accept, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		segments := strings.Split(trimmed, ";")
		mediaRange := strings.ToLower(strings.TrimSpace(segments[0]))
		slash := strings.IndexByte(mediaRange, '/')
		if slash <= 0 || slash == len(mediaRange)-1 {
			continue
		}
		q := 1.0
		valid := true
		for _, rawParam := range segments[1:] {
			param := strings.TrimSpace(rawParam)
			if param == "" {
				continue
			}
			key, val, ok := strings.Cut(param, "=")
			if !ok {
				continue
			}
			if strings.ToLower(strings.TrimSpace(key)) == "q" {
				parsed, ok := parseQValue(val)
				if !ok {
					valid = false
					break
				}
				q = parsed
			}
		}
		if !valid {
			continue
		}
		switch mediaRange {
		case "application/json":
			consider("json", 3, q)
		case facts.HTTPCapnpMediaType:
			if allowCapnp {
				consider("capnp", 3, q)
			}
		case "application/*":
			consider("json", 2, q)
			if allowCapnp {
				consider("capnp", 2, q)
			}
		case "*/*":
			consider("json", 1, q)
			if allowCapnp {
				consider("capnp", 1, q)
			}
		}
	}

	jsonOK := jsonQ > 0
	capnpOK := allowCapnp && capnpQ > 0
	if !jsonOK && !capnpOK {
		return "", false
	}
	if jsonOK && !capnpOK {
		return "json", true
	}
	if capnpOK && !jsonOK {
		return "capnp", true
	}
	if capnpQ > jsonQ {
		return "capnp", true
	}
	if jsonQ > capnpQ {
		return "json", true
	}
	if capnpSpec > jsonSpec {
		return "capnp", true
	}
	return "json", true
}

func ScreenMediaTypes(r *http.Request, rules Rules, allowedMediaTypes ...string) Rejection {
	if !slices.Contains(rules.Methods, r.Method) {
		return RejectionMethod
	}
	if origins := r.Header.Values("Origin"); len(origins) > 0 {
		if len(origins) != 1 || !slices.Contains(rules.AllowedOrigins, origins[0]) {
			return RejectionOrigin
		}
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return RejectionNone
	}
	mediaType := ParseMediaType(r.Header.Get("Content-Type"))
	if !slices.Contains(allowedMediaTypes, mediaType) {
		return RejectionMediaType
	}
	if rules.MaximumBytes > 0 {
		if cl := r.Header.Get("Content-Length"); cl != "" {
			if n, err := strconv.ParseInt(strings.TrimSpace(cl), 10, 64); err == nil && n > int64(rules.MaximumBytes) {
				return RejectionTooLarge
			}
		}
	}
	return RejectionNone
}

func Screen(r *http.Request, rules Rules) Rejection {
	return ScreenMediaTypes(r, rules, "application/json")
}

func ReadBoundedBytes(r *http.Request, maxBytes int) ([]byte, Rejection) {
	if r.Body == nil {
		return nil, RejectionNone
	}
	limit := int64(maxBytes)
	limited := io.LimitReader(r.Body, limit+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, RejectionNotUTF8
	}
	if int64(len(data)) > limit {
		return nil, RejectionTooLarge
	}
	return data, RejectionNone
}

func ReadRequest(r *http.Request, rules Rules) (string, Rejection) {
	if rej := Screen(r, rules); rej != RejectionNone {
		return "", rej
	}
	data, rej := ReadBoundedBytes(r, rules.MaximumBytes)
	if rej != RejectionNone {
		return "", rej
	}
	if !utf8.Valid(data) {
		return "", RejectionNotUTF8
	}
	return string(data), RejectionNone
}

func WriteJSON(w http.ResponseWriter, status int, body any) {
	data, err := json.Marshal(body)
	if err != nil {
		WriteEmpty(w, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func WriteEmpty(w http.ResponseWriter, status int) {
	w.WriteHeader(status)
}

func IsHTTPToken(name string) bool {
	if name == "" {
		return false
	}
	for i := 0; i < len(name); i++ {
		b := name[i]
		valid := (b >= '0' && b <= '9') ||
			(b >= 'a' && b <= 'z') ||
			(b >= 'A' && b <= 'Z') ||
			strings.IndexByte("!#$%&'*+-.^_`|~", b) >= 0
		if !valid {
			return false
		}
	}
	return true
}

func corsAllowHeaders(h http.Header, fallback string) string {
	var tokens []string
	for _, raw := range h.Values("Access-Control-Request-Headers") {
		for entry := range strings.SplitSeq(raw, ",") {
			token := strings.TrimSpace(entry)
			if IsHTTPToken(token) {
				tokens = append(tokens, token)
			}
		}
	}
	if len(tokens) == 0 {
		return fallback
	}
	return strings.Join(tokens, ", ")
}

func appendVary(h http.Header, additions ...string) {
	var values []string
	for _, raw := range h.Values("Vary") {
		for entry := range strings.SplitSeq(raw, ",") {
			trimmed := strings.TrimSpace(entry)
			if trimmed != "" {
				values = append(values, trimmed)
			}
		}
	}
	for _, addition := range additions {
		exists := false
		for _, existing := range values {
			if strings.EqualFold(existing, addition) {
				exists = true
				break
			}
		}
		if !exists {
			values = append(values, addition)
		}
	}
	h.Set("Vary", strings.Join(values, ", "))
}

type CORS struct {
	Credentials   bool
	ExposeHeaders []string
}

func setExposure(h http.Header, options []CORS) {
	var cors CORS
	if len(options) > 0 {
		cors = options[0]
	}
	fallback := facts.CORSExposeHeaders
	if cors.Credentials {
		h.Set("Access-Control-Allow-Credentials", "true")
		fallback = facts.CORSCredentialHeaders
	}
	var headers []string
	for _, name := range cors.ExposeHeaders {
		if name != "*" && IsHTTPToken(name) {
			headers = append(headers, name)
		}
	}
	if len(headers) > 0 {
		fallback = strings.Join(headers, ", ")
	}
	h.Set("Access-Control-Expose-Headers", fallback)
}

func HandleCORSPreflight(w http.ResponseWriter, r *http.Request, allowedOrigins []string, allowMethods, defaultAllowHeaders string, cors ...CORS) bool {
	if r.Method != http.MethodOptions {
		return false
	}
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return false
	}
	if len(origins) != 1 || !slices.Contains(allowedOrigins, origins[0]) {
		w.Header().Set("Cache-Control", "no-store")
		WriteEmpty(w, http.StatusForbidden)
		return true
	}
	w.Header().Set("Access-Control-Allow-Origin", origins[0])
	w.Header().Set("Access-Control-Allow-Methods", allowMethods)
	w.Header().Set("Access-Control-Allow-Headers", corsAllowHeaders(r.Header, defaultAllowHeaders))
	setExposure(w.Header(), cors)
	appendVary(w.Header(), "Origin", "Access-Control-Request-Headers")
	WriteEmpty(w, http.StatusNoContent)
	return true
}

func ApplyCORSHeaders(w http.ResponseWriter, r *http.Request, allowedOrigins []string, cors ...CORS) {
	if len(allowedOrigins) == 0 {
		return
	}
	origins := r.Header.Values("Origin")
	if len(origins) > 0 {
		if len(origins) != 1 || !slices.Contains(allowedOrigins, origins[0]) {
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", origins[0])
		setExposure(w.Header(), cors)
	}
	appendVary(w.Header(), "Origin")
}

func SSEMessage(event, id, data string) string {
	var lines []string
	if event != "" {
		lines = append(lines, "event: "+event)
	}
	if id != "" {
		lines = append(lines, "id: "+id)
	}
	for line := range strings.SplitSeq(data, "\n") {
		if line == "" {
			lines = append(lines, "data:")
		} else {
			lines = append(lines, "data: "+line)
		}
	}
	return strings.Join(lines, "\n") + "\n\n"
}

type Header struct {
	Name  string
	Value string
}

type Refusal struct {
	Status  int
	Message string
	Headers []Header
}

func NewRefusal(status int, message string) *Refusal {
	if status < 400 || status > 599 {
		panic(fmt.Sprintf("the status of a refusal is from 400 to 599, not %d", status))
	}
	return &Refusal{
		Status:  status,
		Message: message,
	}
}

func (r *Refusal) Header(name, value string) *Refusal {
	r.Headers = append(r.Headers, Header{Name: name, Value: value})
	return r
}

func (r *Refusal) Write(w http.ResponseWriter) {
	for _, h := range r.Headers {
		if strings.EqualFold(h.Name, "Content-Type") {
			continue
		}
		if strings.EqualFold(h.Name, "Vary") {
			for entry := range strings.SplitSeq(h.Value, ",") {
				if trimmed := strings.TrimSpace(entry); trimmed != "" {
					appendVary(w.Header(), trimmed)
				}
			}
			continue
		}
		w.Header().Add(h.Name, h.Value)
	}
	WriteJSON(w, r.Status, map[string]any{"message": r.Message})
}

type ResponseHook[C any] func(headers http.Header, r *http.Request, status int, ctx C)

type decoratedResponseWriter[C any] struct {
	w              http.ResponseWriter
	r              *http.Request
	ctx            C
	hook           ResponseHook[C]
	allowedOrigins []string
	cors           []CORS
	wroteHeader    bool
}

func WrapResponseWriter[C any](w http.ResponseWriter, r *http.Request, ctx C, hook ResponseHook[C], allowedOrigins []string, cors ...CORS) http.ResponseWriter {
	if hook == nil {
		return w
	}
	return &decoratedResponseWriter[C]{
		w:              w,
		r:              r,
		ctx:            ctx,
		hook:           hook,
		allowedOrigins: allowedOrigins,
		cors:           cors,
	}
}

func (d *decoratedResponseWriter[C]) Header() http.Header {
	return d.w.Header()
}

func (d *decoratedResponseWriter[C]) WriteHeader(status int) {
	if d.wroteHeader {
		return
	}
	d.wroteHeader = true
	ct := d.w.Header().Get("Content-Type")
	hasCT := len(d.w.Header().Values("Content-Type")) > 0
	d.hook(d.w.Header(), d.r, status, d.ctx)
	if hasCT {
		d.w.Header().Set("Content-Type", ct)
	}
	ApplyCORSHeaders(d.w, d.r, d.allowedOrigins, d.cors...)
	d.w.WriteHeader(status)
}

func (d *decoratedResponseWriter[C]) Write(p []byte) (int, error) {
	if !d.wroteHeader {
		d.WriteHeader(http.StatusOK)
	}
	return d.w.Write(p)
}

func (d *decoratedResponseWriter[C]) Flush() {
	if !d.wroteHeader {
		d.WriteHeader(http.StatusOK)
	}
	if flusher, ok := d.w.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (d *decoratedResponseWriter[C]) Unwrap() http.ResponseWriter {
	return d.w
}

type RequestContextFunc[C any] func(r *http.Request) (C, *Refusal)

type Contexts[C any] struct {
	shared     C
	perRequest RequestContextFunc[C]
}

func SharedContext[C any](ctx C) Contexts[C] {
	return Contexts[C]{shared: ctx}
}

func PerRequestContext[C any](fn RequestContextFunc[C]) Contexts[C] {
	return Contexts[C]{perRequest: fn}
}

func (c Contexts[C]) Open(r *http.Request) (C, func(), *Refusal) {
	if c.perRequest != nil {
		ctx, refusal := c.perRequest(r)
		if refusal != nil {
			return ctx, nil, refusal
		}
		var once sync.Once
		release := func() {
			once.Do(func() {
				if closer, ok := any(ctx).(io.Closer); ok {
					_ = closer.Close()
				}
			})
		}
		return ctx, release, nil
	}
	return c.shared, func() {}, nil
}

type closingKey struct{}
type tasksKey struct{}

func ServerClosing(ctx context.Context) <-chan struct{} {
	if ch, ok := ctx.Value(closingKey{}).(<-chan struct{}); ok {
		return ch
	}
	return nil
}

func ServerTasks(ctx context.Context) *sync.WaitGroup {
	if wg, ok := ctx.Value(tasksKey{}).(*sync.WaitGroup); ok {
		return wg
	}
	return nil
}

func CloseWithServer[C any](ctx context.Context, session *acidcat.Session[C]) {
	closing := ServerClosing(ctx)
	if closing == nil {
		return
	}
	select {
	case <-closing:
		session.Close()
		return
	default:
	}
	go func() {
		select {
		case <-closing:
			session.Close()
		case <-session.Closing():
		}
	}()
}

type Server struct {
	Addr      string
	UnixPath  string
	isTLS     bool
	isUnix    bool
	server    *http.Server
	closing   chan struct{}
	closeOnce sync.Once
	tasks     *sync.WaitGroup
	serveDone chan struct{}
}

func (s *Server) URL() string {
	scheme := "http"
	if s.isTLS {
		scheme = "https"
	}
	if s.isUnix {
		return scheme + "://localhost"
	}
	return scheme + "://" + s.Addr
}

func (s *Server) Close() {
	_ = s.CloseContext(context.Background())
}

func (s *Server) CloseContext(ctx context.Context) error {
	var err error
	s.closeOnce.Do(func() {
		close(s.closing)
		err = s.server.Shutdown(ctx)
		<-s.serveDone
		done := make(chan struct{})
		go func() {
			s.tasks.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-ctx.Done():
			if err == nil {
				err = ctx.Err()
			}
		}
		if s.UnixPath != "" {
			_ = os.Remove(s.UnixPath)
		}
	})
	return err
}

func listenTCP(address string) (net.Listener, error) {
	network := "tcp"
	if host, _, err := net.SplitHostPort(address); err == nil {
		if ip := net.ParseIP(host); ip != nil && ip.To4() != nil {
			network = "tcp4"
		}
	}
	return net.Listen(network, address)
}

func Serve(address string, routes []Route) (*Server, error) {
	ln, err := listenTCP(address)
	if err != nil {
		return nil, err
	}
	return startServer(ln, ln.Addr().String(), "", false, nil, routes), nil
}

func ServeTLS(address string, tlsConfig *tls.Config, routes []Route) (*Server, error) {
	if tlsConfig == nil {
		return nil, errors.New("ServeTLS requires a non-nil TLSConfig")
	}
	ln, err := listenTCP(address)
	if err != nil {
		return nil, err
	}
	return startServer(ln, ln.Addr().String(), "", false, tlsConfig, routes), nil
}

func ServeUnix(path string, routes []Route) (*Server, error) {
	return serveUnixWithTLS(path, nil, routes)
}

func serveUnixWithTLS(path string, tlsConfig *tls.Config, routes []Route) (*Server, error) {
	ln, err := listenUnix(path)
	if err != nil {
		return nil, err
	}
	return startServer(ln, "", path, true, tlsConfig, routes), nil
}

func ServeListener(ln net.Listener, tlsConfig *tls.Config, routes []Route) (*Server, error) {
	if ln == nil {
		return nil, errors.New("ServeListener requires a non-nil listener")
	}
	isUnix := ln.Addr().Network() == "unix"
	addr := ""
	if !isUnix {
		addr = ln.Addr().String()
	}
	return startServer(ln, addr, "", isUnix, tlsConfig, routes), nil
}

func startServer(ln net.Listener, addr, unixPath string, isUnix bool, tlsConfig *tls.Config, routes []Route) *Server {
	sorted := append([]Route{}, routes...)
	slices.SortFunc(sorted, func(a, b Route) int {
		return len(b.Prefix) - len(a.Prefix)
	})
	closing := make(chan struct{})
	tasks := &sync.WaitGroup{}

	mux := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), closingKey{}, (<-chan struct{})(closing))
		ctx = context.WithValue(ctx, tasksKey{}, tasks)
		r = r.WithContext(ctx)

		for _, route := range sorted {
			if matchesPrefix(r.URL.Path, route.Prefix) {
				route.Handler.ServeHTTP(w, r)
				return
			}
		}
		WriteEmpty(w, http.StatusNotFound)
	})

	srv := &http.Server{
		Handler:     mux,
		IdleTimeout: 0,
	}
	isTLS := tlsConfig != nil
	if isTLS {
		srv.TLSConfig = tlsConfig.Clone()
	}
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		if isTLS {
			_ = srv.ServeTLS(ln, "", "")
		} else {
			_ = srv.Serve(ln)
		}
	}()

	return &Server{
		Addr:      addr,
		UnixPath:  unixPath,
		isTLS:     isTLS,
		isUnix:    isUnix,
		server:    srv,
		closing:   closing,
		tasks:     tasks,
		serveDone: serveDone,
	}
}

func matchesPrefix(path, prefix string) bool {
	if prefix == "" || prefix == "/" {
		return true
	}
	trimmed := strings.TrimRight(prefix, "/")
	if path == trimmed {
		return true
	}
	return strings.HasPrefix(path, trimmed+"/")
}

type Listen struct {
	Address    string
	UnixSocket string
	TLSConfig  *tls.Config
	Listener   net.Listener
}

func ServeUntilCancelled(ctx context.Context, listen Listen, routes []Route, listening func(url string)) error {
	var (
		srv *Server
		err error
	)
	switch {
	case listen.Listener != nil:
		srv, err = ServeListener(listen.Listener, listen.TLSConfig, routes)
		if err != nil {
			return err
		}
	case listen.UnixSocket != "":
		srv, err = serveUnixWithTLS(listen.UnixSocket, listen.TLSConfig, routes)
		if err != nil {
			return err
		}
	case listen.TLSConfig != nil:
		srv, err = ServeTLS(listen.Address, listen.TLSConfig, routes)
		if err != nil {
			if isAddrInUse(err) {
				_, portStr, _ := net.SplitHostPort(listen.Address)
				return acidcat.FailCall(acidcat.KindUnavailable, fmt.Sprintf("The port %s is in use.", portStr))
			}
			return err
		}
	default:
		srv, err = Serve(listen.Address, routes)
		if err != nil {
			if isAddrInUse(err) {
				_, portStr, _ := net.SplitHostPort(listen.Address)
				return acidcat.FailCall(acidcat.KindUnavailable, fmt.Sprintf("The port %s is in use.", portStr))
			}
			return err
		}
	}

	var panicked any
	func() {
		defer func() {
			if r := recover(); r != nil {
				panicked = r
			}
		}()
		if listening != nil {
			listening(srv.URL())
		}
	}()
	if panicked == nil {
		<-ctx.Done()
	}
	srv.Close()
	if panicked != nil {
		panic(panicked)
	}
	return nil
}

func isAddrInUse(err error) bool {
	return errors.Is(err, syscall.EADDRINUSE)
}
