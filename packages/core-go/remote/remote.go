package remote

import (
	"context"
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

func Screen(r *http.Request, rules Rules) Rejection {
	if !slices.Contains(rules.Methods, r.Method) {
		return RejectionMethod
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		if !slices.Contains(rules.AllowedOrigins, origin) {
			return RejectionOrigin
		}
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return RejectionNone
	}
	ct := r.Header.Get("Content-Type")
	mediaType, _, _ := strings.Cut(ct, ";")
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	if mediaType != "application/json" {
		return RejectionMediaType
	}
	if cl := r.Header.Get("Content-Length"); cl != "" {
		if n, err := strconv.ParseInt(strings.TrimSpace(cl), 10, 64); err == nil && n > int64(rules.MaximumBytes) {
			return RejectionTooLarge
		}
	}
	return RejectionNone
}

func ReadRequest(r *http.Request, rules Rules) (string, Rejection) {
	if rej := Screen(r, rules); rej != RejectionNone {
		return "", rej
	}
	if r.Body == nil {
		return "", RejectionNone
	}
	limit := int64(rules.MaximumBytes)
	limited := io.LimitReader(r.Body, limit+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return "", RejectionNotUTF8
	}
	if int64(len(data)) > limit {
		return "", RejectionTooLarge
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
		if !strings.EqualFold(h.Name, "Content-Type") {
			w.Header().Add(h.Name, h.Value)
		}
	}
	WriteJSON(w, r.Status, map[string]any{"message": r.Message})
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
	server    *http.Server
	closing   chan struct{}
	closeOnce sync.Once
	tasks     *sync.WaitGroup
	serveDone chan struct{}
}

func (s *Server) URL() string {
	if s.UnixPath != "" {
		return "http://localhost"
	}
	return "http://" + s.Addr
}

func (s *Server) Close() {
	s.closeOnce.Do(func() {
		close(s.closing)
		_ = s.server.Shutdown(context.Background())
		<-s.serveDone
		s.tasks.Wait()
		if s.UnixPath != "" {
			_ = os.Remove(s.UnixPath)
		}
	})
}

func Serve(address string, routes []Route) (*Server, error) {
	network := "tcp"
	if host, _, err := net.SplitHostPort(address); err == nil {
		if ip := net.ParseIP(host); ip != nil && ip.To4() != nil {
			network = "tcp4"
		}
	}
	ln, err := net.Listen(network, address)
	if err != nil {
		return nil, err
	}
	return startServer(ln, ln.Addr().String(), "", routes), nil
}

func ServeUnix(path string, routes []Route) (*Server, error) {
	ln, err := listenUnix(path)
	if err != nil {
		return nil, err
	}
	return startServer(ln, "", path, routes), nil
}

func startServer(ln net.Listener, addr, unixPath string, routes []Route) *Server {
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
	serveDone := make(chan struct{})
	go func() {
		defer close(serveDone)
		_ = srv.Serve(ln)
	}()

	return &Server{
		Addr:      addr,
		UnixPath:  unixPath,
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
}

func ServeUntilCancelled(ctx context.Context, listen Listen, routes []Route, listening func(url string)) error {
	var (
		srv *Server
		err error
	)
	if listen.UnixSocket != "" {
		srv, err = ServeUnix(listen.UnixSocket, routes)
		if err != nil {
			return err
		}
	} else {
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
