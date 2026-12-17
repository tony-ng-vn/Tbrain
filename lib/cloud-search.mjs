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
