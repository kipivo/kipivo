package host

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

var mcpServerNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$`)

type MCPServerInfo struct {
	Name      string   `json:"name"`
	Type      string   `json:"type"`
	Command   string   `json:"command,omitempty"`
	Args      []string `json:"args,omitempty"`
	URL       string   `json:"url,omitempty"`
	Disabled  bool     `json:"disabled,omitempty"`
	Connected bool     `json:"connected"`
	ToolCount int      `json:"toolCount"`
	Error     string   `json:"error,omitempty"`
}

type MCPServerInput struct {
	Action   string   `json:"action"` // list | save | remove | reload
	Name     string   `json:"name,omitempty"`
	Type     string   `json:"type,omitempty"` // stdio | streamable-http | sse
	Command  string   `json:"command,omitempty"`
	Args     []string `json:"args,omitempty"`
	URL      string   `json:"url,omitempty"`
	Disabled bool     `json:"disabled,omitempty"`
}

type mcpServerEntry struct {
	Type     string   `json:"type,omitempty"`
	Command  string   `json:"command,omitempty"`
	Args     []string `json:"args,omitempty"`
	URL      string   `json:"url,omitempty"`
	Disabled bool     `json:"disabled,omitempty"`
}

type mcpFileConfig struct {
	MCPServers map[string]mcpServerEntry `json:"mcpServers"`
}

func (r Runtime) mcpConfigPath() string {
	if r.Profile == "" {
		return ""
	}
	return filepath.Join(r.Profile, "mcp.json")
}

func (r Runtime) readMCPConfig() (mcpFileConfig, error) {
	cfg := mcpFileConfig{MCPServers: map[string]mcpServerEntry{}}
	path := r.mcpConfigPath()
	if path == "" {
		return cfg, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return cfg, nil
		}
		return cfg, errStore
	}
	if len(raw) == 0 {
		return cfg, nil
	}
	if json.Unmarshal(raw, &cfg) != nil {
		return cfg, errStore
	}
	if cfg.MCPServers == nil {
		cfg.MCPServers = map[string]mcpServerEntry{}
	}
	return cfg, nil
}

func (r Runtime) writeMCPConfig(cfg mcpFileConfig) error {
	path := r.mcpConfigPath()
	if path == "" {
		return errConfig
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return errStore
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return errStore
	}
	return atomicFile(path, append(raw, '\n'))
}

func (b *mcpBridge) reset() {
	if b == nil {
		return
	}
	b.mu.Lock()
	cancel := b.initCancel
	b.initCancel = nil
	mgr := b.mgr
	b.mgr = nil
	b.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if mgr != nil {
		mgr.StopAll()
	}
}

func (h *Host) MCP(ctx context.Context, rev int, in MCPServerInput) ([]MCPServerInfo, error) {
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	r := h.runtime
	h.mu.RUnlock()

	cfg, err := r.readMCPConfig()
	if err != nil {
		return nil, err
	}

	switch in.Action {
	case "", "list":
	case "reload":
		r.mcp.reset()
		if len(cfg.MCPServers) > 0 {
			loadCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			_ = r.mcp.ensureLoaded(loadCtx)
		}
	case "save":
		name := strings.TrimSpace(in.Name)
		if !mcpServerNameRE.MatchString(name) {
			return nil, errInvalid
		}
		typ := strings.TrimSpace(in.Type)
		if typ == "" {
			if strings.TrimSpace(in.URL) != "" {
				typ = "streamable-http"
			} else {
				typ = "stdio"
			}
		}
		sc := mcpServerEntry{Type: typ, Disabled: in.Disabled}
		switch typ {
		case "stdio":
			cmd := strings.TrimSpace(in.Command)
			if cmd == "" || strings.ContainsAny(cmd, "\x00\r\n") {
				return nil, errInvalid
			}
			sc.Command = cmd
			for _, a := range in.Args {
				if strings.ContainsAny(a, "\x00\r\n") {
					return nil, errInvalid
				}
				sc.Args = append(sc.Args, a)
			}
		case "streamable-http", "sse":
			u, uerr := url.Parse(strings.TrimSpace(in.URL))
			if uerr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
				return nil, errInvalid
			}
			sc.URL = u.String()
		default:
			return nil, errInvalid
		}
		cfg.MCPServers[name] = sc
		if err := r.writeMCPConfig(cfg); err != nil {
			return nil, err
		}
		r.mcp.reset()
	case "remove":
		name := strings.TrimSpace(in.Name)
		if !mcpServerNameRE.MatchString(name) {
			return nil, errInvalid
		}
		delete(cfg.MCPServers, name)
		if err := r.writeMCPConfig(cfg); err != nil {
			return nil, err
		}
		r.mcp.reset()
	default:
		return nil, errInvalid
	}

	// Collect live tool counts if bridge is loaded.
	toolCounts := map[string]int{}
	connected := map[string]bool{}
	if r.mcp != nil {
		r.mcp.mu.Lock()
		mgr := r.mcp.mgr
		r.mcp.mu.Unlock()
		if mgr != nil {
			for _, tool := range mgr.ListTools() {
				toolCounts[tool.Server]++
				connected[tool.Server] = true
			}
		}
	}

	names := make([]string, 0, len(cfg.MCPServers))
	for name := range cfg.MCPServers {
		names = append(names, name)
	}
	slices.Sort(names)
	out := make([]MCPServerInfo, 0, len(names))
	for _, name := range names {
		sc := cfg.MCPServers[name]
		typ := sc.Type
		if typ == "" {
			if sc.URL != "" {
				typ = "streamable-http"
			} else {
				typ = "stdio"
			}
		}
		out = append(out, MCPServerInfo{
			Name:      name,
			Type:      typ,
			Command:   sc.Command,
			Args:      sc.Args,
			URL:       sc.URL,
			Disabled:  sc.Disabled,
			Connected: connected[name],
			ToolCount: toolCounts[name],
		})
	}
	return out, nil
}
