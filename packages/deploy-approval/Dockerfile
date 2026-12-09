FROM oven/bun:1.4-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa
WORKDIR /app
COPY --chown=bun:bun packages/deploy-approval/src ./src
USER bun
ENV BIND_ADDRESS=0.0.0.0 PORT=3080
EXPOSE 3080
CMD ["bun", "src/index.ts"]
