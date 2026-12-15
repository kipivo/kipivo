package storage

import (
	"os"
	"path/filepath"

	"kipivo.local/desktop/internal/apperr"
)

// DesktopIdentifier scopes local files and Keychain services to the desktop bundle.
const DesktopIdentifier = "com.kipivo.desktop"

// ResolveDataDir returns the OS application-data directory for Kipivo.
func ResolveDataDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		e := apperr.New(apperr.CodeStorageUnavailable, "storage.config_dir_unavailable")
		e.Cause = err
		return "", e
	}
	return filepath.Join(base, DesktopIdentifier), nil
}
