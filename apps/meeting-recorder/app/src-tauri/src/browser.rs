//! Lets the user answer a question of the app on a web page. The browser hands the answer to a port of
//! this PC (RFC 8252), and only this app can use it (RFC 7636).

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{Duration, Instant};

use anyhow::{Result, bail, ensure};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use reqwest::Url;
use sha2::{Digest, Sha256};

use crate::language::Language;

const PATIENCE: Duration = Duration::from_secs(300);

pub struct Question<'a> {
    pub page: &'a str,
    /// What the page needs beside where to answer.
    pub params: &'a [(&'a str, &'a str)],
    /// Where the browser comes back to on this PC.
    pub path: &'a str,
    /// What the user reads there once they agreed.
    pub agreed: &'a str,
    pub refused: &'a str,
    pub language: Language,
}

/// What a server exchanges for the tokens.
pub struct Grant {
    pub code: String,
    pub verifier: String,
    pub redirect: String,
}

impl Question<'_> {
    /// Returns once the user has answered, with nothing when they refused. `open` shows a page in the browser, and `cancelled` is asked
    /// again and again.
    pub fn ask(
        &self,
        open: impl FnOnce(&str) -> Result<()>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Option<Grant>> {
        let door = TcpListener::bind("127.0.0.1:0")?;
        let redirect = format!("http://127.0.0.1:{}{}", door.local_addr()?.port(), self.path);
        let (verifier, state) = (secret() + &secret(), secret());
        let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier));
        let own = [
            ("response_type", "code"),
            ("redirect_uri", &redirect),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
        ];
        open(Url::parse_with_params(self.page, self.params.iter().chain(&own))?.as_str())?;
        let code = self.wait_for_code(&door, &state, cancelled)?;
        Ok(code.map(|code| Grant { code, verifier, redirect }))
    }

    fn wait_for_code(
        &self,
        door: &TcpListener,
        state: &str,
        cancelled: impl Fn() -> bool,
    ) -> Result<Option<String>> {
        door.set_nonblocking(true)?;
        let until = Instant::now() + PATIENCE;
        while Instant::now() < until {
            ensure!(!cancelled(), "the user stopped the sign-in");
            match door.accept() {
                // Other pages and programs may knock too.
                Ok((stream, _)) => match self.answer(stream, state) {
                    Ok(Some(code)) => return Ok(code),
                    Ok(None) => {}
                    Err(error) => eprintln!("cannot answer the browser: {error:#}"),
                },
                Err(error) if error.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(100));
                }
                Err(error) => return Err(error.into()),
            }
        }
        bail!("the sign-in took too long")
    }

    /// Answers none when the browser was not sent by the page, and no code when the user refused.
    fn answer(&self, mut stream: TcpStream, state: &str) -> Result<Option<Option<String>>> {
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        let mut request = Vec::new();
        let mut part = [0; 2048];
        while !request.windows(4).any(|end| end == b"\r\n\r\n") && request.len() < 16_384 {
            match stream.read(&mut part)? {
                0 => break,
                read => request.extend_from_slice(&part[..read]),
            }
        }
        let request = String::from_utf8_lossy(&request);
        let target = request.split(' ').nth(1).unwrap_or("/");
        let url = Url::parse("http://127.0.0.1")?.join(target)?;
        let value =
            |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
        let is_ours = value("state").as_deref() == Some(state);
        let code = value("code");
        let (status, text) = match (is_ours, &code) {
            (true, Some(_)) => ("200 OK", self.agreed),
            (true, None) => ("200 OK", self.refused),
            _ => ("404 Not Found", ""),
        };
        let page = format!(
            "<!doctype html><html lang={}><meta charset=utf-8><meta name=viewport content='width=device-width'>\
             <title>Artifact Share</title><body style='font:16px/1.8 system-ui;max-width:32em;margin:20vh auto;padding:0 24px'>\
             <p>{text}</p>",
            self.language.pick("ja", "en")
        );
        write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
             Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
            page.len()
        )?;
        Ok(is_ours.then_some(code))
    }
}

fn secret() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
