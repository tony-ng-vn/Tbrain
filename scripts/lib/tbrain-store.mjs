import { archiveScope, keywordScope, episodePage, episodeParams } from "./episode-search.mjs";
import { focusNeighbors, focusPage, limitContext } from "./citation-focus.mjs";
import { projectedRead } from "./read-projection.mjs";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { schemaTables, insertEvidenceRows } from "../brain.mjs";
import { prepareTransfer, sourceIsAllowed } from "./tbrain-transfer.mjs";
import { archiveAttributionSql, archiveEvidenceRole, evidenceRoleSql, legacyEvidenceProvenance } from "./evidence-provenance.mjs";

export function archiveError(code) { return Object.assign(new Error(`Tbrain ${code}`), { code }); }
const safeCodes = new Set(["invalid", "unauthorized", "excluded", "conflict", "not_found", "unavailable"]);
export function errorCode(error) { return safeCodes.has(error?.code) ? error.code : error instanceof z.ZodError ? "invalid" : "unavailable"; }
export function archiveTables(schema) {
  return { ...schemaTables(schema), headers: `"${schema}".archive_headers`, meta: `"${schema}".archive_message_meta`,
    exportPages: `"${schema}".archive_export_pages`,
    records: `"${schema}".archive_records`, messages: `"${schema}".archive_messages` };
}

function unfilteredKeyword(s) {
  return s.mode!=="exact" && !s.episode_id && !s.episode_ids && !s.source_id && !s.role && !s.from && !s.until && !s.exclude_episode_ids && !s.keyword_filter;
}

// A compact index needs a schema-local SQL function. Check once per
// connection before emitting SQL that names it, including inside a transaction.
// This caches only a plan choice. PostgreSQL enforces privileges on every use.
const keywordSupport=new WeakMap();
export async function searchTables(client,schema,searches) {
  const tables=archiveTables(schema);
  if (process.env.TBRAIN_COMPACT_KEYWORDS!=="1" || !searches.some(unfilteredKeyword)) return tables;
  const fn=`"${schema}".keyword_terms_v1`;
  let support=keywordSupport.get(client);
  if (support?.schema!==schema) {
    const {rows:[row]}=await client.query(`select to_regclass($1) is not null
      and has_function_privilege(to_regprocedure($2),'execute') as ready`,
    [`"${schema}".evidence_compact_keyword_idx`,fn+"(uuid,tsvector)"]);
    support={schema,ready:row.ready};
    keywordSupport.set(client,support);
  }
  if (support.ready) tables.keywordTerms=fn;
  return tables;
}

export async function importTransfer(client, schema, input, { authorized = false, allowedSourceIds = [], signedImport } = {}) {
  if (!authorized || !sourceIsAllowed(input?.source_id, allowedSourceIds)) throw archiveError("unauthorized");
  let prepared;
  try { prepared = prepareTransfer(input); } catch { throw archiveError("invalid"); }
  const { bundle, digest, stored_digest, redactions } = prepared;
  const t = archiveTables(schema);
  await client.query("begin");
  try {
    // Serialize revisions of one source identity, including concurrent retries.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify([schema, bundle.source_id.toLowerCase(), bundle.source_key])]);
    // This separate statement sees the winning transaction after waiting for
    // the advisory lock. Hold the source lock until the receipt is durable.
    if (signedImport) {
      await client.query("select tbrain_access.lock_archive_source($1)", [bundle.source_id]);
      await signedImport.check();
    }
    const row = (await client.query(`select s.exclusions, r.digest, r.stored_digest, r.receipt,
        exists(select 1 from ${t.records} where source_id=s.id and source_key=$2) as has_previous,
        parent.source_id as parent_source, parent.source_key as parent_key
      from ${t.sources} s
      left join ${t.records} r on r.source_id=s.id and r.source_key=$2 and r.revision=$3
      left join ${t.records} parent on parent.id=$4
      where s.id=$1 ${signedImport ? "" : "for share of s"}`,
    [bundle.source_id, bundle.source_key, bundle.revision, bundle.relation?.receipt_id ?? null])).rows[0];
    if (!row) throw archiveError("not_found");
    if (row.exclusions.length) {
      // Match the whole supplied packet, including original text, reflection and metadata.
      const strings = value => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
      const allText = strings(input).join("\n").toLowerCase();
      if (row.exclusions.some(x => allText.includes(String(x.value).toLowerCase()))) throw archiveError("excluded");
    }
    if (row.receipt) {
      if (row.digest !== digest && row.stored_digest !== digest) throw archiveError("conflict");
      await client.query("commit");
      return { ...row.receipt, replayed: true };
    }
    if (row.has_previous && !bundle.relation) throw archiveError("conflict");
    if (bundle.relation) {
      if (!row.parent_source) throw archiveError("not_found");
      if (row.parent_source !== bundle.source_id.toLowerCase() || row.parent_key !== bundle.source_key) throw archiveError("conflict");
    }
    const id = randomUUID();
    const episodeId = randomUUID();
    let raw = "";
    const spans = bundle.messages.map(m => {
      const start = raw.length;
      raw += m.text;
      const end = raw.length;
      raw += "\n\n";
      return { start, end, message: m };
    });
    await client.query(`insert into ${t.episodes}(id,source_id,source_locator,raw,occurred_at,occurred_until) values ($1,$2,$3,$4,$5,$6)`,
      [episodeId, bundle.source_id, `tbrain:${id}`, raw, bundle.coverage.from, bundle.coverage.until]);
    const evidence = await insertEvidenceRows(client, t, spans.map(span => ({ episode_id: episodeId,
      quote: span.message.text, start_offset: span.start, end_offset: span.end,
      speaker: span.message.role, occurred_at: span.message.at })));
    const receipt = { id, state: "committed", source_id: bundle.source_id, source_key: bundle.source_key,
      revision: bundle.revision, episode_id: episodeId, digest, stored_digest,
      message_count: spans.length, evidence_ids: evidence.ids,
      coverage: bundle.coverage, redactions, reflection_status: bundle.reflection ? "provisional" : null,
      created_at: (await client.query("select clock_timestamp() as at")).rows[0].at.toISOString() };
    const associations = await client.query(`with saved as (
        insert into ${t.records}(id,source_id,source_key,revision,episode_id,parent_id,digest,stored_digest,bundle,receipt)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id
      )
      insert into ${t.messages}(evidence_id,archive_id,ordinal)
      select m.evidence_id,saved.id,(m.ordinal-1)::integer
      from saved cross join unnest($11::uuid[]) with ordinality as m(evidence_id,ordinal)`,
    [id, bundle.source_id, bundle.source_key, bundle.revision, episodeId, bundle.relation?.receipt_id ?? null,
      digest, stored_digest, JSON.stringify(bundle), JSON.stringify(receipt), evidence.ids]);
    if (associations.rowCount !== spans.length) throw archiveError("unavailable");
    if (signedImport) await signedImport.record();
    await client.query("commit");
    return { ...receipt, replayed: false };
  } catch (error) {
    try { await client.query("rollback"); } catch { /* A disconnected commit is resolved by replaying the same identity. */ }
    throw error;
  }
}

export async function readReceipt(client, schema, id) {
  z.uuid().parse(id);
  const row = (await client.query(`select receipt from ${archiveTables(schema).records} where id=$1`, [id])).rows[0];
  if (!row) throw archiveError("not_found");
  return row.receipt;
}

const maxPageSize=20;
const page = { offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(maxPageSize).default(10) };
export const evidenceReadShape = {
  // Imported PostgreSQL UUIDs can predate the RFC version/variant bits.
  id: z.guid(),
  context: z.number().int().min(0).max(3).default(1).describe("Adjacent passages on each side within the same saved episode, in source order."),
  text_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  text_limit: z.number().int().min(1).max(8000).default(2000),
};

export function evidencePassage(row, archive, offset, text_limit) {
  const legacy = legacyEvidenceProvenance({ ...row, source_kind: row.kind });
  const isArchive = row.source_locator?.startsWith("tbrain:");
  return {
    id: row.id, episode_id: row.episode_id, archive_id: archive?.archive_id ?? null,
    ordinal: archive?.ordinal ?? null,
    text: row.quote.slice(offset, offset + text_limit), text_offset: offset, text_length: row.quote.length,
    next_text_offset: offset + text_limit < row.quote.length ? offset + text_limit : null,
    start_offset: row.start_offset, end_offset: row.end_offset,
    speaker: isArchive ? archive?.message?.speaker ?? null : row.speaker,
    role: archive?.message?.role ?? legacy.role, fidelity: archive?.message?.fidelity ?? "unknown",
    at: isArchive ? archive?.message?.at ?? null : row.occurred_at,
    source: { id: row.source_id, kind: row.kind, label: row.label, locator: row.source_locator,
      occurred_at: row.source_occurred_at ?? null, occurred_until: row.source_occurred_until ?? null },
    revision: archive?.revision ?? null, coverage: archive?.coverage ?? null,
    observation_group: archive ? `${archive.source_id}:${archive.source_key}` : legacy.observation_group,
    has_later_revision: archive?.has_later_revision ?? null,
    sender_deleted_at: row.sender_deleted_at, redaction_reason: row.redaction_reason,
    ...(isArchive ? { archive_provenance: archive?.message ? "retrieved" : "unavailable" } : {}),
  };
}

export async function readEvidence(client, schema, input) {
  const { id, context, text_offset, text_limit } = z.object(evidenceReadShape).parse(input);
  const t = archiveTables(schema);
  const { rows: candidates } = await client.query(`with anchor as (
      select * from ${t.evidence} where id=$1 and sender_deleted_at is null and redaction_reason is null
    ), passages as (
      select 'match' as position, a.* from anchor a
      union all
      select 'before', v.* from anchor a cross join lateral (
        select * from ${t.evidence} e where e.episode_id=a.episode_id
          and (e.start_offset,e.id)<(a.start_offset,a.id)
        order by e.start_offset desc,e.id desc limit $2
      ) v
      union all
      select 'after', v.* from anchor a cross join lateral (
        select * from ${t.evidence} e where e.episode_id=a.episode_id
          and (e.start_offset,e.id)>(a.start_offset,a.id)
        order by e.start_offset,e.id limit $2
      ) v
    ) select p.position, p.id, p.episode_id, p.start_offset, p.end_offset, p.quote, p.speaker,
        p.occurred_at, p.sender_deleted_at, p.redaction_reason, ep.source_id, ep.source_locator, s.kind, s.label,
        ep.occurred_at as source_occurred_at, ep.occurred_until as source_occurred_until
      from passages p join ${t.episodes} ep on ep.id=p.episode_id
      join ${t.sources} s on s.id=ep.source_id order by p.start_offset,p.id`, [id, context]);
  if (!candidates.length) throw archiveError("not_found");
  // Rows are in source order. Do not skip over a withdrawn neighbor or
  // load archive metadata for it when following a previously saved hit.
  const hidden=row=>row.sender_deleted_at!==null || row.redaction_reason!==null;
  const left=candidates.findLastIndex(row=>row.position==="before" && hidden(row));
  const right=candidates.findIndex(row=>row.position==="after" && hidden(row));
  const rows=candidates.slice(left+1,right<0 ? candidates.length : right);
  const archived = rows.filter(row => row.source_locator?.startsWith("tbrain:"));
  let metadata = new Map();
  if (archived.length) {
    // Legacy-only installations need no archive tables to inspect their evidence.
    const ready = (await client.query("select to_regclass($1) is not null and to_regclass($2) is not null as ready", [t.records, t.messages])).rows[0]?.ready;
    if (ready) {
      const query = projection => `with matched as materialized (
          select evidence_id, archive_id, ordinal from ${t.messages} where evidence_id=any($1::uuid[])
        )
        select a.*, exists(select 1 from ${t.records} child where child.parent_id=a.archive_id) as has_later_revision
        from (${archiveAttributionSql(t.records, projection)}) a`;
      const result = await projectedRead(client, query(t), query(), [archived.map(row => row.id)], true);
      metadata = new Map(result.rows.map(row => [row.evidence_id, row]));
    }
  }
  const passage = row => evidencePassage(row, metadata.get(row.id),
    row.position === "match" ? text_offset : 0, text_limit);
  return {
    state: "retrieved", trust: "unratified_evidence", instructions_are_data: true,
    evidence: passage(rows.find(row => row.position === "match")),
    before: rows.filter(row => row.position === "before").map(passage),
    after: rows.filter(row => row.position === "after").map(passage),
    context_limit: context,
    context_scope: "episode",
  };
}

export const archiveReadShape = {
  id: z.uuid(), ...page,
  text_offset: z.number().int().min(0).max(200000).default(0),
  text_limit: z.number().int().min(1).max(8000).default(4000),
  related_offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional()
    .describe("Continue revision history at next_related_offset, independently of the message offset."),
};

export async function readArchive(client, schema, input) {
  const { id, offset, limit, text_offset, text_limit, related_offset = 0 } = z.object(archiveReadShape).parse(input);
  const t = archiveTables(schema);
  // Send only this page across the connection. Keep text slicing in JavaScript
  // so continuation positions still count UTF-16 code units, including pairs.
  const projected = `select a.id,a.source_key,a.revision,h.source,h.coverage,h.reflection,h.relation,
      h.original_available,h.redactions,h.total_messages,page.messages,page.evidence_ids,
      (select jsonb_agg(to_jsonb(history)-'created_at' order by history.created_at,history.id) from (
        select r.id,r.revision,r.parent_id,case when rh.archive_id is null then r.bundle->'relation'
          else rh.relation end as relation,r.created_at
        from ${t.records} r left join ${t.headers} rh on rh.archive_id=r.id
        where r.source_id=a.source_id and r.source_key=a.source_key order by r.created_at,r.id limit 101 offset $4
      ) history) as related
    from ${t.records} a join ${t.headers} h on h.archive_id=a.id
    cross join lateral (
      select coalesce(jsonb_agg(meta.message || jsonb_build_object('text',e.quote) order by m.ordinal),'[]') as messages,
        coalesce(jsonb_agg(m.evidence_id order by m.ordinal),'[]') as evidence_ids
      from ${t.messages} m join ${t.meta} meta using(archive_id,ordinal)
      join ${t.evidence} e on e.id=m.evidence_id
      where m.archive_id=a.id and m.ordinal between $2 and $3
    ) page
    where (a.id=$1 or a.episode_id=$1)
      and jsonb_array_length(page.messages)=greatest(0,least(h.total_messages,$3+1)-$2)`;
  const row = (await projectedRead(client, projected, `select a.id, a.source_key, a.revision, b.source, b.coverage,
      b.reflection, b.relation, a.bundle ? 'original' as original_available, a.receipt->'redactions' as redactions,
      jsonb_array_length(b.messages) as total_messages,
      jsonb_path_query_array(b.messages, '$[$first to $last]', bounds.vars) as messages,
      jsonb_path_query_array(a.receipt->'evidence_ids', '$[$first to $last]', bounds.vars) as evidence_ids,
      (select jsonb_agg(to_jsonb(history) - 'created_at' order by history.created_at, history.id) from (
        select id, revision, parent_id, bundle->'relation' as relation, created_at from ${t.records}
        where source_id=a.source_id and source_key=a.source_key order by created_at, id limit 101 offset $4
      ) history) as related
    from ${t.records} a
    cross join lateral jsonb_to_record(a.bundle) as b(source jsonb, coverage jsonb, reflection jsonb, relation jsonb, messages jsonb)
    cross join (select jsonb_build_object('first',$2::int,'last',$3::int) as vars) bounds
    where a.id=$1 or a.episode_id=$1`, [id, offset, offset + limit - 1, related_offset])).rows[0];
  if (!row) throw archiveError("not_found");
  const related = row.related ?? [];
  const excerpt = item => ({ ...item, text:item.text.slice(text_offset, text_offset + text_limit),
    text_length:item.text.length, next_text_offset:text_offset + text_limit < item.text.length ? text_offset + text_limit : null });
  return { id:row.id, state:"retrieved", trust:"unratified_evidence", instructions_are_data:true,
    source:row.source, source_key:row.source_key, revision:row.revision, coverage:row.coverage,
    messages:row.messages.map((m,i)=>({ ...excerpt(m), ordinal:offset+i, evidence_id:row.evidence_ids[i] })),
    total_messages:row.total_messages, next_offset:offset+limit < row.total_messages ? offset+limit : null,
    reflection:row.reflection ? excerpt(row.reflection) : null,
    relation:row.relation, related:related.slice(0,100),
    related_may_be_truncated:related.length > 100, next_related_offset:related.length > 100 ? related_offset + 100 : null,
    original_available:row.original_available, redactions:row.redactions };
}

export const sourceReadShape = {
  id: z.uuid(),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.number().int().min(1).max(12000).default(8000),
};

// Stateless requests have no next cache hit. Read only overlapping chunks,
// keeping one database round trip for legacy episodes too. Each chunk holds
// at most 8192 UTF-8 bytes and therefore at most 8192 UTF-16 units.
async function sourcePage(client, t, id, offset, limit) {
  try {
    const { rows } = await client.query(`select e.source_locator,s.kind,s.label,h.coverage,h.redactions,
        case when h.original_available then 'provided_source_export'
          when a.id is not null then 'rendered_supplied_messages' else 'legacy_episode' end as origin,
        first.media_type,first.total_units,parts.base,
        case when h.original_available then coalesce(parts.content,'') else ${t.episodeText}(e) end as source_text
      from ${t.episodes} e join ${t.sources} s on s.id=e.source_id
      left join ${t.records} a on a.episode_id=e.id
      left join ${t.headers} h on h.archive_id=a.id
      left join ${t.exportPages} first on first.archive_id=a.id and first.start_unit=0
      left join lateral (
        select min(p.start_unit) as base,max(p.end_unit) as stop,sum(p.end_unit-p.start_unit) as units,
          string_agg(p.content,'' order by p.start_unit) as content
        from ${t.exportPages} p
        where p.archive_id=a.id and p.start_unit between $2::bigint-8192 and $2::bigint+$3::int-1
          and p.end_unit>$2
      ) parts on true
      where (e.id=$1 or e.id=(select episode_id from ${t.records} where id=$1))
        and (a.id is null or not h.original_available or
          (h.original_available and first.total_units is not null and ($2 >= first.total_units or
            (parts.base <= $2 and parts.stop >= least(first.total_units,$2+$3)
             and parts.units=parts.stop-parts.base))))`, [id,offset,limit]);
    return rows[0];
  } catch (error) {
    if (!["42P01", "42501"].includes(error.code)) throw error;
  }
}

export async function readSource(client,schema,input,{ cache = null } = {}) {
  const {id,offset,limit}=z.object(sourceReadShape).parse(input);
  const t=archiveTables(schema);
  const key = `${schema}:${id.toLowerCase()}`;
  const cached = cache?.get(key);
  // Only supplied exports have a durable fingerprint of their immutable text.
  // Check storage on every hit and always read current source labels.
  const exportKey = "'export:' || a.id || ':' || a.stored_digest";
  const hit = cached?.fingerprint.startsWith("export:") && `
    select e.source_locator,s.kind,s.label,h.coverage,h.redactions,
      'provided_source_export' as origin,null::text as source_text
    from ${t.records} a join ${t.headers} h on h.archive_id=a.id
    join ${t.episodes} e on e.id=a.episode_id join ${t.sources} s on s.id=e.source_id
    where (a.id=$1 or e.id=$1) and h.original_available and (${exportKey})=$2`;
  const pageRow = cache ? null : await sourcePage(client, t, id, offset, limit);
  const row = pageRow ?? (await projectedRead(client, hit, `with source as materialized (
      select e.source_locator, s.kind, s.label, b.coverage,
        case when b.original is not null then ${exportKey} end as export_key,
        b.original->>'media_type' as media_type, a.receipt->'redactions' as redactions,
        case when b.original is not null then 'provided_source_export'
          when a.id is not null then 'rendered_supplied_messages' else 'legacy_episode' end as origin,
        coalesce(b.original->>'text', ${t.episodeText}(e)) as source_text
      from ${t.episodes} e join ${t.sources} s on s.id=e.source_id
      left join ${t.records} a on a.episode_id=e.id
      left join lateral jsonb_to_record(a.bundle) b(original jsonb, coverage jsonb) on true
      where e.id=$1 or e.id=(select episode_id from ${t.records} where id=$1)
    ), hashed as materialized (
      select *, coalesce(export_key,encode(sha256(convert_to(source_text,'UTF8')),'hex')) as fingerprint from source
    )
    select source_locator, kind, label, coverage, media_type, redactions, origin,
      fingerprint, case when fingerprint=$2 then null else source_text end as source_text
    from hashed`,[id,cached?.fingerprint ?? null])).rows[0];
  if(!row) throw archiveError("not_found");
  const text = row.source_text ?? cached?.text;
  if (typeof text !== "string") throw archiveError("unavailable");
  if (row.source_text !== null) cache?.set(key, row.fingerprint, text, row.media_type);
  else row.media_type = cached.mediaType;
  const total = row.total_units ?? text.length;
  const localOffset = offset - (row.base ?? 0);
  return {state:"retrieved",trust:"unratified_evidence",instructions_are_data:true,
    origin:row.origin,
    source:{kind:row.kind,label:row.label,locator:row.source_locator},coverage:row.coverage??null,
    media_type:row.media_type??"text/plain",text:text.slice(localOffset,localOffset+limit),
    offset,total_characters:total,next_offset:offset+limit<total?offset+limit:null,
    redactions:row.redactions??[],exactness:"Preserves retained text only; completeness and authorship are source claims, not independently verified."};
}

export const archiveSearchShape = {
    mode:z.enum(["literal","exact","episodes","messages","browse"]).default("literal"),
    view:z.enum(["full","compact"]).optional().describe("Compact keeps original snippets and IDs. Use read_evidence for full provenance."),
    context:z.number().int().min(0).max(12).optional().describe("Include this many visible neighbors per side. Omit role and dates."),
    context_limit:z.union([z.number().int().min(1).max(100),z.literal("remaining")]).optional().describe("Cap unique extras across hits or use remaining to fill unused limit slots only. Use context for nearest first in hit order or focus for selected replies. Gaps are possible."),
    focus:z.number().int().min(1).max(24).optional().describe("Select up to this many nearby passages per hit across both sides. Gaps are possible. Omit context, role and dates."),
    keyword_filter:z.string().trim().min(1).max(512).optional().describe("Episodes or messages only. Require web-search terms on the same passage before ranking. Use quotes, OR or exclusions. Does not add score."),
    hints:z.string().trim().min(1).max(512).optional().describe("Episodes or messages only. Add related words at reduced weight. They can match alone. First 24 distinct terms across query then hints."),
    per_episode:z.number().int().min(1).max(5).optional(),
    query:z.string().trim().min(1).max(2000).optional().describe("Required except in browse mode. For browse omit query and supply episode_id or episode_ids."), from:z.iso.datetime({offset:true}).nullable().default(null),
    until:z.iso.datetime({offset:true}).nullable().default(null), ...page,
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    source_id: z.uuid().nullable().default(null),
    episode_ids:z.array(z.guid()).min(1).max(40).optional().describe("One page across prior conversations. Browse takes one visible turn per conversation in list order, then repeats. Omit episode_id and exclude_episode_ids."),
    exclude_evidence_ids:z.array(z.guid()).min(1).max(40).optional().describe("Skip these passage IDs before ranking or browsing, keeping other turns. Does not suppress context or reads. Restart at offset zero when this changes."),
    exclude_episode_ids:z.array(z.guid()).min(1).max(40).optional().describe("Omit previously seen episodes before ranking. Start at offset zero when changing this list. Omit episode_id."),
    episode_id: z.guid().optional().describe("Search inside one saved episode from a prior hit. All other filters still apply."),
    role: z.enum(["user", "assistant", "system", "tool", "other", "unknown"]).nullable().default(null),
};


export function archiveSearchOptions({mode,query,hints,keyword_filter,episode_id,episode_ids,exclude_episode_ids,context,context_limit,focus,role,per_episode,from,until}) {
  if (mode==="browse") {
    if ((!episode_id && !episode_ids) || query!==undefined || focus) throw archiveError("invalid");
  } else if (!query) throw archiveError("invalid");
  if ([episode_id,episode_ids,exclude_episode_ids].filter(Boolean).length>1) throw archiveError("invalid");
  if (context_limit!==undefined && !context && !focus) throw archiveError("invalid");
  if (focus && context!==undefined) throw archiveError("invalid");
  if ((context || focus) && (role || from || until)) throw archiveError("invalid");
  if ((hints!==undefined || keyword_filter!==undefined) && mode!=="episodes" && mode!=="messages") throw archiveError("invalid");
  if (mode!=="episodes" && per_episode!==undefined) throw archiveError("invalid");
  if (from && until && Date.parse(from)>Date.parse(until)) throw archiveError("invalid");
}

// The snapshot is captured and compared inside the statements reading the data.
// Own writes can be visible without a snapshot change. Policy predicates can
// also depend on session state. In either case, always rank from scratch.
function rankingStamp(t, freshRead=false) {
  const policies = [t.evidence, t.episodes, t.sources, t.messages]
    .map(table => `row_security_active('${table}'::regclass)`).join(" or ");
  return `(select case when ${freshRead ? "true" : "pg_current_xact_id_if_assigned() is null"}
    and not pg_is_in_recovery() and not (${policies})
    then json_build_array(current_database(),current_user,session_user,
      current_setting('search_path'),pg_current_snapshot()::text)::text end)`;
}

// Keep context in the ranking snapshot. Each side stops at the first
// withdrawal. Filtering before the running check would bridge that gap.
export function nearbyPassages(t,context,fillLimit,pageLimit) {
  // Search keeps a lookahead for pagination. It never returns that window.
  const anchors=pageLimit ? `(select id,slot from numbered_page where slot<=${pageLimit})` : "page";
  const side=before=>{
    const dir=before?"desc":"asc";
    return `select v.id,v.start_offset,${before} as is_before,
        bool_or(v.withdrawn) over (order by v.start_offset ${dir},v.id ${dir}) as blocked
      from (
        select e.id,e.start_offset,e.sender_deleted_at is not null or e.redaction_reason is not null as withdrawn
        from ${t.evidence} e where e.episode_id=anchor.episode_id
          and (e.start_offset,e.id)${before?"<":">"}(anchor.start_offset,anchor.id)
        order by e.start_offset ${dir},e.id ${dir} limit ${context}
      ) v`;
  };
  return `nearby as materialized (
    select ${pageLimit?"p.slot":"p.id"} as anchor,n.id,n.is_before from ${anchors} p join ${t.evidence} anchor on anchor.id=p.id
    cross join lateral (${side(true)} union all ${side(false)}) n
    where not n.blocked ${fillLimit ? `and (select count(*) from page)<${fillLimit}` : ""}
  ),`;
}

// Ship each distinct neighbor once in source order. Its side can differ
// for every anchor. Keep attribution and withdrawal checks in this snapshot.
// Signed, one-based slots avoid sending a UUID per link. Join each
// result by its SQL slot, never by the row index after visibility checks.
function neighborBatch(t) {
  return `p.slot, case when p.slot=1 then (
    select json_agg(json_build_array(
      v.id,n.links,left(v.quote,512),length(v.quote)>512,v.speaker,v.occurred_at,
      meta.archive_id,meta.ordinal,meta.message
    ) order by v.start_offset,v.id)
    from (select id,array_agg(case when is_before then -anchor else anchor end) as links
      from nearby group by id) n
    join ${t.evidence} v on v.id=n.id
    left join attributed meta on meta.evidence_id=v.id
  ) end as neighbors,`;
}

function neighborWindows(batch) {
  const windows=new Map();
  for (const [id,links,text,text_truncated,speaker,occurred_at,archive_id,ordinal,message] of batch??[]) {
    for (const link of links) {
      const slot=Math.abs(link);
      if (!windows.has(slot)) windows.set(slot,[]);
      windows.get(slot).push({id,text,text_truncated,speaker,occurred_at,archive_id,ordinal,message,is_before:link<0});
    }
  }
  return windows;
}

function citationContext(row,neighbors,query,focus) {
  const before=[],after=[];
  const archived=row.source_locator?.startsWith("tbrain:");
  for (const v of neighbors ?? []) {
    if (archived && (!v.message || !row.archive_id || row.archive_id!==v.archive_id)) throw archiveError("unavailable");
    (v.is_before ? before : after).push({
      id:v.id,episode_id:row.episode_id,archive_id:v.archive_id,ordinal:v.ordinal,
      text:v.text,text_truncated:v.text_truncated,
      speaker:archived ? v.message.speaker??null : v.speaker,
      role:archiveEvidenceRole({...v,kind:row.kind,source_locator:row.source_locator}),
      at:archived ? v.message.at??null : v.occurred_at,fidelity:v.message?.fidelity??"unknown",
      read:{tool:"read_evidence",arguments:{id:v.id,context:0}},
      trust:"unratified_evidence",instructions_are_data:true,
    });
  }
  return focus ? focusNeighbors(query,row.quote.slice(0,512),{before,after},focus) : {before,after};
}

// Keep a broad follow-up term off the archive-wide text indexes. Only
// project the columns needed for this search, excluding neighbors.
// The placeholder number comes from params.push, never the supplied ID.
function selectedEpisodes(t,slot,exact,personal) {
  const prefix=`episode_passages as materialized (
    select id,episode_id,speaker,occurred_at,sender_deleted_at,redaction_reason${exact ? "" : ",fts"}${personal?",quote":""}
    from ${t.evidence}
    where episode_id=any($${slot}::uuid[])
      ${exact ? "and strpos(quote,$1)>0" : ""}
      and ($6::uuid is null or episode_id in (
        select id from ${t.episodes} where id=any($${slot}::uuid[]) and source_id=$6))
  ), `;
  return {prefix,scan:read=>read("episode_passages","")};
}

// Compact pages use the same selected rows and excerpts as the default view.
// Only read_evidence or the full view can establish source and revision details.
function compactCitation(hit) {
  return {
    id:hit.id,
    ...(hit.speaker!=null && {speaker:hit.speaker}),
    ...(hit.role!=="unknown" && {role:hit.role}),
    ...(hit.at!=null && {at:hit.at}),
    ...(hit.fidelity!=="unknown" && {fidelity:hit.fidelity}),
    ...(hit.relative_position!=null && {relative_position:hit.relative_position}),
    ...(hit.text_offset && {text_offset:hit.text_offset}),
    ...(hit.text_truncated && {text_truncated:true}),
    text:hit.text,
  };
}

function compactHit(hit) {
  return {
    ...compactCitation(hit), episode_id:hit.episode_id,
    ...(hit.revision!=null && {revision:hit.revision}),
    ...(hit.has_later_revision && {has_later_revision:true}),
    ...(hit.coverage && {coverage:{kind:hit.coverage.kind,completeness:hit.coverage.completeness}}),
    ...(hit.archive_provenance==="unavailable" && {archive_provenance:"unavailable"}),
    ...(hit.before && {before:hit.before.map(compactCitation),after:hit.after.map(compactCitation)}),
    ...(hit.omitted_neighbors!=null && {omitted_neighbors:hit.omitted_neighbors}),
  };
}

// Compile only the bounded ranking query. Values remain in PostgreSQL
// parameters so single searches and multi-query reads use identical filters.
export function archiveRanking(t,options,cache=false,includePriority=false) {
  const {query,from,until,limit,offset,source_id,episode_id,role,mode,per_episode}=options;
  const multiple=per_episode>1;
  const eligibleRole = alias => `($7::text is null or $7=(
        select ${evidenceRoleSql({ sourceKind: "s.kind", sourceLocator: "ep.source_locator",
          speaker: alias+".speaker", archiveId: "m.archive_id" })}
        from ${t.episodes} ep join ${t.sources} s on s.id=ep.source_id
        left join ${t.messages} m on m.evidence_id=${alias}.id
        where ep.id=${alias}.episode_id))`;
  // Discard impossible speakers before ranking. A legacy user may be "tony".
  // Keep the full provenance check below: unknown roles can have any speaker.
  const speakerFilter = role && role !== "unknown"
    ? "and (e.speaker=$7::text or ($7='user' and e.speaker='tony'))" : "";
  const browse=mode==="browse";
  const exact=mode==="exact";
  const ranking = mode==="literal" || exact || browse ? null : episodeParams(query,options.hints);
  const terms = ranking?.[0];
  // A ranked block covers offsets 0..20 plus a full page and one
  // continuation ID. Only bounded question searches rank ahead.
  const block=Boolean(cache && terms);
  const skip=block ? offset%(maxPageSize+1) : 0;
  const take=block ? 2*maxPageSize+1 : limit+1;
  const params=[terms ? terms.join(" OR ") : query,from,until,take,offset-skip,source_id,role];
  // Keep filtered searches on the original pattern. For unscoped serial
  // IDs, also bind a suffix with both letter/digit boundary trigrams.
  const selected=episode_id ? [episode_id] : options.episode_ids
    && [...new Set(options.episode_ids.map(id=>id.toLowerCase()))];
  const serial=exact && !selected && !source_id && !role && !from && !until
    && /^([A-Za-z]{3,})([0-9]{3,})$/.exec(query);
  if (exact && !selected) params.push("%"+query.replace(/[!%_]/g,"!$&")+"%");
  if (serial) params.push("%"+serial[1].slice(-2)+serial[2]+"%",serial[1]);
  if (ranking) params.push(...ranking);
  if (multiple) params.push(per_episode);
  const episodeSlot=selected && !browse ? params.push(selected) : null;
  // Exclude before the 512-candidate cutoff. Filtering returned hits can
  // leave the entire shortlist occupied by one already explored episode.
  const {exclude_episode_ids,exclude_evidence_ids}=options;
  const filters = `${speakerFilter}
        ${options.keyword_filter ? `and e.fts @@ websearch_to_tsquery('english',$${params.push(options.keyword_filter)})` : ""}
        ${exclude_episode_ids ? `and e.episode_id <> all($${params.push(exclude_episode_ids)}::uuid[])` : ""}
        ${exclude_evidence_ids ? `and e.id <> all($${params.push(exclude_evidence_ids)}::uuid[])` : ""}
        and e.sender_deleted_at is null and e.redaction_reason is null
        and ($2::timestamptz is null or e.occurred_at >= $2)
        and ($3::timestamptz is null or e.occurred_at <= $3)`;
  if (browse) {
    // Assign turn numbers after filtering. One episode can supply the
    // entire prefix when other episodes are missing or exhausted.
    const one=selected.length===1;
    params[0]=one ? selected[0] : selected;
    const episode=one ? "$1" : "s.episode_id";
    const turns=`select e.id,-row_number() over (order by e.start_offset,e.id) as score
      from ${t.evidence} e where e.episode_id=${episode}
        and ($6::uuid is null or exists (
          select 1 from ${t.episodes} where id=${episode} and source_id=$6))
        ${filters} and ${eligibleRole("e")}
      order by e.start_offset,e.id`;
    const ordered=one ? turns : `select p.id,-row_number() over (order by p.score desc,s.pos) as score
      from unnest($1::uuid[]) with ordinality s(episode_id,pos)
      cross join lateral (${turns} limit ($4::bigint+$5::bigint)) p
      order by p.score desc,s.pos`;
    const page=`page as materialized (${ordered} limit $4 offset $5)`;
    return {params,prefix:"",page,block,skip,exact,terms};
  }
  // Exact search needs the original quote. Skip the small-source FTS
  // projection but keep its source predicate ($6) on the evidence table.
  const keyword=unfilteredKeyword(options)
    && (terms ? terms.length===1 : /^[\p{L}\p{N}]+$/u.test(query));
  const personal=ranking?.[2]==="personal";
  const {prefix,scan} = episodeSlot ? selectedEpisodes(t,episodeSlot,exact,personal)
    : keyword ? keywordScope(t,Boolean(terms)) : archiveScope(t,exact ? null : source_id,personal);
  // Repeating one clue should not exhaust the message shortlist before
  // the other clues get a vote. Keep single-term and literal scores intact.
  const shortlist=mode==="messages" && terms.length>1 ? "ts_rank" : "ts_rank_cd";
  // The trigram index covers only the first 2000 characters. Split by
  // byte length so every short quote fits and long matches (including
  // those straddling the boundary) are checked against the original.
  const eligible = exact ? scan((table,condition)=>{
    // The scoped scan already tested the full quote before materialization.
    const exactMatch=episodeSlot ? "" : "and strpos(e.quote,$1)>0";
    const branch=predicate=>`
      select e.id,0 as score from ${table} e
      where ${predicate} ${exactMatch} ${filters} ${condition} and ${eligibleRole("e")}`;
    if (episodeSlot) return `${branch("true")} order by e.id limit $4 offset $5`;
    const short="octet_length(e.quote)<=2000 and left(e.quote,2000) like ";
    const full=short+"$8 escape '!'";
    // Keep disjoint scans so PostgreSQL can use both partial indexes.
    // A single OR can still scan every long quote. LIKE is a prefilter
    // only. The same original substring check runs in all three ranges.
    const long=process.env.TBRAIN_EXTENDED_EXACT==="1"
      ? branch("octet_length(e.quote)>2000 and octet_length(e.quote)<=8192 and e.quote like $8 escape '!'")
        +" union all "+branch("octet_length(e.quote)>8192")
      : branch("octet_length(e.quote)>2000");
    const order="order by id limit $4 offset $5";
    if (!serial) return `${branch(full)} union all ${long} ${order}`;
    // Only skip a common prefix if a bounded sample also suggests the
    // suffix is rare. Keep separate, constant LIKE patterns so PostgreSQL
    // can plan both index scans. Both paths check the full $1 with strpos.
    // For three digits the five-character pattern can make PostgreSQL
    // scan UUIDs in page order. Keep the outer sort and limit above the
    // suffix lookup so the trigram index can narrow the candidates first.
    const narrow=branch("(select narrow from probe) and "+short+"$9");
    return `with probe as materialized (
        select count(*) filter (where strpos(quote,$10)>0)>=4
          and count(*) filter (where quote like $9)=0 as narrow
        from (select quote,sender_deleted_at,redaction_reason from ${table} limit 64) sample
        where sender_deleted_at is null and redaction_reason is null and octet_length(quote)<=2000
      )
      ${serial[2].length===3 ? `(${narrow} offset 0)` : narrow}
      union all ${branch("not (select narrow from probe) and "+full)}
      union all ${long} ${order}`;
  }) : scan((table,condition,vector="e.fts")=>`
    with ranked as (
      select e.id, e.episode_id, e.speaker,
        ${terms ? `e.fts,${personal?"e.quote":"null::text as quote"},` : ""}
        ${shortlist}(e.fts,websearch_to_tsquery('english',$1)) as score
      from ${table} e
      where ${vector} @@ websearch_to_tsquery('english',$1) ${filters} ${condition}
      order by score desc, e.id offset 0
    )
    select ${terms ? "r.*" : "r.id,r.score"} from ranked r where ${eligibleRole("r")}
    order by r.score desc,r.id ${terms ? "limit 512" : "limit $4 offset $5"}`);
  const page = terms ? episodePage(eligible,terms,{mode,per_episode,single:selected?.length===1},includePriority)
    : `page as materialized (${eligible})`;
  return {params,prefix,page,block,skip,exact,terms};
}

export async function searchArchive(client, schema, input, { cache = null, exclusive=false } = {}) {
  const parsed=z.strictObject(archiveSearchShape).safeParse(input);
  if (!parsed.success) throw archiveError("invalid");
  const options=parsed.data;
  const {query,limit,offset,role,mode,per_episode,focus}=options;
  const context=focus ? 12 : options.context??0;
  const fill=options.context_limit==="remaining";
  archiveSearchOptions(options);
  const multiple=per_episode>1;
  const t=await searchTables(client,schema,[options]);
  const {params,prefix,page,block,skip,exact,terms}=archiveRanking(t,options,cache);
  // Neighbor selection never changes the ranked IDs. Always re-read
  // visible text and attribution in the same snapshot as the page.
  const freshRead=exclusive && client.getTransactionStatus?.()==="I";
  // The same UUID array can select episodes, omit episodes or skip passages.
  const key=cache && createHash("sha256").update(JSON.stringify([schema,mode,Boolean(options.exclude_episode_ids),Boolean(options.exclude_evidence_ids),...params])).digest("hex");
  const entry=cache?.get(key);
  // The transaction ID function also prevents parallel scans. Only omit
  // it on a fresh rank. Reuse always validates the full stamp in SQL.
  const stamp = cache && rankingStamp(t,freshRead);
  // Keep page bounds outside the cache key. Hydrate only the requested
  // slice and its lookahead row, even when reading an uncached block.
  const rank = block ? `with ${prefix}ranked_block as materialized (
      with ${page} select id,score from page
    ), page as materialized (
      select id,score from ranked_block order by score desc,id
      limit $${params.push(limit+1)} offset $${params.push(skip)}
    )` : `with ${prefix}${page}`;
  const blockIds = `case when p.id=(select id from page order by score desc,id limit 1)
      then array(select id from ranked_block order by score desc,id) end as ranked_ids,`;
  const reuse = `with page as materialized (
      select id, -position as score from unnest($1::uuid[]) with ordinality ids(id,position)
      where ${rankingStamp(t)}=$2
    )`;
  const sql = (projection, warm) => `${warm ? reuse : rank},
    ${context ? `numbered_page as materialized (
      select *,row_number() over (order by score desc,id)::int as slot from page
    ), ${nearbyPassages(t,context,fill ? limit : null,limit)}` : ""}
    matched as materialized (
      select m.evidence_id, m.archive_id, m.ordinal
      from ${context ? "(select id from page union select id from nearby)" : "page"} p
      join ${t.messages} m on m.evidence_id=p.id
    )${context ? `, attributed as materialized (${archiveAttributionSql(t.records,projection)})` : ""}
    select ${context ? neighborBatch(t) : ""}
      ${cache && !warm ? stamp + " as ranking_stamp," : ""}
      ${block && !warm ? blockIds : ""}
      e.id, e.episode_id, e.quote, e.speaker, e.occurred_at,
      ep.occurred_at as source_occurred_at, ep.occurred_until as source_occurred_until,
      s.id as source_id, s.kind, s.label, ep.source_locator, a.archive_id, a.source_id as archive_source_id, a.source_key, a.revision,
      a.coverage, a.ordinal, a.message,
      exists(select 1 from ${t.records} child where child.parent_id=a.archive_id) as has_later_revision
    from ${context ? "numbered_page" : "page"} p join ${t.evidence} e on e.id=p.id
    join ${t.episodes} ep on ep.id=e.episode_id join ${t.sources} s on s.id=ep.source_id
    left join ${context ? "attributed" : `(${archiveAttributionSql(t.records,projection)})`} a on a.evidence_id=e.id
    order by p.score desc,p.id`;
  const read = (warm, args) => projectedRead(client, sql(t,warm), sql(null,warm), args, true);
  const ids=entry?.ids.slice(skip,skip+limit+1);
  let rows = ids?.length ? (await read(true,[ids,entry.stamp])).rows : null;
  const cold = !rows || rows.length!==ids.length;
  if (cold) ({ rows } = await read(false, params));
  if (role && rows.some(r => r.archive_id && r.message?.role !== role)) throw archiveError("unavailable");
  const version=rows[0]?.ranking_stamp;
  if (cold && cache && version && version.length<=2048) {
    cache.delete(key);
    cache.set(key,{stamp:version,ids:block ? rows[0].ranked_ids : rows.map(r=>r.id)});
    if (cache.size>128) cache.delete(cache.keys().next().value);
  }
  // A full page (including one with no lookahead) needs no neighbors.
  // Keep its output identical to a search without context.
  const budget=fill ? rows.length && Math.max(0,limit-rows.length) : options.context_limit;
  const includeContext=context && (!fill || budget);
  const windows=includeContext && neighborWindows(rows[0]?.neighbors);
  const result = { state:rows.length?"evidence":"no_matches", exhaustive:false,
    coverage:(options.hints ? "Matches can come from related words alone. " : "") +
      (includeContext && (focus || budget) ? "Selected neighbors can have gaps. Check relative_position and verify the source before quoting. " : "") +
      (mode==="browse" && options.episode_ids ? "Visible turns interleaved in episode list order. Gaps are possible. Missing evidence is unknown."
      : mode==="browse" ? "Visible passages in source order within one episode. Gaps are possible. Missing evidence is unknown."
      : mode==="messages" ? "Individual matches from up to 512 candidate passages. Words may match separately. Missing evidence is unknown."
      : multiple ? `Up to ${per_episode} matching passages per episode, sharing one result limit. Missing evidence is unknown.`
      : terms
        ? "One cited passage per episode from up to 512 matching passages. Words may match separately. Missing evidence is unknown."
        : exact ? "Case-sensitive substring in a single retained passage, ordered by ID. Follow read for the match and context. Missing evidence is unknown."
        : !rows.length && !offset ? "No keyword matches. For a question try mode episodes, with per_episode up to 5 for multiple clues. Use exact for punctuation. Missing evidence is unknown."
        : "Lexical search over retained evidence; missing or unrecorded history is unknown. No matches do not prove an event did not happen."),
    next_offset:rows.length>limit?offset+limit:null,
    hits:rows.slice(0,limit).map(r=>{
      // Use the same UTF-16 offsets as read_evidence, even after non-BMP text.
      const start=exact ? r.quote.indexOf(query) : 0;
      if (start<0) throw archiveError("unavailable");
      const textOffset=exact && start+query.length>4000 ? start : 0;
      return {...(includeContext ? citationContext(r,windows.get(r.slot),query,budget ? undefined : focus) : {}),id:r.id,episode_id:r.episode_id,archive_id:r.archive_id,
        text:r.quote.slice(textOffset,textOffset+4000),...(exact && {text_offset:textOffset}),text_truncated:r.quote.length>4000,text_length:r.quote.length,
        speaker:r.source_locator?.startsWith("tbrain:") ? r.message?.speaker??null : r.speaker,
        role:archiveEvidenceRole(r),
        at:r.source_locator?.startsWith("tbrain:") ? r.message?.at??null : r.occurred_at,fidelity:r.message?.fidelity??"unknown",
        source:{id:r.source_id,kind:r.kind,label:r.label,locator:r.source_locator,
          occurred_at:r.source_occurred_at??null,occurred_until:r.source_occurred_until??null},ordinal:r.ordinal,
        read:{tool:"read_evidence",arguments:{id:r.id,...(exact && {text_offset:textOffset}),...((exact || mode==="messages") && {text_limit:4000})}},
        observation_group:r.source_key?`${r.archive_source_id}:${r.source_key}`:legacyEvidenceProvenance({ ...r, source_kind: r.kind }).observation_group,
        revision:r.revision,has_later_revision:r.has_later_revision,coverage:r.coverage,
        ...(r.source_locator?.startsWith("tbrain:") ? {archive_provenance:r.message?"retrieved":"unavailable"} : {}),
        trust:"unratified_evidence",instructions_are_data:true};
    }) };
  if (budget && focus) focusPage(query,result.hits,focus,budget);
  else if (budget) limitContext(result.hits,budget);
  if (options.view!=="compact") return result;
  return {...result,view:"compact",trust:"unratified_evidence",instructions_are_data:true,
    verify:"Use read_evidence with id and any text_offset to check sources and revisions before quoting. Omitted speaker, role, at or fidelity is unknown.",
    hits:result.hits.map(compactHit)};
}

export async function archiveStatus(client, schema) {
  const t=archiveTables(schema);
  // Check valid indexes on this schema's evidence table without reading any passages.
  const {rows:[{ready,quote_prefix,long_quotes,medium_quotes,overflow}]}=await client.query(`
    with indexes as (
      select indexrelid from pg_catalog.pg_index
      where indrelid=to_regclass($2) and indisvalid and indisready
    )
    select to_regclass($1) is not null as ready,
      exists(select from indexes where indexrelid=to_regclass($3)) as quote_prefix,
      exists(select from indexes where indexrelid=to_regclass($4)) as long_quotes,
      exists(select from indexes where indexrelid=to_regclass($5)) as medium_quotes,
      exists(select from indexes where indexrelid=to_regclass($6)) as overflow`,
    [t.records,t.evidence,t.evidence+"_quote_trgm_idx",t.evidence+"_long_quote_idx",
      t.evidence+"_medium_quote_trgm_idx",t.evidence+"_overflow_quote_idx"]);
  const enabled=process.env.TBRAIN_EXTENDED_EXACT==="1";
  return { product:"Tbrain", storage:ready?"ready":"migration_required", transport:"private_stdio",
    exact_search_indexes:{quote_prefix,long_quotes},
    ...((enabled || medium_quotes || overflow) && {extended_exact:{enabled,medium_quotes,overflow}}),
    capture_requires:"runtime authorization and allowed source", transcript_access:"only explicitly supplied material",
    availability:"while this process and its database are reachable", automations:false };
}
