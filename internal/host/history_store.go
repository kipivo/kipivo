package host

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	maxLibrary       = 64 << 20
	historyFormatV2  = 2
	maxManifestBytes = 4 << 20
)

var (
	errHistoryChanged = errors.New("history version changed")
	validShardName    = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type historyManifestEntry struct {
	projectRef
	Shard  string `json:"shard"`
	Digest string `json:"digest"`
}

type historyManifest struct {
	Format   int                    `json:"format,omitempty"`
	Projects []historyManifestEntry `json:"projects,omitempty"`
}

// A store is bound to one account. Manifest v2 commits to each project shard's
// SHA-256 digest under the owner lock, rewriting only changed project shards
// while remaining backward-compatible with legacy single-file v1 libraries.
type historyStore struct{ path string }

func (h *Host) historyStore() (historyStore, error) {
	return h.runtime.historyStoreFor(h.auth.owner())
}

func (r Runtime) historyStoreFor(owner string) (historyStore, error) {
	dir, err := r.privateDir("history")
	if err != nil {
		return historyStore{}, err
	}
	return historyStore{path: filepath.Join(dir, owner+".json")}, nil
}

func (store historyStore) shardsDir() string {
	return strings.TrimSuffix(store.path, ".json") + ".projects"
}

func (store historyStore) shardPath(shard string) (string, bool) {
	if !validShardName.MatchString(shard) {
		return "", false
	}
	return filepath.Join(store.shardsDir(), shard+".json"), true
}

func shardKeyForProject(p savedProject) string {
	if validShardName.MatchString(p.Key) {
		return p.Key
	}
	return fingerprint([]byte(p.Key + "\x00" + p.Root))
}

func (store historyStore) load() (history, error) {
	raw, err := loadPrivate(store.path, maxLibrary)
	if err != nil {
		return history{}, err
	}

	out := history{version: fingerprint(raw), enabled: raw != nil}
	err = store.visitProjects(raw, func(project savedProject) bool {
		out.Projects = append(out.Projects, project)
		return true
	})
	if err != nil {
		return history{}, err
	}
	return out, nil
}

// Callers checking whether an import is available can stop after the first
// matching project without loading all of a profile's saved conversations.
func (store historyStore) visitProjects(raw []byte, visit func(savedProject) bool) error {
	if raw == nil {
		return nil
	}
	var probe struct {
		Format int `json:"format"`
	}
	if json.Unmarshal(raw, &probe) != nil {
		return errStore
	}
	switch probe.Format {
	case 0:
		var legacy library
		if json.Unmarshal(raw, &legacy) != nil {
			return errStore
		}
		for _, p := range legacy.Projects {
			if !visit(p) {
				break
			}
		}
		return nil
	case historyFormatV2:
		if len(raw) > maxManifestBytes {
			return errStore
		}
		var manifest historyManifest
		if json.Unmarshal(raw, &manifest) != nil {
			return errStore
		}
		var totalBytes int64
		for _, entry := range manifest.Projects {
			shardFile, ok := store.shardPath(entry.Shard)
			if !ok || !validShardName.MatchString(entry.Digest) {
				return errStore
			}
			shardRaw, err := loadPrivate(shardFile, maxLibrary-totalBytes)
			if err != nil || shardRaw == nil || fingerprint(shardRaw) != entry.Digest {
				return errStore
			}
			totalBytes += int64(len(shardRaw))
			if totalBytes > maxLibrary {
				return errStore
			}
			var proj savedProject
			if json.Unmarshal(shardRaw, &proj) != nil || proj.projectRef != entry.projectRef {
				return errStore
			}
			if !visit(proj) {
				break
			}
		}
		return nil
	default:
		return errStore
	}
}

func (store historyStore) bytes() int64 {
	var total int64
	if info, err := os.Stat(store.path); err == nil && info.Mode().IsRegular() {
		total += info.Size()
	}
	entries, err := os.ReadDir(store.shardsDir())
	if err != nil {
		return total
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() {
			total += info.Size()
		}
	}
	return total
}

// A nil replacement requests deletion. Deleting an absent file is idempotent,
// while recreating it from a stale window requires an explicit opt-in.
func (store historyStore) update(expected string, next *library) (string, error) {
	unlock, err := fileLock(store.path+".lock", false)
	if err != nil {
		return "", err
	}
	defer unlock()
	raw, err := loadPrivate(store.path, maxLibrary)
	if err != nil {
		return "", err
	}
	if (raw != nil || next != nil) && fingerprint(raw) != expected {
		return "", errHistoryChanged
	}
	if next == nil {
		if err := os.Remove(store.path); err != nil && !os.IsNotExist(err) {
			return "", errStore
		}
		if err := os.RemoveAll(store.shardsDir()); err != nil {
			return "", errStore
		}
		return fingerprint(nil), nil
	}

	var prevManifest historyManifest
	if raw != nil {
		_ = json.Unmarshal(raw, &prevManifest)
	}
	previous := make(map[string]historyManifestEntry, len(prevManifest.Projects))
	inUse := make(map[string]bool, len(prevManifest.Projects))
	if prevManifest.Format == historyFormatV2 {
		for _, item := range prevManifest.Projects {
			previous[item.Key] = item
			inUse[item.Shard] = true
		}
	}

	if len(next.Projects) > 0 {
		if ensureSubdir(store.shardsDir()) != nil {
			return "", errStore
		}
	}

	manifest := historyManifest{
		Format:   historyFormatV2,
		Projects: make([]historyManifestEntry, 0, len(next.Projects)),
	}
	keepShards := make(map[string]bool, len(next.Projects))
	seenKeys := make(map[string]bool, len(next.Projects))
	var staged []string
	defer func() {
		for _, path := range staged {
			_ = os.Remove(path)
		}
	}()
	var totalBytes int64

	for _, proj := range next.Projects {
		if seenKeys[proj.Key] {
			return "", errStore
		}
		seenKeys[proj.Key] = true
		shardData, err := json.Marshal(proj)
		if err != nil {
			return "", errStore
		}
		totalBytes += int64(len(shardData))
		if totalBytes > maxLibrary {
			return "", errStore
		}
		// A multi-project import may fail after its first write. Never overwrite
		// a live shard until the new manifest commits the entire library.
		digest := fingerprint(shardData)
		shard := shardKeyForProject(proj)
		old := previous[proj.Key]
		if old.Digest == digest {
			shard = old.Shard
		} else if inUse[shard] {
			shard = digest
		}
		if keepShards[shard] || (inUse[shard] && old.Digest != digest) {
			return "", errStore
		}
		keepShards[shard] = true
		shardFile, ok := store.shardPath(shard)
		if !ok {
			return "", errStore
		}
		needWrite := old.Digest != digest
		if !needWrite {
			if info, err := os.Lstat(shardFile); err != nil || !info.Mode().IsRegular() {
				needWrite = true
			}
		}
		if needWrite {
			if atomicFile(shardFile, shardData) != nil {
				return "", errStore
			}
			if !inUse[shard] {
				staged = append(staged, shardFile)
			}
		}
		manifest.Projects = append(manifest.Projects, historyManifestEntry{
			projectRef: proj.projectRef,
			Shard:      shard,
			Digest:     digest,
		})
	}

	manifestData, err := json.Marshal(manifest)
	if err != nil || len(manifestData) > maxManifestBytes || atomicFile(store.path, manifestData) != nil {
		return "", errStore
	}
	staged = nil

	if entries, err := os.ReadDir(store.shardsDir()); err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if !strings.HasSuffix(name, ".json") {
				continue
			}
			stem := strings.TrimSuffix(name, ".json")
			if !keepShards[stem] {
				_ = os.Remove(filepath.Join(store.shardsDir(), name))
			}
		}
	}
	return fingerprint(manifestData), nil
}
