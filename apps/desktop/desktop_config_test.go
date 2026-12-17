package main

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
	"kipivo.local/kipivo/internal/account"
	"kipivo.local/kipivo/internal/provider"
	"kipivo.local/kipivo/internal/storage"
)

func isolatedDesktopRoot(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	for _, name := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(name, home)
	}
	t.Setenv("MYGO_ENV", "development")
	t.Setenv("KIPIVO_DEV_STORE", "sqlite")
	t.Setenv("MYGO_GENERATE", "")
	t.Setenv("KIPIVO_ACCOUNT_URL", "")
	root, err := storage.ResolveDataDir()
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func TestDesktopConfigCredentialSelection(t *testing.T) {
	for _, tc := range []struct {
		name, mode, backend, subdir string
	}{
		{"development default", "development", "", "dev"},
		{"development SQLite", "development", "sqlite", "dev"},
		{"development OS", "development", "system", "dev-system"},
		{"production ignores SQLite", "production", "sqlite", ""},
		{"production ignores invalid option", "production", "invalid", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := isolatedDesktopRoot(t)
			t.Setenv("MYGO_ENV", tc.mode)
			t.Setenv("KIPIVO_DEV_STORE", tc.backend)
			cfg, err := resolveDesktopConfig()
			if err != nil {
				t.Fatal(err)
			}
			if cfg.devDB != nil {
				defer cfg.devDB.Close()
			}
			if cfg.dataDir != filepath.Join(root, tc.subdir) || (cfg.devDB != nil) != (tc.subdir == "dev") ||
				(cfg.devSession != "") != (tc.mode == "development") {
				t.Fatal("wrong root or credential store")
			}
			if tc.mode == "development" && cfg.baseURL != account.DefaultBaseURL {
				t.Fatal("unexpected API")
			}
			if tc.subdir != "dev" {
				if _, err := os.Lstat(filepath.Join(root, "dev")); !os.IsNotExist(err) {
					t.Fatal("created SQLite dev data outside SQLite mode")
				}
			}
		})
	}
}

func TestBindingGenerationLeavesStorageAlone(t *testing.T) {
	root := isolatedDesktopRoot(t)
	t.Setenv("MYGO_GENERATE", filepath.Join(t.TempDir(), "client.ts"))
	cfg, err := resolveDesktopConfig()
	if err != nil || cfg.devDB != nil || cfg.dataDir != "" {
		t.Fatal("generation opened a user workspace")
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("generation created local data")
	}
}

func TestLocalDevRejectsUnsafeConfiguration(t *testing.T) {
	for _, name := range []string{"symlink", "theme", "profiles", "account", "vault", "public directory", "remote API", "missing config home", "invalid storage"} {
		t.Run(name, func(t *testing.T) {
			root := isolatedDesktopRoot(t)
			if err := os.MkdirAll(root, 0700); err != nil {
				t.Fatal(err)
			}
			dir := filepath.Join(root, "dev")
			switch name {
			case "symlink":
				if err := os.Symlink(root, dir); err != nil {
					t.Fatal(err)
				}
			case "invalid storage":
				t.Setenv("KIPIVO_DEV_STORE", "unknown")
			case "profiles", "theme", "account", "vault":
				if err := os.Mkdir(dir, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Join(root, name), filepath.Join(dir, name)); err != nil {
					t.Fatal(err)
				}
			case "public directory":
				if err := os.Mkdir(dir, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Chmod(dir, 0755); err != nil {
					t.Fatal(err)
				}
			case "remote API":
				t.Setenv("KIPIVO_ACCOUNT_URL", "https://api.example.invalid")
			case "missing config home":
				t.Setenv("HOME", "")
				t.Setenv("XDG_CONFIG_HOME", "")
				t.Setenv("AppData", "")
			}
			if _, err := resolveDesktopConfig(); err == nil {
				t.Fatal("unsafe dev configuration accepted")
			}
		})
	}
}

func TestLocalDevRestartAndSignOut(t *testing.T) {
	root := isolatedDesktopRoot(t)
	cookie := "fixture=" + rand.Text()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/auth/sign-in/email":
			w.Header().Set("Set-Cookie", cookie+"; HttpOnly")
		case "/api/auth/get-session", "/api/auth/sign-out":
			if r.Header.Get("Cookie") != cookie {
				t.Error("unexpected session cookie")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if r.URL.Path == "/api/auth/sign-out" {
				fmt.Fprint(w, `{"success":true}`)
				return
			}
		default:
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"user":{"id":"fixture"}}`)
	}))
	defer server.Close()
	t.Setenv("KIPIVO_ACCOUNT_URL", server.URL)
	if err := saveNativeTheme(root, mygo.ThemeDark); err != nil {
		t.Fatal(err)
	}
	// A legacy vault and a dedicated Keychain in the default root must have
	// no effect on local development, even for the same account origin.
	if err := os.Mkdir(filepath.Join(root, "credentials"), 0700); err != nil {
		t.Fatal(err)
	}
	legacy := provider.NewFileCredentialStore(root, storage.DesktopIdentifier+".account")
	ref := "account/session/" + server.URL
	if err := legacy.Put(t.Context(), ref, "legacy="+rand.Text()); err != nil {
		t.Fatal(err)
	}
	open := func() *desktopApp {
		t.Helper()
		config, err := resolveDesktopConfig()
		if err != nil {
			t.Fatal(err)
		}
		if config.devDB == nil {
			t.Fatal("refusing to touch system credentials")
		}
		app, _ := newDesktopApp(t.Context(), config)
		t.Cleanup(app.cleanup)
		if app.pageSession == nil || app.setOpenAtLogin != nil || app.account.workspaceSignedIn() {
			t.Fatal("dev must start with a separate page session, no login item and a locked workspace")
		}
		return app
	}
	first := open()
	if user, err := first.account.Session(server.URL); err != nil || user != nil {
		t.Fatal("local session was not empty")
	}
	if loadNativeTheme(first.dataDir) != mygo.ThemeSystem {
		t.Fatal("read the default theme")
	}
	if err := saveNativeTheme(first.dataDir, mygo.ThemeLight); err != nil {
		t.Fatal(err)
	}
	user, err := first.account.SignIn(account.SignInInput{BaseURL: server.URL, Email: "fixture@example.invalid", Password: rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	key := rand.Text()
	saved, err := first.workspace.providers.SaveProvider(SaveProviderInput{
		DisplayName: "Test", Endpoint: server.URL, APIKey: key,
	})
	if err != nil || !saved.HasCredential {
		t.Fatalf("save dev key: %v", err)
	}
	first.cleanup()

	second := open()
	verified, err := second.account.Session(server.URL)
	if err != nil || verified == nil || verified.WorkspaceID != user.WorkspaceID {
		t.Fatalf("restore dev session: %v", err)
	}
	dir := filepath.Join(root, "dev")
	if second.workspace.chat.dataDir != filepath.Join(dir, "profiles", user.WorkspaceID) ||
		loadNativeTheme(dir) != mygo.ThemeLight || loadNativeTheme(root) != mygo.ThemeDark {
		t.Fatal("workspace or theme escaped the dev root")
	}
	for path, perm := range map[string]os.FileMode{".": 0700, "vault": 0700, "vault/.vault.key": 0600, "vault/credentials.db": 0600} {
		if info, err := os.Lstat(filepath.Join(dir, path)); err != nil || info.Mode().Perm() != perm {
			t.Errorf("unsafe permissions for %s", path)
		}
	}
	providers, err := second.workspace.providers.ListProviders()
	if err != nil || len(providers) != 2 || providers[1].ID != saved.ID || !providers[1].HasCredential {
		t.Fatalf("restore provider metadata and key: %v", err)
	}
	service := second.workspace.credentials
	record, err := second.workspace.runtime.Store.Providers().Get(t.Context(), saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	keyRef := record.CredentialRef
	if has, err := service(storage.DesktopIdentifier+".provider.other").Has(t.Context(), keyRef); err != nil || has {
		t.Fatal("provider key visible across accounts")
	}
	result, err := second.account.SignOut(server.URL)
	if err != nil || !result.LocalRemoved || !result.RemoteRevoked {
		t.Fatalf("sign out: %v", err)
	}
	second.cleanup()

	third := open()
	if user, err := third.account.Session(server.URL); user != nil || err != nil {
		t.Fatal("signed out session restored")
	}
	if got, err := third.workspace.credentials(storage.DesktopIdentifier+".provider."+user.WorkspaceID).Get(t.Context(), keyRef); err != nil || got != key {
		t.Fatal("sign-out removed the provider key")
	}
	if has, err := legacy.Has(t.Context(), ref); err != nil || !has {
		t.Fatal("sign-out modified the default vault")
	}
	for _, name := range []string{"account", "profiles"} {
		if _, err := os.Stat(filepath.Join(root, name)); !os.IsNotExist(err) {
			t.Fatalf("dev created %s outside its root", name)
		}
	}
}
