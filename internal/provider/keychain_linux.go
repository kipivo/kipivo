package provider

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

const (
	secretService    = "org.freedesktop.secrets"
	secretRoot       = "/org/freedesktop/secrets"
	secretInterface  = "org.freedesktop.Secret."
	secretCollection = secretInterface + "Collection"
	secretItem       = secretInterface + "Item"
)

// The Secret Service wire format is (oayays).
type serviceSecret struct {
	Session     dbus.ObjectPath
	Parameters  []byte
	Value       []byte
	ContentType string
}

type linuxCredentialStore struct{ service string }

func NewOSCredentialStore(service string) CredentialStore {
	if strings.TrimSpace(service) == "" {
		service = storage.DesktopIdentifier
	}
	return &linuxCredentialStore{service: service}
}

func CredentialStoreFactory(root string) func(string) CredentialStore {
	return func(service string) CredentialStore {
		return guardLegacyVault(root, service, NewOSCredentialStore(service))
	}
}

func (s *linuxCredentialStore) Put(ctx context.Context, ref, value string) error {
	if strings.TrimSpace(ref) == "" || strings.TrimSpace(value) == "" {
		return apperr.New(apperr.CodeInvalidCredentials, "provider.invalid_credential_ref")
	}
	_, err := s.access(ctx, ref, secretPut, value)
	return err
}

func (s *linuxCredentialStore) Get(ctx context.Context, ref string) (string, error) {
	value, err := s.access(ctx, ref, secretGet, "")
	if err == nil && value == "" {
		return "", apperr.New(apperr.CodeInvalidCredentials, "provider.missing_credentials")
	}
	return value, err
}

func (s *linuxCredentialStore) Has(ctx context.Context, ref string) (bool, error) {
	path, err := s.access(ctx, ref, secretHas, "")
	return path != "", err
}

func (s *linuxCredentialStore) Delete(ctx context.Context, ref string) error {
	_, err := s.access(ctx, ref, secretDelete, "")
	return err
}

type secretOp int

const (
	secretGet secretOp = iota
	secretHas
	secretPut
	secretDelete
)

// XDG autostart can run before the session bus or Secret Service is ready.
// Only retry connection and service activation failures. A locked collection,
// refused access and invalid addresses require user action.
func secretServiceOpenError(err error) error {
	pending := errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, context.DeadlineExceeded) || errors.Is(err, dbus.ErrClosed)
	if e, ok := errors.AsType[dbus.Error](err); ok {
		switch e.Name {
		case "org.freedesktop.DBus.Error.ServiceUnknown", "org.freedesktop.DBus.Error.NameHasNoOwner",
			"org.freedesktop.DBus.Error.NoReply", "org.freedesktop.DBus.Error.TimedOut":
			pending = true
		}
	}
	if pending {
		return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_not_ready")
	}
	return apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
}

// Keep the plain protocol on the local Unix session bus. A private connection
// bounds the session lifetime and lets cancellation interrupt authentication.
// Never request an unlock or interact with prompts from a background task.
func (s *linuxCredentialStore) access(ctx context.Context, ref string, op secretOp, value string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return "", nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	unavailable := apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_open_failed")
	locked := apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_locked")
	address := os.Getenv("DBUS_SESSION_BUS_ADDRESS")
	if dir := os.Getenv("XDG_RUNTIME_DIR"); address == "" && filepath.IsAbs(dir) {
		address = "unix:path=" + dbus.EscapeBusAddressValue(filepath.Join(dir, "bus"))
	}
	if !strings.HasPrefix(address, "unix:") || strings.Contains(address, ";") {
		return "", unavailable
	}
	bus, err := dbus.Connect(address, dbus.WithContext(ctx))
	if err != nil {
		return "", secretServiceOpenError(err)
	}
	defer bus.Close()
	service := bus.Object(secretService, secretRoot)
	var path dbus.ObjectPath
	if err := service.CallWithContext(ctx, secretInterface+"Service.ReadAlias", 0, "default").Store(&path); err != nil {
		return "", secretServiceOpenError(err)
	}
	if path == "/" {
		return "", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_not_ready")
	}
	collection := bus.Object(secretService, path)
	var state dbus.Variant
	if err := collection.CallWithContext(ctx, "org.freedesktop.DBus.Properties.Get", 0, secretCollection, "Locked").Store(&state); err != nil {
		return "", secretServiceOpenError(err)
	}
	if state.Value() != false {
		return "", locked
	}

	attrs := map[string]string{"service": s.service, "ref": fmt.Sprintf("%x", sha256.Sum256([]byte(ref)))}
	var items []dbus.ObjectPath
	if err := collection.CallWithContext(ctx, secretCollection+".SearchItems", 0, attrs).Store(&items); err != nil || len(items) > 1 {
		return "", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	if len(items) == 0 && op != secretPut {
		return "", nil
	}
	if op == secretHas {
		return string(items[0]), nil
	}
	var prompt dbus.ObjectPath
	if op == secretDelete {
		if err := bus.Object(secretService, items[0]).CallWithContext(ctx, secretItem+".Delete", 0).Store(&prompt); err != nil {
			return "", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_delete_failed")
		}
		if prompt != "/" {
			return "", locked
		}
		return "", nil
	}

	var output dbus.Variant
	var session dbus.ObjectPath
	if err := service.CallWithContext(ctx, secretInterface+"Service.OpenSession", 0, "plain", dbus.MakeVariant("")).Store(&output, &session); err != nil || session == "/" {
		return "", unavailable
	}
	if op == secretPut {
		props := map[string]dbus.Variant{secretItem + ".Label": dbus.MakeVariant("Kipivo"), secretItem + ".Attributes": dbus.MakeVariant(attrs)}
		sec := serviceSecret{session, []byte{}, []byte(value), "text/plain; charset=utf8"}
		var item dbus.ObjectPath
		if err := collection.CallWithContext(ctx, secretCollection+".CreateItem", 0, props, sec, true).Store(&item, &prompt); err != nil {
			return "", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_write_failed")
		}
		if prompt != "/" || item == "/" {
			return "", locked
		}
		return "", nil
	}
	var sec serviceSecret
	if err := bus.Object(secretService, items[0]).CallWithContext(ctx, secretItem+".GetSecret", 0, session).Store(&sec); err != nil || sec.Session != session || len(sec.Value) == 0 {
		return "", apperr.New(apperr.CodeStorageUnavailable, "provider.keychain_read_failed")
	}
	return string(sec.Value), nil
}
