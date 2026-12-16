package sqlite

import (
	"context"
	"database/sql"
	"errors"

	"kipivo.local/kipivo/internal/apperr"
	"kipivo.local/kipivo/internal/storage"
)

func (r *botRepo) Partners(ctx context.Context, bot string) ([]storage.BotPartner, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT b.id,b.name,b.specialty,b.default_model_ref,b.revision,p.activation
 FROM bot_partners p JOIN bots b ON b.id=CASE WHEN p.first_id=? THEN p.second_id ELSE p.first_id END
 WHERE p.first_id=? OR p.second_id=? ORDER BY b.name,b.id`, bot, bot, bot)
	if err != nil {
		return nil, wrapStorageErr("bot.partners", err)
	}
	defer rows.Close()
	var result []storage.BotPartner
	for rows.Next() {
		var p storage.BotPartner
		if err := rows.Scan(&p.ID, &p.Name, &p.Specialty, &p.DefaultModelRef, &p.Revision, &p.Activation); err != nil {
			return nil, err
		}
		result = append(result, p)
	}
	return result, rows.Err()
}

func (r *botRepo) SetPartnership(ctx context.Context, a, b string, enabled bool) error {
	if a == "" || b == "" || a == b {
		return apperr.New(apperr.CodeToolDenied, "bot.invalid_partner")
	}
	if b < a {
		a, b = b, a
	}
	if !enabled {
		_, err := r.q.ExecContext(ctx, "DELETE FROM bot_partners WHERE first_id=? AND second_id=?", a, b)
		return err
	}
	// Both ends share a single pairing. Re-enabling never revives an old proposal.
	_, err := r.q.ExecContext(ctx, `INSERT INTO bot_partners(first_id,second_id,activation)
 VALUES(?,?,lower(hex(randomblob(16)))) ON CONFLICT(first_id,second_id) DO NOTHING`, a, b)
	if err != nil {
		return wrapStorageErr("bot.invalid_partner", err)
	}
	return nil
}

func (r *botRepo) LinkDelegation(ctx context.Context, parent, call, child string) error {
	_, err := r.q.ExecContext(ctx, "INSERT INTO bot_delegations(parent_run_id,call_id,child_run_id) VALUES(?,?,?)", parent, call, child)
	if err != nil {
		return wrapStorageErr("bot.delegation_conflict", err)
	}
	return nil
}

func (r *botRepo) Delegation(ctx context.Context, parent, call string) (storage.Delegation, error) {
	var d storage.Delegation
	err := r.q.QueryRowContext(ctx, `SELECT r.conversation_id,r.id,r.status FROM bot_delegations d JOIN runs r ON r.id=d.child_run_id
 WHERE d.parent_run_id=? AND d.call_id=?`, parent, call).Scan(&d.ConversationID, &d.RunID, &d.Status)
	if errors.Is(err, sql.ErrNoRows) {
		return storage.Delegation{}, nil
	}
	return d, err
}

// An existing conversation can receive tasks from several parents. Resolve
// each link by the precise input message instead of choosing a parent by chance.
func (r *botRepo) DelegationOrigins(ctx context.Context, conversation string) (map[string]string, error) {
	rows, err := r.q.QueryContext(ctx, `SELECT c.input_message_id,p.conversation_id FROM runs c
 JOIN bot_delegations d ON d.child_run_id=c.id
 JOIN runs p ON p.id=d.parent_run_id WHERE c.conversation_id=?`, conversation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	origins := make(map[string]string)
	for rows.Next() {
		var msg, parent string
		if err := rows.Scan(&msg, &parent); err != nil {
			return nil, err
		}
		origins[msg] = parent
	}
	return origins, rows.Err()
}
