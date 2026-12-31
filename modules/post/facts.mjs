export const recordSQL = `CREATE TABLE IF NOT EXISTS post_fact (
  task TEXT, zone TEXT, kind TEXT, actor TEXT, key TEXT, at INTEGER, result TEXT,
  PRIMARY KEY (task,kind,actor,key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS post_actor ON post_fact(actor,kind,at);`;

function extract(one) {
  const where = "t.era IS NULL AND t.spec IS NOT NULL" + (one ? " AND t.id=NEW.id" : "");
  return `INSERT OR IGNORE INTO post_fact
    SELECT t.id,t.zone,'verdict',v.value->>'by',
      coalesce(v.value->>'id',t.id||'/'||v.key),coalesce(v.value->>'at',t.changed),
      CASE WHEN v.value->>'passed'=0 THEN 'fail' ELSE coalesce(v.value->>'verdict',v.value->>'result') END
    FROM task t CROSS JOIN json_each(coalesce(t.spec->'verdicts',json_array(t.spec->'verdict'))) v
    WHERE ${where} AND v.type='object' AND v.value->>'by' IS NOT NULL;
    ${["used", "wrong"].map(k => `INSERT OR IGNORE INTO post_fact
      SELECT t.id,t.zone,'${k}',ltrim(r.value,'A'),t.id,t.changed,NULL FROM task t
        CROSS JOIN json_each(${k === "used" ? "t.spec->'used'" : "coalesce(t.spec->'misled',t.spec->'wrong')"}) r
      WHERE ${where} AND r.type IN ('integer','text');`).join("\n")}`;
}

export const records = {
  made: 1,
  triggers: `
    CREATE INDEX IF NOT EXISTS post_delivered ON task(owner,coalesce(finished,changed)) WHERE era IS NULL AND state='done';
    CREATE INDEX IF NOT EXISTS post_verdict ON verdict([by],at) WHERE era IS NULL;
    CREATE INDEX IF NOT EXISTS post_lessons ON artifact(session,at) WHERE era IS NULL AND kind='lesson';
    CREATE TRIGGER post_fact_new AFTER INSERT ON task WHEN NEW.spec IS NOT NULL BEGIN ${extract(true)} END;
    CREATE TRIGGER post_fact_change AFTER UPDATE OF spec,changed,zone,era ON task BEGIN
      DELETE FROM post_fact WHERE task=OLD.id;
      ${extract(true)}
    END;
    CREATE TRIGGER post_fact_drop AFTER DELETE ON task BEGIN DELETE FROM post_fact WHERE task=OLD.id; END;`,
  fill: extract(false)
};
