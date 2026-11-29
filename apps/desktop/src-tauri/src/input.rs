use std::time::Duration;

use mango_client::Client;
use mango_protocol::session::{Session, SessionId, SessionRequest, SessionResponse};
use tokio::sync::mpsc;

use crate::place::{Connector, RETRY};

const INPUT_QUEUE: usize = 256;
const MAX_INPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub struct InputChunk {
    pub session: SessionId,
    pub bytes: Vec<u8>,
}

pub fn start(connector: Connector) -> mpsc::Sender<InputChunk> {
    let (sender, chunks) = mpsc::channel(INPUT_QUEUE);
    tokio::spawn(deliver(connector, chunks));
    sender
}

enum Stop {
    Closed,
    Broken { progressed: bool },
}

async fn deliver(connector: Connector, mut chunks: mpsc::Receiver<InputChunk>) {
    let mut unsent = Vec::new();
    let mut retried = false;
    let mut unreachable = false;
    loop {
        let flowing = match connector.connect().await {
            Ok(mut client) => {
                if unreachable {
                    unreachable = false;
                    while chunks.try_recv().is_ok() {}
                }
                match forward(&mut client, &mut chunks, &mut unsent).await {
                    Stop::Closed => false,
                    Stop::Broken { progressed } if progressed || !retried => {
                        retried = !progressed;
                        true
                    }
                    Stop::Broken { .. } => {
                        retried = false;
                        unsent.clear();
                        discard_for(&mut chunks, RETRY).await
                    }
                }
            }
            Err(_) => {
                retried = false;
                unreachable = true;
                unsent.clear();
                discard_for(&mut chunks, RETRY).await
            }
        };
        if !flowing {
            return;
        }
    }
}

async fn forward(
    client: &mut Client,
    chunks: &mut mpsc::Receiver<InputChunk>,
    unsent: &mut Vec<InputChunk>,
) -> Stop {
    let mut progressed = false;
    loop {
        if unsent.is_empty() {
            let Some(first) = chunks.recv().await else {
                return Stop::Closed;
            };
            *unsent = coalesce(first, chunks);
        }
        while let Some(chunk) = unsent.first() {
            let request = SessionRequest::Input {
                session: chunk.session,
                bytes: chunk.bytes.clone(),
            };
            match client.request::<Session>(request).await {
                Ok(SessionResponse::Accepted | SessionResponse::Error(_)) => {}
                Ok(_) => eprintln!("input: unexpected response"),
                Err(error) => {
                    eprintln!("input connection lost, resending on a new one: {error}");
                    return Stop::Broken { progressed };
                }
            }
            unsent.remove(0);
            progressed = true;
        }
    }
}

async fn discard_for(chunks: &mut mpsc::Receiver<InputChunk>, wait: Duration) -> bool {
    let deadline = tokio::time::sleep(wait);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            () = &mut deadline => return true,
            chunk = chunks.recv() => if chunk.is_none() {
                return false;
            },
        }
    }
}

fn coalesce(first: InputChunk, chunks: &mut mpsc::Receiver<InputChunk>) -> Vec<InputChunk> {
    let mut batch = Vec::new();
    append(&mut batch, first);
    while let Ok(next) = chunks.try_recv() {
        append(&mut batch, next);
    }
    batch
}

fn append(batch: &mut Vec<InputChunk>, chunk: InputChunk) {
    for piece in chunk.bytes.chunks(MAX_INPUT_BYTES) {
        match batch.last_mut() {
            Some(last)
                if last.session == chunk.session
                    && last.bytes.len() + piece.len() <= MAX_INPUT_BYTES =>
            {
                last.bytes.extend_from_slice(piece);
            }
            _ => batch.push(InputChunk {
                session: chunk.session,
                bytes: piece.to_vec(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn coalesced_input_stays_within_the_frame_budget() {
        let (sender, mut chunks) = mpsc::channel(8);
        let session = SessionId(1);
        let pieces: Vec<Vec<u8>> = [40_000, 40_000, 200_000]
            .iter()
            .enumerate()
            .map(|(index, length)| vec![u8::try_from(index).unwrap(); *length])
            .collect();
        for piece in &pieces[1..] {
            sender
                .send(InputChunk {
                    session,
                    bytes: piece.clone(),
                })
                .await
                .unwrap();
        }
        let first = InputChunk {
            session,
            bytes: pieces[0].clone(),
        };
        let batch = coalesce(first, &mut chunks);
        assert!(
            batch
                .iter()
                .all(|chunk| chunk.bytes.len() <= MAX_INPUT_BYTES)
        );
        let joined: Vec<u8> = batch.into_iter().flat_map(|chunk| chunk.bytes).collect();
        assert_eq!(joined, pieces.concat());
    }
}
