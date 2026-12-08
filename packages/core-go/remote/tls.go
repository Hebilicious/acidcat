package remote

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"net"
	"net/netip"
	"time"
)

func TLSConfig(trustedPEMs []string) *tls.Config {
	roots, err := x509.SystemCertPool()
	if err != nil || roots == nil {
		roots = x509.NewCertPool()
	}
	var pinned [][]byte
	for _, raw := range trustedPEMs {
		rest := []byte(raw)
		for len(rest) > 0 {
			var block *pem.Block
			block, rest = pem.Decode(rest)
			if block == nil {
				break
			}
			if block.Type == "CERTIFICATE" {
				if cert, err := x509.ParseCertificate(block.Bytes); err == nil {
					roots.AddCert(cert)
					pinned = append(pinned, cert.Raw)
				}
			}
		}
	}
	cfg := &tls.Config{
		RootCAs:    roots,
		MinVersion: tls.VersionTLS12,
	}
	if len(pinned) > 0 {
		cfg.InsecureSkipVerify = true
		cfg.VerifyConnection = func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no peer certificate")
			}
			for _, p := range pinned {
				if bytes.Equal(p, cs.PeerCertificates[0].Raw) {
					return nil
				}
			}
			intermediates := x509.NewCertPool()
			for _, cert := range cs.PeerCertificates[1:] {
				intermediates.AddCert(cert)
			}
			_, err := cs.PeerCertificates[0].Verify(x509.VerifyOptions{
				DNSName:       cs.ServerName,
				Roots:         roots,
				Intermediates: intermediates,
			})
			return err
		}
	}
	return cfg
}

func DialUnix(path string) (net.Conn, error) {
	return dialUnix(path)
}

func IsGloballyRoutable(addr netip.Addr) bool {
	if addr.Is4In6() {
		addr = addr.Unmap()
	}
	if addr.Is4() {
		b := addr.As4()
		a, b1, c := b[0], b[1], b[2]
		return !(a == 0 ||
			a == 10 ||
			a == 127 ||
			(a == 100 && b1 >= 64 && b1 <= 127) ||
			(a == 169 && b1 == 254) ||
			(a == 172 && b1 >= 16 && b1 <= 31) ||
			(a == 192 && b1 == 0 && (c == 0 || c == 2)) ||
			(a == 192 && b1 == 88 && c == 99) ||
			(a == 192 && b1 == 168) ||
			(a == 198 && (b1 == 18 || b1 == 19)) ||
			(a == 198 && b1 == 51 && c == 100) ||
			(a == 203 && b1 == 0 && c == 113) ||
			a >= 224)
	}
	if !addr.Is6() {
		return false
	}
	b := addr.As16()
	s0 := uint16(b[0])<<8 | uint16(b[1])
	s1 := uint16(b[2])<<8 | uint16(b[3])
	s2 := uint16(b[4])<<8 | uint16(b[5])
	s3 := uint16(b[6])<<8 | uint16(b[7])
	if addr.IsUnspecified() || addr.IsLoopback() ||
		(s0 == 0x0064 && s1 == 0xff9b) ||
		(s0 == 0x0100 && s1 == 0 && s2 == 0 && s3 == 0) ||
		(s0 == 0x2001 && s1 < 0x0200) ||
		(s0 == 0x2001 && s1 == 0x0db8) ||
		s0 == 0x2002 ||
		(s0 == 0x3fff && s1 < 0x1000) ||
		s0 == 0x5f00 {
		return false
	}
	return (s0 & 0xe000) == 0x2000
}

func DialContextFiltered(accepts func(netip.Addr) bool) func(ctx context.Context, network, address string) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		var ips []netip.Addr
		if parsed, err := netip.ParseAddr(host); err == nil {
			ips = []netip.Addr{parsed}
		} else {
			resolved, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
			if err != nil {
				return nil, err
			}
			ips = resolved
		}
		var lastErr error
		for _, ip := range ips {
			if accepts != nil && !accepts(ip) {
				continue
			}
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				if tcp, ok := conn.(*net.TCPConn); ok {
					_ = tcp.SetNoDelay(true)
				}
				return conn, nil
			}
			lastErr = err
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, errors.New("connection refused")
	}
}
