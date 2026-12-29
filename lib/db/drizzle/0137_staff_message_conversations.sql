CREATE TABLE IF NOT EXISTS staff_messages (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  thread_user_id INTEGER NOT NULL REFERENCES users(id),
  sender_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS staff_messages_tenant_thread_created_idx
  ON staff_messages (tenant_id, thread_user_id, created_at);
CREATE INDEX IF NOT EXISTS staff_messages_tenant_sender_idx
  ON staff_messages (tenant_id, sender_id);

CREATE TABLE IF NOT EXISTS staff_message_reads (
  message_id INTEGER NOT NULL REFERENCES staff_messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS staff_message_reads_user_idx
  ON staff_message_reads (user_id);

ALTER TABLE staff_messages ADD COLUMN IF NOT EXISTS client_message_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS staff_messages_tenant_sender_client_uidx
  ON staff_messages (tenant_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS staff_messages_tenant_thread_id_desc_idx
  ON staff_messages (tenant_id, thread_user_id, id DESC);

CREATE TABLE IF NOT EXISTS staff_message_conversations (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  audience_type TEXT NOT NULL,
  audience_id INTEGER,
  audience_key TEXT NOT NULL,
  title TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_type TEXT;
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_id INTEGER;
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS audience_key TEXT;
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS created_by INTEGER;
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE staff_message_conversations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS staff_message_conversations_tenant_audience_uidx
  ON staff_message_conversations (tenant_id, audience_key);
CREATE INDEX IF NOT EXISTS staff_message_conversations_tenant_updated_idx
  ON staff_message_conversations (tenant_id, updated_at);

ALTER TABLE staff_messages ADD COLUMN IF NOT EXISTS conversation_id INTEGER REFERENCES staff_message_conversations(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS staff_messages_tenant_conversation_id_desc_idx
  ON staff_messages (tenant_id, conversation_id, id DESC);
