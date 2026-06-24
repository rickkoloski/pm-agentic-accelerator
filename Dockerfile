# Agentic Startup Accelerator — participant portal.
# The app is a single HTML page served by a zero-dependency Node proxy (server.js),
# so the image needs nothing but Node and the source — no `npm install`.
FROM node:22-alpine

WORKDIR /app

# Copy the app (see .dockerignore for what's excluded).
COPY . .

# Defaults — override at run time (docker run -e / compose environment).
ENV PORT=8080 \
    BACKEND=https://dev.dsiloed.com \
    TENANT=harmoniq \
    PROVISIONING_KEY=orch-demo-key

EXPOSE 8080

# Run as the unprivileged user that the node image already provides.
USER node

# Liveness: the proxy always serves /config.js.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||8080)+'/config.js',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "server.js"]
