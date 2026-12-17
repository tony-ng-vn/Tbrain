// Inputs are already scrubbed. Offsets count UTF-16 units, as in insertEpisode.
// Leave overlapping, missing, redacted or mismatched spans in their original form.
export function episodeGaps(raw, spans) {
  if (!spans.length) return null;
  const gaps = [];
  let cursor = 0;
  for (const { start_offset: start, end_offset: end, quote } of spans) {
    if (start < cursor || end <= start || end > raw.length || raw.slice(start, end) !== quote) return null;
    gaps.push(raw.slice(cursor, start));
    cursor = end;
  }
  gaps.push(raw.slice(cursor));
  return gaps;
}

// Run on a consistent snapshot after installing schema.sql. Keep the plan
// private: the gaps may contain source material outside the quoted spans.
export async function planEpisodeCompaction(client, schema) {
  if (!["public", "brain_dev"].includes(schema)) throw new Error("unknown schema");
  const plan = [];
  let after = null;
  for (;;) {
    const { rows } = await client.query(`
      select e.id, e.raw, array(
        select json_build_object('quote',v.quote,'start_offset',v.start_offset,'end_offset',v.end_offset)
        from ${schema}.evidence v where v.episode_id=e.id order by start_offset,end_offset
      ) as spans
      from ${schema}.episodes e
      where ($1::uuid is null or e.id>$1) and e.raw is not null
        and not exists (select from ${schema}.archive_records a where a.episode_id=e.id)
      order by e.id limit 32`, [after]);
    if (!rows.length) return plan;
    for (const { id, raw, spans } of rows) {
      const gaps = episodeGaps(raw, spans);
      if (gaps && Buffer.byteLength(JSON.stringify(gaps)) < Buffer.byteLength(raw)) plan.push({ id, gaps });
      after = id;
    }
  }
}

// Caller owns the transaction, post-checks and commit. Serialize against
// evidence changes before the guard compares each reconstruction byte for byte.
export async function applyEpisodeCompaction(client, schema, plan) {
  if (!["public", "brain_dev"].includes(schema)) throw new Error("unknown schema");
  await client.query(`lock table ${schema}.episodes, ${schema}.evidence in share row exclusive mode`);
  const { rowCount } = await client.query(`
    update ${schema}.episodes e set raw=null,raw_gaps=p.gaps
    from jsonb_to_recordset($1) as p(id uuid,gaps text[])
    where e.id=p.id and e.raw is not null`, [JSON.stringify(plan)]);
  if (rowCount !== plan.length) throw new Error("stale episode plan");
}
