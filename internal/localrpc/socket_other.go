//go:build !darwin && !linux

package localrpc

import "net"

func private(string) bool                         { return false }
func sameUser(net.Conn) bool                      { return false }
func listen(string) (net.Listener, func(), error) { return nil, nil, ErrUnavailable }
