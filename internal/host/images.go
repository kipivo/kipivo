package host

import (
	"encoding/base64"
	"strings"
)

const (
	maxTurnImages        = 4
	maxImageDecodedBytes = 4 << 20
	maxImageBase64Bytes  = 6 << 20
)

// ImageAttachment carries one user-supplied image (e.g. clipboard screenshot
// or picked image file) for multimodal model turns.
type ImageAttachment struct {
	Name      string `json:"name,omitempty"`
	MediaType string `json:"mediaType"`
	Data      string `json:"data"`
}

func validImageMediaType(mt string) bool {
	switch strings.ToLower(strings.TrimSpace(mt)) {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return true
	default:
		return false
	}
}

func sanitizeTurnImages(in []ImageAttachment) ([]ImageAttachment, error) {
	if len(in) == 0 {
		return nil, nil
	}
	if len(in) > maxTurnImages {
		return nil, errLimit
	}
	out := make([]ImageAttachment, 0, len(in))
	for _, img := range in {
		mt := strings.ToLower(strings.TrimSpace(img.MediaType))
		if !validImageMediaType(mt) {
			return nil, errInvalid
		}
		data := strings.TrimSpace(img.Data)
		if idx := strings.Index(data, ","); idx >= 0 && strings.HasPrefix(data[:idx], "data:") {
			data = data[idx+1:]
		}
		if data == "" || len(data) > maxImageBase64Bytes {
			return nil, errLimit
		}
		decoded, err := base64.StdEncoding.DecodeString(data)
		if err != nil || len(decoded) == 0 || len(decoded) > maxImageDecodedBytes {
			return nil, errInvalid
		}
		name := strings.TrimSpace(img.Name)
		if len(name) > 120 {
			name = name[:120]
		}
		out = append(out, ImageAttachment{
			Name:      name,
			MediaType: mt,
			Data:      data,
		})
	}
	return out, nil
}
