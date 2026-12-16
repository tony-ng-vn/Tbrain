//! One local graph per process. No sockets, files, credentials or write path.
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
    line: &str,
    graph: &'a Graph,
    search: &mut Search<'a>,
    walk: &mut Walker<'a>,
) -> Result<Response<'a>, &'static str> {
    let req = serde_json::from_str(line).map_err(|_| "invalid request")?;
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

fn main() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::BufWriter::new(io::stdout().lock());
    let mut send = |response: Response<'_>| -> io::Result<()> {
        serde_json::to_writer(&mut output, &response)?;
        writeln!(output)?;
        output.flush()
    };
    let mut line = String::new();
    input.read_line(&mut line)?;
    let graph = Graph::parse(line.as_bytes()).map_err(io::Error::other)?;
    drop(line);
    let mut walk = graph.walker();
    let mut search = Search::new(&graph);
    send(Response::Ready { ready: true })?;
    for line in input.lines() {
        send(
            answer(&line?, &graph, &mut search, &mut walk)
                .unwrap_or_else(|error| Response::Error { error }),
        )?;
    }
    Ok(())
}
