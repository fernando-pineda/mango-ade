use std::io;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};

const MAX_MESSAGE: u64 = 256 << 20;
const FIN: u8 = 0x80;
const MASKED: u8 = 0x80;
const CONTINUATION: u8 = 0x0;
const TEXT: u8 = 0x1;
const BINARY: u8 = 0x2;
const CLOSE: u8 = 0x8;
const PING: u8 = 0x9;
const PONG: u8 = 0xA;

pub struct Reader<R>(R);

pub struct Writer<W>(W);

pub async fn connect(
    url: &str,
) -> io::Result<(Reader<BufReader<OwnedReadHalf>>, Writer<OwnedWriteHalf>)> {
    let address = url
        .strip_prefix("ws://")
        .ok_or_else(|| invalid(format!("{url} is not a ws:// address")))?;
    let (host, path) = address
        .split_once('/')
        .map_or((address, String::from("/")), |(host, path)| {
            (host, format!("/{path}"))
        });
    let stream = TcpStream::connect(host).await?;
    stream.set_nodelay(true)?;
    let (read, mut write) = stream.into_split();
    let key = STANDARD.encode(random::<16>()?);
    write
        .write_all(
            format!(
                "GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
            )
            .as_bytes(),
        )
        .await?;
    let mut reader = BufReader::new(read);
    let mut status = String::new();
    reader.read_line(&mut status).await?;
    if !status.starts_with("HTTP/1.1 101") {
        return Err(invalid(format!(
            "the DevTools endpoint refused the upgrade: {}",
            status.trim()
        )));
    }
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).await? == 0 || header == "\r\n" {
            break;
        }
    }
    Ok((Reader(reader), Writer(write)))
}

impl<R: AsyncRead + Unpin> Reader<R> {
    pub async fn message(&mut self) -> io::Result<Option<Vec<u8>>> {
        let mut message = Vec::new();
        loop {
            let mut head = [0u8; 2];
            match self.0.read_exact(&mut head).await {
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
                read => read?,
            };
            let length = match u64::from(head[1] & !MASKED) {
                126 => u64::from(self.0.read_u16().await?),
                127 => self.0.read_u64().await?,
                length => length,
            };
            let mask = if head[1] & MASKED == 0 {
                None
            } else {
                let mut mask = [0u8; 4];
                self.0.read_exact(&mut mask).await?;
                Some(mask)
            };
            if length
                .checked_add(message.len() as u64)
                .is_none_or(|total| total > MAX_MESSAGE)
            {
                return Err(invalid(format!(
                    "DevTools message larger than {MAX_MESSAGE} bytes"
                )));
            }
            let mut payload = vec![0; length as usize];
            self.0.read_exact(&mut payload).await?;
            if let Some(mask) = mask {
                apply(&mut payload, mask);
            }
            match head[0] & 0x0F {
                CLOSE => return Ok(None),
                PING | PONG => {}
                CONTINUATION | TEXT | BINARY => {
                    message.extend_from_slice(&payload);
                    if head[0] & FIN != 0 {
                        return Ok(Some(message));
                    }
                }
                opcode => return Err(invalid(format!("unknown WebSocket opcode {opcode}"))),
            }
        }
    }
}

impl<W: AsyncWrite + Unpin> Writer<W> {
    pub async fn send(&mut self, payload: &[u8]) -> io::Result<()> {
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(FIN | TEXT);
        match payload.len() {
            length @ 0..126 => frame.push(MASKED | length as u8),
            length @ 126..=0xFFFF => {
                frame.push(MASKED | 126);
                frame.extend_from_slice(&(length as u16).to_be_bytes());
            }
            length => {
                frame.push(MASKED | 127);
                frame.extend_from_slice(&(length as u64).to_be_bytes());
            }
        }
        let mask = random::<4>()?;
        frame.extend_from_slice(&mask);
        let start = frame.len();
        frame.extend_from_slice(payload);
        apply(&mut frame[start..], mask);
        self.0.write_all(&frame).await
    }
}

fn apply(payload: &mut [u8], mask: [u8; 4]) {
    for (index, byte) in payload.iter_mut().enumerate() {
        *byte ^= mask[index % 4];
    }
}

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes)
}

fn invalid(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use tokio::io::duplex;

    use super::*;

    fn server_frame(first: u8, payload: &[u8]) -> Vec<u8> {
        let mut frame = vec![first];
        match payload.len() {
            length @ 0..126 => frame.push(length as u8),
            length @ 126..=0xFFFF => {
                frame.push(126);
                frame.extend_from_slice(&(length as u16).to_be_bytes());
            }
            length => {
                frame.push(127);
                frame.extend_from_slice(&(length as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(payload);
        frame
    }

    #[tokio::test]
    async fn client_frames_are_masked_text_with_every_length_form() {
        for length in [5, 300, 70_000] {
            let (client, mut server) = duplex(1 << 20);
            let payload = vec![b'x'; length];
            Writer(client).send(&payload).await.unwrap();
            let mut head = [0u8; 2];
            server.read_exact(&mut head).await.unwrap();
            assert_eq!(head[0], FIN | TEXT);
            assert_ne!(head[1] & MASKED, 0);
            let read = match head[1] & !MASKED {
                126 => u64::from(server.read_u16().await.unwrap()),
                127 => server.read_u64().await.unwrap(),
                short => u64::from(short),
            };
            assert_eq!(read, length as u64);
            let mut mask = [0u8; 4];
            server.read_exact(&mut mask).await.unwrap();
            let mut body = vec![0; length];
            server.read_exact(&mut body).await.unwrap();
            apply(&mut body, mask);
            assert_eq!(body, payload);
        }
    }

    #[tokio::test]
    async fn server_messages_join_fragments_and_skip_control_frames() {
        let (mut server, client) = duplex(1 << 20);
        let big = vec![b'y'; 70_000];
        let mut bytes = server_frame(TEXT, b"{\"a\":");
        bytes.extend(server_frame(FIN | PING, b"hi"));
        bytes.extend(server_frame(FIN | CONTINUATION, b"1}"));
        bytes.extend(server_frame(FIN | TEXT, &big));
        bytes.extend(server_frame(FIN | CLOSE, b""));
        server.write_all(&bytes).await.unwrap();
        let mut reader = Reader(client);
        assert_eq!(reader.message().await.unwrap().unwrap(), b"{\"a\":1}");
        assert_eq!(reader.message().await.unwrap().unwrap(), big);
        assert_eq!(reader.message().await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_closed_stream_ends_the_reader() {
        let (server, client) = duplex(64);
        drop(server);
        assert_eq!(Reader(client).message().await.unwrap(), None);
    }
}
