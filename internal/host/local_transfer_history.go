package host

import "slices"

// The host supplies both identities. Only the original local profile can have
// the legacy storage name. Account libraries are keyed by issuer/user digest.
func validLocalTransfer(from, to string) bool {
	return from != to && (from == legacyLocalOwner || validShardName.MatchString(from)) && validShardName.MatchString(to)
}

// Cache a hint, never chat contents. Each version is the digest of its
// manifest, which in turn covers every project shard.
type localHistoryHint struct {
	from, to, sourceVersion, accountVersion string
	available                               bool
}

func (h *Host) hasLocalHistory(from, to string) bool {
	store, err := h.runtime.historyStoreFor(from)
	if err != nil {
		return false
	}
	raw, err := loadPrivate(store.path, maxLibrary)
	if err != nil {
		return false
	}
	current := &h.space.history
	cached := h.localHistoryHint
	version := fingerprint(raw)
	if cached.from == from && cached.to == to && cached.sourceVersion == version && cached.accountVersion == current.version {
		return cached.available
	}
	hint := localHistoryHint{from: from, to: to, sourceVersion: version, accountVersion: current.version}
	err = store.visitProjects(raw, func(p savedProject) bool {
		prior := current.chatsFor(p.projectRef)
		if len(prior) == 0 {
			hint.available = slices.ContainsFunc(p.Chats, func(c savedChat) bool { return len(c.Messages) > 0 })
		} else {
			hint.available = len(newLocalChats(prior, p.Chats)) > 0
		}
		return !hint.available
	})
	if err != nil {
		return false
	}
	h.localHistoryHint = hint
	return hint.available
}

// Options are hints for the verified account. Both commands re-read their
// inputs under the appropriate locks after the user accepts the native prompt.
func (h *Host) localImportOptions(from, to string) (chats, tasks bool) {
	if !validLocalTransfer(from, to) {
		return false, false
	}
	chats = h.hasLocalHistory(from, to)
	if store, err := h.runtime.taskStore(); err == nil {
		if q, err := store.snapshot(); err == nil {
			tasks = !q.localTaskSelection(from).empty()
		}
	}
	return chats, tasks
}

// A local request receipt belongs to its owner. Imported chats get fresh
// window handles and no live link to a previously approved external program.
func importableChat(c savedChat) savedChat {
	c = c.restored(0)
	c.Messages = slices.Clone(c.Messages)
	for i := range c.Messages {
		c.Messages[i].RequestID = ""
	}
	return c
}

func newLocalChats(existing, local []savedChat) []savedChat {
	known := make(map[string]bool, len(existing)*2)
	for _, c := range existing {
		known["local-"+importableChat(c).digest()] = true
		known[c.ThreadID] = true
	}
	var extra []savedChat
	for _, c := range local {
		if len(c.Messages) == 0 {
			continue
		}
		item := importableChat(c)
		// The original snapshot stays identifiable even if the account
		// subsequently continues its copy. A changed local fork gets a new ID.
		item.ThreadID = "local-" + item.digest()
		if !known[item.ThreadID] {
			known[item.ThreadID] = true
			extra = append(extra, item)
		}
	}
	return extra
}

func checkImportedProject(chats []savedChat) error {
	if len(chats) > maxChats {
		return errLimit
	}
	total := 0
	for _, c := range chats {
		size := 0
		for _, m := range c.Messages {
			size += m.memory()
		}
		total += size
		if len(c.Messages) > maxTurns || size > chatBudget || total > historyBudget {
			return errLimit
		}
	}
	return nil
}

// Merge into a freshly loaded destination, never the active window. Save all
// projects together before exposing any new conversations to the workbench.
func (dst *library) importLocal(src library, active projectRef) (extra []savedChat, changed bool, err error) {
	byKey := make(map[string]int, len(dst.Projects))
	for i, p := range dst.Projects {
		if _, exists := byKey[p.Key]; exists || p.Key == "" || p.Root == "" {
			return nil, false, errStore
		}
		byKey[p.Key] = i
	}
	for _, p := range src.Projects {
		i, exists := byKey[p.Key]
		if p.Key == "" || p.Root == "" || (exists && (i < 0 || dst.Projects[i].projectRef != p.projectRef)) {
			return nil, false, errStore
		}
		byKey[p.Key] = -1 // A second source shard for this project is ambiguous.
		var prior []savedChat
		if exists {
			prior = dst.Projects[i].Chats
		}
		newChats := newLocalChats(prior, p.Chats)
		if len(newChats) == 0 {
			continue
		}
		p.Chats = append(prior, newChats...)
		if err := checkImportedProject(p.Chats); err != nil {
			return nil, false, err
		}
		if exists {
			dst.Projects[i] = p
		} else {
			dst.Projects = append(dst.Projects, p)
		}
		if p.projectRef == active {
			extra = newChats
		}
		changed = true
	}
	return extra, changed, nil
}

func (h *Host) copyLocalHistory(from, to string) error {
	if !validLocalTransfer(from, to) {
		return errAccount
	}
	current := &h.space.history
	if current.failed {
		return errHistoryChanged
	}
	source, err := h.runtime.historyStoreFor(from)
	if err != nil {
		return err
	}
	unlock, err := fileLock(source.path+".lock", false)
	if err != nil {
		return err
	}
	defer unlock()
	src, err := source.load()
	if err != nil {
		return err
	}
	if !src.enabled {
		return errGone
	}
	target, err := h.runtime.historyStoreFor(to)
	if err != nil {
		return err
	}
	dst, err := target.load()
	if err != nil {
		return err
	}
	if current.version != "" && current.version != dst.version {
		return errHistoryChanged
	}
	extra, changed, err := dst.importLocal(src.library, h.space.folder.reference())
	if err != nil {
		return err
	}
	if !changed {
		return errGone
	}
	if len(extra)+len(h.space.chats) > maxChats+1 {
		return errLimit
	}
	dst.version, err = target.update(dst.version, &dst.library)
	if err != nil {
		return err
	}
	dst.enabled = true
	*current = dst
	h.space.restoreChats(extra)
	h.localHistoryHint = localHistoryHint{from: from, to: to, sourceVersion: src.version, accountVersion: dst.version}
	return nil
}
