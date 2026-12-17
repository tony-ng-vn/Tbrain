// Hosted search never loads an inference runtime or sends a query to a third party.
export async function searchStories(db, message) {
  const words = message.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const query = words.filter(word => word.length <= 64).slice(0,24).join(" OR ");
  const { rows } = await db.query(`with terms as (select websearch_to_tsquery('english',$1) q)
    select left(title,120) title,left(body,400) excerpt from nodes,terms
    where fts @@ q order by ts_rank(fts,q) desc, created_at desc, id limit 4`,[query]);
  const reply = rows.length ? "Matching stories\n\n" + rows.map(r=>r.title+"\n"+r.excerpt).join("\n\n")
    : "No saved stories matched those words. You can keep this message as a new note.";
  return {reply, drafts:[], sessionId:null};
}

export async function relatedEvidence(db, id) {
  const { rows } = await db.query(`select n.id, n.distance from
    (select embedding from evidence where id=$1 and embedding is not null
      and sender_deleted_at is null and redaction_reason is null) anchor
    left join lateral (
      select id, embedding <=> anchor.embedding as distance from evidence
      where embedding is not null and id<>$1 and sender_deleted_at is null and redaction_reason is null
      order by embedding <=> anchor.embedding limit 5
    ) n on true`,[id]);
  return {state:rows.length ? "retrieved" : "unindexed", exhaustive:false, trust:"unratified_evidence",
    hits:rows.filter(r=>r.id).map(r=>({id:r.id, similarity:1-r.distance, read:{tool:"read_evidence",arguments:{id:r.id}}}))};
}
