FROM ghcr.io/astral-sh/uv:0.14.0 AS uv

FROM python:3.15-alpine

COPY --from=uv /uv /usr/local/bin/uv
RUN uv pip install --system --no-cache bleak==3.1.0 paho-mqtt==2.1.0

WORKDIR /app
