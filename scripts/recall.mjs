// The recall verb: find -> prove over the evidence store and the ratified
// brain. Usage: node scripts/recall.mjs "<question>" [--json], or import
// recall() and call it in-process -- the CLI is a thin wrapper over it, and a
// long-lived caller like the MCP server keeps the embedding model loaded
// between questions instead of paying a fresh load per spawn.
//
// READ-ONLY by law: this file contains SELECT statements and nothing else;
// tests/sandbox-routing.test.mjs audits that claim on every run. Recall
// reads; it never writes (the processing-layer spec's non-goals).
//
// find: the retrieval design the recall bench proved on a frozen 50,000-memory
// corpus, where it took Recall@10 from 0.697 to 0.977. Every piece of that
// design that does not depend on the bench's schema lives in
// scripts/lib/retrieval/ and is imported here, so the harness and the product
// cannot drift apart. Per layer:
//   - AND full-text (websearch semantics: every term must appear),
//   - OR full-text (fragments: some terms appear -- feeds "partial"),
//   - vector cosine over the local embeddings (paraphrase reach),
//   - pg_trgm word similarity (a mistyped question, or a rare token no
//     stemmer normalizes).
// Plus one lane the bench has no equivalent of: ratified edge whys, searched
// as text, with the nodes they join surfacing behind them.
// Lane weights are chosen per question (parseQueryFeatures/laneWeights), a
// question naming a month filters every lane by date, the lanes fuse by
// reciprocal-rank fusion, and a linear reranker refines the fused order.
// Rows without embeddings still surface through the text lanes, so a sweep
// lag never hides evidence.
//
// prove: classify what the hits amount to, honestly:
//   supported    a ratified node carries it (brain truth, node named)
//   conflicting  ratified nodes disagree -- detected ONLY through a ratified
//                explicit contradicts: why between returned nodes
//   evidence     only unratified evidence carries it -- always labeled
//   partial      fragments surfaced but no direct answer
//   missing      nothing relevant at all
import { emitTracedOutput, runTracedCli } from "./lib/operation-cli.mjs";
import { readFileSync } from "node:fs";
import { operationContext } from "./lib/operation-context.mjs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { projectedRead, completeCounts } from "./lib/read-projection.mjs";
import { schemaTables, makeClient } from "./brain.mjs";
import { NODE_EMBEDDING_CONFIG } from "./lib/embedding-config.mjs";
import { modelFree, optionalQueryVector } from "./lib/runtime-profile.mjs";
import { STORY_PROFILE, storyPassagesEnabled } from "./lib/story-passages.mjs";
import { retrievalDefaults as cfg } from "./lib/retrieval/config.mjs";
import { STOPWORDS, tokenize, stem } from "./lib/retrieval/text.mjs";
import { parseQueryFeatures, laneWeights } from "./lib/retrieval/features.mjs";
import { denseRanks, fuseRrf } from "./lib/retrieval/fuse.mjs";
import { rerank } from "./lib/retrieval/rerank.mjs";
import { evidenceExcerpt } from "./lib/retrieval/excerpt.mjs";
import { observationEnvelopePattern } from "./lib/observation-envelope.mjs";
import { archiveAttributionSql, evidenceRoleSql, legacyEvidenceProvenance } from "./lib/evidence-provenance.mjs";
import { parseRecallScope, parseRecallArgs, recallHelp } from "./lib/recall-scope.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const LANE_LIMIT = 24; // per-lane candidates before fusion
const RERANK_TOP_K = 25; // fused candidates the reranker sees
const MAX_HITS = 10; // hits shown after reranking
// Long pastes repeat incidental terms; divide text ranks by document length.
const TEXT_LENGTH_NORMALIZATION = 2;

// The question's own words are asked about only this many at a time. A
// question longer than this is already answered by its first dozen content
// words, and every extra term costs a document-frequency probe.
const MAX_QUERY_TERMS = 12;
// Document frequency is counted up to this bound rather than exactly. idf only
// has to separate "in three rows" from "everywhere", and an exact count over a
// growing evidence store is a full scan for a number nothing reads precisely.
const DF_PROBE_CAP = 5000;

// Must match scripts/schema.sql's trigram index expressions exactly, or the
// index cannot serve the lane.
const TRIGRAM_QUOTE_CAP = 2000;
const TRIGRAM_NODE_CAP = 4000;

// Tony's words outrank the machine's at equal relevance: 85 percent of
// spans are assistant-voice, and "what did Tony say" must never drown his
// turns. Modest on purpose -- a clearly better assistant hit still wins.
const TONY_BOOST = 1.2;

// Two scales for the two ways a ratified edge can put a node in front of you.
//
// EDGE_WHY_SCALE applies when the why sentence itself matched the question. A
// why is about the connection, not about either node, so a node that only
// arrived because its edge's why matched sits below a node whose own text
// matched at the same rank. Half.
//
// EDGE_HOP_SCALE applies to the one-hop walk: a neighbour inherits this
// fraction of the score of the hit it hung off. The whole fused band is
// narrow -- a single-lane rank-1 hit scores about 0.0164 and a rank-10 one
// about 0.0143 -- so the choice decides one thing: how strong a parent has to
// be before its neighbour outranks a weak direct hit. At 0.35 a neighbour of
// a three-lane rank-1 parent (about 0.049) lands at 0.017, just above the
// weakest fragment, and a neighbour of an ordinary single-lane hit lands well
// below every direct hit. That is the intent: a ratified why is real evidence
// of relevance, worth more than the tail of a fragment lane and never worth
// more than the hit it came from.
const EDGE_WHY_SCALE = 0.5;
const EDGE_HOP_SCALE = 0.35;

// Cosine thresholds for nomic-embed-text-v1.5, recalibrated 2026-08-30
// against the brain_dev corpus (451 embedded spans of real session text).
// 150 random letter-soup queries landed at p50 0.6135, p99 0.6508, max
// 0.6510: garbage never scores near zero, because a nonsense query still
// lands somewhere in the machine-voice centroid. Real answers and
// paraphrases scored 0.72-0.87, the floor of that band being 0.7438 for a
// paraphrase with no shared words at all. STRONG sits in the empty gap
// between the two, with about 0.05 of margin on each side.
//
// The old 0.65 sat on the garbage ceiling itself and let roughly one soup
// query in fifty read as evidence. Note the ceiling is a max over the
// corpus, so it creeps up as brain_dev grows; re-measure when it does.
//
// SIM_FLOOR keeps the admission rule below: a sub-STRONG vector hit is
// trusted only when some other lane matched the same row. Uncorroborated ones
// are indistinguishable from centroid noise and drop.
const SIM_STRONG = 0.7;
const SIM_FLOOR = 0.5;

// One row earns "strong" the same way everywhere: an exact lexical match, or
// a vector hit clear of the garbage band. Fragments are handled separately.
const isStrongHit = (c) => c.strongLex || (c.sim ?? 0) >= SIM_STRONG;
const compareMatchPriority = (a, b) => Number(Boolean(b.exactTitle)) - Number(Boolean(a.exactTitle)) || Number(isStrongHit(b)) - Number(isStrongHit(a));

// Recall asks one profile of the shared weighting rules: the query-dependent
// one the bench measured. The fixed-weight profiles exist only as bench
// baselines and have no product meaning.
const PROFILE = { weighting: "query-dependent" };

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)} ...` : text;
}

function quoteLexeme(t) {
  return `'${t.replace(/'/g, "''")}'`;
}

function paramBag() {
  const values = [];
  return {
    values,
    bind(v) {
      values.push(v);
      return `$${values.length}`;
    },
  };
}

// Document frequency for this question's own words, counted against the brain
// itself. Without it every question looks entirely out-of-vocabulary, which
// makes every short question look mistyped and hands the trigram lane a job it
// was not asked to do. One round trip, bounded by MAX_QUERY_TERMS probes.
//
// Frequencies move at the speed of the brain, not the question, and questions
// inside one session share words, so a term probed in the last ten minutes is
// remembered and a warm question skips this round trip entirely. Staleness
// only skews rarity weighting for that window; the lanes always search live
// data, so a just-saved memory is still found either way.
const VOCAB_TTL_MS = 10 * 60_000;
const VOCAB_CACHE_MAX = 512;
const vocabCache = new Map(); // "<evidence table>|<term>" -> { df, total, at }

async function loadQueryVocab(client, tables, question) {
  const { terms } = tokenize(question);
  const content = [...new Set(terms.filter((t) => !STOPWORDS.has(t) && !/^\d+$/.test(t)))]
    .slice(0, MAX_QUERY_TERMS);
  if (content.length === 0) return { totalDocs: 1, df: new Map(), stem };

  const now = Date.now();
  const entries = [];
  const missing = [];
  for (const term of content) {
    const hit = vocabCache.get(`${tables.evidence}|${term}`);
    if (hit && now - hit.at <= VOCAB_TTL_MS) entries.push({ term, df: hit.df, total: hit.total });
    else missing.push(term);
  }

  if (missing.length > 0) {
    const probe = totals => `with totals as (${totals})
       select t as term, totals.n as total,
              (select count(*) from (
                 select 1 from ${tables.evidence} v where v.fts @@ plainto_tsquery('english', t)
                   and v.sender_deleted_at is null and v.redaction_reason is null limit ${DF_PROBE_CAP}
               ) ev)
            + (select count(*) from (
                 select 1 from ${tables.nodes} nd where nd.fts @@ plainto_tsquery('english', t) limit ${DF_PROBE_CAP}
               ) nx) as df
       from unnest($1::text[]) as t, totals`;
    const { rows } = await projectedRead(client,
      probe(`select sum(total) as n from ${tables.readCounts} having ${completeCounts}`),
      probe(`select (select count(*) from ${tables.evidence}) + (select count(*) from ${tables.nodes}) as n`),
      [missing],
    );
    for (const row of rows) {
      const entry = { term: row.term, df: Number(row.df), total: Number(row.total) };
      entries.push(entry);
      // A zero is worth remembering too: an out-of-vocabulary word re-probed
      // every question would defeat the whole point.
      vocabCache.set(`${tables.evidence}|${row.term}`, { df: entry.df, total: entry.total, at: now });
    }
    while (vocabCache.size > VOCAB_CACHE_MAX) vocabCache.delete(vocabCache.keys().next().value);
  }

  const df = new Map();
  let totalDocs = 1;
  for (const entry of entries) {
    totalDocs = Math.max(totalDocs, entry.total);
    if (entry.df <= 0) continue;
    const key = stem(entry.term);
    df.set(key, Math.max(df.get(key) ?? 0, entry.df));
  }
  return { totalDocs, df, stem };
}

// The calendar parser and reranker use UTC, regardless of the DB session zone.
function dayInstant(day) { return day ? `${day}T00:00:00.000Z` : null; }

function dateRangeSql(ctx, p) {
  return ctx.span
    ? `tstzrange(${p.bind(ctx.span.from)}::timestamptz, ${p.bind(ctx.span.to)}::timestamptz, '${ctx.span.bounds}')`
    : null;
}

function dateFilterSql(expression, ctx, p) {
  const range = dateRangeSql(ctx, p);
  return range ? ` and ${expression} <@ ${range}` : "";
}

// Text and edge matches also feed cosine into ranking. An unknown or stale
// node vector must contribute neither a candidate nor a ranking signal.
function nodeSimilarity(p, vecParam) {
  return vecParam
    ? `case when n.embedding_config = ${p.bind(NODE_EMBEDDING_CONFIG)} then 1 - (n.embedding <=> ${vecParam}::vector) end`
    : "null::float8";
}

// One lane, one layer, one statement. Every lane returns the same envelope --
// the row's own payload, its lane score, its cosine, and whether it carries a
// rare word -- so fusion and reranking never care which lane a row came from.
function buildLaneSql(mode, layer, tables, ctx, p = paramBag()) {
  const isEvidence = layer === "evidence";
  const a = isEvidence ? "v" : "n";
  const occurredAt = isEvidence ? ctx.explicitDates ? "v.occurred_at" : "coalesce(v.occurred_at, e.occurred_at)" : "n.created_at";
  const trigramText = isEvidence
    ? `left(v.quote, ${TRIGRAM_QUOTE_CAP})`
    : `left(n.title || ' ' || n.body, ${TRIGRAM_NODE_CAP})`;
  const payload = isEvidence
    ? `v.id, v.quote, v.speaker, v.occurred_at,
       v.episode_id, e.source_locator, s.kind as source_kind, s.label as source_label, e.source_id,
       e.occurred_at as source_occurred_at, e.occurred_until as source_occurred_until`
    : `n.id, n.type, n.title, n.body, n.created_at, ${occurredAt} as occurred_at`;
  const from = isEvidence
    ? `from ${tables.evidence} v
       join ${tables.episodes} e on e.id = v.episode_id
       join ${tables.sources} s on s.id = e.source_id
       ${ctx.archiveRoles ? `left join ${tables.archiveMessages} rm on rm.evidence_id=v.id` : ""}`
    : `from ${tables.nodes} n`;

  // Bound once and reused: the lane's own ordering and the cosine every lane
  // reports are the same 768-float literal, and binding it twice doubles the
  // bytes on the wire for nothing. When the lanes ride one fused statement,
  // ctx.vecParam is that statement's single shared binding of it.
  const vecParam = ctx.vecParam ?? (ctx.vecLiteral ? p.bind(ctx.vecLiteral) : null);

  let laneScore;
  let exactTitle = "false";
  let where;
  let orderBy;
  if (mode === "and") {
    const q = p.bind(ctx.question);
    laneScore = `ts_rank_cd(${a}.fts, websearch_to_tsquery('english', ${q}), ${TEXT_LENGTH_NORMALIZATION})`;
    where = `${a}.fts @@ websearch_to_tsquery('english', ${q})`;
    if (!isEvidence) {
      const title = p.bind(ctx.question.trim().replace(/^"([\s\S]*)"$/, "$1"));
      exactTitle = `md5(lower(n.title)) = md5(lower(${title})) and lower(n.title) = lower(${title})`;
      // Literal titles can contain only stopwords; keep them ahead of incidental body matches.
      laneScore = `case when ${exactTitle} then 1 else ${laneScore} end`;
      where = `(${where} or (${exactTitle}))`;
    }
    // A one-word title can score 1 even when its punctuation differs.
    // Prioritize literals before LIMIT so the ranker can see the exact match.
    orderBy = isEvidence ? "lane_score desc" : "exact_title desc, lane_score desc";
  } else if (mode === "or") {
    const q = p.bind(ctx.orQuery);
    laneScore = `ts_rank_cd(${a}.fts, to_tsquery('english', ${q}), ${TEXT_LENGTH_NORMALIZATION})`;
    // A row counts as a fragment only when it holds at least two of the
    // question's lexemes (all of them for a one-word question): one stray
    // shared word inside a big machine span is corpus noise, not a fragment.
    // Bind each of the at most twelve terms directly. PostgreSQL can fold
    // their tsqueries once and intersect GIN postings for short questions.
    // Keep the individual checks even for stopwords and repeated stems.
    const terms = ctx.lexemes.map(term => `${a}.fts @@ to_tsquery('english', ${p.bind(term)})`);
    const fragments = terms.length <= 2 ? terms.join(" and ")
      : terms.map(test => `(${test})::int`).join(" + ") + " >= 2";
    where = `${a}.fts @@ to_tsquery('english', ${q}) and (${fragments})`;
    orderBy = "lane_score desc";
  } else if (mode === "vector") {
    laneScore = `1 - (${a}.embedding <=> ${vecParam}::vector)`;
    where = `${a}.embedding is not null`;
    if (!isEvidence) where += ` and n.embedding_config = ${p.bind(NODE_EMBEDDING_CONFIG)}`;
    orderBy = `${a}.embedding <=> ${vecParam}::vector`;
  } else if (mode === "trigram") {
    const q = p.bind(ctx.trigramQuery);
    laneScore = `word_similarity(${q}, ${trigramText})`;
    where = `${q} <% ${trigramText}`;
    orderBy = "lane_score desc";
  } else {
    throw new Error(`buildLaneSql: unknown lane "${mode}"`);
  }

  const simExpr = isEvidence && vecParam
    ? `1 - (v.embedding <=> ${vecParam}::vector)`
    : nodeSimilarity(p, vecParam);
  const rareExpr = ctx.rareQuery
    ? `(${a}.fts @@ to_tsquery('english', ${p.bind(ctx.rareQuery)}))`
    : "false";
  const dateClause = dateFilterSql(occurredAt, ctx, p);
  const conversationClause = isEvidence
    ? ` and v.sender_deleted_at is null and v.redaction_reason is null
        and not (s.kind in ('claude_code_session','codex_session') and left(v.quote, 500) ~ ${p.bind(observationEnvelopePattern)})`
    : "";
  let scopeClause = "";
  if (isEvidence && ctx.scope.source_id) scopeClause += ` and e.source_id=${p.bind(ctx.scope.source_id)}::uuid`;
  if (isEvidence && ctx.scope.role) {
    const role = evidenceRoleSql({ sourceKind: "s.kind", sourceLocator: "e.source_locator",
      speaker: "v.speaker", archiveId: ctx.archiveRoles ? "rm.archive_id" : null });
    scopeClause += ` and (${role})=${p.bind(ctx.scope.role)}`;
  }

  const select = `select ${payload},
       ${laneScore} as lane_score,
       ${simExpr} as sim,
       ${rareExpr} as rare_hit, ${exactTitle} as exact_title
     ${from}
     where ${where}${dateClause}${conversationClause}${scopeClause}`;
  let sql = `${select} order by ${orderBy} limit ${LANE_LIMIT}`;
  if (mode === "vector" && (dateClause || scopeClause)) {
    // HNSW can exhaust its candidate window on rows the explicit filter rejects.
    // The + 0 prevents PostgreSQL from reusing HNSW for the exact fallback.
    sql = `with nearest as materialized (${sql})
      select * from nearest where (select count(*) from nearest) = ${LANE_LIMIT}
      union all
      (${select} and (select count(*) from nearest) < ${LANE_LIMIT}
        order by (${orderBy}) + 0, ${a}.id limit ${LANE_LIMIT})`;
  }
  if (mode === "vector" && !isEvidence && ctx.storyPassages) {
    // Keep the indexed head search. Compare only approved readable windows
    // under the same date/profile predicates and take one vote per node.
    sql = `with heads as (${sql}), passages as (
      select ${payload}, best.score as lane_score, best.score as sim,
        ${rareExpr} as rare_hit, false as exact_title, best.bounds as story_range
      ${from}
      cross join lateral (
        select 1 - (w.embedding <=> ${vecParam}::vector) as score,
          array[lower(w.span), upper(w.span)] as bounds
        from unnest(n.story_embeddings, n.story_offsets) w(embedding, span)
        where w.embedding is not null and w.span is not null
        order by score desc, lower(w.span) limit 1
      ) best
      where ${where}${dateClause} and n.story_profile = ${p.bind(STORY_PROFILE)}
        and n.story_revision = n.reading_revision and best.score >= ${SIM_STRONG}
      order by best.score desc, n.id limit ${LANE_LIMIT}
    ), candidates as (
      select *, null::integer[] as story_range from heads
      union all select * from passages
    )
    select * from (
      select distinct on (id) * from candidates order by id, lane_score desc, story_range nulls first
    ) winners order by lane_score desc, id limit ${LANE_LIMIT}`;
  }
  return { sql, values: p.values };
}

// The edge lane: a ratified why, searched as text. Both nodes it joins come
// back with it, because a why explains a connection and the connection has two
// ends. Never invents an edge -- only rows in the edges table can match.
function buildEdgeSql(mode, tables, ctx, p = paramBag()) {
  const q = p.bind(mode === "and" ? ctx.question : ctx.orQuery);
  const match = mode === "and"
    ? `websearch_to_tsquery('english', ${q})`
    : `to_tsquery('english', ${q})`;
  const range = dateRangeSql(ctx, p);
  // Either endpoint can match, but unrelated dates must not fill the lane limit.
  const dateClause = range ? ` and (ns.created_at <@ ${range} or nt.created_at <@ ${range})` : "";
  return {
    sql: `select ed.id, ed.source, ed.target, ed.why,
            ns.title as source_title, nt.title as target_title,
            ts_rank_cd(ed.fts, ${match}, ${TEXT_LENGTH_NORMALIZATION}) as lane_score
     from ${tables.edges} ed
     join ${tables.nodes} ns on ns.id = ed.source
     join ${tables.nodes} nt on nt.id = ed.target
     where ed.fts @@ ${match}${dateClause}
     order by lane_score desc, ed.id limit ${LANE_LIMIT}`,
    values: p.values,
  };
}

// Node rows for ids that arrived through an edge rather than through a lane,
// carrying the same cosine and rare-word columns the lanes produce so the
// reranker sees one shape.
function buildNodeFetchSql(tables, ids, ctx) {
  const p = paramBag();
  const idParam = p.bind(ids);
  const simExpr = nodeSimilarity(p, ctx.vecLiteral ? p.bind(ctx.vecLiteral) : null);
  const rareExpr = ctx.rareQuery
    ? `(n.fts @@ to_tsquery('english', ${p.bind(ctx.rareQuery)}))`
    : "false";
  return {
    sql: `select n.id, n.type, n.title, n.body, n.created_at, n.created_at as occurred_at,
            0::float as lane_score, ${simExpr} as sim, ${rareExpr} as rare_hit
     from ${tables.nodes} n where n.id = any(${idParam}::uuid[])${dateFilterSql("n.created_at", ctx, p)}`,
    values: p.values,
  };
}

function candidateKey(layer, id) {
  return `${layer}:${id}`;
}

// Every lane, every matching edge, and every node row an edge drags in, as
// one statement. The brain sits behind a network whose round trip costs more
// than any of these queries costs to execute, so the per-lane loop that used
// to issue ten to fifteen statements per question was paying almost all of
// its latency to the wire. Each lane keeps its own SQL (the builders above),
// runs as its own limited CTE, and comes back tagged with a `lane` column;
// the union normalizes every arm onto one superset of columns, and the JS
// side splits the rows back into the per-lane buckets fusion always read.
function buildFusedSql(tables, ctx, laneJobs, edgeModes) {
  const p = paramBag();
  const fctx = { ...ctx, vecParam: ctx.vecLiteral ? p.bind(ctx.vecLiteral) : null };

  // A union matches its arms by POSITION, so every arm lays its columns out
  // in this exact order: lane, id, the evidence payload, the node payload,
  // the edge payload, then the scores and exact-title flag. Absent fields are typed nulls.
  const quoteNulls = `null::text as quote, null::text as speaker`;
  const provNulls = `null::uuid as episode_id, null::text as source_locator,
       null::text as source_kind, null::text as source_label, null::uuid as source_id,
       null::timestamptz as source_occurred_at, null::timestamptz as source_occurred_until`;
  const nodeNulls = `null::text as type, null::text as title, null::text as body, null::timestamptz as created_at`;
  const edgeNulls = `null::uuid as source, null::uuid as target, null::text as why,
       null::text as source_title, null::text as target_title`;

  const noRange = ctx.storyPassages ? ", null::integer[] as story_range" : "";
  const ctes = [];
  const arms = [];
  laneJobs.forEach(({ mode, layer }, i) => {
    const { sql } = buildLaneSql(mode, layer, tables, fctx, p);
    const cte = `lane_${i}`;
    ctes.push(`${cte} as (${sql})`);
    // Weak vectors still affect dense ranks. Only a text or edge match can
    // admit one, and that match already carries the full passage.
    const passage = column => mode === "vector"
      ? `case when c.lane_score >= ${SIM_STRONG} then c.${column} end as ${column}` : `c.${column}`;
    if (layer === "evidence") {
      arms.push(`select '${mode}:evidence' as lane, c.id,
       ${passage("quote")}, c.speaker, c.occurred_at, c.episode_id, c.source_locator, c.source_kind, c.source_label, c.source_id,
       c.source_occurred_at, c.source_occurred_until,
       ${nodeNulls},
       ${edgeNulls},
       c.lane_score::float8 as lane_score, c.sim::float8 as sim, c.rare_hit, c.exact_title${noRange}
     from ${cte} c`);
    } else {
      arms.push(`select '${mode}:node' as lane, c.id,
       ${quoteNulls}, c.occurred_at, ${provNulls},
       c.type, c.title, ${passage("body")}, c.created_at,
       ${edgeNulls},
       c.lane_score::float8 as lane_score, c.sim::float8 as sim, c.rare_hit, c.exact_title${ctx.storyPassages && mode === "vector" ? ", c.story_range" : noRange}
     from ${cte} c`);
    }
  });

  for (const mode of edgeModes) {
    const { sql } = buildEdgeSql(mode, tables, fctx, p);
    const cte = `edge_${mode}`;
    ctes.push(`${cte} as (${sql})`);
    arms.push(`select 'edge-${mode}' as lane, c.id,
       ${quoteNulls}, null::timestamptz as occurred_at, ${provNulls},
       ${nodeNulls},
       c.source, c.target, c.why, c.source_title, c.target_title,
       c.lane_score::float8 as lane_score, null::float8 as sim, false as rare_hit, false as exact_title${noRange}
     from ${cte} c`);
  }

  if (edgeModes.length > 0) {
    // The node rows behind every matched edge come back in the same trip, so
    // hydrating endpoints never needs a statement of its own.
    const endpoints = edgeModes
      .map((mode) => `select source as id from edge_${mode} union select target from edge_${mode}`)
      .join(" union ");
    const simExpr = nodeSimilarity(p, fctx.vecParam);
    const rareExpr = fctx.rareQuery ? `(n.fts @@ to_tsquery('english', ${p.bind(fctx.rareQuery)}))` : "false";
    arms.push(`select 'edge-node' as lane, n.id,
       ${quoteNulls}, n.created_at as occurred_at, ${provNulls},
       n.type, n.title, n.body, n.created_at,
       ${edgeNulls},
       0::float8 as lane_score, ${simExpr}::float8 as sim, ${rareExpr} as rare_hit, false as exact_title${noRange}
     from ${tables.nodes} n
     where n.id in (${endpoints})${dateFilterSql("n.created_at", fctx, p)}`);
  }

  return { sql: `with ${ctes.join(",\n")}\n${arms.join("\nunion all\n")}`, values: p.values };
}

async function archiveMetadataReady(client, tables) {
  const result = await client.query("select to_regclass($1) is not null and to_regclass($2) is not null as ready",
    [tables.archiveRecords, tables.archiveMessages]);
  return result.rows[0]?.ready === true;
}

async function findCandidates(client, tables, question, queryVec, notes, scope, vocab, trace) {
  const features = parseQueryFeatures(question, vocab, cfg);
  const explicitDates = Boolean(scope.from || scope.until);
  if (explicitDates) features.dateRange = { from: scope.from, to: scope.until };
  const weights = laneWeights(features, PROFILE, cfg);

  const contentTerms = [...new Set(features.terms.filter((t) => !STOPWORDS.has(t)))].slice(0, MAX_QUERY_TERMS);
  const orQuery = contentTerms.map(quoteLexeme).join(" | ") || null;
  // Rare words go back to the reranker as the words the person typed, not as
  // this file's stems: to_tsquery stems them again, and Postgres's stemmer is
  // the one that has to agree with the stored tsvector.
  const rareWords = contentTerms.filter((t) => features.rareTerms.includes(stem(t)));
  const rareQuery = rareWords.length > 0 ? rareWords.map(quoteLexeme).join(" | ") : null;
  const span = features.dateRange.from || features.dateRange.to
    ? { from: explicitDates ? scope.from : dayInstant(features.dateRange.from),
      to: explicitDates ? scope.until : dayInstant(features.dateRange.to), bounds: explicitDates ? "[]" : "[)" }
    : null;

  // Only role filtering needs this check before retrieval. Reuse the result
  // for provenance in this request, never across connections or questions.
  const archiveRoles = scope.role ? await archiveMetadataReady(client, tables) : null;
  if (archiveRoles === false) notes.push("archive role metadata unavailable; archive roles remain unknown");

  const ctx = {
    question,
    // The trigram lane reads the question's content words only, never the raw
    // sentence. Measured against brain_dev: "where is the kite festival"
    // matched "where is the url to the site?" at word similarity above 0.4 on
    // the strength of "where is the" alone. A shared stopword prefix is not a
    // typo, and a lane meant to rescue misspellings must not rank on it.
    trigramQuery: contentTerms.join(" "),
    orQuery,
    lexemes: contentTerms,
    vecLiteral: queryVec ? `[${queryVec.join(",")}]` : null,
    rareQuery,
    span,
    scope, explicitDates, archiveRoles,
    storyPassages: !!queryVec && scope.layer !== "evidence" && storyPassagesEnabled(),
  };

  // A lane weighted zero contributes nothing to the fused score, so running it
  // buys nothing and the trigram lane in particular costs roughly two seconds
  // against the real evidence store. Skipping it is not just an optimization:
  // a lane that cannot contribute must not be able to admit a row either.
  const active = [];
  for (const mode of ["and", "or", "vector", "trigram"]) {
    if ((weights[mode] ?? 0) === 0) continue;
    if (mode === "or" && !orQuery) continue;
    if (mode === "vector" && !ctx.vecLiteral) continue;
    if (mode === "trigram" && !ctx.trigramQuery) continue;
    active.push(mode);
  }

  if (active.includes("trigram")) {
    // pg_trgm's `<%` reads its cutoff from a session setting, which is the only
    // form that lets the GIN index do the filtering instead of a full scan.
    try {
      await client.query("select set_config('pg_trgm.word_similarity_threshold', $1, false)", [
        String(cfg.trigramThreshold),
      ]);
    } catch {
      notes.push("trigram lane unavailable; weighted 0");
      active.splice(active.indexOf("trigram"), 1);
    }
  }

  const laneResults = {};
  const laneWeightsByName = {};
  const rowByKey = new Map();
  const flags = new Map();
  const whyByNode = new Map();
  const edgeEndpointIds = new Set();

  const flagsFor = (key) => {
    let f = flags.get(key);
    if (!f) {
      f = { exactTitle: false, strongLex: false, weakLex: false, trigramLex: false, viaEdge: false, sim: null, cosine: null, lexical: 0, rareHit: false };
      flags.set(key, f);
    }
    return f;
  };

  const laneJobs = [];
  const layers = scope.layer === "all" ? ["evidence", "node"] : scope.layer === "nodes" ? ["node"] : ["evidence"];
  for (const mode of active) for (const layer of layers) laneJobs.push({ mode, layer });

  const edgeModes = [];
  for (const mode of ["and", "or"]) {
    if (scope.layer === "evidence") continue;
    if ((weights[mode] ?? 0) === 0) continue;
    if (mode === "or" && !orQuery) continue;
    edgeModes.push(mode);
  }

  // Rows land in the same accumulators whichever transport brought them: the
  // fused single statement, or the per-lane fallback below it.
  const ingestLane = (mode, layer, laneRows) => {
    // The vector lane is the one lane that returns something for every
    // question, so it needs its own floor before anything else sees it.
    const rows = mode === "vector" ? laneRows.filter((r) => r.lane_score >= SIM_FLOOR) : laneRows;
    const laneName = `${mode}:${layer}`;
    laneWeightsByName[laneName] = weights[mode];
    laneResults[laneName] = denseRanks(rows, (r) => r.lane_score).map(({ row, rank }) => {
      const key = candidateKey(layer, row.id);
      // Keep a matching story excerpt over a later trigram row and never
      // let a rank-only vector overwrite a matching text row.
      if ((mode !== "vector" || row.lane_score >= SIM_STRONG) &&
          (!ctx.storyPassages || !rowByKey.get(key)?.story_range)) rowByKey.set(key, row);
      const f = flagsFor(key);
      if (mode === "and") f.strongLex = true;
      if (row.exact_title === true) f.exactTitle = true;
      if (mode === "or") f.weakLex = true;
      if (mode === "trigram") f.trigramLex = true;
      if (mode === "vector") f.sim = Math.max(f.sim ?? 0, row.lane_score);
      if (row.sim !== null && row.sim !== undefined) f.cosine = Math.max(f.cosine ?? 0, Number(row.sim));
      if (mode === "and" || mode === "or") f.lexical = Math.max(f.lexical, Number(row.lane_score));
      if (row.rare_hit) f.rareHit = true;
      return { key, rank };
    });
  };

  // The edge lane runs on the same lexical weights the node lanes got, scaled
  // down because a why explains the connection rather than either end of it.
  const ingestEdges = (mode, rows) => {
    const laneName = `edge-${mode}`;
    laneWeightsByName[laneName] = weights[mode] * EDGE_WHY_SCALE;
    const entries = [];
    for (const { row, rank } of denseRanks(rows, (r) => r.lane_score)) {
      for (const [end, otherTitle] of [[row.source, row.target_title], [row.target, row.source_title]]) {
        const key = candidateKey("node", end);
        entries.push({ key, rank });
        edgeEndpointIds.add(end);
        flagsFor(key).viaEdge = true;
        if (!whyByNode.has(key)) whyByNode.set(key, { from_title: otherTitle, why: row.why });
      }
    }
    laneResults[laneName] = entries;
  };

  let buckets = null;
  if (laneJobs.length > 0 || edgeModes.length > 0) {
    const { sql, values } = buildFusedSql(tables, ctx, laneJobs, edgeModes);
    try {
      const { rows } = await client.query(sql, values);
      buckets = new Map();
      for (const row of rows) {
        const list = buckets.get(row.lane);
        if (list) list.push(row);
        else buckets.set(row.lane, [row]);
      }
    } catch {
      notes.push("fused retrieval failed; per-lane fallback");
    }
  }

  let failedLanes = 0;
  if (buckets) {
    // A union does not preserve per-arm order, so each bucket is re-sorted
    // the way its own statement used to return it. denseRanks gives tied
    // scores the same rank either way; the id tie-break only makes the order
    // deterministic.
    const laneOrder = (a, b) => b.lane_score - a.lane_score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const { mode, layer } of laneJobs) {
      ingestLane(mode, layer, (buckets.get(`${mode}:${layer}`) ?? []).sort(laneOrder));
    }
    for (const mode of edgeModes) {
      ingestEdges(mode, (buckets.get(`edge-${mode}`) ?? []).sort(laneOrder));
    }
    for (const row of buckets.get("edge-node") ?? []) {
      const key = candidateKey("node", row.id);
      if (!rowByKey.has(key)) rowByKey.set(key, row);
    }
  } else {
    for (const { mode, layer } of laneJobs) {
      const { sql, values } = buildLaneSql(mode, layer, tables, ctx);
      let rows;
      try {
        ({ rows } = await client.query(sql, values));
      } catch {
        failedLanes++;
        notes.push(`${mode} lane over ${layer} failed; skipped`);
        continue;
      }
      ingestLane(mode, layer, rows);
    }
    for (const mode of edgeModes) {
      const { sql, values } = buildEdgeSql(mode, tables, ctx);
      let rows;
      try {
        ({ rows } = await client.query(sql, values));
      } catch {
        failedLanes++;
        notes.push("edge lane unavailable; skipped");
        break;
      }
      ingestEdges(mode, rows);
    }
    await hydrateNodes(client, tables, ctx, [...edgeEndpointIds], rowByKey);
  }

  const fused = fuseRrf(laneResults, laneWeightsByName, cfg.rrfK);

  let candidates = [];
  for (const [key, { rrf }] of fused) {
    const row = rowByKey.get(key);
    if (!row) continue; // an edge endpoint whose node row could not be read
    const f = flagsFor(key);
    candidates.push({
      key,
      id: key,
      layer: key.startsWith("node:") ? "node" : "evidence",
      row,
      rrf,
      exactTitle: f.exactTitle,
      strongLex: f.strongLex,
      weakLex: f.weakLex,
      trigramLex: f.trigramLex,
      viaEdge: f.viaEdge,
      sim: f.sim,
      cosine: f.cosine,
      lexical: f.lexical,
      rareHit: f.rareHit,
      via: whyByNode.get(key) ?? null,
    });
  }

  // The admission rule, and the reason letter soup gets no answer. A vector
  // score alone is only trusted when it clears the garbage band; below that a
  // row has to have been matched by some lane that reads actual words -- a
  // lexeme, a fragment, a trigram, or a ratified why. This is the same rule
  // the old two-lane find had, widened to the lanes that now exist.
  candidates = candidates.filter((c) => c.weakLex || c.trigramLex || c.viaEdge || isStrongHit(c));
  if (!candidates.length && failedLanes) {
    throw Object.assign(new Error("Recall is unavailable. Retry the lookup; failed retrieval does not mean a memory is absent."), { code: "unavailable" });
  }

  for (const c of candidates) {
    if (c.layer === "evidence" && c.row.speaker === "tony") c.rrf *= TONY_BOOST;
  }
  candidates.sort((a, b) => b.rrf - a.rrf);

  const edges = await expandOneHop(client, tables, ctx, candidates, rowByKey, whyByNode, notes);
  await attachArchiveProvenance(client, tables, candidates, ctx, notes);
  // Never attribute an archived match to a requested role if the final
  // source metadata disagrees with the indexed copy or could not be read.
  if (scope.role && candidates.some(c => c.archive && (c.archive.message?.role ?? "unknown") !== scope.role)) {
    throw Object.assign(new Error("Archive role could not be verified."), { code: "unavailable" });
  }
  if (trace) Object.assign(trace, { inputs: candidates.slice(), edges, started: performance.now() });
  // Fragments remain fallbacks even when matching several lanes gives them a higher score.
  candidates.sort((a, b) => compareMatchPriority(a, b) || b.rrf - a.rrf);

  // Only a known, identical source message can repeat across exports.
  // Never collapse corrections, differing speakers, or unidentified passages.
  const observed = new Map();
  candidates = candidates.filter(({ archive, row }) => {
    if (!archive?.message?.id || archive.relation_kind === "correction"
      || archive.correction_ids?.length || archive.corrections_truncated) return true;
    const key = JSON.stringify([archive.source_id, archive.source_key, archive.message]);
    if (!observed.has(key)) observed.set(key, new Set());
    const copies = observed.get(key);
    if (copies.has(row.quote)) return false;
    copies.add(row.quote);
    return true;
  });

  const shortlist = candidates.slice(0, RERANK_TOP_K);
  for (const c of shortlist) {
    c.features = {
      cosine: c.cosine ?? 0,
      lexical: c.lexical,
      rareHit: c.rareHit,
      titleHit: titleHit(features, c),
      dupGroup: null,
      occurredAt: c.row.occurred_at ? new Date(c.row.occurred_at).toISOString() : null,
      people: [],
      tags: [],
    };
  }
  const ranked = rerank(features, shortlist, cfg);
  ranked.sort(compareMatchPriority);
  // Ranking does not read edges. Attach them only to visible nodes, in hop
  // order, before conflict classification and serialization.
  const { hits, incomplete } = retainCounterevidence(ranked, candidates, edges);
  if (incomplete) notes.push("counterevidence check incomplete; inspect linked records before relying on these matches");
  const visible = new Map();
  for (const hit of hits) {
    if (hit.layer !== "node") continue;
    hit.edges = [];
    visible.set(hit.row.id, hit.edges);
  }
  for (const edge of edges ?? []) {
    visible.get(edge.source)?.push(edge);
    if (edge.target !== edge.source) visible.get(edge.target)?.push(edge);
  }
  if (trace) trace.candidates = candidates;
  return { hits, features, weights, span, explicitDates, incomplete };
}

function explicitConflict(edge) {
  return edge.source !== edge.target && /^\s*contradicts\s*:\s*\S/i.test(edge.why);
}

// Inspect admitted candidates before either display cutoff. Ineligible endpoints
// (such as a date-excluded story) never entered this map.
function retainCounterevidence(ranked, candidates, edges) {
  if (!edges?.some(explicitConflict) && !candidates.some(c => c.archive)) {
    return { hits: ranked.slice(0, MAX_HITS), incomplete: edges === null };
  }
  const ordered = ranked.concat(candidates.slice(ranked.length));
  const byKey = new Map(ordered.map(c => [c.key, c]));
  // Keep the leading result even if many unrelated revision groups compete.
  const keep = new Set(ranked.slice(0, 1));
  let incomplete = edges === null;
  function reserve(hit) {
    if (!hit || (keep.size === MAX_HITS && !keep.has(hit))) incomplete = true;
    else keep.add(hit);
  }
  for (const edge of edges ?? []) {
    if (!explicitConflict(edge) || edge.in_scope === false) continue;
    const a = byKey.get(candidateKey("node", edge.source));
    const b = byKey.get(candidateKey("node", edge.target));
    if (!a || !b) incomplete = true;
    else if (isStrongHit(a) || isStrongHit(b)) {
      reserve(a);
      reserve(b);
    }
  }
  for (const hit of ordered) {
    if (!hit.archive) continue;
    if (!hit.archive.message || hit.archive.corrections_truncated) incomplete = true;
    for (const id of hit.archive.correction_ids ?? []) {
      reserve(hit);
      reserve(byKey.get(candidateKey("evidence", id)));
    }
  }
  for (const hit of ranked) {
    if (keep.size === MAX_HITS) break;
    keep.add(hit);
  }
  return { hits: ordered.filter(hit => keep.has(hit)), incomplete };
}

// A quoted phrase in the question, found in a node's title. Evidence spans
// have no title, so this feature is a node-only signal.
function titleHit(features, candidate) {
  if (candidate.layer !== "node" || features.quoted.length === 0) return false;
  const title = String(candidate.row.title ?? "").toLowerCase();
  return features.quoted.some((phrase) => title.includes(phrase));
}

async function hydrateNodes(client, tables, ctx, ids, rowByKey) {
  const missing = ids.filter((id) => !rowByKey.has(candidateKey("node", id)));
  if (missing.length === 0) return;
  const { sql, values } = buildNodeFetchSql(tables, missing, ctx);
  const { rows } = await client.query(sql, values);
  for (const row of rows) rowByKey.set(candidateKey("node", row.id), row);
}

// Bounded traversal: exactly one hop of ratified why-edges out of the node
// hits that survived admission. The neighbour inherits EDGE_HOP_SCALE of its
// parent's fused score and the why sentence that reached it, and it never
// expands further -- one hop is the whole traversal this phase gets.
async function expandOneHop(client, tables, ctx, candidates, rowByKey, whyByNode, notes) {
  const nodeIds = candidates.filter((c) => c.layer === "node").map((c) => c.row.id);
  if (nodeIds.length === 0) return [];

  // One trip: the edges out of the hits, and the node rows behind every
  // neighbour those edges reach, so arrivals never need a fetch of their own.
  const p = paramBag();
  const ids = p.bind(nodeIds);
  const vecParam = ctx.vecLiteral ? p.bind(ctx.vecLiteral) : null;
  const simExpr = nodeSimilarity(p, vecParam);
  const rareExpr = ctx.rareQuery ? `(n.fts @@ to_tsquery('english', ${p.bind(ctx.rareQuery)}))` : "false";

  const range = dateRangeSql(ctx, p);
  const inScope = range ? `ns.created_at <@ ${range} and nt.created_at <@ ${range}` : "true";
  let rows;
  try {
    ({ rows } = await client.query(
      `with hop as (
         select ed.id, ed.source, ed.target, ed.why,
                ns.title as source_title, nt.title as target_title, ${inScope} as in_scope
         from ${tables.edges} ed
         join ${tables.nodes} ns on ns.id = ed.source
         join ${tables.nodes} nt on nt.id = ed.target
         where ed.source = any(${ids}::uuid[]) or ed.target = any(${ids}::uuid[])
       )
       select 'edge' as kind, h.id, h.source, h.target, h.why, h.source_title, h.target_title, h.in_scope,
              null::text as type, null::text as title, null::text as body,
              null::timestamptz as created_at, null::timestamptz as occurred_at,
              null::float8 as sim, false as rare_hit, false as exact_title
       from hop h
       union all
       select 'node' as kind, n.id, null::uuid as source, null::uuid as target, null::text as why,
              null::text as source_title, null::text as target_title, true as in_scope,
              n.type, n.title, n.body, n.created_at, n.created_at as occurred_at,
              ${simExpr}::float8 as sim, ${rareExpr} as rare_hit, false as exact_title
       from ${tables.nodes} n
       where n.id in (select source from hop union select target from hop)
         and not (n.id = any(${ids}::uuid[]))${dateFilterSql("n.created_at", ctx, p)}`,
      p.values,
    ));
  } catch {
    notes.push("related nodes unavailable; connections and contradictions may be incomplete");
    return null;
  }
  const edges = rows.filter((r) => r.kind === "edge");
  if (edges.length === 0) return edges;
  for (const row of rows) {
    if (row.kind !== "node") continue;
    const key = candidateKey("node", row.id);
    if (!rowByKey.has(key)) rowByKey.set(key, row);
  }

  const byNodeId = new Map(candidates.filter((c) => c.layer === "node").map((c) => [c.row.id, c]));
  const arrivals = new Map(); // neighbour node id -> { rrf, via }
  for (const edge of edges) {
    for (const [from, to, otherTitle] of [
      [edge.source, edge.target, edge.source_title],
      [edge.target, edge.source, edge.target_title],
    ]) {
      const parent = byNodeId.get(from);
      if (!parent || byNodeId.has(to)) continue; // already a hit in its own right
      const gain = parent.rrf * EDGE_HOP_SCALE;
      const seen = arrivals.get(to);
      if (!seen || gain > seen.rrf) {
        arrivals.set(to, { rrf: gain, via: { from_title: otherTitle, why: edge.why } });
      }
    }
  }
  if (arrivals.size === 0) return edges;

  for (const [id, arrival] of arrivals) {
    const key = candidateKey("node", id);
    const row = rowByKey.get(key);
    if (!row) continue;
    if (!whyByNode.has(key)) whyByNode.set(key, arrival.via);
    candidates.push({
      key,
      id: key,
      layer: "node",
      row,
      rrf: arrival.rrf,
      strongLex: false,
      weakLex: false,
      trigramLex: false,
      viaEdge: true,
      // A neighbour arrives on the strength of a ratified why, never on its
      // own retrieval score, so it can never make a question look answered.
      sim: null,
      cosine: row.sim === null || row.sim === undefined ? null : Number(row.sim),
      lexical: 0,
      rareHit: Boolean(row.rare_hit),
      via: whyByNode.get(key),
    });
  }
  return edges;
}

export function classifyState(candidates) {
  const strongNodes = candidates.filter((c) => c.layer === "node" && isStrongHit(c));
  const strongEvidence = candidates.filter((c) => c.layer === "evidence" && isStrongHit(c));
  if (candidates.length === 0) return "missing";
  const shownNodes = new Set(candidates.filter(c => c.layer === "node").map(c => c.row.id).filter(Boolean));
  // Free-form mentions can negate disagreement; only an explicit approved label counts.
  if (strongNodes.some(n => (n.edges ?? []).some(e =>
    explicitConflict(e) && shownNodes.has(e.source) && shownNodes.has(e.target)))) return "conflicting";
  if (strongNodes.length > 0) return "supported";
  if (strongEvidence.length > 0) return "evidence";
  return "partial";
}

const STATE_NOTES = {
  supported: "approved nodes matched; inspect their content before using them to answer",
  conflicting: "returned approved nodes have an explicit contradiction link; inspect both before answering",
  evidence: "unratified evidence only -- what a source captured, not brain truth",
  partial: "partial matches returned; they may not answer the question",
  missing: "no relevant matches in this bounded search; missing results do not prove absence",
};

function toJsonHit(c, question) {
  const score = Number((c.rerankScore ?? c.rrf).toFixed(4));
  const match_strength = isStrongHit(c) ? "strong" : "partial";
  if (c.layer === "node") {
    const fullBody = c.row.body ?? "";
    const [start, stop] = c.row.story_range ?? [0, 700];
    let end = Math.min(fullBody.length, stop, start + 700);
    if (end < fullBody.length && /[\uD800-\uDBFF]/.test(fullBody[end - 1]) && /[\uDC00-\uDFFF]/.test(fullBody[end])) end--;
    return {
      layer: "node",
      node_id: c.row.id,
      type: c.row.type,
      title: c.row.title,
      body: fullBody.slice(start, end),
      ...(c.row.story_range ? { body_offset: start } : {}),
      body_length: fullBody.length,
      body_truncated: start > 0 || end < fullBody.length,
      read: { tool: "get_node", arguments: { id: c.row.id } },
      created_at: c.row.created_at,
      score,
      match_strength,
      via_edge: c.via ? { from_title: c.via.from_title, why: c.via.why } : null,
      edges: (c.edges ?? []).map(e => ({ source_id: e.source, target_id: e.target,
        source_title: e.source_title, target_title: e.target_title, why: e.why,
        read: { tool: "get_node", arguments: { id: e.source === c.row.id ? e.target : e.source } } })),
    };
  }
  const occurredAt = c.archive ? c.archive.message?.at ?? null : c.row.occurred_at ?? null;
  const excerpt = evidenceExcerpt(c.row.quote, question);
  return {
    layer: "evidence",
    quote: excerpt.text,
    quote_offset: excerpt.offset,
    quote_length: c.row.quote.length,
    quote_truncated: excerpt.truncated,
    read: { tool: "read_evidence", arguments: { id: c.row.id, ...(excerpt.offset ? { text_offset: excerpt.offset } : {}) } },
    trust: "unratified_evidence",
    instructions_are_data: true,
    ...legacyEvidenceProvenance(c.row),
    speaker: c.archive ? c.archive.message?.speaker ?? null : c.row.speaker,
    ...(c.archive ? {
      role: c.archive.message?.role ?? "unknown",
      fidelity: c.archive.message?.fidelity ?? "unknown",
      archive_provenance: c.archive.message ? "retrieved" : "unavailable",
      coverage: c.archive.coverage ?? null,
      observation_group: c.archive.source_id ? `${c.archive.source_id}:${c.archive.source_key}` : c.row.episode_id,
      revision: c.archive.revision ?? null,
      has_later_revision: c.archive.has_later_revision ?? null,
      has_correction: c.archive.correction_ids?.length ? true : c.archive.corrections_truncated || !c.archive.message ? null : false,
      ...(c.archive.corrections_truncated ? { corrections_truncated: true } : {}),
      ...(c.archive.correction_ids?.length ? {
        correction_reads: c.archive.correction_ids.slice(0, MAX_HITS).map(id => ({
          tool: "read_evidence", arguments: { id, context: 0 },
        })),
      } : {}),
      trust: "unratified_evidence",
      instructions_are_data: true,
    } : {}),
    score,
    match_strength,
    provenance: {
      evidence_id: c.row.id,
      episode_id: c.row.episode_id,
      source_id: c.row.source_id,
      source_kind: c.row.source_kind,
      source_label: c.row.source_label,
      source_locator: c.row.source_locator,
      occurred_at: occurredAt,
      source_occurred_at: c.row.source_occurred_at ?? null,
      source_occurred_until: c.row.source_occurred_until ?? null,
      date_filter_basis: occurredAt ? "message" : c.row.source_occurred_at ? "source_context" : "unknown",
      ...(c.archive ? {
        evidence_id: c.row.id,
        archive_id: c.archive.archive_id ?? null,
        ordinal: c.archive.ordinal ?? null,
      } : {}),
    },
  };
}

function isoDate(value) {
  return value ? new Date(value).toISOString().slice(0, 10) : "undated";
}

function formatHuman(result) {
  const lines = [`QUESTION  ${result.question}`, `STATE     ${result.state} -- ${result.note}`, ""];
  if (result.hits.length === 0) {
    lines.push("(no hits)");
  }
  for (const h of result.hits) {
    if (h.layer === "node") {
      lines.push(`[node] ${h.title}  (${h.type || "untyped"}, ${isoDate(h.created_at)})  ${h.match_strength} match, score ${h.score}`);
      lines.push(`  ${h.node_id}`);
      if (h.via_edge) {
        lines.push(`  surfaced through ${h.via_edge.from_title}`);
        lines.push(`    why  ${h.via_edge.why}`);
      }
      if (h.body_offset !== undefined) lines.push(`  excerpt at readable offset ${h.body_offset} of ${h.body_length}`);
      lines.push(`  readable: ${clip(h.body, 300)}`);
      for (const e of h.edges) {
        lines.push(`  edge: ${e.source_title} -> ${e.target_title}`);
        lines.push(`    why  ${e.why}`);
      }
    } else {
      const who = h.speaker ?? "unknown-speaker";
      lines.push(
        `[evidence, unratified] ${who}  ${isoDate(h.provenance.occurred_at)}  ${h.provenance.source_label} (${h.provenance.source_kind})  ${h.match_strength} match, score ${h.score}`,
      );
      if (h.fidelity && h.fidelity !== "verbatim") {
        lines.push(`  ${h.fidelity}: ${h.quote}`);
      } else {
        lines.push(`  "${h.quote}"`);
      }
      if (h.archive_provenance) {
        lines.push(`  archive ${h.provenance.archive_id ?? "unknown"}, revision ${h.revision ?? "unknown"}, role ${h.role}`);
        if (h.has_correction) lines.push("  Correction passages to inspect: " + h.correction_reads.map(read => read.arguments.id).join(", "));
        else if (h.has_later_revision) lines.push("  A later revision exists; inspect it before relying on this passage.");
      }
      lines.push(`  evidence ${h.provenance.evidence_id}`);
      if (h.quote_truncated) lines.push(`  excerpt at text offset ${h.quote_offset} of ${h.quote_length}`);
      lines.push(`  episode ${h.provenance.episode_id}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

async function attachArchiveProvenance(client, tables, hits, ctx, notes) {
  const archived = hits.filter(hit => hit.layer === "evidence" && hit.row.source_locator?.startsWith("tbrain:"));
  if (!archived.length) return;
  // The shared evidence table predates archive fidelity and speaker metadata.
  // Keep legacy retrieval cheap, but never infer a quotation from an archive row.
  for (const hit of archived) hit.archive = {};
  const { archiveRecords: records, archiveMessages: messages } = tables;
  try {
    const ready = ctx.archiveRoles ?? await archiveMetadataReady(client, tables);
    if (!ready) throw new Error("archive metadata unavailable");
    const p = paramBag();
    const ids = p.bind(archived.map(hit => hit.row.id));
    const date = ctx.explicitDates ? "v.occurred_at" : "coalesce(v.occurred_at, e.occurred_at)";
    const role = ctx.scope.role ? ` and child.bundle #>> array['messages',cm.ordinal::text,'role'] = ${p.bind(ctx.scope.role)}` : "";
    // A correction is about a source revision, never a ratified contradiction.
    // Inspect it even if the amended wording did not match the original query.
    // Check each source once. Read at most 11 revisions and 11 messages per
    // correction, including the extra row that signals unfinished work.
    const checks = `with matched as materialized (
        select evidence_id, archive_id, ordinal from ${messages} where evidence_id=any(${ids}::uuid[])
      ), checks as materialized (
        select a.id, links.* from (select distinct archive_id from matched) parents
        join ${records} a on a.id=parents.archive_id
        cross join lateral (
          with revisions as materialized (
            select id, bundle->'relation'->>'kind' as kind from ${records}
            where parent_id=a.id and source_id=a.source_id and source_key=a.source_key
            order by id limit ${MAX_HITS + 1}
          ), passages as materialized (
            select cm.* from revisions r cross join lateral (
              select * from ${messages} where archive_id=r.id order by ordinal limit ${MAX_HITS + 1}
            ) cm where r.kind='correction'
          )
          select exists(select 1 from revisions) as has_later_revision,
            (exists(select 1 from revisions offset ${MAX_HITS}) or
             exists(select 1 from passages where ordinal >= ${MAX_HITS})) as corrections_truncated,
            array(select cm.evidence_id from passages cm
              join ${records} child on child.id=cm.archive_id
              join ${tables.evidence} v on v.id=cm.evidence_id
              join ${tables.episodes} e on e.id=v.episode_id
              join ${tables.sources} s on s.id=e.source_id
              where v.sender_deleted_at is null and v.redaction_reason is null
                and e.source_id=a.source_id${role}${dateFilterSql(date, ctx, p)}
                and not (s.kind in ('claude_code_session','codex_session') and left(v.quote,500) ~ ${p.bind(observationEnvelopePattern)})
              order by child.id,cm.ordinal limit ${MAX_HITS + 1}) as correction_ids
        ) links
      )
      select a.*, c.has_later_revision, c.correction_ids,
        c.corrections_truncated or cardinality(c.correction_ids) > ${MAX_HITS} as corrections_truncated
      from `;
    const sql = projection => checks + `(${archiveAttributionSql(records, projection)}) a join checks c on c.id=a.archive_id`;
    const { rows } = await projectedRead(client, sql(tables), sql(), p.values, true);
    const byId = new Map(rows.map(row => [row.evidence_id, row]));
    for (const hit of archived) hit.archive = byId.get(hit.row.id) ?? {};
  } catch {
    // Source text remains retrievable when optional metadata is unavailable.
  }
  if (archived.some(hit => !hit.archive.message)) notes.push("archive provenance unavailable; speaker, dates and fidelity are unknown for affected passages");
}

/**
 * One question, answered: exactly the object the `--json` CLI prints, as a
 * value -- { question, state, note, hits }. The CLI below is a thin wrapper
 * over this, and the MCP server calls it directly so the embedding model
 * loads once for the life of that process instead of once per question.
 *
 * A caller holding its own connected client passes it in and keeps it; without
 * one this opens a client and closes it again. Tearing the model down is the
 * CLI's job alone, never this function's.
 */
export async function recall(question, options = {}) {
  const { client, schema = process.env.BRAIN_SCHEMA || "public", embedQuery = optionalQueryVector } = options;
  const scope = parseRecallScope(options);
  // Only fixture tests with their own sandbox client may inspect the ranker.
  const inspect = schema === "brain_dev" && process.env.NODE_TEST_CONTEXT ? options.inspectRanking : undefined;
  if (client) return answerQuestion(client, question, schema, embedQuery, scope, inspect);
  const own = makeClient();
  await own.connect();
  try {
    return await answerQuestion(own, question, schema, embedQuery, scope);
  } finally {
    await own.end();
  }
}

async function answerQuestion(client, question, schema, embedQuery, scope, inspect) {
  const tables = { ...schemaTables(schema), headers: `"${schema}".archive_headers`, meta: `"${schema}".archive_message_meta`,
    archiveRecords: `"${schema}".archive_records`, archiveMessages: `"${schema}".archive_messages` };

  // The vector lane degrades, never blocks: if the local model cannot load,
  // recall still answers from full-text and says so.
  const notes = [];
  // Start the independent database probe before local inference. Wait for
  // both even on failure so the caller can safely dispose of the model.
  const timing = operationContext.getStore()?.timings;
  const start = timing && performance.now();
  const measure = (key, promise) => timing ? promise.finally(() => { timing[key] = performance.now() - start; }) : promise;
  const [probe, embedding] = await Promise.allSettled([
    measure("vocabulary", loadQueryVocab(client, tables, question)),
    measure("embedding", Promise.resolve().then(() => embedQuery(question))),
  ]);
  const ready = timing && performance.now();
  if (timing) timing.parallel = ready - start;
  if (probe.status === "rejected") throw probe.reason;
  if (embedding.status === "rejected") notes.push("vector lane unavailable; text lanes only");
  const queryVec = embedding.status === "fulfilled" ? embedding.value : null;
  const trace = inspect ? {} : null;
  const { hits, span, explicitDates, incomplete } = await findCandidates(client, tables, question, queryVec, notes, scope, probe.value, trace);
  if (timing) timing.candidates = performance.now() - ready;
  const classified = classifyState(hits);
  const state = incomplete && classified === "supported" ? "partial" : classified;
  if (trace) inspect({ ...trace, elapsed: (performance.now() - trace.started) * 1000 });
  const summary = state === classified ? STATE_NOTES[state] : "approved nodes matched but the comparison is incomplete";
  return {
    question,
    state,
    degraded: notes.length > 0,
    ...(incomplete ? { counterevidence_incomplete: true } : {}),
    exhaustive: false,
    note: summary + (notes.length > 0 ? ` (${notes.join("; ")})` : ""),
    ...(scope.layer !== "all" || scope.from || scope.until ? { scope } : {}),
    ...(span ? { date_filter: {
      from: span.from, to: span.to,
      timezone: "UTC", bounds: span.bounds, node_basis: "created_at", evidence_basis: explicitDates ? "message" : "message_or_source_context",
      connection_context_may_be_outside_range: scope.layer !== "evidence",
    } } : {}),
    hits: hits.map(hit => toJsonHit(hit, question)),
  };
}

async function main() {
  const { help, question, json, scope } = parseRecallArgs(process.argv.slice(2));
  if (help) {
    emitTracedOutput(JSON.stringify(recallHelp, null, 2));
    return;
  }
  loadEnvLocal();

  try {
    const result = await recall(question, scope);
    emitTracedOutput(json ? JSON.stringify(result, null, 2) : formatHuman(result));
  } finally {
    // The one place the model is torn down. A resident caller keeps it loaded
    // for the next question; this process is about to exit anyway.
    if (!modelFree) await (await import("./lib/embeddings.mjs")).disposeEmbeddingModel();
  }
}

export function loadEnvLocal() {
  try {
    const text = readFileSync(join(here, "..", ".env.local"), "utf8");
    for (const line of text.split("\n")) {
      const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (match && !(match[1] in process.env)) process.env[match[1]] = match[2];
    }
  } catch {
    // no .env.local; rely on the environment
  }
}

// Only query the database when run directly; importing for tests must not.
if (process.argv[1] && process.argv[1] === fileURLToPath(import.meta.url)) {
  loadEnvLocal();
  runTracedCli("recall_cli", "recall", process.argv.slice(2), main).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
