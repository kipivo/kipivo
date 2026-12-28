package corews

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestDisconnectRetriesOnlyReadOperations(t *testing.T) {
	for _, method := range []string{"hello", "history.search", "turn.start", "history.save", "fs.write", "tasks.create", "future.mutation"} {
		t.Run(method, func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/health" {
					fmt.Fprint(w, "kipivo")
					return
				}
				conn, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.CloseNow()
				_, data, err := conn.Read(r.Context())
				if err != nil {
					t.Error(err)
					return
				}
				var request rpcRequest
				if err := json.Unmarshal(data, &request); err != nil {
					t.Error(err)
					return
				}
				if attempts.Add(1) == 1 {
					// A real server may already have committed the mutation at this point.
					return
				}
				reply, _ := json.Marshal(map[string]any{"id": request.ID, "result": true})
				_ = conn.Write(r.Context(), websocket.MessageText, reply)
			}))
			defer server.Close()
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, tokenFileName), []byte("fixture"), 0600); err != nil {
				t.Fatal(err)
			}
			client := NewClient(NewLauncher(Config{Port: server.Listener.Addr().(*net.TCPAddr).Port, DataDir: dir}))
			defer client.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			defer cancel()
			err := client.Call(ctx, method, nil, nil)
			if method == "hello" || method == "history.search" {
				if attempts.Load() != 2 || err != nil {
					t.Fatalf("read did not recover: attempts=%d, err=%v", attempts.Load(), err)
				}
			} else if attempts.Load() != 1 || err == nil {
				t.Fatalf("ambiguous operation replayed: attempts=%d, err=%v", attempts.Load(), err)
			}
		})
	}
}

func TestMain(m *testing.M) {
	// The launcher test reexecutes this binary with the core's real arguments.
	// Exit before emitting a readiness line, independently of the host PATH.
	if len(os.Args) > 1 && os.Args[1] == "serve" {
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func TestLauncherReportsChildExitBeforeReady(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	launcher := NewLauncher(Config{Binary: bin, DataDir: t.TempDir()})
	result := make(chan error, 1)
	go func() {
		_, err := launcher.EnsureRunning(t.Context())
		result <- err
	}()
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("unexpected ready state")
		}
		if err := launcher.Close(); err != nil {
			t.Fatal(err)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("launcher held its mutex while waiting for the child reaper")
	}
}
