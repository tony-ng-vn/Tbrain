//! Caller-supplied local graphs only. No sockets, files, credentials or write path.
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Write};
use tbrain_core::{Edge, Graph, Hit, Mode, Node, Search, Walker};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Search {
        q: String,
        mode: Option<Mode>,
        kind: Option<String>,
        limit: Option<usize>,
        #[serde(default)]
        preview: bool,
    },
    Node {
        id: String,
    },
    Neighbors {
        id: String,
    },
    Path {
        from: String,
        to: String,
        hops: usize,
    },
    Preview {
        id: String,
        body: String,
    },
    Discard {
        id: String,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
enum Response<'a> {
    Ready { ready: bool },
    Search { hits: Vec<Hit<'a>> },
    Node { node: &'a Node },
    Neighbors { edges: Vec<&'a Edge> },
    Path { path: Option<Vec<&'a Edge>> },
    Draft { saved: bool, preview: bool },
    Error { error: &'static str },
}

fn answer<'a>(
    req: Request,
    graph: &'a Graph,
    search: &mut Search<'a>,
    walk: &mut Walker<'a>,
) -> Result<Response<'a>, &'static str> {
    Ok(match req {
        Request::Node { id } => Response::Node {
            node: graph.node(&id)?,
        },
        Request::Neighbors { id } => Response::Neighbors {
            edges: graph.neighbors(&id)?.collect(),
        },
        Request::Path { from, to, hops } => Response::Path {
            path: walk.path(&from, &to, hops)?,
        },
        Request::Search {
            q,
            mode,
            kind,
            limit,
            preview,
        } => {
            let limit = limit.unwrap_or(10);
            if limit > 100 || q.len() > 4096 {
                return Err("query or limit too large");
            }
            Response::Search {
                hits: search.query(
                    &q,
                    mode.unwrap_or(Mode::Exact),
                    limit,
                    kind.as_deref(),
                    preview,
                ),
            }
        }
        Request::Preview { id, body } => {
            search.preview(&id, Some(&body))?;
            Response::Draft {
                saved: false,
                preview: true,
            }
        }
        Request::Discard { id } => {
            search.preview(&id, None)?;
            Response::Draft {
                saved: false,
                preview: false,
            }
        }
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
enum Frame {
    Load {
        revision: u64,
        nodes: Vec<Node>,
        edges: Vec<Edge>,
    },
    Read {
        revision: u64,
        request: Request,
    },
}

#[derive(Serialize)]
struct Reply<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<u64>,
    #[serde(flatten)]
    response: Response<'a>,
}

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let tagged = match args.next().as_deref() {
        None => false,
        Some("--revisioned") if args.next().is_none() => true,
        _ => return Err(io::Error::other("usage: tbrain-snapshot [--revisioned]")),
    };
    let mut lines = io::stdin().lock().lines();
    let mut output = io::BufWriter::new(io::stdout().lock());
    let mut send = |revision, response: Response<'_>| -> io::Result<()> {
        serde_json::to_writer(&mut output, &Reply { revision, response })?;
        writeln!(output)?;
        output.flush()
    };
    let mut revision = None;
    let mut graph = if tagged {
        Graph::build(vec![], vec![])
    } else {
        Graph::parse(lines.next().transpose()?.unwrap_or_default().as_bytes())
    }
    .map_err(io::Error::other)?;
    let mut walk = graph.walker();
    let mut search = Search::new(&graph);
    if !tagged {
        send(None, Response::Ready { ready: true })?;
    }
    for line in lines {
        let line = line?;
        let req = if tagged {
            // Fail closed: a missed revision or invalid reload invalidates the session.
            let stale = || io::Error::other("fresh snapshot required");
            match serde_json::from_str(&line).map_err(|_| stale())? {
                Frame::Load {
                    revision: v,
                    nodes,
                    edges,
                } if v > revision.unwrap_or(0) => {
                    drop((line, walk, search));
                    drop(graph);
                    graph = Graph::build(nodes, edges).map_err(|_| stale())?;
                    walk = graph.walker();
                    search = Search::new(&graph);
                    revision = Some(v);
                    send(revision, Response::Ready { ready: true })?;
                    continue;
                }
                Frame::Read {
                    revision: v,
                    request,
                } if Some(v) == revision => match request {
                    Request::Node { .. }
                    | Request::Neighbors { .. }
                    | Request::Path { .. }
                    | Request::Search { preview: false, .. } => Ok(request),
                    _ => return Err(stale()),
                },
                _ => return Err(stale()),
            }
        } else {
            serde_json::from_str(&line).map_err(|_| "invalid request")
        };
        let response = req.and_then(|r| answer(r, &graph, &mut search, &mut walk));
        send(
            revision,
            response.unwrap_or_else(|error| Response::Error { error }),
        )?;
    }
    Ok(())
}
