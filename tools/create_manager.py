"""
Make the first Director Portal account (a manager), or recover access if every manager is locked out.

    python3 tools/create_manager.py <username> "<First Last>" > first-manager.sql
    npx wrangler d1 execute DB --remote --file first-manager.sql

Prints the SQL to stdout and the temporary password to stderr. The person must choose their own
password the first time they sign in. After that, add everyone else from People & access in the portal.
Matches the Worker's hashing: PBKDF2-SHA256, 100,000 iterations, 16-byte salt, 32-byte key, base64url.
"""
import base64
import hashlib
import secrets
import sys

WORDS = "strike spare pin lane alley gussie hook pocket tenpin split frame gutter turkey double approach arrow".split()


def b64url(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def sql_text(s):
    return "'" + s.replace("'", "''") + "'"


def main(username, name, password=None):
    username = username.strip().lower()
    first, _, last = name.strip().partition(" ")
    password = password or "-".join(secrets.choice(WORDS) for _ in range(3)) + f"-{secrets.randbelow(900) + 100}"
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000, 32)
    print(
        "INSERT INTO portal_users (username, first_name, last_name, role, password_salt, password_hash, must_change_password) "
        f"VALUES ({sql_text(username)}, {sql_text(first)}, {sql_text(last)}, 'manager', {sql_text(b64url(salt))}, {sql_text(b64url(key))}, 1) "
        "ON CONFLICT(username) DO UPDATE SET role = 'manager', disabled = 0, password_salt = excluded.password_salt, "
        "password_hash = excluded.password_hash, must_change_password = 1;"
    )
    print(f"Username: {username}\nTemporary password: {password}", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(*sys.argv[1:4])
