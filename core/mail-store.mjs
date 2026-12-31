const openMail = "state IS 'open' AND answered IS NULL";
export const pendingMail = "INDEXED BY mail_state WHERE state IN ('held','planned','open') AND era IS NULL";

export const times = `(SELECT r.message,r.reader,r.via,r.sent,r.instead,
    coalesce((SELECT min(handed) FROM seen s WHERE s.message=r.message AND s.reader=r.reader), r.handed) handed,
    coalesce((SELECT min(read) FROM seen s WHERE s.message=r.message AND s.reader=r.reader), r.read) read
    FROM receipt r)`;

const queue = `SELECT r.reader, r.message,
  CASE WHEN r.reader != '@lead' AND m.wakes IN ('true', '1', '"working"') AND r.handed IS NULL AND NOT EXISTS
    (SELECT 1 FROM json_each(m.plan, '$.alerted') WHERE value=r.reader) AND NOT EXISTS
    (SELECT 1 FROM seen s WHERE s.message=r.message AND s.reader=r.reader AND s.handed IS NOT NULL)
    THEN coalesce(r.sent,m.at) + 600000 END AS [by]
  FROM receipt r JOIN message m ON m.id=r.message
  WHERE m.era IS NULL AND coalesce(m.state,'done') IN ('open','done') AND r.read IS NULL
    AND NOT EXISTS (SELECT 1 FROM seen s WHERE s.message=r.message AND s.reader=r.reader AND s.read IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM receipt n WHERE n.message=r.message AND n.instead=r.reader)
    AND NOT EXISTS (SELECT 1 FROM message c WHERE c.replaces=m.id AND
      (c.state IN ('open','done') OR EXISTS (SELECT 1 FROM receipt cr WHERE cr.message=c.id)))`;

const refresh = key => `
  DELETE FROM unread WHERE message=${key};
  INSERT INTO unread ${queue} AND r.message=${key};`;

export const sql = `CREATE TABLE IF NOT EXISTS message (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, sender TEXT NOT NULL, "to" TEXT NOT NULL, zone TEXT, kind TEXT NOT NULL,
    urgent INTEGER, re INTEGER, thread INTEGER, task TEXT, text TEXT, answered INTEGER, held INTEGER, machine TEXT NOT NULL DEFAULT 'here', era TEXT,
    hub TEXT NOT NULL DEFAULT 'here', v INTEGER, [end] TEXT, data TEXT, files TEXT, wakes TEXT, due INTEGER, plan TEXT, state TEXT, round INTEGER,
    closed INTEGER, result TEXT, replaces INTEGER, returned TEXT, flag TEXT, origin INTEGER, trace TEXT, ruleset INTEGER, wake INTEGER
  );
  CREATE INDEX IF NOT EXISTS message_at ON message(at);
  CREATE INDEX IF NOT EXISTS message_era ON message(era, id);
  CREATE INDEX IF NOT EXISTS message_slices ON message(era, machine, zone, kind, answered, at);
  CREATE INDEX IF NOT EXISTS message_thread ON message(thread);
  CREATE INDEX IF NOT EXISTS message_sender ON message(sender, id);
  CREATE INDEX IF NOT EXISTS message_zone ON message(zone, id);
  CREATE INDEX IF NOT EXISTS message_task ON message(task) WHERE task IS NOT NULL;
  CREATE INDEX IF NOT EXISTS mail_state ON message(state) WHERE state IN ('held','planned','open');
  CREATE INDEX IF NOT EXISTS mail_re ON message(re);
  CREATE INDEX IF NOT EXISTS mail_replaces ON message(replaces) WHERE replaces IS NOT NULL;
  CREATE INDEX IF NOT EXISTS message_has_files ON message(id) WHERE files IS NOT NULL;
  CREATE INDEX IF NOT EXISTS message_open ON message(id) WHERE ${openMail};
  CREATE INDEX IF NOT EXISTS message_pending_questions ON message(at, zone) WHERE era IS NULL AND ${openMail};
  CREATE TABLE IF NOT EXISTS receipt (
    message INTEGER NOT NULL, reader TEXT NOT NULL, handed INTEGER, read INTEGER, era TEXT, via TEXT, sent INTEGER, instead TEXT, hub TEXT NOT NULL DEFAULT 'here', PRIMARY KEY (reader, message)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS receipt_delivery ON receipt(message, reader, sent, handed, read);
  CREATE INDEX IF NOT EXISTS receipt_waits ON receipt(reader, message) WHERE handed IS NULL AND read IS NULL;
  CREATE INDEX IF NOT EXISTS receipt_sent ON receipt(sent) WHERE sent IS NOT NULL;
  CREATE INDEX IF NOT EXISTS receipt_instead ON receipt(message, instead) WHERE instead IS NOT NULL;
  CREATE TABLE IF NOT EXISTS seen (
    message INTEGER NOT NULL, reader TEXT NOT NULL, [end] TEXT NOT NULL, hub TEXT NOT NULL, handed INTEGER, read INTEGER,
    PRIMARY KEY (message,reader,[end],hub)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS unread (
    reader TEXT NOT NULL, message INTEGER NOT NULL, [by] INTEGER, PRIMARY KEY (reader,message)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS unread_mail ON unread(message);
  CREATE TABLE IF NOT EXISTS message_file (
    entry INTEGER NOT NULL, message INTEGER NOT NULL, PRIMARY KEY (entry, message)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS message_file_msg ON message_file(message);`;

const triggers = `CREATE TRIGGER IF NOT EXISTS mail_received AFTER INSERT ON receipt BEGIN
    DELETE FROM unread WHERE message=NEW.message AND reader=NEW.instead;
    INSERT OR IGNORE INTO unread ${queue} AND r.message=NEW.message AND r.reader=NEW.reader;
  END;
  CREATE TRIGGER IF NOT EXISTS mail_new AFTER INSERT ON message BEGIN
    ${refresh("NEW.id")}
    ${refresh("NEW.replaces")}
  END;
  CREATE TRIGGER IF NOT EXISTS mail_changed AFTER UPDATE OF state,era,wakes ON message BEGIN
    ${refresh("NEW.id")}
    ${refresh("NEW.replaces")}
  END;
  CREATE TRIGGER IF NOT EXISTS mail_removed AFTER DELETE ON message BEGIN
    DELETE FROM unread WHERE message=OLD.id;
  END;
  ${["INSERT", "UPDATE"].map(verb => `CREATE TRIGGER IF NOT EXISTS mail_seen_${verb} AFTER ${verb} ON seen BEGIN
    DELETE FROM unread WHERE message=NEW.message AND reader=NEW.reader AND NEW.read IS NOT NULL;
    UPDATE unread SET [by]=NULL WHERE message=NEW.message AND reader=NEW.reader AND NEW.handed IS NOT NULL;
  END;`).join("\n")}`;

const fileLinksSql = `SELECT CAST(substr(j.value, 2, instr(j.value, '@') - 2) AS INTEGER), m.id
  FROM message m, json_each(m.files) j
  WHERE m.files IS NOT NULL AND json_valid(m.files) AND j.value GLOB 'A[0-9]*@*'`;

const fileTriggers = `CREATE TRIGGER IF NOT EXISTS mail_file_new AFTER INSERT ON message
    WHEN NEW.files IS NOT NULL AND json_valid(NEW.files) BEGIN
    INSERT OR IGNORE INTO message_file(entry, message)
      SELECT CAST(substr(j.value, 2, instr(j.value, '@') - 2) AS INTEGER), NEW.id
      FROM json_each(NEW.files) j WHERE j.value GLOB 'A[0-9]*@*';
  END;
  CREATE TRIGGER IF NOT EXISTS mail_file_changed AFTER UPDATE OF files ON message
    WHEN OLD.files IS NOT NEW.files BEGIN
    DELETE FROM message_file WHERE message=OLD.id;
    INSERT OR IGNORE INTO message_file(entry, message)
      SELECT CAST(substr(j.value, 2, instr(j.value, '@') - 2) AS INTEGER), NEW.id
      FROM json_each(NEW.files) j WHERE NEW.files IS NOT NULL AND json_valid(NEW.files) AND j.value GLOB 'A[0-9]*@*';
  END;
  CREATE TRIGGER IF NOT EXISTS mail_file_removed AFTER DELETE ON message BEGIN
    DELETE FROM message_file WHERE message=OLD.id;
  END;`;

export const derived = {
  unread: { made: 2, triggers, fill: "INSERT INTO unread " + queue },
  message_file: { made: 1, triggers: fileTriggers, fill: "INSERT OR IGNORE INTO message_file(entry, message) " + fileLinksSql }
};

// Correlate by id: materializing the visible mail set for every receipt makes inbox time grow with history.
const visibleMail = table => `EXISTS (SELECT 1 FROM message WHERE id=${table}.message)`;

export const tables = {
  message: {
    json: ["to", "data", "files", "wakes", "plan", "result", "returned"], writer: "here",
    sees: `((zone IS NULL AND NOT EXISTS (SELECT 1 FROM me WHERE name='guest')) OR zone IN (SELECT zone FROM reach)) AND NOT EXISTS (
      SELECT 1 FROM main.guard_withheld w WHERE w.thing='message:'||message.id
        AND w.ruleset=coalesce((SELECT ruleset FROM main.rule_use ORDER BY n DESC LIMIT 1),1)
    ) AND CASE WHEN state IS 'held' OR ((state IS 'dropped' OR EXISTS (
        SELECT 1 FROM main.message c WHERE c.replaces=message.id AND c.state IN ('open','done'))) AND NOT EXISTS (
        SELECT 1 FROM main.seen s WHERE s.message=message.id AND s.read IS NOT NULL AND s.reader IN (SELECT name FROM me)))
      THEN sender IN (SELECT name FROM me) OR zone IN (SELECT zone FROM reach WHERE level>=4)
        OR (zone IS NULL AND EXISTS (SELECT 1 FROM meta WHERE admin_all=1))
      ELSE zone IN (SELECT zone FROM reach) OR sender IN (SELECT name FROM me)
        OR EXISTS (SELECT 1 FROM main.receipt r WHERE r.message=message.id AND r.reader IN (SELECT name FROM me)) END`,
    hides: { end: "sender IN (SELECT name FROM me)" }
  },
  receipt: { key: "message", writer: "here", sees: visibleMail("receipt") },
  seen: { key: "message", writer: "end", sees: visibleMail("seen"),
    hides: { end: "reader IN (SELECT name FROM me) OR reader IN (SELECT name FROM session)" } },
  unread: { key: "message", ref: row => "message/" + row.message,
    sees: "reader IN (SELECT name FROM me) AND " + visibleMail("unread") },
  message_file: { key: "message", sees: visibleMail("message_file") }
};
