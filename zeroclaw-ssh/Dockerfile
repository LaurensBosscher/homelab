# Lean ZeroClaw for the X96 (arm64): upstream's Debian variant plus an SSH
# client. The full tools image (zeroclaw/) is too large for a 4 GB box.
# The pushed image is tagged with this FROM tag (build-zeroclaw-ssh.yml).
FROM ghcr.io/zeroclaw-labs/zeroclaw:v0.8.6-debian

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-client \
 && rm -rf /var/lib/apt/lists/*
