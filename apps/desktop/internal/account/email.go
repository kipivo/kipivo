package account

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"kipivo.local/desktop/internal/apperr"
)

type EmailCodeInput struct {
	Action   string `json:"action"`
	Email    string `json:"email"`
	Code     string `json:"code,omitempty"`
	Password string `json:"password,omitempty"`
}

func (c *Client) EmailCodesEnabled(ctx context.Context, origin string) (bool, error) {
	res, data, err := c.doJSON(ctx, http.MethodGet, origin, "/api/auth/capabilities", nil, "")
	if err != nil {
		return false, err
	}
	var features struct {
		EmailCodes bool `json:"emailCodes"`
	}
	return res.StatusCode == 200 && json.Unmarshal(data, &features) == nil && features.EmailCodes, nil
}

// Recovery and verification never send or store a session cookie.
func (c *Client) EmailCode(ctx context.Context, origin string, in EmailCodeInput) error {
	invalid := apperr.New(apperr.CodeInvalidCredentials, "account.invalid_email_code")
	email := strings.TrimSpace(in.Email)
	if email == "" || len(email) > 254 {
		return invalid
	}
	body := map[string]string{"email": email}
	var path string
	switch in.Action {
	case "request-reset":
		path = "request-password-reset"
	case "request-verification":
		path = "send-verification-otp"
		body["type"] = "email-verification"
	case "verify", "reset":
		if len(in.Code) != 6 || strings.Trim(in.Code, "0123456789") != "" {
			return invalid
		}
		body["otp"] = in.Code
		path = "verify-email"
		if in.Action == "reset" {
			if len(in.Password) < 8 || len(in.Password) > 512 {
				return invalid
			}
			path = "reset-password"
			body["password"] = in.Password
		}
	default:
		return invalid
	}
	res, data, err := c.doJSON(ctx, http.MethodPost, origin, "/api/auth/email-otp/"+path, body, "")
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusTooManyRequests {
		return apperr.New(apperr.CodeRateLimited, "account.code_rate_limit")
	}
	var ack struct {
		Success bool
		Status  bool
	}
	if res.StatusCode != 200 || json.Unmarshal(data, &ack) != nil || !(ack.Success || ack.Status) {
		return invalid
	}
	return nil
}
