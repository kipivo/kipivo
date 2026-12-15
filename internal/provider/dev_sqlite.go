package provider

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"kipivo.local/kipivo/internal/apperr"
	_ "modernc.org/sqlite"
)

const devDBName = "credentials.db"

// DevCredentialDB lives outside the chat profiles. Session verification needs
// the account cookie before it can select and open a user's workspace.
type DevCredentialDB struct {
	db     *sql.DB
	cipher cipher.AEAD
}

type devCredentialStore struct {
	owner   *DevCredentialDB
	service string
}

// OpenDevCredentialDB only accepts the isolated development root. Never use
// this store to recover from an OS credential error.
func OpenDevCredentialDB(ctx context.Context, root string) (*DevCredentialDB, error) {
	if !filepath.IsAbs(root) || filepath.Base(root) != "dev" {
		return nil, errors.New("invalid development credential root")
	}
	legacy := NewFileCredentialStore(root, "")
	lock := lockForVault(legacy.dir)
	lock.Lock()
	defer lock.Unlock()
	if err := legacy.ensureDir(); err != nil {
		return nil, err
	}
	path := filepath.Join(legacy.dir, devDBName)
	exists, err := legacy.verifyRegularFile(path)
	if err != nil {
		return nil, err
	}
	for _, suffix := range []string{"-journal", "-shm", "-wal"} {
		if _, err := legacy.verifyRegularFile(path + suffix); err != nil {
			return nil, err
		}
	}
	key, hasKey, err := legacy.loadKeyIfPresent()
	if err != nil {
		return nil, err
	}
	if !hasKey {
		if exists {
			return nil, errors.New("development credential database key is missing")
		}
		key, err = legacy.loadOrCreateKey()
		if err != nil {
			return nil, err
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	if !exists {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return nil, err
		}
		if err := file.Close(); err != nil {
			return nil, err
		}
	}

	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=rw&_pragma=busy_timeout(5000)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	vault := &DevCredentialDB{db: db, cipher: aead}
	if err := vault.initialize(ctx, legacy, key); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("initialize development credentials: %w", err)
	}
	return vault, nil
}

func (v *DevCredentialDB) Close() error { return v.db.Close() }

func (v *DevCredentialDB) Store(service string) CredentialStore {
	return &devCredentialStore{owner: v, service: service}
}

// Import the old development vault once. Commit the rows and the version
// together so a retry cannot bring back a deleted session or provider key.
func (v *DevCredentialDB) initialize(ctx context.Context, legacy *FileCredentialStore, key []byte) error {
	tx, err := v.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 1:
		return tx.Commit()
	case 0:
	default:
		return errors.New("unsupported development credential schema")
	}
	data, err := legacy.readMap(key)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE TABLE credentials (
		service TEXT NOT NULL, ref TEXT NOT NULL, secret BLOB NOT NULL,
		PRIMARY KEY(service, ref)
	) WITHOUT ROWID`); err != nil {
		return err
	}
	for service, entries := range data {
		for ref, value := range entries {
			if _, err := tx.ExecContext(ctx, `INSERT INTO credentials(service, ref, secret) VALUES(?, ?, ?)`,
				service, ref, v.seal(service, ref, value)); err != nil {
				return err
			}
		}
	}
	if _, err := tx.ExecContext(ctx, "PRAGMA user_version=1"); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if len(data) > 0 {
		return os.Remove(filepath.Join(legacy.dir, vaultDataFile))
	}
	return nil
}

func (v *DevCredentialDB) seal(service, ref, secret string) []byte {
	return v.cipher.Seal(nil, nil, []byte(secret), []byte(service+"\x00"+ref))
}

func (s *devCredentialStore) Put(ctx context.Context, ref, secret string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.TrimSpace(secret) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	_, err := s.owner.db.ExecContext(ctx, `INSERT INTO credentials(service,ref,secret) VALUES(?,?,?)
		ON CONFLICT(service,ref) DO UPDATE SET secret=excluded.secret`,
		s.service, ref, s.owner.seal(s.service, ref, secret))
	return credentialDBError(ctx, err)
}

func (s *devCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	var sealed []byte
	err := s.owner.db.QueryRowContext(ctx, "SELECT secret FROM credentials WHERE service=? AND ref=?", s.service, ref).Scan(&sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	if err != nil {
		return "", credentialDBError(ctx, err)
	}
	plain, err := s.owner.cipher.Open(nil, nil, sealed, []byte(s.service+"\x00"+ref))
	if err != nil {
		return "", credentialDBError(ctx, err)
	}
	return string(plain), nil
}

func (s *devCredentialStore) Has(ctx context.Context, ref string) (bool, error) {
	_, err := s.Get(ctx, ref)
	if e, ok := errors.AsType[*apperr.Error](err); ok && e.Code == apperr.CodeInvalidCredentials {
		return false, nil
	}
	return err == nil, err
}

func (s *devCredentialStore) Delete(ctx context.Context, ref string) error {
	_, err := s.owner.db.ExecContext(ctx, "DELETE FROM credentials WHERE service=? AND ref=?", s.service, strings.TrimSpace(ref))
	return credentialDBError(ctx, err)
}

func credentialDBError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return apperr.New(apperr.CodeStorageUnavailable, "provider.dev_credentials_unavailable")
}
