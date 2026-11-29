use tokio::io::{AsyncRead, AsyncWrite};
use tokio_util::codec::{Framed, LengthDelimitedCodec};

pub const MAX_FRAME_LENGTH: usize = 16 * 1024 * 1024;

pub type Channel<S> = Framed<S, LengthDelimitedCodec>;

pub fn channel<S: AsyncRead + AsyncWrite>(stream: S) -> Channel<S> {
    let codec = LengthDelimitedCodec::builder()
        .max_frame_length(MAX_FRAME_LENGTH)
        .new_codec();
    Framed::new(stream, codec)
}
