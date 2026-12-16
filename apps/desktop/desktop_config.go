package main

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/egoist/mygo"

	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

// Select the workspace and both credential namespaces before reading a theme,
// restoring a session or opening a profile.
type desktopConfig struct {
	headless, remote bool
	dataDir          string
	baseURL          string
	credentials      func(string) provider.CredentialStore
	devSession       string
	devDB            *provider.DevCredentialDB
}

func resolveDesktopConfig() (desktopConfig, error) {
	if os.Getenv("MYGO_GENERATE") != "" {
		// Binding generation must not initialize or migrate any user data.
		return desktopConfig{credentials: func(string) provider.CredentialStore {
			return provider.NewMemoryCredentialStore()
		}}, nil
	}
	root, err := storage.ResolveDataDir()
	if !mygo.IsDev() {
		// Packaged builds ignore both the repository config and dev launcher.
		return desktopConfig{
			dataDir: root, baseURL: accountServiceURL(),
			credentials: provider.CredentialStoreFactory(root),
		}, nil
	}
	if err != nil || !filepath.IsAbs(root) {
		return desktopConfig{}, errors.New("development requires an absolute OS configuration directory")
	}
	origin, err := account.ValidateBaseURL(os.Getenv("KIPIVO_ACCOUNT_URL"))
	if err != nil {
		return desktopConfig{}, err
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Hostname() != "127.0.0.1" && u.Hostname() != "::1" && u.Hostname() != "localhost") {
		return desktopConfig{}, errors.New("development requires a loopback KIPIVO_ACCOUNT_URL")
	}

	cfg := desktopConfig{baseURL: origin}
	switch os.Getenv("KIPIVO_DEV_STORE") {
	case "", "sqlite":
		cfg.dataDir = filepath.Join(root, "dev")
		cfg.devSession = "dev-local"
	case "system":
		if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
			return desktopConfig{}, errors.New("system credentials require macOS or Linux")
		}
		cfg.dataDir = filepath.Join(root, "dev-system")
		cfg.devSession = "dev-system"
		cfg.credentials = func(service string) provider.CredentialStore {
			name := storage.DesktopIdentifier + ".dev" + strings.TrimPrefix(service, storage.DesktopIdentifier)
			return provider.NewOSCredentialStore(name)
		}
	default:
		return desktopConfig{}, errors.New("unknown development credential store")
	}
	if err := checkDevPaths(filepath.Dir(root), storage.DesktopIdentifier); err != nil {
		return desktopConfig{}, err
	}
	if err := os.MkdirAll(cfg.dataDir, 0700); err != nil {
		return desktopConfig{}, fmt.Errorf("create development directory: %w", err)
	}
	info, err := os.Lstat(cfg.dataDir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return desktopConfig{}, errors.New("development requires a private directory (0700) without symlinks")
	}
	if err := checkDevPaths(cfg.dataDir, themeFileName, "account", "profiles", "vault"); err != nil {
		return desktopConfig{}, err
	}
	if cfg.credentials == nil {
		cfg.devDB, err = provider.OpenDevCredentialDB(context.Background(), cfg.dataDir)
		if err != nil {
			return desktopConfig{}, fmt.Errorf("open development credential database: %w", err)
		}
		cfg.credentials = cfg.devDB.Store
	}
	return cfg, nil
}

// Reject aliases to the default workspace, including dangling symlinks.
func checkDevPaths(dir string, names ...string) error {
	for _, name := range names {
		info, err := os.Lstat(filepath.Join(dir, name))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return errors.New("development data path is inaccessible or a symlink")
		}
	}
	return nil
}
