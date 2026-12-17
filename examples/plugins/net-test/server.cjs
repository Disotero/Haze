// Local test server for the net-test example plugin: node server.cjs
// Listens on 127.0.0.1:4599 only; logs every request so the battery's
// traffic is visible while learning.
const http = require("http");
const srv = http.createServer((req, res) => {
  console.log(req.method, req.url);
  const u = new URL(req.url, "http://127.0.0.1:4599");
  const send = (code, body, type = "text/plain; charset=utf-8", extra = {}) => {
    res.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*", ...extra });
    res.end(body);
  };
  if (u.pathname === "/text") return send(200, "hello from bridge");
  if (u.pathname === "/json") return send(200, JSON.stringify({ rate: 42 }), "application/json");
  if (u.pathname === "/binary") return send(200, Buffer.from([1, 2, 3, 4, 0, 6, 7, 255]), "application/octet-stream");
  if (u.pathname === "/redirect") return send(302, "", "text/plain", { Location: "http://127.0.0.1:4599/text" });
  const m = u.pathname.match(/^\/status\/(\d+)$/);
  if (m) return send(Number(m[1]), `problem-${m[1]}`);
  if (u.pathname === "/echo") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () =>
      send(200, JSON.stringify({ auth: req.headers.authorization || "", custom: req.headers["x-custom"] || "", body, method: req.method }), "application/json")
    );
    return;
  }
  send(404, "not found");
});
srv.listen(4599, "127.0.0.1", () => console.log("net-test server on 4599"));