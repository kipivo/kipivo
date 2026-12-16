// Package mcp connects explicitly configured, local Streamable HTTP servers.
// Discovery stores a disabled catalog. Never launch a command from the UI.
package mcp

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/tools"
)

type Hub struct{ DB *sql.DB }
type Server struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Endpoint string   `json:"endpoint"`
	Enabled  bool     `json:"enabled"`
	Methods  []string `json:"methods"`
}
type method struct {
	Name, Description string
	Schema            json.RawMessage
}

var validName = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,128}$")

func denied() error { return apperr.New(apperr.CodeToolDenied, "mcp.unavailable") }

type transport struct{ base *http.Transport }

func (t transport) RoundTrip(r *http.Request) (*http.Response, error) {
	res, err := t.base.RoundTrip(r)
	if err == nil {
		res.Body = struct {
			io.Reader
			io.Closer
		}{io.LimitReader(res.Body, 1<<20), res.Body}
	}
	return res, err
}
func connect(ctx context.Context, endpoint string) (*sdk.ClientSession, error) {
	u, err := url.Parse(endpoint)
	if err != nil || len(endpoint) > 500 || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "::1") || u.Port() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, denied()
	}
	client := sdk.NewClient(&sdk.Implementation{Name: "Kipivo", Version: "1"}, nil)
	httpClient := &http.Client{Timeout: 15 * time.Second, Transport: transport{&http.Transport{DisableKeepAlives: true}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	session, err := client.Connect(ctx, &sdk.StreamableClientTransport{Endpoint: endpoint, HTTPClient: httpClient, MaxRetries: -1, DisableStandaloneSSE: true}, nil)
	if err != nil {
		return nil, denied()
	}
	return session, nil
}
func (h Hub) Discover(ctx context.Context, bot, label, endpoint string) error {
	label = strings.TrimSpace(label)
	if label == "" || len(label) > 96 {
		return denied()
	}
	var exists int
	if err := h.DB.QueryRowContext(ctx, "SELECT 1 FROM bots WHERE id=?", bot).Scan(&exists); err != nil {
		return denied()
	}
	ctx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	client, err := connect(ctx, endpoint)
	if err != nil {
		return err
	}
	defer client.Close()
	var found []method
	for item, err := range client.Tools(ctx, nil) {
		if err != nil || !validName.MatchString(item.Name) || len(found) >= 64 {
			return denied()
		}
		schema, err := json.Marshal(item.InputSchema)
		if err != nil || len(schema) > 16384 || len(item.Description) > 4096 {
			return denied()
		}
		found = append(found, method{item.Name, item.Description, schema})
	}
	if len(found) == 0 {
		return denied()
	}
	raw, err := json.Marshal(found)
	if err != nil || len(raw) > 256<<10 {
		return denied()
	}
	_, err = h.DB.ExecContext(ctx, `INSERT INTO mcp_servers(id,bot_id,label,endpoint,tools) VALUES(?,?,?,?,?)
 ON CONFLICT(bot_id,endpoint) DO UPDATE SET id=excluded.id,label=excluded.label,tools=excluded.tools,enabled=0`, uuid.NewString(), bot, label, endpoint, raw)
	return err
}
func (h Hub) Configure(ctx context.Context, bot, id string, enabled, remove bool) error {
	query := "UPDATE mcp_servers SET enabled=?,activation=lower(hex(randomblob(16))) WHERE bot_id=? AND id=?"
	args := []any{enabled, bot, id}
	if remove {
		query = "DELETE FROM mcp_servers WHERE bot_id=? AND id=?"
		args = args[1:]
	}
	res, err := h.DB.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return denied()
	}
	return nil
}
func (h Hub) List(ctx context.Context, bot string) ([]Server, error) {
	list, _, err := h.catalog(ctx, bot)
	return list, err
}
func (h Hub) Tools(ctx context.Context, bot string) ([]tools.ToolSpec, error) {
	_, specs, err := h.catalog(ctx, bot)
	return specs, err
}
func (h Hub) catalog(ctx context.Context, bot string) ([]Server, []tools.ToolSpec, error) {
	rows, err := h.DB.QueryContext(ctx, "SELECT id,label,endpoint,enabled,tools,activation FROM mcp_servers WHERE bot_id=? ORDER BY label,id", bot)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var specs []tools.ToolSpec
	servers := []Server{}
	for rows.Next() {
		var s Server
		var data []byte
		var activation string
		var methods []method
		if err := rows.Scan(&s.ID, &s.Label, &s.Endpoint, &s.Enabled, &data, &activation); err != nil {
			return nil, nil, err
		}
		if json.Unmarshal(data, &methods) != nil {
			return nil, nil, denied()
		}
		for _, item := range methods {
			s.Methods = append(s.Methods, item.Name)
			if s.Enabled {
				specs = append(specs, h.spec(bot, s, item, activation))
			}
		}
		servers = append(servers, s)
	}
	return servers, specs, rows.Err()
}
func (h Hub) spec(bot string, s Server, item method, activation string) tools.ToolSpec {
	sum := sha256.Sum256([]byte(s.ID + "/" + activation + "/" + item.Name))
	name := fmt.Sprintf("mcp_%x_%.40s", sum[:8], strings.ReplaceAll(item.Name, ".", "_"))
	cap := tools.Capability(name)
	return tools.ToolSpec{Name: name, Capability: cap, Description: item.Description, SchemaJSON: item.Schema, Timeout: 15 * time.Second, MaxOutputBytes: 32768,
		Validate: func(data []byte) (tools.ValidatedCall, error) {
			var obj map[string]any
			if len(data) > 32768 || json.Unmarshal(data, &obj) != nil || obj == nil {
				return tools.ValidatedCall{}, denied()
			}
			return tools.ValidatedCall{ToolName: name, Capability: cap, ArgumentDigest: fmt.Sprintf("%x", sha256.Sum256(data)), DisplaySummary: s.Label + " · " + item.Name, Destination: s.Endpoint, CanonicalJSON: data}, nil
		}, Dispatch: func(ctx context.Context, call tools.ValidatedCall) (tools.ToolResult, error) {
			var active int
			if err := h.DB.QueryRowContext(ctx, "SELECT 1 FROM mcp_servers WHERE bot_id=? AND id=? AND enabled=1 AND endpoint=? AND activation=?", bot, s.ID, s.Endpoint, activation).Scan(&active); err != nil {
				return tools.ToolResult{}, denied()
			}
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			c, err := connect(ctx, s.Endpoint)
			if err != nil {
				return tools.ToolResult{}, err
			}
			defer c.Close()
			res, err := c.CallTool(ctx, &sdk.CallToolParams{Name: item.Name, Arguments: json.RawMessage(call.CanonicalJSON)})
			if err != nil || res.IsError {
				return tools.ToolResult{}, denied()
			}
			var b strings.Builder
			for _, part := range res.Content {
				if t, ok := part.(*sdk.TextContent); ok {
					b.WriteString(t.Text)
					b.WriteByte('\n')
				}
			}
			if b.Len() == 0 || b.Len() > 32768 {
				return tools.ToolResult{}, denied()
			}
			return tools.ToolResult{Content: b.String()}, nil
		}}
}
