import type { PoolClient } from "pg";
import type { ConnectionInput } from "./validation";

// The caller owns the node transaction. Assign ids before insertion to
// preserve input order even for repeated targets and identical reasons.
export async function insertConnections(
  client: Pick<PoolClient, "query">,
  source: string,
  connections: ConnectionInput[],
) {
  if (!connections.length) return [];
  if (connections.length === 1) {
    const [{ targetId, why }] = connections;
    const { rows } = await client.query(
      "insert into edges (source, target, why) values ($1, $2, $3) returning id, source, target, why, created_at",
      [source, targetId, why],
    );
    return rows;
  }
  const { rows } = await client.query(
    `with requested as materialized (
       select gen_random_uuid() as id, target, why, position
       from unnest($2::uuid[], $3::text[]) with ordinality as r(target, why, position)
     ), saved as (
       insert into edges (id, source, target, why)
       select id, $1, target, why from requested
       returning id, source, target, why, created_at
     )
     select saved.* from saved join requested using (id) order by requested.position`,
    [source, connections.map(c => c.targetId), connections.map(c => c.why)],
  );
  return rows;
}
