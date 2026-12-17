// Package localrpc serves a versioned, single-user API over Unix sockets only.
package localrpc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"time"

	"kipivo.local/kipivo/internal/apperr"
)

// v2 requires a client ID for detached runs and supports read-only recovery.
// v3 requires the unified desktop snapshots and paginated task inbox.
// Protocol 4 splits Tasks from Chat and uses typed query and command envelopes.
// Protocol 5 moves schedules into typed envelopes with reviewed commands.
const Protocol = 5
const maxSize = 16 << 20

type Request struct {
	Protocol      int
	Owner, Method string
	Args          []json.RawMessage
}
type response struct {
	Data json.RawMessage
	Code apperr.Code
	Key  string
}
type Status struct {
	Version   string `json:"version"`
	Owner     string `json:"owner,omitempty"`
	Runs      int    `json:"runs"`
	Schedules int    `json:"schedules"`
	Unread    int    `json:"unread"`
}

var (
	ErrUnavailable  = apperr.New(apperr.CodeStorageUnavailable, "daemon.unavailable")
	ErrIncompatible = apperr.New(apperr.CodeStorageUnavailable, "daemon.incompatible_protocol")
)

func directory(root string) string {
	path := filepath.Join(root, "run")
	if len(path)+len("/daemon.sock") >= 104 {
		digest := sha256.Sum256([]byte(filepath.Clean(root)))
		return filepath.Join("/tmp", fmt.Sprintf("kipivo-%x", digest[:16]))
	}
	return path
}

type Handler func(context.Context, Request) (any, error)

func Serve(ctx context.Context, root string, handler Handler, ready func()) error {
	if !filepath.IsAbs(root) {
		return ErrUnavailable
	}
	l, release, err := listen(directory(root))
	if err != nil {
		return err
	}
	defer release()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /rpc", func(w http.ResponseWriter, r *http.Request) {
		var req Request
		body := http.MaxBytesReader(w, r.Body, maxSize)
		if jsonv2.UnmarshalRead(body, &req, jsonv2.RejectUnknownMembers(true)) != nil || req.Protocol != Protocol || len(req.Args) > 16 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		value, err := handler(r.Context(), req)
		res := response{}
		if err == nil {
			res.Data, err = json.Marshal(value)
		}
		if err != nil || len(res.Data) > maxSize {
			res = response{Code: ErrUnavailable.Code, Key: ErrUnavailable.DisplayKey}
			if e, ok := errors.AsType[*apperr.Error](err); ok {
				res.Code = e.Code
				res.Key = e.DisplayKey
			}
		}
		_ = json.NewEncoder(w).Encode(res)
	})
	server := &http.Server{Handler: mux, ReadTimeout: 10 * time.Second, WriteTimeout: 60 * time.Second, MaxHeaderBytes: 4096, ErrorLog: log.New(io.Discard, "", 0)}
	server.SetKeepAlivesEnabled(false)
	done := make(chan error, 1)
	go func() { done <- server.Serve(l) }()
	if ready != nil {
		ready()
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		drain, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return server.Shutdown(drain)
	}
}

func Call(ctx context.Context, root, owner, method string, args ...any) (json.RawMessage, error) {
	if !filepath.IsAbs(root) {
		return nil, ErrUnavailable
	}
	dir := directory(root)
	if !private(dir) {
		return nil, ErrUnavailable
	}
	request := Request{Protocol: Protocol, Owner: owner, Method: method}
	for _, arg := range args {
		data, err := json.Marshal(arg)
		if err != nil {
			return nil, ErrUnavailable
		}
		request.Args = append(request.Args, data)
	}
	raw, err := json.Marshal(request)
	if err != nil || len(raw) > maxSize {
		return nil, ErrUnavailable
	}
	tr := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		conn, err := new(net.Dialer).DialContext(ctx, "unix", filepath.Join(dir, "daemon.sock"))
		if err != nil {
			return nil, err
		}
		if !sameUser(conn) {
			conn.Close()
			return nil, ErrUnavailable
		}
		return conn, nil
	}}
	defer tr.CloseIdleConnections()
	client := http.Client{Transport: tr, Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost/rpc", bytes.NewReader(raw))
	if err != nil {
		return nil, ErrUnavailable
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer res.Body.Close()
	// A mismatched daemon rejects the handshake before reaching its handler.
	// Do not mistake an existing, incompatible owner for an absent daemon.
	if method == "status" && res.StatusCode == http.StatusBadRequest {
		return nil, ErrIncompatible
	}
	var result response
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, maxSize+1024)).Decode(&result) != nil {
		return nil, ErrUnavailable
	}
	if result.Code != "" {
		return nil, apperr.New(result.Code, result.Key)
	}
	return result.Data, nil
}

func Inspect(ctx context.Context, root string) (Status, error) {
	raw, err := Call(ctx, root, "", "status")
	var status Status
	if errors.Is(err, ErrIncompatible) {
		return Status{}, ErrIncompatible
	}
	if err != nil || json.Unmarshal(raw, &status) != nil {
		return Status{}, ErrUnavailable
	}
	return status, nil
}

type Run struct {
	RequestID, Bot, Provider, Model, Prompt string
	TokenLimit                              int
}
