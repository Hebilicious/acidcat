package capnpapi

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"slices"
	"sync"
	"time"

	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type MuxOptions struct {
	Address          string
	Listener         net.Listener
	TLSConfig        *tls.Config
	HandshakeTimeout time.Duration
	Packed           bool
	Zstd             bool
	ZstdStream       bool
}

func ServeTLSALPN[C any](handler *Server[C], routes []remote.Route, opts MuxOptions) (*Served, error) {
	if opts.TLSConfig == nil {
		return nil, errors.New("capnpapi: ServeTLSALPN requires a non-nil TLSConfig")
	}
	serveOpts := ServeOptions{
		Packed:     opts.Packed,
		Zstd:       opts.Zstd,
		ZstdStream: opts.ZstdStream,
	}
	if err := handler.validateServe(serveOpts, false); err != nil {
		return nil, err
	}

	tlsCfg := opts.TLSConfig.Clone()
	if tlsCfg.MinVersion == 0 {
		tlsCfg.MinVersion = tls.VersionTLS13
	}
	tlsCfg.NextProtos = ensureNextProtos(tlsCfg.NextProtos, ALPNProtocol, "h2", "http/1.1")

	handshakeTimeout := opts.HandshakeTimeout
	if handshakeTimeout <= 0 {
		handshakeTimeout = DefaultTLSHandshakeTimeout
	}

	ln := opts.Listener
	if ln == nil {
		addr := opts.Address
		if addr == "" {
			addr = "127.0.0.1:0"
		}
		var err error
		ln, err = net.Listen("tcp", addr)
		if err != nil {
			return nil, err
		}
	}

	httpLn := newChanListener(ln.Addr())
	remoteSrv, err := remote.ServeListener(httpLn, nil, routes)
	if err != nil {
		if opts.Listener == nil {
			_ = ln.Close()
		}
		return nil, err
	}

	baseCtx, cancelHandshakes := context.WithCancel(context.Background())
	var handshakeWG sync.WaitGroup
	var capnpWG sync.WaitGroup

	handshakeWG.Add(1)
	go func() {
		defer handshakeWG.Done()
		for {
			rawConn, acceptErr := ln.Accept()
			if acceptErr != nil {
				return
			}
			handshakeWG.Add(1)
			go func(conn net.Conn) {
				defer handshakeWG.Done()
				tlsConn := tls.Server(conn, tlsCfg)
				hCtx, cancel := context.WithTimeout(baseCtx, handshakeTimeout)
				err := tlsConn.HandshakeContext(hCtx)
				cancel()
				if err != nil {
					_ = tlsConn.Close()
					return
				}
				switch tlsConn.ConnectionState().NegotiatedProtocol {
				case ALPNProtocol:
					capnpWG.Add(1)
					go func() {
						defer capnpWG.Done()
						handler.serveTransport(newStreamTransport(tlsConn, handler.options.Limits, opts.Packed, opts.Zstd, opts.ZstdStream))
					}()
				case "h2", "http/1.1", "":
					if !httpLn.enqueue(tlsConn) {
						_ = tlsConn.Close()
					}
				default:
					_ = tlsConn.Close()
				}
			}(rawConn)
		}
	}()

	port := 0
	if tcpAddr, ok := ln.Addr().(*net.TCPAddr); ok {
		port = tcpAddr.Port
	}
	addr := ln.Addr().String()
	url := ""
	if ln.Addr().Network() != "unix" {
		url = "https://" + addr
	}

	var closeOnce sync.Once
	return &Served{
		Address: addr,
		Port:    port,
		URL:     url,
		closeFn: func(ctx context.Context) error {
			var httpErr error
			closeOnce.Do(func() {
				cancelHandshakes()
				_ = ln.Close()
				_ = httpLn.Close()
				handshakeWG.Wait()
				httpLn.drain()

				var shutWG sync.WaitGroup
				shutWG.Add(2)
				go func() {
					defer shutWG.Done()
					handler.CloseGracefully(ctx)
				}()
				go func() {
					defer shutWG.Done()
					httpErr = remoteSrv.CloseContext(ctx)
				}()
				shutWG.Wait()

				done := make(chan struct{})
				go func() {
					capnpWG.Wait()
					close(done)
				}()
				select {
				case <-done:
				case <-ctx.Done():
				}
			})
			return httpErr
		},
	}, nil
}

func ensureNextProtos(existing []string, required ...string) []string {
	out := make([]string, 0, len(existing)+len(required))
	for _, proto := range required {
		if !slices.Contains(out, proto) {
			out = append(out, proto)
		}
	}
	for _, proto := range existing {
		if !slices.Contains(out, proto) {
			out = append(out, proto)
		}
	}
	return out
}

type chanListener struct {
	addr   net.Addr
	conns  chan net.Conn
	closed chan struct{}
	mu     sync.Mutex
	isDone bool
}

func newChanListener(addr net.Addr) *chanListener {
	return &chanListener{
		addr:   addr,
		conns:  make(chan net.Conn, 64),
		closed: make(chan struct{}),
	}
}

func (l *chanListener) Accept() (net.Conn, error) {
	select {
	case <-l.closed:
		return nil, net.ErrClosed
	default:
	}
	select {
	case conn := <-l.conns:
		return conn, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *chanListener) Close() error {
	l.mu.Lock()
	if !l.isDone {
		l.isDone = true
		close(l.closed)
	}
	l.mu.Unlock()
	return nil
}

func (l *chanListener) Addr() net.Addr {
	return l.addr
}

func (l *chanListener) enqueue(conn net.Conn) bool {
	l.mu.Lock()
	if l.isDone {
		l.mu.Unlock()
		return false
	}
	l.mu.Unlock()
	select {
	case l.conns <- conn:
		return true
	case <-l.closed:
		return false
	}
}

func (l *chanListener) drain() {
	for {
		select {
		case conn := <-l.conns:
			_ = conn.Close()
		default:
			return
		}
	}
}
