-- At most one owner: a second row with role 'owner' is refused by the database.
CREATE UNIQUE INDEX users_one_owner ON users(role) WHERE role = 'owner';
