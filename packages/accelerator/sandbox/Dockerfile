# What the agent and the checks run in. The full Node image, because it includes git.
FROM node:22-bookworm
ARG CLAUDE_CODE_VERSION
# The optional "ca" secret is for networks that inspect TLS. It isn't kept in the image.
RUN --mount=type=secret,id=ca NODE_EXTRA_CA_CERTS=/run/secrets/ca npm install -g --no-fund --no-audit @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}
