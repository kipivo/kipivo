package host

import (
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
)

func TestLocalTransferStagedWriteKeepsOriginalLibrary(t *testing.T) {
	store := historyStore{path: filepath.Join(t.TempDir(), "account.json")}
	ref := projectRef{Key: fingerprint([]byte("one")), Root: t.TempDir()}
	chat := savedChat{Messages: []Exchange{{Answer: "original"}}}
	project := savedProject{projectRef: ref, Chats: []savedChat{chat}}
	version, err := store.update(fingerprint(nil), &library{Projects: []savedProject{project}})
	if err != nil {
		t.Fatal(err)
	}

	// An unwritable second shard must not invalidate the first shard of the old manifest.
	project.Chats = append(project.Chats, savedChat{Messages: []Exchange{{Answer: "additional"}}})
	second := savedProject{projectRef: projectRef{Key: fingerprint([]byte("two")), Root: t.TempDir()}, Chats: []savedChat{chat}}
	blocked, _ := store.shardPath(shardKeyForProject(second))
	if err := os.Mkdir(blocked, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := store.update(version, &library{Projects: []savedProject{project, second}}); err != errStore {
		t.Fatalf("expected write failure, got %v", err)
	}
	if after, err := store.load(); err != nil || after.version != version || len(after.Projects) != 1 || len(after.Projects[0].Chats) != 1 {
		t.Fatal("failed update invalidated the previous library", err)
	}
	if files, err := os.ReadDir(store.shardsDir()); err != nil || len(files) != 2 {
		t.Fatal("failed update left staged chat data")
	}
}

func transferHistoryStore(t *testing.T, h *Host, owner string, projects ...savedProject) historyStore {
	t.Helper()
	store, err := h.runtime.historyStoreFor(owner)
	if err != nil {
		t.Fatal(err)
	}
	if len(projects) != 0 {
		if _, err := store.update(fingerprint(nil), &library{Projects: projects}); err != nil {
			t.Fatal(err)
		}
	}
	return store
}

func TestLocalTransferHistoryPreservesSourceAndContinuedForks(t *testing.T) {
	h := reviewHost(t)
	from, to := legacyLocalOwner, fingerprint([]byte("account"))
	h.auth.installViewer(viewer{owner: to}, accountSignedIn, "", "")
	ref := h.space.folder.reference()
	foreign := projectRef{Key: fingerprint([]byte("second")), Root: t.TempDir()}
	local := savedChat{
		Chat:     Chat{ID: 72, Title: "local", Source: sourceCodex, ThreadID: h.space.current.ThreadID},
		Messages: []Exchange{{Question: "local", Answer: "reply", RequestID: randomID()}},
	}
	source := transferHistoryStore(t, h, from, savedProject{projectRef: ref, Chats: []savedChat{local}},
		savedProject{projectRef: foreign, Chats: []savedChat{local}})
	h.loadLibrary()
	h.space.history.enabled = true
	active := h.space.current
	active.messages = []Exchange{{Question: "account"}}
	h.remember()
	if chats, tasks := h.localImportOptions(from, to); !chats || tasks {
		t.Fatal("expected only saved chat history")
	}
	if err := h.copyLocalHistory(from, to); err != nil {
		t.Fatal(err)
	}
	if len(h.space.chats) != 2 || h.space.current != active || active.messages[0].Question != "account" {
		t.Fatal("current chat changed or history from another folder was displayed")
	}
	copy := h.space.chats[1]
	if copy.ID == local.ID || copy.ThreadID == active.ThreadID || copy.Source != sourceDetached ||
		copy.messages[0].RequestID != "" || copy.messages[0].Answer != "reply" || copy.size != local.Messages[0].memory() {
		t.Fatal("copied a local handle, receipt or source, or lost chat contents")
	}
	original, err := source.load()
	if err != nil || !reflect.DeepEqual(original.chatsFor(ref), []savedChat{local}) {
		t.Fatal("original local chat was modified", err)
	}
	copy.messages = append(copy.messages, Exchange{Question: "continued on account"})
	h.remember()
	version := h.space.history.version
	if chats, _ := h.localImportOptions(from, to); chats {
		t.Fatal("continuing the copy made the unchanged local snapshot eligible again")
	}
	if err := h.copyLocalHistory(from, to); err != errGone || version != h.space.history.version || len(h.space.chats) != 2 {
		t.Fatal("retry duplicated or overwrote the copied conversation", err)
	}
	original.Projects[0].Chats[0].Messages = append(original.Projects[0].Chats[0].Messages, Exchange{Question: "continued locally"})
	if _, err := source.update(original.version, &original.library); err != nil {
		t.Fatal(err)
	}
	if err := h.copyLocalHistory(from, to); err != nil {
		t.Fatal(err)
	}
	target := transferHistoryStore(t, h, to)
	saved, err := target.load()
	if err != nil || !saved.enabled || saved.version != h.space.history.version || len(saved.chatsFor(foreign)) != 1 {
		t.Fatal("committed account history and window state disagree", err)
	}
	chats := saved.chatsFor(ref)
	if len(chats) != 3 || len(h.space.chats) != 3 || chats[1].ThreadID == chats[2].ThreadID ||
		chats[1].Messages[1].Question != "continued on account" || chats[2].Messages[1].Question != "continued locally" {
		t.Fatal("a diverged chat replaced a previous conversation")
	}
}

func TestLocalTransferHistoryRefusesStaleAndFailedWindows(t *testing.T) {
	h := reviewHost(t)
	from, to := localIdentity{ID: randomID()}.owner(), fingerprint([]byte("account"))
	h.auth.installViewer(viewer{owner: to}, accountSignedIn, "", "")
	h.loadLibrary()
	ref := h.space.folder.reference()
	chat := savedChat{Messages: []Exchange{{Answer: "saved"}}}
	source := transferHistoryStore(t, h, from, savedProject{projectRef: ref, Chats: []savedChat{chat}})
	target := transferHistoryStore(t, h, to)
	unlock, err := fileLock(source.path+".lock", false)
	if err != nil {
		t.Fatal(err)
	}
	err = h.copyLocalHistory(from, to)
	unlock()
	if err != errBusy {
		t.Fatal("unexpected result while local history was locked", err)
	}
	h.space.history.failed = true
	if err := h.copyLocalHistory(from, to); err != errHistoryChanged {
		t.Fatal("failed account save was discarded", err)
	}
	h.space.history.failed = false
	newer, err := target.update(fingerprint(nil), &library{})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.copyLocalHistory(from, to); err != errHistoryChanged {
		t.Fatal("stale window could replace a newer library", err)
	}
	if after, err := target.load(); err != nil || after.version != newer || h.space.history.enabled || len(h.space.chats) != 1 {
		t.Fatal("failed import changed the account library or active window", err)
	}
	h.loadLibrary()
	if err := atomicFile(source.path, []byte("{")); err != nil {
		t.Fatal(err)
	}
	if err := h.copyLocalHistory(from, to); err != errStore {
		t.Fatal("accepted a corrupted local library", err)
	}
	if after, err := target.load(); err != nil || after.version != newer || len(h.space.chats) != 1 {
		t.Fatal("corrupt library affected the destination", err)
	}
}

func TestLocalTransferHistoryLimitIsAtomic(t *testing.T) {
	h := reviewHost(t)
	from, to := legacyLocalOwner, fingerprint([]byte("account"))
	h.auth.installViewer(viewer{owner: to}, accountSignedIn, "", "")
	h.loadLibrary()
	chat := savedChat{Messages: []Exchange{{Answer: "copy"}}}
	active := savedProject{projectRef: h.space.folder.reference(), Chats: []savedChat{chat}}
	oversized := savedProject{projectRef: projectRef{Root: t.TempDir(), Key: "other"}}
	for i := range maxChats + 1 {
		chat.Title = strconv.Itoa(i)
		oversized.Chats = append(oversized.Chats, chat)
	}
	transferHistoryStore(t, h, from, active, oversized)
	before := h.space.current
	if err := h.copyLocalHistory(from, to); err != errLimit {
		t.Fatal("accepted oversized second project", err)
	}
	target := transferHistoryStore(t, h, to)
	if after, err := target.load(); err != nil || after.enabled || h.space.history.enabled || h.space.current != before || len(h.space.chats) != 1 {
		t.Fatal("failed import enabled history or leaked a partial change", err)
	}
}

func TestLocalTransferRequiresDistinctOwners(t *testing.T) {
	h := reviewHost(t)
	id := fingerprint([]byte("account"))
	for _, pair := range [][2]string{{id, id}, {"", id}, {id, legacyLocalOwner}, {"../other", id}, {legacyLocalOwner, ""}} {
		if chats, tasks := h.localImportOptions(pair[0], pair[1]); chats || tasks {
			t.Fatal("offered transfer with invalid identities")
		}
		if h.copyLocalHistory(pair[0], pair[1]) != errAccount || h.moveLocalTasks(pair[0], pair[1]) != errAccount {
			t.Fatal("accepted a transfer with invalid identities")
		}
	}
}

func TestLocalTransferHistoryHintTracksBothLibraries(t *testing.T) {
	h := reviewHost(t)
	from, to := legacyLocalOwner, fingerprint([]byte("account"))
	h.auth.installViewer(viewer{owner: to}, accountSignedIn, "", "")
	h.loadLibrary()
	if chats, _ := h.localImportOptions(from, to); chats {
		t.Fatal("empty profile offered history")
	}
	chat := savedChat{Messages: []Exchange{{Question: "saved"}}}
	project := savedProject{projectRef: h.space.folder.reference(), Chats: []savedChat{chat}}
	source := transferHistoryStore(t, h, from, project)
	if chats, _ := h.localImportOptions(from, to); !chats {
		t.Fatal("new local manifest did not invalidate empty hint")
	}
	// A repeat check needs only the manifest. The import must still read
	// every shard and report damaged or missing data, even when hinted.
	shard, _ := source.shardPath(shardKeyForProject(project))
	hidden := shard + ".hidden"
	if err := os.Rename(shard, hidden); err != nil {
		t.Fatal(err)
	}
	if chats, _ := h.localImportOptions(from, to); !chats {
		t.Fatal("unchanged manifests triggered another shard scan")
	}
	if err := h.copyLocalHistory(from, to); err != errStore {
		t.Fatal("used hint instead of validating source", err)
	}
	if chats, _ := h.localImportOptions(from, fingerprint([]byte("other"))); chats {
		t.Fatal("hint crossed account boundaries")
	}
	if err := os.Rename(hidden, shard); err != nil {
		t.Fatal(err)
	}
	if err := h.copyLocalHistory(from, to); err != nil {
		t.Fatal(err)
	}
	if chats, _ := h.localImportOptions(from, to); chats {
		t.Fatal("offered an already imported snapshot")
	}
	target := transferHistoryStore(t, h, to)
	if _, err := target.update(h.space.history.version, nil); err != nil {
		t.Fatal(err)
	}
	h.loadLibrary()
	if chats, _ := h.localImportOptions(from, to); !chats {
		t.Fatal("destination change did not invalidate empty hint")
	}
	if err := os.Remove(source.path); err != nil {
		t.Fatal(err)
	}
	if err := h.copyLocalHistory(from, to); err != errGone {
		t.Fatal("missing source reported successful transfer", err)
	}
}
