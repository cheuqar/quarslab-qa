FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /opt/expense-demo
COPY examples/expenses/server.mjs examples/expenses/style.css ./
RUN mkdir /data && chown node:node /data
ENV EXPENSE_DEMO_DATA=/data EXPENSE_DEMO_HOST=0.0.0.0
USER node
CMD ["node", "server.mjs"]
