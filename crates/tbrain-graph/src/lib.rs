use native_tls::TlsConnector;
use postgres::config::{Config, Host, SslMode};
use postgres_native_tls::MakeTlsConnector;
use std::{env, error::Error, time::Duration};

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

pub fn connect() -> Result<postgres::Client, Box<dyn Error>> {
    let tls = MakeTlsConnector::new(TlsConnector::new()?);
    Ok(config(&env::var("DATABASE_URL")?)?.connect(tls)?)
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
