//! One graph per request byte on a private pipe. No graph data is cached.
use native_tls::TlsConnector;
use postgres::config::{Config, Host, SslMode};
use postgres_native_tls::MakeTlsConnector;
use std::{
    env,
    error::Error,
    io::{self, Read, Write},
    process::ExitCode,
    time::Duration,
};

const GRAPH: &str = include_str!("../../../lib/read-graph.sql");

fn config(url: &str) -> Result<Config, postgres::Error> {
    let mut db: Config = url.parse()?;
    // Native TLS verifies the certificate chain and host. Never negotiate
    // down to plaintext outside a single, unambiguous loopback target.
    let local = matches!(db.get_hosts(), [Host::Tcp(h)] if matches!(h.as_str(), "127.0.0.1" | "::1" | "localhost"))
        && db.get_hostaddrs().is_empty();
    if !local {
        db.ssl_mode(SslMode::Require);
    }
    if db.get_connect_timeout().is_none() {
        db.connect_timeout(Duration::from_secs(10));
    }
    db.application_name("tbrain-graph");
    Ok(db)
}

fn serve() -> Result<(), Box<dyn Error>> {
    // EOF cancels even a blocked connect/query if the parent disappears.
    let (send, requests) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for byte in io::stdin().lock().bytes() {
            if !matches!(byte, Ok(b'G')) || send.try_send(()).is_err() {
                std::process::exit(1);
            }
        }
        std::process::exit(0);
    });
    let tls = MakeTlsConnector::new(TlsConnector::new()?);
    let mut db = config(&env::var("DATABASE_URL")?)?.connect(tls)?;
    let mut out = io::stdout().lock();
    for () in requests {
        let row = db.query_typed_one(GRAPH, &[])?;
        let json: &str = row.try_get(0)?;
        if json.len() > 128 * 1024 * 1024 {
            return Err("graph exceeds the response limit".into());
        }
        // row_to_json escapes embedded newlines in user text.
        writeln!(out, "{json}")?;
        out.flush()?;
    }
    Ok(())
}

fn main() -> ExitCode {
    // Driver errors may include credentials or graph contents.
    if serve().is_err() {
        eprintln!("Could not read the graph.");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_plaintext_fallback_for_remote_or_explicit_tls() {
        for address in [
            "db.example/brain",
            "db.example/brain?sslmode=disable",
            "127.0.0.1/brain?sslmode=require",
            "localhost/brain?hostaddr=192.0.2.1",
        ] {
            let db = config(&format!("postgresql://{address}")).unwrap();
            assert_eq!(db.get_ssl_mode(), SslMode::Require);
        }
    }
}
