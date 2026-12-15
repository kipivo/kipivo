package account

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"

	"kipivo.local/desktop/internal/apperr"
)

type AuthCapabilities struct {
	EmailCodes bool     `json:"emailCodes"`
	Providers  []string `json:"providers"`
}

func (c *Client) Capabilities(ctx context.Context, origin string) (AuthCapabilities, error) {
	res, data, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/capabilities", nil, "")
	if err != nil {
		return AuthCapabilities{}, err
	}
	var out AuthCapabilities
	if res.StatusCode != 200 || json.Unmarshal(data, &out) != nil {
		return AuthCapabilities{}, socialFailure("unavailable")
	}
	return out, nil
}

type LinkedAccount struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
}
type LoginMethods struct {
	Password bool            `json:"password"`
	Accounts []LinkedAccount `json:"accounts"`
}

func socialFailure(code string) error {
	switch code {
	case "cancelled", "expired", "unavailable", "link_required", "verify_email", "last", "missing", "reauthenticate", "busy", "browser":
	default:
		code = "failed"
	}
	return apperr.New(apperr.CodeInvalidCredentials, "account.oauth_"+code)
}

func socialResponseError(data []byte) error {
	var problem struct{ Error string }
	_ = json.Unmarshal(data, &problem)
	return socialFailure(problem.Error)
}

// Verify the exact cookie used for managing login methods. A stale window
// must not modify an account selected by another desktop process.
func (c *Client) ownerCookie(ctx context.Context, origin, owner string) (string, error) {
	cookie, err := c.loadCookies(ctx, origin)
	if err != nil {
		return "", err
	}
	if cookie == "" || owner == "" {
		return "", socialFailure("reauthenticate")
	}
	res, raw, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/get-session", nil, cookie)
	if err != nil {
		return "", err
	}
	var session authUserEnvelope
	if res.StatusCode != 200 || json.Unmarshal(raw, &session) != nil || session.User == nil || session.User.ID != owner {
		return "", socialFailure("reauthenticate")
	}
	return cookie, nil
}

// Methods never exposes API tokens or cookie values to the webview.
func (c *Client) Methods(ctx context.Context, origin, owner string) (LoginMethods, error) {
	var out LoginMethods
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return out, err
	}
	res, data, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/methods", nil, cookie)
	if err != nil {
		return out, err
	}
	if res.StatusCode != 200 || json.Unmarshal(data, &out) != nil {
		return LoginMethods{}, socialFailure("failed")
	}
	return out, nil
}

// A refresh failure must not turn a confirmed unlink into a failed write.
func (c *Client) UnlinkMethod(ctx context.Context, origin, owner, id string) error {
	if id == "" || len(id) > 256 {
		return socialFailure("missing")
	}
	cookie, err := c.ownerCookie(ctx, origin, owner)
	if err != nil {
		return err
	}
	res, data, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/methods/unlink", map[string]string{"id": id}, cookie)
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		return socialResponseError(data)
	}
	var ack struct{ Removed bool }
	if json.Unmarshal(data, &ack) != nil || !ack.Removed {
		return socialFailure("failed")
	}
	return nil
}

type BrowserFlow struct {
	origin, provider, verifier, cookie string
	link                               bool
}

func (c *Client) NewBrowserFlow(ctx context.Context, origin, provider, owner string) (*BrowserFlow, error) {
	if provider != "github" && provider != "google" {
		return nil, socialFailure("unavailable")
	}
	if c.pending(origin) {
		return nil, cleanupError()
	}
	flow := &BrowserFlow{origin: origin, provider: provider, link: owner != ""}
	if flow.link {
		cookie, err := c.ownerCookie(ctx, origin, owner)
		if err != nil {
			return nil, err
		}
		flow.cookie = cookie
	}
	return flow, nil
}

func (flow *BrowserFlow) begin(ctx context.Context, c *Client, port int) (string, error) {
	proof := make([]byte, 32)
	rand.Read(proof)
	flow.verifier = base64.RawURLEncoding.EncodeToString(proof)
	sum := sha256.Sum256([]byte(flow.verifier))
	res, raw, err := c.doJSON(ctx, http.MethodPost, flow.origin, "/api/auth/desktop/start", map[string]any{
		"provider": flow.provider, "link": flow.link, "port": port, "challenge": base64.RawURLEncoding.EncodeToString(sum[:]),
	}, flow.cookie)
	if err != nil {
		return "", err
	}
	if res.StatusCode != 200 {
		return "", socialResponseError(raw)
	}
	var result struct{ URL string }
	flow.cookie = extractCookieHeader(res)
	if json.Unmarshal(raw, &result) != nil || flow.cookie == "" {
		return "", socialFailure("failed")
	}
	return result.URL, nil
}

// The bridge reacquires its identity lock before consuming the ticket or
// persisting a new cookie. A link can never replace the current session.
func (flow *BrowserFlow) Exchange(ctx context.Context, c *Client, ticket string) (User, error) {
	if c.pending(flow.origin) {
		return User{}, cleanupError()
	}
	res, raw, err := c.doJSON(ctx, http.MethodPost, flow.origin, "/api/auth/desktop/exchange", map[string]string{
		"ticket": ticket, "verifier": flow.verifier,
	}, flow.cookie)
	if err != nil {
		return User{}, err
	}
	if res.StatusCode != 200 {
		return User{}, socialResponseError(raw)
	}
	if flow.link {
		var result struct{ Linked bool }
		if json.Unmarshal(raw, &result) != nil || !result.Linked {
			return User{}, socialFailure("failed")
		}
		return User{}, nil
	}
	return c.acceptSession(ctx, flow.origin, res, raw)
}
