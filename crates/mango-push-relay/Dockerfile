FROM rust:1.99-slim-trixie AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p mango-push-relay

FROM debian:trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home relay
COPY --from=build /src/target/release/mango-push-relay /usr/local/bin/mango-push-relay
USER relay
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/mango-push-relay"]
