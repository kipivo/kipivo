package browser

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// allowOnly answers every proxied request Chrome makes and forwards only the
// host the user granted. Frames, workers and WebSockets all arrive here, so
// one grant covers the whole session and nothing else is reachable.
func allowOnly(l net.Listener, host string) {
	for {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		go forward(conn, host)
	}
}

func forward(conn net.Conn, host string) {
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	reader := bufio.NewReader(conn)
	req, err := http.ReadRequest(reader)
	if err != nil {
		return
	}
	target := req.Host
	if req.Method == http.MethodConnect {
		target = req.RequestURI
	}
	name, port, err := net.SplitHostPort(target)
	if err != nil {
		name, port = target, "443"
	}
	name = strings.Trim(name, "[]")
	if !strings.EqualFold(name, host) {
		_, _ = io.WriteString(conn, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		return
	}
	upstream, err := net.DialTimeout("tcp", net.JoinHostPort(name, port), 6*time.Second)
	if err != nil {
		return
	}
	defer upstream.Close()
	_ = conn.SetReadDeadline(time.Time{})
	if req.Method == http.MethodConnect {
		if _, err := io.WriteString(conn, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
			return
		}
	} else {
		req.RequestURI = ""
		req.Header.Del("Proxy-Connection")
		req.Close = true
		if err := req.Write(upstream); err != nil {
			return
		}
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(upstream, reader); done <- struct{}{} }()
	go func() { _, _ = io.Copy(conn, upstream); done <- struct{}{} }()
	<-done
}
