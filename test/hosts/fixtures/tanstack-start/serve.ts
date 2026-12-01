import server from "./dist/server/server.js";

const port = Number(process.env.PORT ?? "3000");
const hostname = process.env.HOST ?? "127.0.0.1";

const srv = Bun.serve({
  hostname,
  port,
  fetch: (request) => server.fetch(request),
});

console.log(`READY http://${hostname}:${srv.port}`);
