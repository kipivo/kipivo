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
	dir, err := h.runtime.privateDir("history")
	if err != nil {
		return historyStore{}, err
	}
	return historyStore{path: filepath.Join(dir, h.auth.owner()+".json")}, nil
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
	if raw == nil {
		return history{version: fingerprint(nil)}, nil
	}
	var probe struct {
		Format int `json:"format"`
	}
	if json.Unmarshal(raw, &probe) != nil {
		return history{}, errStore
	}
	switch probe.Format {
	case 0:
		var legacy library
		if json.Unmarshal(raw, &legacy) != nil {
			return history{}, errStore
		}
		return history{library: legacy, enabled: true, version: fingerprint(raw)}, nil
	case historyFormatV2:
		if len(raw) > maxManifestBytes {
			return history{}, errStore
		}
		var manifest historyManifest
		if json.Unmarshal(raw, &manifest) != nil {
			return history{}, errStore
		}
		var lib library
		var totalBytes int64
		for _, entry := range manifest.Projects {
			shardFile, ok := store.shardPath(entry.Shard)
			if !ok || !validShardName.MatchString(entry.Digest) {
				return history{}, errStore
			}
			shardRaw, err := loadPrivate(shardFile, maxLibrary-totalBytes)
			if err != nil || shardRaw == nil || fingerprint(shardRaw) != entry.Digest {
				return history{}, errStore
			}
			totalBytes += int64(len(shardRaw))
			if totalBytes > maxLibrary {
				return history{}, errStore
			}
			var proj savedProject
			if json.Unmarshal(shardRaw, &proj) != nil {
				return history{}, errStore
			}
			lib.Projects = append(lib.Projects, proj)
		}
		return history{library: lib, enabled: true, version: fingerprint(raw)}, nil
	default:
		return history{}, errStore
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
	existingDigests := make(map[string]string, len(prevManifest.Projects))
	if prevManifest.Format == historyFormatV2 {
		for _, item := range prevManifest.Projects {
			existingDigests[item.Shard] = item.Digest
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
	var totalBytes int64

	for _, proj := range next.Projects {
		shardData, err := json.Marshal(proj)
		if err != nil {
			return "", errStore
		}
		totalBytes += int64(len(shardData))
		if totalBytes > maxLibrary {
			return "", errStore
		}
		shard := shardKeyForProject(proj)
		if keepShards[shard] {
			return "", errStore
		}
		keepShards[shard] = true
		digest := fingerprint(shardData)
		shardFile, ok := store.shardPath(shard)
		if !ok {
			return "", errStore
		}
		needWrite := existingDigests[shard] != digest
		if !needWrite {
			if info, err := os.Lstat(shardFile); err != nil || !info.Mode().IsRegular() {
				needWrite = true
			}
		}
		if needWrite {
			if atomicFile(shardFile, shardData) != nil {
				return "", errStore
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
