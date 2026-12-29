package host

import (
	"context"
	"encoding/json"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type UpdateInfo struct {
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	Available      bool   `json:"available"`
	DownloadURL    string `json:"downloadUrl,omitempty"`
}

func compareSemver(a, b string) int {
	parse := func(v string) [3]int {
		v = strings.TrimPrefix(strings.TrimSpace(v), "v")
		if idx := strings.IndexAny(v, "-+"); idx >= 0 {
			v = v[:idx]
		}
		parts := strings.Split(v, ".")
		var out [3]int
		for i := 0; i < 3 && i < len(parts); i++ {
			out[i], _ = strconv.Atoi(parts[i])
		}
		return out
	}
	pa, pb := parse(a), parse(b)
	for i := range 3 {
		if pa[i] < pb[i] {
			return -1
		}
		if pa[i] > pb[i] {
			return 1
		}
	}
	return 0
}

func (h *Host) CheckUpdate(ctx context.Context, currentVersion string) (UpdateInfo, error) {
	info := UpdateInfo{CurrentVersion: currentVersion, LatestVersion: currentVersion}
	site := siteOrigin(h.runtime.Site, false)
	if site == "" {
		site = "https://kipivo.com"
	}
	platform := "macOS-arm64"
	if runtime.GOOS == "windows" {
		platform = "Windows-x64"
	} else if runtime.GOARCH == "amd64" {
		platform = "macOS-x64"
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, site+"/downloads/latest.json", nil)
	if err != nil {
		return info, nil
	}
	req.Header.Set("Accept", "application/json")
	client := desktopHTTPClient(8 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return info, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return info, nil
	}
	raw, ok := readBoundedBody(resp.Body, 32<<10)
	if !ok {
		return info, nil
	}
	var manifest struct {
		Version   string            `json:"version"`
		Downloads map[string]string `json:"downloads"`
	}
	if json.Unmarshal(raw, &manifest) != nil || manifest.Version == "" {
		return info, nil
	}
	info.LatestVersion = manifest.Version
	if dl := manifest.Downloads[platform]; dl != "" {
		info.DownloadURL = dl
	} else {
		info.DownloadURL = site + "/download"
	}
	info.Available = compareSemver(currentVersion, manifest.Version) < 0
	return info, nil
}
