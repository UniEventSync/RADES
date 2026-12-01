import net from "node:net";
import { createServer as createHttpServer } from "node:http";

const messages = [];

const smtp = net.createServer((socket) => {
  socket.setEncoding("utf8");
  socket.write("220 RADES Playwright mail sink ready\r\n");
  let buffer = "";
  let dataMode = false;
  let messageData = "";
  let envelopeRecipient = "";
  let authLogin = 0;

  socket.on("data", (chunk) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const split = buffer.indexOf("\n");
      const line = buffer.slice(0, split).replace(/\r$/, "");
      buffer = buffer.slice(split + 1);
      if (dataMode) {
        if (line === ".") {
          dataMode = false;
          const subject = messageData.match(/^Subject:\s*(.+)$/im)?.[1]?.trim() ?? "";
          messages.push({
            to: envelopeRecipient,
            subject,
            logoInline: /Content-ID:\s*<rades-logo>/i.test(messageData),
            ticketQrInline: /Content-ID:\s*<ticket-qr>/i.test(messageData),
          });
          messageData = "";
          socket.write("250 Message accepted by local QA sink\r\n");
        } else {
          messageData += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
        }
        continue;
      }

      const command = line.match(/^([A-Z]+)(?:\s+(.*))?$/i);
      const verb = command?.[1]?.toUpperCase();
      const argument = command?.[2] ?? "";
      if (verb === "EHLO" || verb === "HELO") socket.write("250-localhost\r\n250-PIPELINING\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n");
      else if (verb === "AUTH" && argument.toUpperCase().startsWith("PLAIN ")) socket.write("235 Authentication successful\r\n");
      else if (verb === "AUTH" && argument.toUpperCase() === "LOGIN") { authLogin = 1; socket.write("334 VXNlcm5hbWU6\r\n"); }
      else if (authLogin === 1) { authLogin = 2; socket.write("334 UGFzc3dvcmQ6\r\n"); }
      else if (authLogin === 2) { authLogin = 0; socket.write("235 Authentication successful\r\n"); }
      else if (verb === "MAIL" || verb === "RCPT" || verb === "RSET" || verb === "NOOP") {
        if (verb === "RCPT") envelopeRecipient = argument.match(/<([^>]+)>/)?.[1] ?? argument;
        socket.write("250 OK\r\n");
      } else if (verb === "DATA") { dataMode = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
      else if (verb === "QUIT") { socket.write("221 Bye\r\n"); socket.end(); }
      else socket.write("250 OK\r\n");
    }
  });
});

const health = createHttpServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/health") response.end(JSON.stringify({ ok: true }));
  else if (request.url === "/messages") response.end(JSON.stringify(messages));
  else { response.statusCode = 404; response.end(JSON.stringify({ error: "Not found" })); }
});

smtp.listen(2525, "127.0.0.1");
health.listen(2526, "127.0.0.1");
const stop = () => { smtp.close(); health.close(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
