import { config } from "./config.js";
import { createEdgeServer } from "./http.js";
import { log } from "./log.js";

const { server, shutdown } = createEdgeServer();

server.listen(config.port, "0.0.0.0", () =>
  log(`listening on :${config.port}/media`),
);

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
