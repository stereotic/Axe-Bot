"""Reconcile a copied profile only after independent ownership verification."""
import argparse
import sqlite3
from pathlib import Path


def check(ok, label):
    if not ok:
        raise ValueError('STOP: ' + label)


def recover(db, owner, recipient, apply=False):
    check(owner != recipient, 'identical IDs')
    with db:
        db.execute('BEGIN IMMEDIATE' if apply else 'BEGIN')
        def one(sql, *args):
            return db.execute(sql, args).fetchone()

        def totals(uid):
            return one('SELECT count(*),coalesce(sum(amount),0) FROM profits WHERE user_id=?', uid)

        profile = 'SELECT name,balance,total_earned,profit_count FROM users WHERE user_id=?'
        original = one(profile, owner)
        copy = one(profile, recipient)
        check(original and original[1:] == (1111500, 1482000, 32), 'owner changed')
        check(copy == (original[0], 0, 1482000, 32), 'copy changed')
        check(totals(owner) == (0, 0) and totals(recipient) == (32, 1482000), 'history changed')
        check(one('SELECT user_id,amount,status,completed_at FROM withdrawals WHERE id=257')
              == (recipient, 1111500, 'pending', None), 'withdrawal changed')
        check(not one("SELECT 1 FROM withdrawals WHERE user_id IN (?,?) AND id<>257 AND status='pending'",
                      owner, recipient), 'other pending withdrawals')
        if not apply:
            print('Checks OK. No changes.')
            return
        check(db.execute("UPDATE withdrawals SET status='void_transfer' WHERE id=257 AND status='pending'").rowcount == 1, 'void')
        check(db.execute('UPDATE profits SET user_id=? WHERE user_id=?', (owner, recipient)).rowcount == 32, 'move')
        db.execute("""UPDATE users SET name='#Worker' || COALESCE(worker_number,user_id),
            status='NEW',total_earned=0,profit_count=0,battlepass_xp=0,battlepass_earned=0,
            profile_hidden=1,curator=NULL,percent=NULL,payout_method='cryptobot',
            trc20_address=NULL,bep20_address=NULL WHERE user_id=?""", (recipient,))
        check(one(profile, owner) == original and totals(owner) == (32, 1482000), 'owner verification')
        check(totals(recipient) == (0, 0) and one(profile, recipient)[1:] == (0, 0, 0), 'copy verification')
        check(one('SELECT status FROM withdrawals WHERE id=257') == ('void_transfer',), 'status')
    print('Recovery OK: 32 rows, owner balance unchanged, #257 void_transfer')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('owner', type=int)
    parser.add_argument('recipient', type=int)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    check(any(f.stat().st_size for f in root.glob('database-incident-*.db')), 'missing backup')
    conn = sqlite3.connect((root / 'database.db').as_uri() + '?mode=rw', uri=True)
    try:
        recover(conn, args.owner, args.recipient, args.apply)
    finally:
        conn.close()
