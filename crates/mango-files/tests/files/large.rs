use std::fs::File;
use std::io::{BufWriter, Read, Write};
use std::path::Path;

use mango_files::family::{EntryKind, FilesRequest, FilesResponse, MAX_CHUNK};

use crate::support::{Host, read};

const BLOCK: usize = MAX_CHUNK as usize;
const BLOCKS: u64 = 200;
const SIZE: u64 = BLOCKS * BLOCK as u64;
const HALF: u64 = BLOCKS / 2;

fn block(index: u64) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15 ^ (index + 1).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let mut bytes = Vec::with_capacity(BLOCK);
    while bytes.len() < BLOCK {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        bytes.extend_from_slice(&state.to_le_bytes());
    }
    bytes
}

fn write_blocks(path: &Path) {
    let mut file = BufWriter::new(File::create(path).unwrap());
    for index in 0..BLOCKS {
        file.write_all(&block(index)).unwrap();
    }
    file.into_inner().unwrap().sync_all().unwrap();
}

fn assert_blocks(path: &Path) {
    let mut file = File::open(path).unwrap();
    let mut bytes = vec![0; BLOCK];
    for index in 0..BLOCKS {
        file.read_exact(&mut bytes).unwrap();
        assert!(bytes == block(index), "block {index} differs");
    }
    assert_eq!(file.read(&mut bytes).unwrap(), 0);
}

#[tokio::test]
async fn a_200_mib_file_downloads_byte_identical_across_a_reconnect() {
    let mut host = Host::start().await;
    let source = host.work.join("source.bin");
    write_blocks(&source);

    let mut offset = 0;
    for index in 0..BLOCKS {
        if index == HALF {
            host.reconnect().await;
        }
        let FilesResponse::Chunk(bytes) = host.call(read(&source, offset, MAX_CHUNK)).await else {
            panic!("read failed at {offset}");
        };
        assert!(bytes == block(index), "block {index} differs");
        offset += bytes.len() as u64;
    }
    let end = host.call(read(&source, offset, MAX_CHUNK)).await;

    assert_eq!(offset, SIZE);
    assert_eq!(end, FilesResponse::Chunk(Vec::new()));
}

#[tokio::test]
async fn a_200_mib_file_uploads_byte_identical_across_a_daemon_restart() {
    let mut host = Host::start().await;
    let path = host.work.join("uploaded.bin");
    let upload = host.start_upload(&path, SIZE).await;
    for index in 0..HALF {
        host.send(upload, index * BLOCK as u64, &block(index)).await;
    }

    let mut host = host.restart().await;
    let FilesResponse::Upload(resumed) = host.call(FilesRequest::UploadStatus { upload }).await
    else {
        panic!("status failed after restart");
    };
    assert_eq!(resumed.received, HALF * BLOCK as u64);
    assert!(!path.exists());
    for index in resumed.received / BLOCK as u64..BLOCKS {
        host.send(upload, index * BLOCK as u64, &block(index)).await;
    }
    let committed = host.call(FilesRequest::UploadCommit { upload }).await;

    let FilesResponse::Entry(entry) = committed else {
        panic!("commit failed: {committed:?}");
    };
    assert_eq!((entry.kind, entry.size), (EntryKind::File, SIZE));
    assert_blocks(&path);
}
