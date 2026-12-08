//go:build !unix

package remote

import (
	"errors"
	"net"
)

func listenUnix(_ string) (net.Listener, error) {
	return nil, errors.ErrUnsupported
}

func dialUnix(_ string) (net.Conn, error) {
	return nil, errors.ErrUnsupported
}
