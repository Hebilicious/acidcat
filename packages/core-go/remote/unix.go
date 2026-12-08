//go:build unix

package remote

import "net"

func listenUnix(path string) (net.Listener, error) {
	return net.Listen("unix", path)
}

func dialUnix(path string) (net.Conn, error) {
	return net.Dial("unix", path)
}
