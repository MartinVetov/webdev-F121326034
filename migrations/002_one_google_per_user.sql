-- One account per provider for each user: the database backs up the rule in the service.
ALTER TABLE identities ADD CONSTRAINT identities_one_per_provider UNIQUE (user_id, provider);
