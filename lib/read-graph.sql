-- One snapshot prevents a concurrent save from returning a link without its node.
-- Keep the browser's UTC millisecond dates, including for sessions in other zones.
select row_to_json(graph)::text as graph
from (
  select array(
    select row_to_json(n) from (
      select id, type, title, body, raw,
        to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
      from nodes order by nodes.created_at, id
    ) n
  ) as nodes, array(
    select row_to_json(e) from (
      select id, source, target, why,
        to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
      from edges order by edges.created_at, id
    ) e
  ) as edges
) graph
