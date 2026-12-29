package host

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	maxBots         = 32
	maxBotRoleRunes = 2000
	maxBotHops      = 4
)

var botIDRE = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// BotChannelBinding reserves the unified channel adapter hook so any Bot can
// later bind to Telegram, Feishu, Discord, or other IM bridges without changing
// the core Bot profile schema.
type BotChannelBinding struct {
	Type     string `json:"type,omitempty"` // "" | "telegram" | "feishu" | "discord"
	TargetID string `json:"targetId,omitempty"`
	Enabled  bool   `json:"enabled,omitempty"`
}

// Bot is a first-class configurable agent persona with its own instructions,
// optional model override, scoped capabilities, isolated memory, and optional
// external IM channel binding.
type Bot struct {
	ID             string             `json:"id"`
	Name           string             `json:"name"`
	Role           string             `json:"role"`
	Avatar         string             `json:"avatar,omitempty"`
	Accent         string             `json:"accent,omitempty"`
	ModelID        string             `json:"modelId,omitempty"`
	AllowWebSearch bool               `json:"allowWebSearch"`
	AllowWrite     bool               `json:"allowWrite,omitempty"`
	Channel        *BotChannelBinding `json:"channel,omitempty"`
	Created        int64              `json:"created,omitempty"`
	Updated        int64              `json:"updated,omitempty"`
}

type BotInput struct {
	Action         string             `json:"action"` // list | save | remove
	ID             string             `json:"id,omitempty"`
	Name           string             `json:"name,omitempty"`
	Role           string             `json:"role,omitempty"`
	Avatar         string             `json:"avatar,omitempty"`
	Accent         string             `json:"accent,omitempty"`
	ModelID        string             `json:"modelId,omitempty"`
	AllowWebSearch bool               `json:"allowWebSearch"`
	AllowWrite     bool               `json:"allowWrite,omitempty"`
	Channel        *BotChannelBinding `json:"channel,omitempty"`
}

func defaultBots(now int64) []Bot {
	return []Bot{
		{
			ID:             "lead",
			Name:           "Lead",
			Role:           "Chief coordinator. Break down requests, delegate specialized checks to teammates with message_bot when helpful, and deliver clear, actionable answers.",
			Avatar:         "sparkles",
			Accent:         "indigo",
			AllowWebSearch: true,
			AllowWrite:     false,
			Created:        now,
			Updated:        now,
		},
		{
			ID:             "reviewer",
			Name:           "Reviewer",
			Role:           "Read-only code and architecture reviewer. Inspect files, spot bugs, security risks, missing edge cases, and suggest minimal, concrete fixes.",
			Avatar:         "shield",
			Accent:         "emerald",
			AllowWebSearch: false,
			AllowWrite:     false,
			Created:        now,
			Updated:        now,
		},
	}
}

func (r Runtime) botsPath() string {
	if r.Profile == "" {
		return ""
	}
	return filepath.Join(r.Profile, "bots.json")
}

func (r Runtime) loadBots() ([]Bot, error) {
	path := r.botsPath()
	if path == "" {
		return defaultBots(time.Now().UnixMilli()), nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return defaultBots(time.Now().UnixMilli()), nil
		}
		return nil, errStore
	}
	if len(raw) == 0 {
		return defaultBots(time.Now().UnixMilli()), nil
	}
	var bots []Bot
	if json.Unmarshal(raw, &bots) != nil {
		return nil, errStore
	}
	if len(bots) == 0 {
		return defaultBots(time.Now().UnixMilli()), nil
	}
	return bots, nil
}

func (r Runtime) saveBots(bots []Bot) error {
	path := r.botsPath()
	if path == "" {
		return errConfig
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return errStore
	}
	raw, err := json.MarshalIndent(bots, "", "  ")
	if err != nil {
		return errStore
	}
	return atomicFile(path, append(raw, '\n'))
}

func slugifyBotID(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else if r == ' ' || r == '-' || r == '_' {
			if b.Len() > 0 && b.String()[b.Len()-1] != '-' {
				b.WriteByte('-')
			}
		}
		if b.Len() >= 24 {
			break
		}
	}
	out := strings.Trim(b.String(), "-_")
	if out == "" {
		return "bot-" + randomID()[:8]
	}
	return out
}

func (h *Host) Bots(_ context.Context, rev int, in BotInput) ([]Bot, error) {
	if err := h.lockReadRevision(rev); err != nil {
		return nil, err
	}
	r := h.runtime
	h.mu.RUnlock()

	bots, err := r.loadBots()
	if err != nil {
		return nil, err
	}

	switch in.Action {
	case "", "list":
		return bots, nil
	case "save":
		name := strings.TrimSpace(in.Name)
		role := strings.TrimSpace(in.Role)
		if name == "" || len([]rune(name)) > 48 || len([]rune(role)) > maxBotRoleRunes {
			return nil, errInvalid
		}
		id := strings.ToLower(strings.TrimSpace(in.ID))
		if id == "" {
			id = slugifyBotID(name)
		}
		if !botIDRE.MatchString(id) {
			return nil, errInvalid
		}
		var ch *BotChannelBinding
		if in.Channel != nil && strings.TrimSpace(in.Channel.Type) != "" {
			ct := strings.ToLower(strings.TrimSpace(in.Channel.Type))
			switch ct {
			case "telegram", "feishu", "discord":
			default:
				return nil, errInvalid
			}
			ch = &BotChannelBinding{
				Type:     ct,
				TargetID: strings.TrimSpace(in.Channel.TargetID),
				Enabled:  in.Channel.Enabled,
			}
		}
		now := time.Now().UnixMilli()
		idx := slices.IndexFunc(bots, func(b Bot) bool { return b.ID == id })
		entry := Bot{
			ID:             id,
			Name:           name,
			Role:           role,
			Avatar:         strings.TrimSpace(in.Avatar),
			Accent:         strings.TrimSpace(in.Accent),
			ModelID:        strings.TrimSpace(in.ModelID),
			AllowWebSearch: in.AllowWebSearch,
			AllowWrite:     in.AllowWrite,
			Channel:        ch,
			Created:        now,
			Updated:        now,
		}
		if idx >= 0 {
			entry.Created = bots[idx].Created
			bots[idx] = entry
		} else {
			if len(bots) >= maxBots {
				return nil, errLimit
			}
			bots = append(bots, entry)
		}
		if err := r.saveBots(bots); err != nil {
			return nil, err
		}
		return bots, nil
	case "remove":
		id := strings.ToLower(strings.TrimSpace(in.ID))
		if !botIDRE.MatchString(id) {
			return nil, errInvalid
		}
		next := slices.DeleteFunc(slices.Clone(bots), func(b Bot) bool { return b.ID == id })
		if len(next) == 0 {
			return nil, errInvalid
		}
		if err := r.saveBots(next); err != nil {
			return nil, err
		}
		return next, nil
	default:
		return nil, errInvalid
	}
}
