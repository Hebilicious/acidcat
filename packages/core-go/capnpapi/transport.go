package capnpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"time"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/rpc"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/rpc/transport"
	rpccp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/std/capnp/rpc"
	"github.com/coder/websocket"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const (
	ALPNProtocol               = facts.CapnpTLSALPN
	DefaultTLSHandshakeTimeout = time.Duration(facts.TLSHandshakeTimeoutMsDefault) * time.Millisecond
)

type Limits struct {
	MaxMessageBytes     int
	TraversalLimitWords int
	NestingLimit        int
}

func (l Limits) resolved() Limits {
	out := l
	if out.MaxMessageBytes <= 0 {
		out.MaxMessageBytes = facts.CapnpMaxMessageBytesDefault
	}
	if out.TraversalLimitWords <= 0 {
		out.TraversalLimitWords = facts.CapnpTraversalLimitWordsDefault
	}
	if out.NestingLimit <= 0 {
		out.NestingLimit = facts.CapnpNestingLimitDefault
	}
	return out
}

type frameWriter struct {
	buffer  *bufio.Writer
	encoder *capnp.Encoder
}

func newFrameWriter(packed bool) *frameWriter {
	buffer := bufio.NewWriterSize(nil, 16<<10)
	if packed {
		return &frameWriter{buffer, capnp.NewPackedEncoder(buffer)}
	}
	return &frameWriter{buffer, capnp.NewEncoder(buffer)}
}

var frames = sync.Pool{New: func() any { return newFrameWriter(false) }}
var packedFrames = sync.Pool{New: func() any { return newFrameWriter(true) }}
var bufioReaders = sync.Pool{New: func() any { return bufio.NewReader(nil) }}

func getBufioReader(r io.Reader) *bufio.Reader {
	br := bufioReaders.Get().(*bufio.Reader)
	br.Reset(r)
	return br
}

func putBufioReader(br *bufio.Reader) {
	br.Reset(nil)
	bufioReaders.Put(br)
}

type streamCodec struct {
	compressed *zstdStream
	group      *frameWriter
	rwc        io.ReadWriteCloser
	br         *bufio.Reader
	writers    *sync.Pool
	dec        *capnp.Decoder
	limits     Limits
	wmu        sync.Mutex
	rmu        sync.Mutex
}

func newStreamTransport(rwc io.ReadWriteCloser, limits Limits, packed, zstd, streaming bool) rpc.Transport {
	res := limits.resolved()
	br := getBufioReader(rwc)
	if zstd {
		codec := &zstdCodec{ReadWriteCloser: rwc, limits: res, r: br}
		return groupedZstdTransport{singleTransport{transport.New(codec), codec}, codec}
	}
	c := &streamCodec{rwc: rwc, br: br, limits: res}
	if streaming {
		c.compressed = newZstdStream(br, rwc)
		c.dec = capnp.NewDecoder(c.compressed)
	} else if packed {
		c.writers = &packedFrames
		c.dec = capnp.NewPackedDecoder(br)
	} else {
		c.writers = &frames
		c.dec = capnp.NewDecoder(br)
	}
	c.dec.MaxMessageSize = uint64(res.MaxMessageBytes)
	return groupedTransport{singleTransport{transport.New(c), c}, c}
}

type singleTransport struct {
	transport.Transport
	codec transport.Codec
}

type outgoing struct {
	root  rpccp.Message
	codec transport.Codec
}

func (t singleTransport) NewMessage() (transport.OutgoingMessage, error) {
	msg, seg := capnp.NewSingleSegmentMessage(nil)
	root, err := rpccp.NewRootMessage(seg)
	if err != nil {
		msg.Release()
		return nil, err
	}
	return &outgoing{root, t.codec}, nil
}

func (o *outgoing) Send() error {
	if !o.root.IsValid() {
		panic("send after release")
	}
	if o.root.Which() == rpccp.Message_Which_abort {
		if c, ok := o.codec.(*streamCodec); ok && c.compressed != nil {
			c.wmu.Lock()
			defer c.wmu.Unlock()
			return c.compressed.encode(o.root.Message(), c.limits.MaxMessageBytes, true)
		}
	}
	return o.codec.Encode(o.root.Message())
}

func (o *outgoing) Message() rpccp.Message { return o.root }
func (o *outgoing) Release() {
	if o.root.IsValid() {
		o.root.Message().Release()
		o.root = rpccp.Message{}
	}
}

type groupedTransport struct {
	singleTransport
	stream *streamCodec
}

func (t groupedTransport) BeginGroup() {
	c := t.stream
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.compressed != nil {
		c.compressed.group = true
		return
	}
	c.group = c.writers.Get().(*frameWriter)
	c.group.buffer.Reset(c.rwc)
}
func (t groupedTransport) EndGroup() error {
	c := t.stream
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.compressed != nil {
		c.compressed.group = false
		return c.compressed.flush()
	}
	w := c.group
	c.group = nil
	err := w.buffer.Flush()
	w.buffer.Reset(nil)
	if err == nil {
		c.writers.Put(w)
	}
	return err
}

type groupedZstdTransport struct {
	singleTransport
	zstd *zstdCodec
}

var zstdGroupWriters = sync.Pool{New: func() any { return bufio.NewWriterSize(nil, 16<<10) }}

func (t groupedZstdTransport) BeginGroup() {
	c := t.zstd
	c.writer.Lock()
	defer c.writer.Unlock()
	b := zstdGroupWriters.Get().(*bufio.Writer)
	b.Reset(c.ReadWriteCloser)
	c.group = b
}
func (t groupedZstdTransport) EndGroup() error {
	c := t.zstd
	c.writer.Lock()
	defer c.writer.Unlock()
	b := c.group
	c.group = nil
	err := b.Flush()
	b.Reset(nil)
	if err == nil {
		zstdGroupWriters.Put(b)
	}
	return err
}

func (c *streamCodec) Encode(msg *capnp.Message) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if c.compressed != nil {
		return c.compressed.encode(msg, c.limits.MaxMessageBytes, false)
	}
	if c.group != nil {
		return c.group.encoder.Encode(msg)
	}
	w := c.writers.Get().(*frameWriter)
	w.buffer.Reset(c.rwc)
	if err := w.encoder.Encode(msg); err != nil {
		return err
	}
	err := w.buffer.Flush()
	w.buffer.Reset(nil)
	c.writers.Put(w)
	return err
}

func (c *streamCodec) Decode() (*capnp.Message, error) {
	c.rmu.Lock()
	defer c.rmu.Unlock()
	if c.br == nil {
		return nil, io.ErrClosedPipe
	}
	msg, err := c.dec.Decode()
	if err != nil {
		return nil, err
	}
	c.limits.apply(msg)
	return msg, nil
}

func (c *streamCodec) Close() error {
	err := c.rwc.Close()
	c.rmu.Lock()
	if c.br != nil {
		if c.compressed != nil {
			c.compressed.closeReader()
		}
		putBufioReader(c.br)
		c.br = nil
	}
	c.rmu.Unlock()
	c.wmu.Lock()
	if c.compressed != nil {
		c.compressed.closeWriter()
	}
	c.wmu.Unlock()
	return err
}

type wsCodec struct {
	ws     *websocket.Conn
	limits Limits
	packed bool
	wmu    sync.Mutex
	ctx    context.Context
	cancel context.CancelFunc
}

func newWebSocketTransport(ws *websocket.Conn, limits Limits, packed bool) rpc.Transport {
	res := limits.resolved()
	ws.SetReadLimit(int64(res.MaxMessageBytes))
	ctx, cancel := context.WithCancel(context.Background())
	return transport.New(&wsCodec{
		ws:     ws,
		limits: res,
		packed: packed,
		ctx:    ctx,
		cancel: cancel,
	})
}

func (c *wsCodec) Encode(msg *capnp.Message) error {
	var data []byte
	var err error
	if c.packed {
		data, err = msg.MarshalPacked()
	} else {
		data, err = msg.Marshal()
	}
	if err != nil {
		return err
	}
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.ws.Write(c.ctx, websocket.MessageBinary, data)
}

func (c *wsCodec) Decode() (*capnp.Message, error) {
	typ, data, err := c.ws.Read(c.ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageBinary {
		_ = c.ws.Close(websocket.StatusCode(facts.CapnpWSCloseUnsupportedData), "text frames are not allowed")
		return nil, errors.New("text frames are not allowed on Cap'n Proto WebSocket")
	}
	if len(data) > c.limits.MaxMessageBytes {
		_ = c.ws.Close(websocket.StatusCode(facts.CapnpWSCloseMessageTooBig), "message exceeds limit")
		return nil, fmt.Errorf("Cap'n Proto message exceeds %d bytes", c.limits.MaxMessageBytes)
	}
	var msg *capnp.Message
	if c.packed {
		dec := capnp.NewPackedDecoder(bytes.NewReader(data))
		dec.MaxMessageSize = uint64(c.limits.MaxMessageBytes)
		msg, err = dec.Decode()
	} else {
		msg, err = capnp.Unmarshal(data)
	}
	if err != nil {
		_ = c.ws.Close(websocket.StatusCode(facts.CapnpWSCloseProtocolError), "malformed Cap'n Proto frame")
		return nil, err
	}
	c.limits.apply(msg)
	return msg, nil
}

func (c *wsCodec) Close() error {
	c.cancel()
	return c.ws.Close(websocket.StatusCode(facts.CapnpWSCloseNormal), "")
}

type ServeOptions struct {
	Address        string
	UnixPath       string
	TLSConfig      *tls.Config
	WebSocket      bool
	WebSocketPath  string
	AllowedOrigins func(origin string, r *http.Request) bool
	Packed         bool
	Zstd           bool
	ZstdStream     bool
}

type Served struct {
	Address  string
	Port     int
	UnixPath string
	URL      string
	closeFn  func(context.Context) error
}

func (s *Served) Close(ctx context.Context) error {
	if s == nil || s.closeFn == nil {
		return nil
	}
	return s.closeFn(ctx)
}

func (s *Server[C]) validateServe(opts ServeOptions, allowWebSocket bool) error {
	if s == nil {
		return errors.New("capnpapi: nil server")
	}
	if !allowWebSocket && opts.WebSocket {
		return errors.New("capnpapi: WebSocket mode is not supported on a raw connection")
	}
	if invalidFraming(opts.Zstd, opts.ZstdStream, opts.Packed, opts.WebSocket) {
		return errors.New("select one Zstandard mode on an unpacked TCP or Unix stream")
	}
	if b := s.options.Bindings; b != nil && b.target != s.options.Target {
		return errors.New("typed bindings require a matching target")
	}
	return nil
}

func (s *Server[C]) ServeConn(conn io.ReadWriteCloser, opts ...ServeOptions) error {
	if conn == nil {
		return errors.New("capnpapi: nil connection")
	}
	var opt ServeOptions
	if len(opts) > 0 {
		opt = opts[0]
	}
	if err := s.validateServe(opt, false); err != nil {
		return err
	}
	s.serveTransport(newStreamTransport(conn, s.options.Limits, opt.Packed, opt.Zstd, opt.ZstdStream))
	return nil
}

func Serve[C any](handler *Server[C], opts ServeOptions) (*Served, error) {
	if err := handler.validateServe(opts, true); err != nil {
		return nil, err
	}
	var ln net.Listener
	var err error
	unixPath := opts.UnixPath
	if unixPath != "" {
		ln, err = net.Listen("unix", unixPath)
	} else {
		addr := opts.Address
		if addr == "" {
			addr = "127.0.0.1:0"
		}
		ln, err = net.Listen("tcp", addr)
	}
	if err != nil {
		return nil, err
	}
	return serveListener(handler, ln, unixPath, opts)
}

func ServeListener[C any](handler *Server[C], ln net.Listener, opts ServeOptions) (*Served, error) {
	if ln == nil {
		return nil, errors.New("capnpapi: nil listener")
	}
	if err := handler.validateServe(opts, true); err != nil {
		return nil, err
	}
	return serveListener(handler, ln, "", opts)
}

func serveListener[C any](handler *Server[C], ln net.Listener, unixPath string, opts ServeOptions) (*Served, error) {
	var tlsCfg *tls.Config
	if opts.TLSConfig != nil {
		tlsCfg = opts.TLSConfig.Clone()
		if tlsCfg.MinVersion == 0 {
			tlsCfg.MinVersion = tls.VersionTLS13
		}
		if !opts.WebSocket && len(tlsCfg.NextProtos) == 0 {
			tlsCfg.NextProtos = []string{ALPNProtocol}
		}
	}

	if opts.WebSocket {
		wsPath := opts.WebSocketPath
		if wsPath == "" {
			wsPath = "/capnp"
		}
		mux := http.NewServeMux()
		mux.HandleFunc(wsPath, func(w http.ResponseWriter, r *http.Request) {
			if origin := r.Header.Get("Origin"); origin != "" && opts.AllowedOrigins != nil && !opts.AllowedOrigins(origin, r) {
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}
			ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{
				Subprotocols:       []string{facts.CapnpWSSubprotocol},
				InsecureSkipVerify: true,
			})
			if err != nil {
				return
			}
			handler.serveTransport(newWebSocketTransport(ws, handler.options.Limits, opts.Packed))
		})
		httpSrv := &http.Server{Handler: mux}
		if tlsCfg != nil {
			ln = tls.NewListener(ln, tlsCfg)
		}
		go func() {
			_ = httpSrv.Serve(ln)
		}()

		port := 0
		if tcpAddr, ok := ln.Addr().(*net.TCPAddr); ok {
			port = tcpAddr.Port
		}
		scheme := "ws"
		if tlsCfg != nil {
			scheme = "wss"
		}
		url := ""
		if unixPath == "" && ln.Addr().Network() != "unix" {
			url = fmt.Sprintf("%s://%s%s", scheme, ln.Addr().String(), wsPath)
		}
		var closeOnce sync.Once
		return &Served{
			Address:  ln.Addr().String(),
			Port:     port,
			UnixPath: unixPath,
			URL:      url,
			closeFn: func(ctx context.Context) error {
				var err error
				closeOnce.Do(func() {
					handler.CloseGracefully(ctx)
					err = httpSrv.Shutdown(ctx)
					if unixPath != "" {
						_ = os.Remove(unixPath)
					}
				})
				return err
			},
		}, nil
	}

	if tlsCfg != nil {
		ln = tls.NewListener(ln, tlsCfg)
	}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go handler.serveTransport(newStreamTransport(conn, handler.options.Limits, opts.Packed, opts.Zstd, opts.ZstdStream))
		}
	}()

	port := 0
	if tcpAddr, ok := ln.Addr().(*net.TCPAddr); ok {
		port = tcpAddr.Port
	}
	var closeOnce sync.Once
	return &Served{
		Address:  ln.Addr().String(),
		Port:     port,
		UnixPath: unixPath,
		closeFn: func(ctx context.Context) error {
			closeOnce.Do(func() {
				_ = ln.Close()
				handler.CloseGracefully(ctx)
				done := make(chan struct{})
				go func() {
					wg.Wait()
					close(done)
				}()
				select {
				case <-done:
				case <-ctx.Done():
				case <-time.After(5 * time.Second):
				}
				if unixPath != "" {
					_ = os.Remove(unixPath)
				}
			})
			return nil
		},
	}, nil
}

type DialOptions struct {
	Bindings     *Bindings
	Address      string
	UnixPath     string
	TLSConfig    *tls.Config
	WebSocketURL string
	Mode         Mode
	BearerToken  string
	Metadata     []Header
	Limits       Limits
	ChunkBytes   int
	Packed       bool
	Zstd         bool
	ZstdStream   bool
}

func invalidFraming(zstd, streaming, packed, websocket bool) bool {
	return zstd && streaming || (zstd || streaming) && (packed || websocket)
}

func (opts DialOptions) invalidFraming() bool {
	return invalidFraming(opts.Zstd, opts.ZstdStream, opts.Packed, opts.WebSocketURL != "")
}

func Dial(ctx context.Context, opts DialOptions) (*Client, error) {
	if opts.invalidFraming() {
		return nil, errors.New("select one Zstandard mode on an unpacked TCP or Unix stream")
	}
	if opts.WebSocketURL != "" {
		var httpClient *http.Client
		if opts.TLSConfig != nil {
			httpClient = &http.Client{
				Transport: &http.Transport{TLSClientConfig: opts.TLSConfig},
			}
		}
		ws, _, err := websocket.Dial(ctx, opts.WebSocketURL, &websocket.DialOptions{
			Subprotocols: []string{facts.CapnpWSSubprotocol},
			HTTPClient:   httpClient,
		})
		if err != nil {
			return nil, err
		}
		return newClient(newWebSocketTransport(ws, opts.Limits, opts.Packed), opts), nil
	}

	var conn net.Conn
	var err error
	dialer := &net.Dialer{}
	if opts.UnixPath != "" {
		conn, err = dialer.DialContext(ctx, "unix", opts.UnixPath)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", opts.Address)
	}
	if err != nil {
		return nil, err
	}
	if opts.TLSConfig != nil {
		tlsCfg := opts.TLSConfig.Clone()
		if tlsCfg.MinVersion == 0 {
			tlsCfg.MinVersion = tls.VersionTLS13
		}
		if len(tlsCfg.NextProtos) == 0 {
			tlsCfg.NextProtos = []string{ALPNProtocol}
		}
		if tlsCfg.ServerName == "" && !tlsCfg.InsecureSkipVerify && opts.Address != "" {
			if host, _, splitErr := net.SplitHostPort(opts.Address); splitErr == nil {
				tlsCfg.ServerName = host
			}
		}
		tlsConn := tls.Client(conn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, err
		}
		conn = tlsConn
	}
	return NewClient(conn, opts), nil
}

func (l Limits) apply(msg *capnp.Message) {
	msg.DepthLimit = uint(l.NestingLimit)
	msg.TraverseLimit = uint64(l.TraversalLimitWords) * 8
	msg.ResetReadLimit(msg.TraverseLimit)
}

func (singleTransport) OptionalFinish() {}

func interruptNetConn(rwc io.ReadWriteCloser) func() {
	conn, ok := rwc.(net.Conn)
	if !ok {
		return nil
	}
	return func() {
		if err := conn.SetReadDeadline(time.Now()); err != nil {
			conn.Close()
		}
	}
}

func (t groupedTransport) InterruptRead() func() {
	return interruptNetConn(t.stream.rwc)
}

func (t groupedZstdTransport) InterruptRead() func() {
	return interruptNetConn(t.zstd.ReadWriteCloser)
}
