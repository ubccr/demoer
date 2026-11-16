// Plain HTTP on 8080 and the same handler over a self-signed certificate on 8443. No dependencies.
const http = require("node:http");
const https = require("node:https");
const crypto = require("node:crypto");
const fs = require("node:fs");
const zlib = require("node:zlib");

function handler(scheme) {
  return (req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/headers") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ scheme, url: req.url, method: req.method, headers: req.headers }));
    } else if (path === "/set-cookie") {
      res.writeHead(200, {
        "Set-Cookie": ["wide=1; Domain=localhost; Path=/", "narrow=1; Path=/; HttpOnly"],
        "Content-Type": "text/plain",
      });
      res.end("cookies");
    } else if (path === "/gzip") {
      const body = zlib.gzipSync("compressed body ".repeat(200));
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip", "Content-Length": body.length });
      res.end(body);
    } else if (path === "/redirect") {
      res.writeHead(302, { Location: "/headers" });
      res.end();
    } else if (path === "/body" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(Buffer.concat(chunks));
      });
    } else {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`hello over ${scheme}`);
    }
  };
}

// Text frames under 126 bytes only, which is all the tests send.
function frame(text) {
  const payload = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

function upgrade(req, socket) {
  if (req.url.split("?")[0] !== "/ws") return socket.destroy();
  const accept = crypto
    .createHash("sha1")
    .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.write(frame(`url ${req.url}`));
  socket.on("data", (buf) => {
    const opcode = buf[0] & 0x0f;
    if (opcode === 0x8) return socket.end();
    if (opcode !== 0x1) return;
    const length = buf[1] & 0x7f;
    const mask = buf.subarray(2, 6);
    const payload = Buffer.from(buf.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4]));
    socket.write(frame(`echo: ${payload}`));
  });
  socket.on("error", () => {});
}

const plain = http.createServer(handler("http"));
plain.on("upgrade", upgrade);
plain.listen(8080);

const secure = https.createServer({ key: fs.readFileSync("/tls.key"), cert: fs.readFileSync("/tls.crt") }, handler("https"));
secure.on("upgrade", upgrade);
secure.listen(8443);
