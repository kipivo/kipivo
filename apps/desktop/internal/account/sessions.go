package account

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"kipivo.local/desktop/internal/apperr"
)

// LoginSession is the public projection. Session tokens remain in Go.
type LoginSession struct {
	Device    string `json:"device"`
	ID        string `json:"id"`
	Current   bool   `json:"current"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
}
type sessionRow struct {
	LoginSession
	UserAgent string `json:"userAgent"`
	UserID    string `json:"userId"`
	Token     string `json:"token"`
}

// Only return a coarse device label. The raw user agent is client supplied.
func deviceLabel(agent string) string {
	switch agent {
	case "Kipivo/darwin", "KipivoNext/darwin":
		return "Kipivo · macOS"
	case "Kipivo/windows", "KipivoNext/windows":
		return "Kipivo · Windows"
	case "Kipivo/linux", "KipivoNext/linux":
		return "Kipivo · Linux"
	}
	if strings.HasPrefix(agent, "Mozilla/") {
		return "浏览器"
	}
	return "其他设备"
}

func (c *Client) Sessions(ctx context.Context, base, owner, revokeID string) ([]LoginSession, error) {
	origin, err := ValidateBaseURL(base)
	if err != nil {
		return nil, err
	}
	failed := apperr.New(apperr.CodeProviderUnavailable, "account.sessions_unavailable")
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return nil, err
	}
	if cookie == "" || owner == "" {
		return nil, failed
	}
	res, body, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/get-session", nil, cookie)
	var current struct {
		Session sessionRow `json:"session"`
	}
	if err != nil || res.StatusCode != 200 || json.Unmarshal(body, &current) != nil || current.Session.ID == "" || current.Session.UserID != owner {
		return nil, failed
	}
	if err := c.saveCookies(ctx, origin, res, false); err != nil {
		return nil, err
	}
	cookie, err = c.loadCookies(ctx, origin)
	if err != nil {
		return nil, err
	}
	if cookie == "" {
		return nil, failed
	}
	res, body, err = c.doJSON(ctx, http.MethodGet, origin, "/api/auth/list-sessions", nil, cookie)
	var rows []sessionRow
	if err != nil || res.StatusCode != 200 || json.Unmarshal(body, &rows) != nil {
		return nil, failed
	}
	list := make([]LoginSession, 0, len(rows))
	var token string
	for _, s := range rows {
		if s.UserID != owner || s.ID == "" {
			return nil, failed
		}
		s.Device = deviceLabel(s.UserAgent)
		s.Current = s.ID == current.Session.ID
		if !s.Current && s.ID == revokeID {
			token = s.Token
			continue
		}
		list = append(list, s.LoginSession)
	}
	if revokeID != "" {
		if token == "" {
			return nil, failed
		}
		res, body, err = c.doJSON(ctx, http.MethodPost, origin, "/api/auth/revoke-session", map[string]string{"token": token}, cookie)
		var ack struct {
			Status bool `json:"status"`
		}
		if err != nil || res.StatusCode != 200 || json.Unmarshal(body, &ack) != nil || !ack.Status {
			return nil, failed
		}
	}
	return list, nil
}
