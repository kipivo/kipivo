// Package locales embeds the catalogs used by the native desktop.
package locales

import "embed"

//go:embed */common.json */native.json
var files embed.FS

// Files returns a read-only view of the shared labels and native prompts.
func Files() embed.FS { return files }
